-- Accounts tied to real licences, credits taken when a job starts and given back if it
-- fails, monthly credits that roll over, and top-ups that can only be credited once.

ALTER TABLE public.credits
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ,      -- NULL: never checked with Dodo
  ADD COLUMN IF NOT EXISTS next_credit_at TIMESTAMPTZ,    -- NULL: first credits not given yet
  ADD COLUMN IF NOT EXISTS customer_id TEXT,
  ADD COLUMN IF NOT EXISTS subscription_id TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT;

CREATE INDEX IF NOT EXISTS credits_subscription_idx ON public.credits (subscription_id);
CREATE INDEX IF NOT EXISTS credits_customer_idx ON public.credits (customer_id);

-- Existing customers keep their balance and get the new monthly amount on their next date.
UPDATE public.credits
SET next_credit_at = to_timestamp(last_credited_at / 1000.0) + INTERVAL '1 month'
WHERE next_credit_at IS NULL AND last_credited_at > 0;

CREATE TABLE IF NOT EXISTS public.generations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  license_key TEXT NOT NULL REFERENCES public.credits (license_key) ON UPDATE CASCADE,
  feature TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost >= 0),
  from_subscription INTEGER NOT NULL CHECK (from_subscription >= 0),
  from_topup INTEGER NOT NULL CHECK (from_topup >= 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'running', 'succeeded', 'failed', 'canceled')),
  model TEXT,
  status_url TEXT,
  response_url TEXT,
  cancel_url TEXT,
  result JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS generations_license_idx ON public.generations (license_key, created_at DESC);

