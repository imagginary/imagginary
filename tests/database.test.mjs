/**
 * The two migrations on a real Postgres, with many requests at the same moment.
 * Runs where DATABASE_URL points to an empty test database (CI starts one); skipped elsewhere.
 * NEVER point it to the live database: it creates roles and test customers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const url = process.env.DATABASE_URL;
const local = url && ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
const only = { skip: !url ? 'DATABASE_URL is not set' : !local ? 'only for a database on this machine' : false };

/** Runs SQL in a connection of its own and gives back the last line of the answer. */
function sql(text, role) {
  return new Promise((resolve, reject) => {
    const p = spawn('psql', [url, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1']);
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code ? reject(new Error(err.trim())) : resolve(out.trim().split('\n').at(-1))));
    p.stdin.end(`${role ? `SET ROLE ${role};\n` : ''}${text};\n`);
  });
}
/** The same call from n connections. All of them wait for the same moment first. */
const atOnce = (n, text) => {
  const start = new Date(Date.now() + 2000).toISOString();
  return Promise.all(Array.from({ length: n }, (_, i) => sql(`SELECT pg_sleep_until('${start}');\n${text(i)}`, 'service_role')));
};
const migration = (name) => fs.readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const row = async (key, columns = 'subscription_credits, topup_credits') => sql(`SELECT concat_ws(' ', ${columns}) FROM credits WHERE license_key = '${key}'`);
const customer = (key, sub, topup = 0) => sql(`INSERT INTO credits (license_key, tier, subscription_credits, topup_credits, next_credit_at) VALUES ('${key}', 'pro', ${sub}, ${topup}, NOW() + INTERVAL '20 days')`);
const reserve = (key, cost, feature = 'panel') => `SELECT reserve_generation('${key}', '${feature}', ${cost}, 'model')->>'id'`;

