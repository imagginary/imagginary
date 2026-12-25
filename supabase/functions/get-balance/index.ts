// Kept for app versions up to 1.0.97. New versions call `cloud`. The deploy job tries every update here first.
import { jsonHandler } from '../_shared/http.ts';
import { legacyBalance } from '../_shared/legacy.ts';
import { databaseKey, deps } from '../_shared/runtime.ts';

Deno.serve(jsonHandler((body) => legacyBalance(body, deps), { 'x-database-key': databaseKey }));
