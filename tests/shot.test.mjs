import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/services/shotText.ts', import.meta.url), 'utf8');
const { clockTimes, keptSettings, ownSettings, shotText, subjectOf } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`);

const reading = { subject: 'two people lighting a match', background: 'kitchen', mood: 'tense', lighting: 'candle', angle: 'overhead', shotType: 'close-up', timeOfDay: 'night' };
const panel = (more) => ({ shotType: 'close-up', angle: 'overhead', mood: 'tense', structuredPrompt: reading, ...more });

test('the reader cannot add people to a shot without any', () => {
  const cup = 'Close-up of a cup of coffee on a wooden table';
  assert.equal(subjectOf('man drinking coffee', cup), cup);
  assert.equal(subjectOf('cup of coffee with rising steam', cup), 'cup of coffee with rising steam');
  assert.equal(subjectOf('man running', 'A man runs across the street'), 'man running');
  assert.equal(subjectOf('man running', 'Un hombre corre por la calle'), 'man running'); // translated, not invented
  assert.equal(subjectOf('', 'Rain'), 'Rain');
});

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
const namesUrl = `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(names))}`;
const { addLooks, matchCharacters, namesIn, textByName } = await import(namesUrl);
const scenes = readFileSync(new URL('../src/services/sameScene.ts', import.meta.url), 'utf8').replace("'./scriptCharacters'", JSON.stringify(namesUrl));
const { earlierPanels } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(scenes))}`);

test('names in a script find the right characters', () => {
  const cast = ['Kane', 'Mara', 'Old Tom', 'Young Tom', 'Élise'].map((name) => ({ name }));
  const found = (...n) => matchCharacters(n, cast).map((c) => c.name);
  assert.deepEqual(found('DETECTIVE KANE', 'mara (V.O.)'), ['Kane', 'Mara']);
  assert.deepEqual(found('ÉLISE', "Kane's wife", ''), ['Élise']);
  assert.deepEqual(found('TOM'), []); // either Tom could be meant
  assert.deepEqual(found('YOUNG TOM'), ['Young Tom']);
});

test('"continuous" and "later" keep the time of the scene before', () => {
  assert.deepEqual(clockTimes(['DAWN', 'CONTINUOUS', 'day', 'later', 'Moments Later', undefined, 'night']), ['dawn', 'dawn', 'day', 'day', 'day', 'day', 'night']);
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

test('a shot says how its place looks, and an older self keeps her own look', () => {
  const looks = { Maya: 'about 30, grey T-shirt', 'Maya (older)': '70, white braid, wool coat' }, places = { KITCHEN: 'narrow, back door with a window to the garden.', HALL: 'dark' };
  const add = (names, place, shotType = 'medium shot') => addLooks({ shotDescription: 'She turns.', shotType, place }, names, looks, places);
  assert.equal(add(['MAYA (V.O.)'], 'Kitchen'), 'She turns. Maya: about 30, grey T-shirt. KITCHEN: narrow, back door with a window to the garden.');
  assert.equal(add(['maya (older)'], undefined), 'She turns. Maya (older): 70, white braid, wool coat.');
  assert.equal(add(['Maya'], 'Kitchen', 'extreme close-up'), 'She turns.');
  assert.deepEqual(textByName({ Maya: ' tall ', Tom: '', Bo: 3, Al: null }), { Maya: 'tall' });
  assert.deepEqual(namesIn("Maya's hand on the back door of the old kitchen", ['MAYA', 'Tom', 'OLD KITCHEN', 'Back']), ['MAYA', 'OLD KITCHEN', 'Back']);
  for (const odd of [null, 'x', ['a'], 5]) assert.deepEqual(textByName(odd), {});
});

test('a panel from a script follows the finished panels of its scene', () => {
  const panel = (id, place, people, more = {}) => ({ id, scene: { script: 's', place, people }, generatedImageData: id, styleProfileId: 'ink', shotType: 'medium shot', ...more });
  const film = [
    panel('hands', 'kitchen', ['Maya'], { shotType: 'insert shot' }), panel('street', 'street', ['TOM', 'Maya']), panel('fridge', 'kitchen', ['Maya']),
    panel('door', 'Kitchen', []), panel('next', 'kitchen', ['maya', 'Tom'], { generatedImageData: null }), panel('later', 'kitchen', ['Tom']),
  ];
  const seen = (id, panels = film, style = 'ink') => earlierPanels(panels.find((p) => p.id === id), panels, style).map((e) => e.image + (e.samePlace ? '' : ' (elsewhere)'));
  assert.deepEqual(seen('next'), ['hands', 'fridge', 'door']); // the place, Maya in it, and the latest state of the place
  assert.deepEqual(seen('street'), ['fridge (elsewhere)', 'later (elsewhere)']); // drawn again: later panels help too
  assert.deepEqual(seen('hands', film.slice(0, 1)), []);
  assert.deepEqual(seen('next', film, 'other style'), []);
  assert.deepEqual(seen('next', film.map((p) => (p.id === 'next' ? p : { ...p, scene: { ...p.scene, script: 'another' } }))), []);
  assert.deepEqual(earlierPanels({ id: 'x' }, film, 'ink'), []);
});

const vocabulary = readFileSync(new URL('../src/data/PoseVocabulary.ts', import.meta.url), 'utf8');
const { POSE_VOCABULARY, poseFigures, describePose, hasRoles } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(vocabulary))}`);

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

test('poses with two people: both are complete, touch where they should, and can swap roles', () => {
  const pairs = POSE_VOCABULARY.filter((p) => p.category === 'duo');
  assert.equal(pairs.length, 12);
  assert.deepEqual(POSE_VOCABULARY.filter((p) => p.partner), pairs);
  for (const p of pairs) {
    const [left, right] = poseFigures(p);
    for (const { joints } of [left, right]) {
      assert.equal(joints.length, 17, p.id);
      for (const q of joints) assert.ok(!q || (q.x > 0.02 && q.x < 0.98 && q.y > 0.02 && q.y < 0.98), p.id);
    }
    assert.ok(left.joints[0].x < right.joints[0].x, `${p.id}: the left person comes first`);
    // Swapped twice, the pose is the same again, and the left person still comes first.
    const swapped = poseFigures(p, true);
    assert.ok(swapped[0].joints[0].x < swapped[1].joints[0].x, p.id);
    const again = poseFigures({ ...p, keyframe: swapped[0], partner: swapped[1] }, true);
    [left, right].forEach((figure, n) => figure.joints.forEach((q, i) => assert.ok(!q || Math.hypot(q.x - again[n].joints[i].x, q.y - again[n].joints[i].y) < 1e-9, p.id)));
    assert.doesNotMatch(describePose(p) + describePose(p, true), /[{}]/);
    assert.equal(hasRoles(p), describePose(p) !== describePose(p, true), p.id);
  }
  // The hands meet. x is stretched by the 4:3 box.
  const [a, b] = poseFigures(pairs.find((p) => p.id === 'duo-handshake')).map((f) => f.joints[9]);
  assert.ok(Math.hypot((a.x - b.x) * 4 / 3, a.y - b.y) < 0.06);
  const punch = pairs.find((p) => p.id === 'duo-punch');
  assert.equal(describePose(punch), 'The person on the left punches the person on the right in the face. The person on the right staggers back.');
  assert.equal(describePose(punch, true), 'The person on the right punches the person on the left in the face. The person on the left staggers back.');
  // One person stays as before.
  assert.equal(poseFigures(POSE_VOCABULARY[0], true).length, 1);
});

const beatsSource = readFileSync(new URL('../src/services/scriptBeats.ts', import.meta.url), 'utf8').replace("'./scriptCharacters'", JSON.stringify(namesUrl));
const { peopleIn, scriptBeats, shotTypeFor, subjectFor } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(beatsSource))}`);

