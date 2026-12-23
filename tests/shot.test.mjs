import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/services/shotText.ts', import.meta.url), 'utf8');
const { clockTimes, keptSettings, ownSettings, shotText } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`);

const reading = { subject: 'two people lighting a match', background: 'kitchen', mood: 'tense', lighting: 'candle', angle: 'overhead', shotType: 'close-up', timeOfDay: 'night' };
const panel = (more) => ({ shotType: 'close-up', angle: 'overhead', mood: 'tense', structuredPrompt: reading, ...more });

test("the cloud gets the user's own words, never the app's reading", () => {
  const own = ownSettings(panel());
  assert.deepEqual(own, {});
  assert.equal(shotText({ description: 'Close-up of two hands lighting a match', own, style: 'ink sketch' }), 'Close-up of two hands lighting a match. Style: ink sketch.');
});

test('settings, edits, notes and characters from the user are added', () => {
  const text = shotText({ description: 'She asks "why?"', own: { angle: 'low angle', lighting: 'one candle', mood: ' ' }, notes: 'rain outside', characters: 'Mara: tall, red coat', style: 'ink' });
  assert.equal(text, 'She asks "why?" These settings take priority: camera angle: low angle; lighting: one candle. rain outside. Characters: Mara: tall, red coat. Style: ink.');
  assert.equal(shotText({ description: 'old', own: { additionalDetails: 'my new words' } }), 'my new words.');
});

test('a setting changed in the sidebar counts as the user\'s, also in older projects', () => {
  assert.deepEqual(ownSettings(panel({ angle: 'low angle' })), { angle: 'low angle' });
  assert.deepEqual(ownSettings(panel({ angle: 'low angle', ownSettings: { mood: 'calm' } })), { mood: 'calm' });
  assert.deepEqual(ownSettings(null), {});
});

test('a new description keeps the shot settings and drops edits to the old reading', () => {
  assert.deepEqual(keptSettings({ angle: 'low angle', mood: '', subject: 'a dog', additionalDetails: 'x' }), { angle: 'low angle' });
});

const names = readFileSync(new URL('../src/services/scriptCharacters.ts', import.meta.url), 'utf8');
const { addLooks, matchCharacters } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(names))}`);

test('names in a script find the right characters', () => {
  const cast = ['Kane', 'Mara', 'Old Tom', 'Young Tom', 'Élise'].map((name) => ({ name }));
  const found = (...n) => matchCharacters(n, cast).map((c) => c.name);
  assert.deepEqual(found('DETECTIVE KANE', 'mara (V.O.)'), ['Kane', 'Mara']);
  assert.deepEqual(found('ÉLISE', "Kane's wife", ''), ['Élise']);
  assert.deepEqual(found('TOM'), []); // either Tom could be meant
  assert.deepEqual(found('YOUNG TOM'), ['Young Tom']);
});

test('"continuous" and "later" keep the time of the scene before', () => {
  assert.deepEqual(clockTimes(['dawn', 'CONTINUOUS', 'day', 'later', 'Moments Later', undefined, 'night']), ['dawn', 'dawn', 'day', 'day', 'day', 'day', 'night']);
  assert.deepEqual(clockTimes(['continuous']), ['day']);
});

test('a shot says how its people look, once', () => {
  const looks = { 'LUCÍA': '45, trenza larga y gris, delantal cubierto de harina.', NADIA: '30s, shaved head, patched denim jacket', POPPY: '' };
  const add = (shotDescription, names, looks, shotType = 'medium shot') => addLooks({ shotDescription, shotType }, names, looks);
  assert.equal(add('Lucía parte un pan.', ['Lucía'], looks), 'Lucía parte un pan. LUCÍA: 45, trenza larga y gris, delantal cubierto de harina.');
  const full = 'Nadia, 30s, shaved head, denim jacket covered in patches, drives.';
  assert.equal(add(full, ['Nadia', 'Poppy'], looks), full);
  assert.equal(add('An empty road.', [], looks), 'An empty road.');
  assert.equal(add('Las manos de Lucía parten un pan.', ['Lucía'], looks, 'insert shot'), 'Las manos de Lucía parten un pan.');
});

const vocabulary = readFileSync(new URL('../src/data/PoseVocabulary.ts', import.meta.url), 'utf8');
const { POSE_VOCABULARY } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(vocabulary))}`);

test('poses look like their names, not like someone standing', () => {
  const joints = (id) => POSE_VOCABULARY.find((p) => p.id === id).keyframe.joints;
  for (const { id, keyframe } of POSE_VOCABULARY) assert.equal(keyframe.joints.length, 17, id);
  // Someone who sits, crouches or kneels has at least one knee about as high as the hips.
  for (const id of ['sitting-upright', 'sitting-leaning-forward', 'sitting-casual', 'action-crouching', 'ground-kneeling']) {
    const [hip, , a, b] = joints(id).slice(11).map((p) => p.y);
    assert.ok(Math.min(a, b) - hip < 0.08, id);
  }
  // Someone who lies down is much wider than tall.
  for (const id of ['combat-sniper-prone', 'ground-fallen', 'ground-push-up']) {
    const [xs, ys] = ['x', 'y'].map((k) => joints(id).map((p) => p[k]));
    assert.ok(Math.max(...xs) - Math.min(...xs) > 2 * (Math.max(...ys) - Math.min(...ys)), id);
  }
  // Seen from behind there is no face, and the shoulders swap sides.
  const back = joints('standing-back-to-camera');
  assert.deepEqual(back.slice(0, 3), [null, null, null]);
  assert.ok(back[5].x > back[6].x);
});
