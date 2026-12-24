// The sound of an exported Motion Comic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comicSound, XFADE_SECONDS } from '../public/comicSound.mjs';

const still = { duration: 3, voicePath: null, clipSound: null };

test("a clip's own sound is in the film, at the moment its panel is shown", () => {
  const { inputs, filter, seconds } = comicSound([still, { ...still, duration: 5, clipSound: '/clip.mp4' }], '/quiet.mp3');
  assert.equal(seconds, 3 + 5 - XFADE_SECONDS);
  assert.deepEqual(inputs, ['-i', '/clip.mp4', '-stream_loop', '-1', '-i', '/quiet.mp3']);
  assert.match(filter, new RegExp(`^\\[1:a\\]aformat=[^,]*,atrim=end=5,.*adelay=${Math.round((3 - XFADE_SECONDS) * 1000)}\\|`));
  assert.match(filter, /\[2:a\]aformat=[^,]*,volume=-18dB\[s2\];\[s1\]\[s2\]amix=inputs=2/);
  assert.doesNotMatch(filter, /-12dB/);
});

test('a clip gets quieter under a voice line', () => {
  const { inputs, filter } = comicSound([{ duration: 4, voicePath: '/line.wav', clipSound: '/clip.mp4' }], null);
  assert.deepEqual(inputs, ['-i', '/line.wav', '-i', '/clip.mp4']);
  assert.match(filter, /\[1:a\]aformat=[^,]*,adelay=0\|0\[s1\];\[2:a\]aformat=[^,]*,atrim=end=4,.*volume=-12dB/);
});

test('a film without any sound is left as it is', () => {
  assert.equal(comicSound([still, still], null), null);
});
