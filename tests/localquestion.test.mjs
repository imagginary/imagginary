/** Asking before a picture is drawn on the user's own computer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/services/localQuestion.ts', import.meta.url), 'utf8');
const { askForLocal, onLocalQuestion } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`);
const soon = () => new Promise((r) => setTimeout(r));

test('nothing is drawn on this computer without a yes', async () => {
  assert.equal(await askForLocal('no window yet'), false);
  let open = null;
  const stop = onLocalQuestion((q) => { open = q; });

  const first = askForLocal('refused'), second = askForLocal('no credits');
  await soon();
  assert.equal(open.reason, 'refused');
  open.answer(false, false);
  assert.equal(await first, false);
  await soon();
  assert.equal(open.reason, 'no credits'); // one question at a time
  open.answer(true, true);
  assert.equal(await second, true);
  assert.equal(open, null);

  assert.equal(await askForLocal('no credits'), true); // remembered, without a question
  const again = askForLocal('refused'); // another reason is asked again
  await soon();
  assert.equal(open.reason, 'refused');
  open.answer(false, false);
  await again;
  stop();
});
