// Kept for app versions up to 1.0.97. New versions call `cloud`.
import { jsonHandler } from '../_shared/http.ts';
import { legacySubmit } from '../_shared/legacy.ts';
import { deps } from '../_shared/runtime.ts';

Deno.serve(jsonHandler((body) => legacySubmit(body, deps)));
