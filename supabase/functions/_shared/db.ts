import type { DailyKind, PaidTier } from './pricing.ts';

export interface Account {
  license_key: string;
  tier: PaidTier;
  status: 'active' | 'inactive';
  subscription_credits: number;
  topup_credits: number;
  lora_runs_used: number;
  lora_runs_limit: number;
  next_credit_at: string | null;
  validated_at: string | null;
  email: string | null;
  customer_id: string | null;
  subscription_id: string | null;
}

export type GenerationStatus = 'reserved' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface Generation {
  id: string;
  license_key: string;
  feature: string;
  cost: number;
  status: GenerationStatus;
  model: string | null;
  status_url: string | null;
  response_url: string | null;
  cancel_url: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
}

/** Everything the backend needs from storage. Money moves only inside SQL functions. */
export interface Db {
  getAccount(key: string): Promise<Account | null>;
  findAccount(by: { subscription_id?: string; customer_id?: string }): Promise<Account | null>;
  /** Creates or updates the account and moves credits over from an older key of the same customer. */
  linkAccount(a: { key: string; tier: PaidTier; loraRuns: number; customerId: string | null; subscriptionId: string | null; email: string | null }): Promise<void>;
  setStatus(key: string, status: 'active' | 'inactive', validated: boolean): Promise<void>;
  /** Adds the monthly credits that are due (none if the month is not over). */
  accrue(key: string, monthly: number, loraRuns: number, rolloverMonths: number): Promise<void>;
  /** Returns false when `ref` was already credited. */
  addTopup(key: string, credits: number, ref: string): Promise<boolean>;
  reverseTopup(ref: string): Promise<void>;
  /** Takes credits and opens a generation, atomically. */
  reserve(key: string, feature: string, cost: number, model: string): Promise<{ id: string } | { error: 'credits' | 'lora_limit' }>;
  /** Gives the credits back once; later calls do nothing. */
  refund(id: string, status: 'failed' | 'canceled', error: string): Promise<boolean>;
  updateGeneration(id: string, patch: Partial<Generation>): Promise<void>;
  /** Marks an open generation as done. Returns false if it was already closed. */
  complete(id: string, result: Record<string, unknown>): Promise<boolean>;
  getGeneration(id: string, key: string): Promise<Generation | null>;
  /** Jobs still open long after they started, because the app was closed or the server stopped halfway. */
  openGenerations(key: string, olderThan: string): Promise<{ id: string; status: GenerationStatus }[]>;
  bumpUsage(key: string, kind: DailyKind, limit: number): Promise<boolean>;
}

// deno-lint-ignore no-explicit-any
type Client = any;

export function supabaseDb(client: Client): Db {
  const check = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(`Database error: ${r.error.message}`);
    return r.data;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => check<any>(await client.rpc(name, args));

  return {
    async getAccount(key) {
      return check(await client.from('credits').select('*').eq('license_key', key).maybeSingle());
    },
    async findAccount(by) {
      let q = client.from('credits').select('*');
      if (by.subscription_id) q = q.eq('subscription_id', by.subscription_id);
      else if (by.customer_id) q = q.eq('customer_id', by.customer_id);
      else return null;
      // An active account wins over an old, inactive one ('active' sorts before 'inactive').
      const rows = check<Account[]>(await q.order('status').order('updated_at', { ascending: false }).limit(1));
      return rows[0] ?? null;
    },
    async linkAccount(a) {
      await rpc('link_account', {
        p_license_key: a.key, p_tier: a.tier, p_lora_runs: a.loraRuns,
        p_customer_id: a.customerId, p_subscription_id: a.subscriptionId, p_email: a.email,
      });
    },
    async setStatus(key, status, validated) {
      const now = new Date().toISOString();
      // A plan that was off earns nothing for the months it was off.
      if (status === 'active') {
        check(await client.from('credits').update({ next_credit_at: now }).eq('license_key', key).eq('status', 'inactive').lt('next_credit_at', now));
      }
      check(await client.from('credits').update({ status, updated_at: now, ...(validated ? { validated_at: now } : {}) }).eq('license_key', key));
    },
    async accrue(key, monthly, loraRuns, rolloverMonths) {
      await rpc('accrue_credits', { p_license_key: key, p_monthly: monthly, p_lora_runs: loraRuns, p_rollover_months: rolloverMonths });
    },
    async addTopup(key, credits, ref) {
      return (await rpc('credit_topup', { p_license_key: key, p_amount: credits, p_ref: ref })) === true;
    },
    async reverseTopup(ref) {
      await rpc('reverse_topup', { p_ref: ref });
    },
    async reserve(key, feature, cost, model) {
      const r = await rpc('reserve_generation', { p_license_key: key, p_feature: feature, p_cost: cost, p_model: model });
      return r?.id ? { id: r.id } : { error: r?.error === 'lora_limit' ? 'lora_limit' : 'credits' };
    },
    async refund(id, status, error) {
      return (await rpc('refund_generation', { p_id: id, p_status: status, p_error: error.slice(0, 500) })) === true;
    },
    async updateGeneration(id, patch) {
      check(await client.from('generations').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id));
    },
    async complete(id, result) {
      const rows = check<unknown[]>(await client.from('generations')
        .update({ status: 'succeeded', result, updated_at: new Date().toISOString() })
        .eq('id', id).in('status', ['reserved', 'running']).select('id'));
      return rows.length > 0;
    },
    async getGeneration(id, key) {
      return check(await client.from('generations').select('*').eq('id', id).eq('license_key', key).maybeSingle());
    },
    async openGenerations(key, olderThan) {
      return check(await client.from('generations').select('id,status')
        .eq('license_key', key).in('status', ['reserved', 'running']).lt('created_at', olderThan).order('created_at').limit(10));
    },
    async bumpUsage(key, kind, limit) {
      return (await rpc('bump_usage', { p_license_key: key, p_kind: kind, p_limit: limit })) === true;
    },
  };
}
