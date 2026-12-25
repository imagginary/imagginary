import { CloudError } from './errors.ts';
import { corsHeaders } from './cors.ts';

export function json(body: unknown, status = 200, more: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json', ...more } });
}

/** Wraps a JSON handler: CORS, parsing, and errors that never leak internals. `more`: headers for every answer. */
export function jsonHandler(run: (body: Record<string, any>) => Promise<unknown>, more: Record<string, string> = {}) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (req.method !== 'POST') return json({ error: 'Use POST', code: 'bad_request' }, 405, more);
    try {
      let body: Record<string, any>;
      try { body = await req.json(); } catch { throw new CloudError('bad_request', 'The request is not valid JSON'); }
      return json(await run(body ?? {}), 200, more);
    } catch (e) {
      if (e instanceof CloudError) return json({ error: e.message, code: e.code }, e.status, more);
      console.error('[error]', e);
      return json({ error: 'Something went wrong on our side. Please try again.', code: 'internal' }, 500, more);
    }
  };
}
