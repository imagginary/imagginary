// The sound of an exported Motion Comic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { animaticTrack, filmFrames } from '../public/animatic.mjs';
import { comicSound, secondsOf, XFADE_SECONDS } from '../public/comicSound.mjs';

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

const ffmpeg = [new URL('../resources/bin/ffmpeg-mac', import.meta.url).pathname, 'ffmpeg'].find((f) => spawnSync(f, ['-version']).status === 0);

test('every panel of the animatic stands as long as it is set to, the last one too', { skip: !ffmpeg && 'needs ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "animatic it's "));
  try {
    const run = (...args) => { const r = spawnSync(ffmpeg, ['-hide_banner', '-y', ...args], { encoding: 'utf8' }); return r.stderr; };
    const panels = [[3, 'red', '64x36'], [3, 'green', '86x36'], [7, 'blue', '50x50']].map(([duration, color, size]) => {
      const imagePath = join(dir, `${color}.png`);
      run('-f', 'lavfi', '-i', `color=${color}:s=${size}`, '-frames:v', '1', imagePath);
      return { imagePath, duration };
    });
    for (const some of [panels, panels.slice(0, 1), [panels[2], panels[0]]]) {
      const { list, filter, seconds } = animaticTrack(await filmFrames(ffmpeg, some, dir));
      writeFileSync(join(dir, 'list.txt'), list);
      run('-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vf', filter, '-c:v', 'mpeg4', join(dir, 'film.mp4'));
      const [, minutes, rest, start] = run('-i', join(dir, 'film.mp4')).match(/Duration: 00:(\d+):([\d.]+), start: ([\d.]+)/);
      assert.ok(Math.abs(minutes * 60 + Number(rest) - seconds) < 0.05, `${rest} instead of ${seconds}`);
      assert.equal(Number(start), 0);
      let at = 0;
      for (const { duration, imagePath } of some) { // the middle of each panel shows its own picture
        const seen = spawnSync(ffmpeg, ['-v', 'error', '-ss', String(at + duration / 2), '-i', join(dir, 'film.mp4'), '-frames:v', '1', '-vf', 'crop=2:2,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
        const strongest = ['red', 'green', 'blue'][[...seen].indexOf(Math.max(...seen))];
        assert.ok(imagePath.endsWith(`${strongest}.png`), `${strongest} at ${at + duration / 2} s`);
        at += duration;
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the length of a voice line is known, so its picture does not stand longer', { skip: !ffmpeg && 'needs ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-'));
  const voice = join(dir, 'voice.wav');
  spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=440:duration=3.4', voice]);
  assert.equal(await secondsOf(ffmpeg, voice), 3.4);
  assert.equal(await secondsOf(ffmpeg, join(dir, 'none.wav')), null);
  rmSync(dir, { recursive: true });
});
