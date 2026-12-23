import { verifyWebhook } from '../_shared/dodo.ts';
import { deps } from '../_shared/runtime.ts';
import { handleDodoEvent } from '../_shared/webhook.ts';

Deno.serve(async (req) => {
  const body = await req.text();
  if (!await verifyWebhook(deps.env('DODO_WEBHOOK_SECRET') ?? '', req.headers, body, deps.now())) {
    return new Response('Invalid signature', { status: 401 });
  }
  try {
    const event = JSON.parse(body);
    console.log('[dodo]', event.type, '→', await handleDodoEvent(event, deps));
    return new Response('OK');
  } catch (e) {
    console.error('[dodo]', e);
    return new Response('Failed, please retry', { status: 500 });
  }
});
