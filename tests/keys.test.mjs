import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { databaseAccess } from '../supabase/functions/_shared/keys.ts';
import { supabaseDb } from '../supabase/functions/_shared/db.ts';
import { jsonHandler } from '../supabase/functions/_shared/http.ts';
import { createCloudClient } from '../public/cloudClient.mjs';

const access = (values) => databaseAccess((name) => values[name]);
const URL_ = 'https://abc.supabase.co';
const OLD = { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: 'eyJold' };
const NEW = JSON.stringify({ web: 'sb_secret_web', default: 'sb_secret_default' });

test("the server uses Supabase's new key as soon as there is one", () => {
  assert.deepEqual(access(OLD), { url: URL_, key: 'eyJold', kind: 'old' });
  assert.deepEqual(access({ ...OLD, SUPABASE_SECRET_KEYS: NEW }), { url: URL_, key: 'sb_secret_default', kind: 'new' });
  // Secrets that were set by hand in July must not keep it on the old key.
  assert.equal(access({ ...OLD, SUPABASE_SECRET_KEYS: NEW, BACKEND_URL: `${URL_}/`, SERVICE_ROLE_KEY: 'eyJhand' }).key, 'sb_secret_default');
  assert.equal(access({ SUPABASE_URL: URL_, SUPABASE_SECRET_KEYS: '{"other":"sb_secret_other"}' }).key, 'sb_secret_other');
});

test('without a usable new key it stays on the old one', () => {
  for (const SUPABASE_SECRET_KEYS of ['', '{}', 'null', '[]', 'not json', '{"default":""}', '{"default":"sb_publishable_x"}', '{"default":null}']) {
    assert.deepEqual(access({ ...OLD, SUPABASE_SECRET_KEYS }), { url: URL_, key: 'eyJold', kind: 'old' }, SUPABASE_SECRET_KEYS);
  }
  // The new key belongs to the project the functions run in, not to another database.
  assert.deepEqual(access({ ...OLD, SUPABASE_SECRET_KEYS: NEW, BACKEND_URL: 'https://other.supabase.co', SERVICE_ROLE_KEY: 'eyJhand' }), { url: 'https://other.supabase.co', key: 'eyJhand', kind: 'old' });
  assert.throws(() => access({ SUPABASE_URL: URL_ }), /No key/);
});

test('the new key reaches the database the way Supabase wants it, and a refused key is an error', async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.apikey);
    const ok = req.headers.apikey === 'sb_secret_default';
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' }).end(ok ? '[]' : '{"message":"Invalid API key"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const db = (key) => supabaseDb(createClient(`http://127.0.0.1:${server.address().port}`, key, { auth: { persistSession: false } }));
  assert.equal(await db('sb_secret_default').getAccount('deploy-check'), null);
  await assert.rejects(db('sb_secret_wrong').getAccount('deploy-check'));
  assert.deepEqual(seen, ['sb_secret_default', 'sb_secret_wrong']);
});

test('the server says which kind of key it uses, also when it says no', async () => {
  const handler = jsonHandler(async () => { throw new Error('x'); }, { 'x-database-key': 'new' });
  const answer = await handler(new Request('http://x', { method: 'POST', body: '{}' }));
  assert.deepEqual([answer.status, answer.headers.get('x-database-key')], [500, 'new']);
});

test('the app sends no Supabase key at all', async () => {
  let headers;
  const client = createCloudClient({ url: URL_, getLicenseKey: () => 'PRO', fetchFn: async (_url, init) => { headers = init.headers; return Response.json({ balance: {} }); } });
  await client.call('balance');
  assert.deepEqual(headers, { 'Content-Type': 'application/json' });
});
