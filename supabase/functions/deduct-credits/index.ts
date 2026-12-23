// Kept for app versions up to 1.0.97. Credits are now taken when a job starts,
// so this only reports the balance.
import { jsonHandler } from '../_shared/http.ts';
import { legacyBalance } from '../_shared/legacy.ts';
import { deps } from '../_shared/runtime.ts';

Deno.serve(jsonHandler(async (body) => ({ success: true, new_balance: await legacyBalance(body, deps) })));