CREATE TABLE IF NOT EXISTS public.topups (
  ref TEXT PRIMARY KEY,                                   -- e.g. payment:pay_123
  license_key TEXT NOT NULL REFERENCES public.credits (license_key) ON UPDATE CASCADE,
  credits INTEGER NOT NULL CHECK (credits > 0),
  reversed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.daily_usage (
  license_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  day DATE NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (license_key, kind, day)
);

ALTER TABLE public.generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.topups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_usage ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.link_account(
  p_license_key TEXT, p_tier TEXT, p_lora_runs INTEGER, p_customer_id TEXT, p_subscription_id TEXT, p_email TEXT
) RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  prev RECORD;
BEGIN
  INSERT INTO credits (license_key, tier, lora_runs_limit, customer_id, subscription_id, email)
  VALUES (p_license_key, p_tier, p_lora_runs, p_customer_id, p_subscription_id, p_email)
  ON CONFLICT (license_key) DO UPDATE SET
    tier = EXCLUDED.tier,
    lora_runs_limit = EXCLUDED.lora_runs_limit,
    customer_id = COALESCE(EXCLUDED.customer_id, credits.customer_id),
    subscription_id = COALESCE(EXCLUDED.subscription_id, credits.subscription_id),
    email = COALESCE(EXCLUDED.email, credits.email),
    updated_at = NOW();

  -- A plan change or a new subscription issues a new key. Bought credits follow the customer:
  -- always from the same subscription, otherwise only from keys that are no longer active.
  FOR prev IN
    SELECT license_key, topup_credits FROM credits
    WHERE license_key <> p_license_key AND topup_credits > 0
      AND ((p_subscription_id IS NOT NULL AND subscription_id = p_subscription_id)
        OR (p_customer_id IS NOT NULL AND customer_id = p_customer_id AND status = 'inactive'))
    ORDER BY license_key
    FOR UPDATE
  LOOP
    UPDATE credits SET topup_credits = 0, updated_at = NOW() WHERE license_key = prev.license_key;
    UPDATE credits SET topup_credits = topup_credits + prev.topup_credits, updated_at = NOW() WHERE license_key = p_license_key;
    UPDATE topups SET license_key = p_license_key WHERE license_key = prev.license_key;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.accrue_credits(
  p_license_key TEXT, p_monthly INTEGER, p_lora_runs INTEGER, p_rollover_months INTEGER
) RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  acc credits%ROWTYPE;
  due TIMESTAMPTZ;
  months INTEGER := 0;
BEGIN
  SELECT * INTO acc FROM credits WHERE license_key = p_license_key FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  due := COALESCE(acc.next_credit_at, NOW());
  -- One day of tolerance, so a renewal that arrives slightly early still counts.
  WHILE due <= NOW() + INTERVAL '1 day' AND months < 120 LOOP
    months := months + 1;
    due := due + INTERVAL '1 month';
  END LOOP;
  IF months = 0 THEN RETURN; END IF;

  UPDATE credits SET
    subscription_credits = GREATEST(
      subscription_credits,
      LEAST(subscription_credits + months * p_monthly, p_rollover_months * p_monthly)
    ),
    lora_runs_used = 0,
    lora_runs_limit = p_lora_runs,
    next_credit_at = due,
    last_credited_at = (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
    updated_at = NOW()
  WHERE license_key = p_license_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_generation(
  p_license_key TEXT, p_feature TEXT, p_cost INTEGER, p_model TEXT
) RETURNS JSONB LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  acc credits%ROWTYPE;
  sub INTEGER;
  gen_id UUID;
BEGIN
  IF p_cost < 0 THEN RAISE EXCEPTION 'cost must not be negative'; END IF;
  SELECT * INTO acc FROM credits WHERE license_key = p_license_key FOR UPDATE;
  IF NOT FOUND OR acc.subscription_credits + acc.topup_credits < p_cost THEN
    RETURN jsonb_build_object('error', 'credits');
  END IF;
  IF p_feature = 'lora' AND acc.lora_runs_used >= acc.lora_runs_limit THEN
    RETURN jsonb_build_object('error', 'lora_limit');
  END IF;

  -- Monthly credits go first; bought credits last.
  sub := LEAST(p_cost, acc.subscription_credits);
  UPDATE credits SET
    subscription_credits = subscription_credits - sub,
    topup_credits = topup_credits - (p_cost - sub),
    lora_runs_used = lora_runs_used + CASE WHEN p_feature = 'lora' THEN 1 ELSE 0 END,
    updated_at = NOW()
  WHERE license_key = p_license_key;

  INSERT INTO generations (license_key, feature, cost, from_subscription, from_topup, model)
  VALUES (p_license_key, p_feature, p_cost, sub, p_cost - sub, p_model)
  RETURNING id INTO gen_id;
  RETURN jsonb_build_object('id', gen_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_generation(p_id UUID, p_status TEXT, p_error TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  gen generations%ROWTYPE;
BEGIN
  -- Closing the row first makes a second refund impossible.
  UPDATE generations SET status = p_status, error = p_error, updated_at = NOW()
  WHERE id = p_id AND status IN ('reserved', 'running')
  RETURNING * INTO gen;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  UPDATE credits SET
    subscription_credits = subscription_credits + gen.from_subscription,
    topup_credits = topup_credits + gen.from_topup,
    lora_runs_used = GREATEST(0, lora_runs_used - CASE WHEN gen.feature = 'lora' THEN 1 ELSE 0 END),
    updated_at = NOW()
  WHERE license_key = gen.license_key;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.credit_topup(p_license_key TEXT, p_amount INTEGER, p_ref TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  INSERT INTO topups (ref, license_key, credits) VALUES (p_ref, p_license_key, p_amount)
  ON CONFLICT (ref) DO NOTHING;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  UPDATE credits SET topup_credits = topup_credits + p_amount, updated_at = NOW() WHERE license_key = p_license_key;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_topup(p_ref TEXT)
RETURNS VOID LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  t topups%ROWTYPE;
BEGIN
  UPDATE topups SET reversed = TRUE WHERE ref = p_ref AND NOT reversed RETURNING * INTO t;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE credits SET topup_credits = GREATEST(0, topup_credits - t.credits), updated_at = NOW() WHERE license_key = t.license_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.bump_usage(p_license_key TEXT, p_kind TEXT, p_limit INTEGER)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  n INTEGER;
BEGIN
  INSERT INTO daily_usage AS u (license_key, kind, day, used)
  VALUES (p_license_key, p_kind, (NOW() AT TIME ZONE 'utc')::DATE, 1)
  ON CONFLICT (license_key, kind, day) DO UPDATE SET used = u.used + 1
  RETURNING used INTO n;
  RETURN n <= p_limit;
END;
$$;

-- The app ships a public API key, so nothing here may be callable with it.
GRANT ALL ON public.generations, public.topups, public.daily_usage TO service_role;
REVOKE ALL ON public.credits, public.generation_log, public.generations, public.topups, public.daily_usage FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION
  public.deduct_credits(TEXT, INTEGER, INTEGER),
  public.add_topup_credits(TEXT, INTEGER),
  public.link_account(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT),
  public.accrue_credits(TEXT, INTEGER, INTEGER, INTEGER),
  public.reserve_generation(TEXT, TEXT, INTEGER, TEXT),
  public.refund_generation(UUID, TEXT, TEXT),
  public.credit_topup(TEXT, INTEGER, TEXT),
  public.reverse_topup(TEXT),
  public.bump_usage(TEXT, TEXT, INTEGER)
FROM PUBLIC, anon, authenticated;
-- The first two are only for the functions that run until the new ones are deployed.
GRANT EXECUTE ON FUNCTION
  public.deduct_credits(TEXT, INTEGER, INTEGER),
  public.add_topup_credits(TEXT, INTEGER),
  public.link_account(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT),
  public.accrue_credits(TEXT, INTEGER, INTEGER, INTEGER),
  public.reserve_generation(TEXT, TEXT, INTEGER, TEXT),
  public.refund_generation(UUID, TEXT, TEXT),
  public.credit_topup(TEXT, INTEGER, TEXT),
  public.reverse_topup(TEXT),
  public.bump_usage(TEXT, TEXT, INTEGER)
TO service_role;