test('the database step keeps customers as they are, and can be run twice', only, async () => {
  // What a Supabase project has before any migration.
  await sql(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role`);
  await sql(migration('001_credits.sql'));
  await sql(`INSERT INTO credits (license_key, tier, subscription_credits, topup_credits, last_credited_at)
    VALUES ('OLD', 'studio', 312, 45, (EXTRACT(EPOCH FROM NOW() - INTERVAL '10 days') * 1000)::BIGINT);
    INSERT INTO generation_log (license_key, feature, credits_used) VALUES ('OLD', 'panel', 2)`);
  for (let i = 0; i < 2; i++) {
    await sql(migration('002_accounts_and_generations.sql'));
    assert.equal(await row('OLD', `tier, status, subscription_credits, topup_credits, next_credit_at::DATE = (NOW() - INTERVAL '10 days' + INTERVAL '1 month')::DATE`), 'studio active 312 45 t');
  }
});

test('the functions that are live today keep working until the new ones are deployed', only, async () => {
  assert.equal(await sql(`SELECT deduct_credits('OLD', 2, 0)`, 'service_role'), 't');
  await sql(`SELECT add_topup_credits('OLD', 5)`, 'service_role');
  await sql(`INSERT INTO generation_log (license_key, feature, credits_used) VALUES ('OLD', 'panel', 2)`, 'service_role');
  await sql(`INSERT INTO credits (license_key, tier, subscription_credits, last_credited_at) VALUES ('NEW', 'pro', 800, 1)`, 'service_role');
  assert.equal(await row('OLD'), '310 50');
});

test('the public key inside the app can read and call nothing', only, async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const table of ['credits', 'generation_log', 'generations', 'topups', 'daily_usage']) {
      await assert.rejects(sql(`SELECT * FROM ${table}`, role), /permission denied/, `${role} can read ${table}`);
    }
    for (const call of [`deduct_credits('OLD', -1000, 0)`, `add_topup_credits('OLD', 1000)`, `credit_topup('OLD', 1000, 'x')`, `accrue_credits('OLD', 1000, 0, 2)`,
      `reserve_generation('OLD', 'panel', 1, 'm')`, `refund_generation(gen_random_uuid(), 'failed', '')`, `reverse_topup('x')`, `bump_usage('OLD', 'script', 1)`,
      `link_account('OLD', 'studio', 5, NULL, NULL, NULL)`]) {
      await assert.rejects(sql(`SELECT ${call}`, role), /permission denied/, `${role} can call ${call}`);
    }
  }
});

test('twenty requests at once never spend more credits than there are', only, async () => {
  await customer('MANY', 5, 3);
  const ids = (await atOnce(20, () => reserve('MANY', 1))).filter(Boolean);
  assert.equal(ids.length, 8);
  assert.equal(await row('MANY'), '0 0');
  assert.equal(await sql(`SELECT concat_ws(' ', count(*), sum(from_subscription), sum(from_topup)) FROM generations WHERE license_key = 'MANY'`), '8 5 3');
});

test('a failed job is refunded once, however often it is reported', only, async () => {
  await customer('REFUND', 10, 20);
  const id = await sql(reserve('REFUND', 23, 'motion'), 'service_role');
  assert.equal(await row('REFUND'), '0 7');
  const answers = await atOnce(12, () => `SELECT refund_generation('${id}', 'failed', 'x')`);
  assert.equal(answers.filter((a) => a === 't').length, 1);
  assert.equal(await row('REFUND'), '10 20');
});

test('a job that finishes and fails at the same moment is either paid or refunded, never both', only, async () => {
  await customer('RACE', 100);
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await sql(reserve('RACE', 10), 'service_role'));
  // Even connections report success the way the server does, odd ones report a failure.
  await atOnce(12, (i) => (i % 2
    ? `SELECT refund_generation('${ids[i >> 1]}', 'failed', 'x')`
    : `UPDATE generations SET status = 'succeeded' WHERE id = '${ids[i >> 1]}' AND status IN ('reserved', 'running')`));
  const paid = Number(await sql(`SELECT count(*) FROM generations WHERE license_key = 'RACE' AND status = 'succeeded'`));
  assert.equal(await row('RACE', 'subscription_credits'), String(100 - paid * 10));
});

test('a top-up that arrives many times at once is added once', only, async () => {
  await customer('TOPUP', 0);
  const answers = await atOnce(12, () => `SELECT credit_topup('TOPUP', 320, 'payment:one')`);
  assert.equal(answers.filter((a) => a === 't').length, 1);
  assert.equal(await row('TOPUP'), '0 320');
  await atOnce(6, () => `SELECT reverse_topup('payment:one')`);
  assert.equal(await row('TOPUP'), '0 0');
});

test('the monthly credits arrive once, also when many requests notice the new month', only, async () => {
  await customer('MONTH', 100);
  await sql(`UPDATE credits SET next_credit_at = NOW() - INTERVAL '1 hour' WHERE license_key = 'MONTH'`);
  await atOnce(12, () => `SELECT accrue_credits('MONTH', 1400, 0, 2)`);
  assert.equal(await row('MONTH'), '1500 0');
});

test('the daily limit holds for requests at the same moment', only, async () => {
  const answers = await atOnce(12, () => `SELECT bump_usage('MONTH', 'script', 5)`);
  assert.equal(answers.filter((a) => a === 't').length, 5);
});

test('bought credits move to the new key once when a plan changes', only, async () => {
  await sql(`INSERT INTO credits (license_key, tier, topup_credits, subscription_id) VALUES ('PLAN-A', 'pro', 880, 'sub_1')`);
  await sql(`INSERT INTO topups (ref, license_key, credits) VALUES ('payment:two', 'PLAN-A', 880)`);
  await atOnce(8, () => `SELECT link_account('PLAN-B', 'studio', 5, 'cus_1', 'sub_1', NULL)`);
  assert.equal(await row('PLAN-A'), '0 0');
  assert.equal(await row('PLAN-B'), '0 880');
  assert.equal(await sql(`SELECT license_key FROM topups WHERE ref = 'payment:two'`), 'PLAN-B');
});
