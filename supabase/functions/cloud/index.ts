import { handleCloud } from '../_shared/cloud.ts';
import { jsonHandler } from '../_shared/http.ts';
import { deps } from '../_shared/runtime.ts';

Deno.serve(jsonHandler((body) => handleCloud(body, deps)));