test('the free script reader keeps everything that can be seen, and nothing that is spoken', () => {
  const beats = scriptBeats(`EXT. FISHING VILLAGE - DAWN

Fog over the harbour. OLD PEDRO, 70s, mends a net
on the pier.

A small boat drifts in with nobody on board.

PEDRO
(quietly)
Elena?

He drops the net. Silence.

CUT TO:

INT. BOAT CABIN - CONTINUOUS
A lantern still burns.
PEDRO (O.S.)
Hello?`);
  assert.deepEqual(beats.map((b) => b.text), [
    'Fog over the harbour. OLD PEDRO, 70s, mends a net on the pier.', 'A small boat drifts in with nobody on board.', 'He drops the net. Silence.', 'A lantern still burns.',
  ]);
  assert.deepEqual(beats.map((b) => `${b.place}/${b.time}`), ['fishing village/DAWN', 'fishing village/DAWN', 'fishing village/DAWN', 'boat cabin/CONTINUOUS']);
  const people = peopleIn(beats, ['OLD PEDRO']);
  assert.deepEqual(people, [['OLD PEDRO'], [], ['OLD PEDRO'], []]); // "He" is whoever was seen last
  assert.deepEqual(beats.map((_, i) => shotTypeFor(beats, i, people[i])), ['wide shot', 'insert shot', 'close-up', 'wide shot']);
});

test('a reader that forgets the people of a shot is corrected', () => {
  const beat = { text: 'Fog over the harbour. OLD PEDRO mends a net.', place: 'village' };
  assert.equal(subjectFor('fog over a harbour', beat, ['OLD PEDRO']), beat.text);
  assert.equal(subjectFor('Pedro mending a net', beat, ['OLD PEDRO']), 'Pedro mending a net');
});

test('names on their own line and stories without scene headings are read too', () => {
  assert.deepEqual(scriptBeats('INT. BAR - NIGHT\n\nKANE\n\n(quietly)\n\nWe found it.\n\nHe drinks.').map((b) => b.text), ['He drinks.']);
  assert.deepEqual(scriptBeats('A girl finds a strange door in the forest. She opens it slowly. Nothing.\n\nA ship burns on the horizon.').map((b) => b.text),
    ['A girl finds a strange door in the forest.', 'She opens it slowly. Nothing.', 'A ship burns on the horizon.']);
  assert.deepEqual(scriptBeats('  \n '), []);
});
