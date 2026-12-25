/**
 * Installs the free drawing engine for real, in an empty folder, as on a new customer's computer, and draws a picture.
 * The tests use stand-ins and cannot notice when one of its packages changes. Takes some minutes and about 4 GB.
 *
 *   npm run check-engine            in a temporary folder, which is removed afterwards
 *   npm run check-engine -- folder  in this folder, which stays
 *   PYTHON=/usr/bin/python3 …       with this Python instead of the one the app finds
 *   CARD=cu128 …                    with the parts for an NVIDIA card (cu126: older cards), also without one
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSetup } from '../public/localSetup.mjs';
import { speakWithSystem } from '../public/voice.mjs';

/** The parts of the engine that src/services/ComfyUIService.ts draws with. */
const NODES = [
  'CheckpointLoaderSimple', 'LoraLoader', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'VAEEncode',
  'SaveImage', 'LoadImage', 'ImageToMask', 'MaskToImage', 'GrowMask', 'SetLatentNoiseMask', 'ImageBlur', 'ImageCompositeMasked',
];

const keep = process.argv[2];
const home = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'imagginary-engine-'));
fs.mkdirSync(home, { recursive: true });
const port = Number(process.env.PORT ?? 8198);
const started = Date.now();
let said = '';
const lines = []; // the last ones are shown if it fails

const setup = createLocalSetup({
  home, resourcesPath: home, ollama: path.join(home, 'none'), // only the engine is checked here
  ports: { reader: 1, engine: port },
  // Windows customers have no Python: the app has to bring its own.
  ...(process.platform === 'win32' ? { pythons: [] } : process.env.PYTHON ? { pythons: [process.env.PYTHON] } : {}),
  ...(process.env.CARD ? { graphicsCard: async () => process.env.CARD } : {}),
  times: { retry: 1000 },
  onChange: ({ step, message }) => { const s = `${step} ${message.replace(/: [\d,]+ .*MB/, '')}`; if (step > 1 && s !== said) console.log(`${Math.round((Date.now() - started) / 1000)} s  ${message}`); said = s; },
  log: (line) => { lines.push(line); if (/rror|failed|did not|Successfully|draws on|Device:|pytorch version/.test(line)) console.log(`    ${line.slice(0, 1500)}`); },
});

/** Draws one panel like the app. An engine can start, report success and still make only black pictures. */
async function draw() {
  const url = `http://127.0.0.1:${port}`;
  // Full size and all steps where it is quick: black pictures on a Mac only came with these.
  const [width, height, steps] = process.platform === 'darwin' ? [768, 432, 20] : [512, 288, 4];
  const text = (t) => ({ class_type: 'CLIPTextEncode', inputs: { text: t, clip: ['1', 1] } });
  const prompt = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'dreamshaper_8.safetensors' } },
    2: text('wide shot, a yellow truck on a desert road at noon, cinematic film still'),
    3: text('blurry, text, watermark'),
    4: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed: 7, steps, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } },
    6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    7: { class_type: 'SaveImage', inputs: { filename_prefix: 'check', images: ['6', 0] } },
  };
  const began = Date.now();
  const { prompt_id: id, error } = await (await fetch(`${url}/prompt`, { method: 'POST', body: JSON.stringify({ prompt }) })).json();
  if (!id) return `the engine refuses the picture: ${error?.message}`;
  while (Date.now() - began < 15 * 60_000) {
    await new Promise((r) => setTimeout(r, 1000));
    const job = (await (await fetch(`${url}/history/${id}`)).json())[id];
    if (!job) continue;
    const image = Object.values(job.outputs).flatMap((o) => o.images ?? [])[0];
    if (!image) return `no picture: ${JSON.stringify(job.status.messages.find(([m]) => m === 'execution_error')?.[1]?.exception_message)}`;
    const bytes = (await (await fetch(`${url}/view?${new URLSearchParams(image)}`)).arrayBuffer()).byteLength;
    console.log(`A picture of ${width}×${height} in ${steps} steps took ${Math.round((Date.now() - began) / 1000)} s and has ${Math.round(bytes / 1024)} KB`);
    return bytes < 50_000 ? 'the picture is empty' : null; // a black one has about 3 KB
  }
  return 'the picture was not ready after 15 minutes';
}

let problem = null;
try {
  await setup.start({ download: true }); // the reader fails on purpose, so the engine itself is asked
  const nodes = await fetch(`http://127.0.0.1:${port}/object_info`).then((r) => r.json()).catch(() => null);
  const missing = nodes && NODES.filter((n) => !nodes[n]);
  if (!nodes) problem = 'the engine does not run';
  else if (missing.length) problem = `the engine lacks ${missing.join(', ')}`;
  else problem = await draw();
  if (!problem && process.platform === 'win32') { // its built-in voice also depends on parts of the system
    const outWav = path.join(home, 'voice.wav');
    const failed = await speakWithSystem({ text: 'Hello, this is a test.', edgeVoice: 'en-US-GuyNeural', gender: 'male', outWav });
    problem = failed && `the built-in voice failed: ${failed}`;
    if (!failed) console.log(`The built-in voice made ${Math.round(fs.statSync(outWav).size / 1024)} KB`);
  }
} finally {
  if (!process.env.STAY) setup.quit();
}

if (problem) console.log(lines.slice(-40).join('\n'));
console.log(problem ? `FAILED: ${problem}` : `OK: a new customer can draw, after ${Math.round((Date.now() - started) / 1000)} s`);
if (process.env.STAY && !problem) { console.log(`The engine keeps running on port ${port}. Stop it with Ctrl-C.`); await new Promise(() => {}); }
if (!keep) { await new Promise((r) => setTimeout(r, 2000)); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); }
process.exit(problem ? 1 : 0);
