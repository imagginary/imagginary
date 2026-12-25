/** The sound of a Motion Comic: voice lines, the clips' own sound and a quiet background, on one timeline. */
import { spawn } from 'node:child_process';

export const XFADE_SECONDS = 0.167;

/**
 * panels: in film order, each { duration, voicePath, clipSound }, with null for what a panel does not have.
 * Returns ffmpeg inputs (the film itself is input 0), a filter that ends in [aout] and the length of the film,
 * or null for a silent film. The background never ends by itself, so the length has to be given to ffmpeg:
 * version 7 does not stop at the end of the film with -shortest.
 */
export function comicSound(panels, ambientPath) {
  const inputs = [], filters = [], labels = [];
  const add = (input, ...steps) => {
    const n = labels.length + 1;
    inputs.push(...input);
    // One format for all, or the first sound decides the quality of the whole film.
    filters.push(`[${n}:a]aformat=sample_rates=44100:channel_layouts=stereo,${steps.join(',')}[s${n}]`);
    labels.push(`[s${n}]`);
  };

  let start = 0;
  for (const { duration, voicePath, clipSound } of panels) {
    const ms = Math.round(start * 1000), delay = `adelay=${ms}|${ms}`;
    if (voicePath) add(['-i', voicePath], delay);
    if (clipSound) {
      add(['-i', clipSound],
        `atrim=end=${duration}`,
        `afade=t=in:d=${XFADE_SECONDS}`,
        `afade=t=out:st=${Math.max(0, duration - XFADE_SECONDS).toFixed(3)}:d=${XFADE_SECONDS}`,
        ...(voicePath ? ['volume=-12dB'] : []), // the line must stay easy to understand
        delay);
    }
    start += duration - XFADE_SECONDS; // each fade overlaps two panels
  }
  if (ambientPath) add(['-stream_loop', '-1', '-i', ambientPath], 'volume=-18dB');
  if (!labels.length) return null;

  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0[aout]`);
  return { inputs, filter: filters.join(';'), seconds: start + XFADE_SECONDS };
}

/** What ffmpeg says about a file. */
function describe(ffmpeg, file) {
  return new Promise((resolve) => {
    let said = '';
    const probe = spawn(ffmpeg, ['-hide_banner', '-i', file]);
    probe.stderr.on('data', (d) => { said += d; });
    probe.on('error', () => resolve(''));
    probe.on('close', () => resolve(said));
  });
}

/** Clips copied from a video have no sound at all, and ffmpeg stops when it is asked for sound that is not there. */
export const hasSound = async (ffmpeg, file) => /Stream #.*Audio:/.test(await describe(ffmpeg, file));

/** The length of a film or sound, or null when ffmpeg cannot tell. */
export async function secondsOf(ffmpeg, file) {
  const [, h, m, s] = (await describe(ffmpeg, file)).match(/Duration: (\d+):(\d+):([\d.]+)/) ?? [];
  return h === undefined ? null : Number(h) * 3600 + Number(m) * 60 + Number(s);
}
