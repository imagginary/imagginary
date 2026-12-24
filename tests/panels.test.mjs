// A script that is read into a new project takes the place of the blank first panel, and of nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const code = stripTypeScriptTypes(readFileSync(new URL('../src/utils/panels.ts', import.meta.url), 'utf8'), { mode: 'transform' });
const { createEmptyPanel, isUntouchedPanel } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('a new panel counts as untouched, also after it was saved and opened again', () => {
  const panel = createEmptyPanel(3);
  assert.equal(isUntouchedPanel(panel), true);
  assert.equal(isUntouchedPanel(JSON.parse(JSON.stringify({ ...panel, updatedAt: 1, revisions: undefined }))), true);
});

test('a panel with anything in it is kept', () => {
  const changes = {
    shotDescription: 'A door', notes: 'darker', characters: ['maya'], generatedImageData: 'data:image/png;base64,AA', generatedImagePath: '/a.png',
    shotType: 'wide shot', angle: 'low angle', mood: 'tense', duration: 5, aspectRatioId: '9:16', motionDescription: 'walks',
    motionClipPath: '/a.mp4', poseClipPath: '/b.mp4', voicePath: '/c.mp3', voiceCharacterId: 'maya',
  };
  for (const [key, value] of Object.entries(changes)) assert.equal(isUntouchedPanel({ ...createEmptyPanel(0), [key]: value }), false, key);
});
