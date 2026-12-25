/** The picture track of the animatic: every panel stands as long as it is set to. */
import { spawn } from 'node:child_process';
import path from 'node:path';

const FILM_SIZE = 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2';

function run(ffmpeg, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', (data) => { said = (said + data).slice(-600); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`A picture could not be read: ${said.trim()}`))));
  });
}

/**
 * Brings every picture to the size of the film, in `dir`. ffmpeg starts its filters again whenever the
 * size changes from one picture to the next, and then loses track of the time.
 */
export async function filmFrames(ffmpeg, panels, dir, name = `imagginary-frame-${Date.now()}`) {
  const frames = panels.map((p, i) => ({ duration: p.duration, imagePath: path.join(dir, `${name}-${i}.png`) }));
  const todo = panels.map((p, i) => ['-v', 'error', '-y', '-i', p.imagePath, '-vf', FILM_SIZE, '-frames:v', '1', '-pix_fmt', 'rgb24', frames[i].imagePath]);
  await Promise.all([1, 2, 3, 4].map(async () => { for (let args; (args = todo.shift());) await run(ffmpeg, args); }));
  return frames;
}

/**
 * `list` is what ffmpeg's concat reader wants. It leaves out how long the last picture stands, so that one
 * is listed twice, and the filter then ends the film at the right moment.
 */
export function animaticTrack(frames) {
  const line = ({ imagePath }) => `file '${imagePath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  const seconds = frames.reduce((sum, f) => sum + f.duration, 0);
  return {
    seconds,
    list: [...frames.flatMap((f) => [line(f), `duration ${f.duration}`]), line(frames[frames.length - 1])].join('\n'),
    filter: `fps=25,trim=duration=${seconds}`,
  };
}
