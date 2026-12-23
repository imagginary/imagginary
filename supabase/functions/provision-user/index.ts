// Kept for app versions up to 1.0.97. The plan comes from Dodo, never from the caller.
import { jsonHandler } from '../_shared/http.ts';
import { legacyBalance } from '../_shared/legacy.ts';
import { deps } from '../_shared/runtime.ts';

Deno.serve(jsonHandler(async (body) => { await legacyBalance(body, deps); return { success: true }; }));
