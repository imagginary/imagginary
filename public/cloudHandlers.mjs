/**
 * IPC handlers for everything that runs in the cloud, plus licence and credits.
 * Each returns { success, ... } or { success: false, error, code } with an error
 * text that can be shown to the user.
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { zipSync } from 'fflate';
import { CloudError, dataUrlToBuffer, imageType } from './cloudClient.mjs';

const MOTION_PROMPT = 'cinematic motion, smooth natural animation';

const DESCRIBE_PROMPT = `These images are evenly spaced frames from one short video clip, in order. A person is moving in it.

Write one video generation prompt that makes an AI model repeat this motion with a different character. Cover: how the head, torso, arms, hands and legs move from start to end; the speed, weight and pauses; any turn or change of direction; and what the camera does and how the shot is framed.

Be specific ("right arm rises from the hip to shoulder height, elbow first", not "arm moves up"). Do not describe the person's looks, clothes or the place. Write only the prompt, as plain sentences.`;

export function registerCloudHandlers({
  ipcMain, shell, store, cloud, fetchFn, config, userDataDir, assertSafePath, resolveFfmpegBin, resolveFfprobePath, license, tempDir,
}) {
  const running = new Set();

  /** Runs `fn` and turns every failure into { success: false, error, code }. */
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, params) => {
    const controller = new AbortController();
    running.add(controller);
    const progress = (pct, msg) => { try { event.sender.send('cloud-progress', { handler: channel, pct, msg }); } catch { /* window closed */ } };
    try {
      return { success: true, ...(await fn(params ?? {}, { progress, signal: controller.signal, event })) };
    } catch (err) {
      if (controller.signal.aborted) return { success: false, error: 'Canceled', code: 'canceled' };
      if (!(err instanceof CloudError)) console.error(`[${channel}]`, err);
      return { success: false, error: err.message, code: err.code ?? 'internal' };
    } finally {
      running.delete(controller);
    }
  });

  ipcMain.on('cancel-cloud', () => { for (const c of running) c.abort(); });

  /** Characters and finished panels are shown again with every later panel. An upload stays for a day, so once is enough. */
  const uploaded = new Map(); // picture → { url, at }
  const uploadImage = async (data, name) => {
    const bytes = dataUrlToBuffer(data);
    const key = createHash('sha256').update(bytes).digest('hex');
    const known = uploaded.get(key);
    if (known && Date.now() - known.at < 12 * 3600_000) return known.url;
    const url = await cloud.upload(bytes, imageType(bytes), name);
    uploaded.set(key, { url, at: Date.now() });
    return url;
  };
  const asPng = (bytes) => `data:${imageType(bytes)};base64,${bytes.toString('base64')}`;
  const asMp4 = (bytes) => `data:video/mp4;base64,${bytes.toString('base64')}`;
  const image = { expectedMs: 12_000, intervalMs: 1000, timeoutMs: 3 * 60_000 };

  const run = (bin, args) => new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `${path.basename(bin)} failed`))));
  });

  /** Runs `fn` with a private temporary folder that is always removed. */
  const withTemp = async (fn) => {
    const dir = fs.mkdtempSync(path.join(tempDir(), 'imagginary-'));
    try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };

  // ── Images ────────────────────────────────────────────────────────────────

  handle('cloud-panel', async ({ prompt, width, height, loraUrl, loraScale }, { progress, signal }) => ({
    base64: asPng(await cloud.run('panel', { prompt, width, height, lora_url: loraUrl, lora_scale: loraScale }, { ...image, signal, onProgress: progress })),
  }));

  const uploadReferences = (references) => Promise.all((references ?? []).map((r, i) => uploadImage(r, `character-${i + 1}.png`)));
  const uploadEarlier = (earlier) => Promise.all((earlier ?? []).map(async ({ image: picture, samePlace }) => ({ url: await uploadImage(picture, 'earlier-panel.png'), same_place: samePlace })));

  handle('cloud-character-panel', async ({ prompt, width, height, references, scene, earlier }, { progress, signal }) => {
    const [scene_url, reference_urls, earlier_panels] = await Promise.all([
      scene ? uploadImage(scene, 'scene.png') : undefined, uploadReferences(references), uploadEarlier(earlier),
    ]);
    return { base64: asPng(await cloud.run('character_panel', { prompt, width, height, reference_urls, scene_url, earlier_panels }, { ...image, signal, onProgress: progress })) };
  });

  handle('cloud-best-panel', async ({ prompt, width, height, references, earlier }, { progress, signal }) => {
    const [reference_urls, earlier_panels] = await Promise.all([uploadReferences(references), uploadEarlier(earlier)]);
    return { base64: asPng(await cloud.run('best_panel', { prompt, width, height, reference_urls, earlier_panels }, { ...image, expectedMs: 30_000, signal, onProgress: progress })) };
  });

  handle('cloud-inpaint', async ({ imageData, markedData, prompt }, { progress, signal }) => {
    const [image_url, marked_url] = await Promise.all([uploadImage(imageData, 'panel.png'), uploadImage(markedData, 'marked.png')]);
    return { base64: asPng(await cloud.run('inpaint', { prompt, image_url, marked_url }, { ...image, signal, onProgress: progress })) };
  });

  handle('cloud-pose', async ({ imageData, poseImageData, prompt, people }, { progress, signal }) => {
    const [image_url, pose_url] = await Promise.all([uploadImage(imageData, 'panel.png'), uploadImage(poseImageData, 'pose.png')]);
    return { base64: asPng(await cloud.run('pose', { prompt, image_url, pose_url, people }, { ...image, signal, onProgress: progress })) };
  });

  // ── Video ─────────────────────────────────────────────────────────────────

  handle('cloud-motion', async ({ imageData, prompt, premium }, { progress, signal }) => {
    progress(3, 'Uploading your panel…');
    const image_url = await uploadImage(imageData, 'panel.png');
    const bytes = await cloud.run(premium ? 'motion_premium' : 'motion', { image_url, prompt: prompt || MOTION_PROMPT },
      { signal, onProgress: progress, expectedMs: premium ? 150_000 : 30_000 });
    return { base64: asMp4(bytes) };
  });

  handle('cloud-motion-transfer', async ({ imageData, videoPath, prompt }, { progress, signal }) => {
    const source = assertSafePath(videoPath);
    progress(2, 'Preparing your video…');
    return withTemp(async (dir) => {
      // One format and size for every input: 3 to 10 seconds (a shorter one holds its last frame) and at
      // least 360 pixels on each side. The length is checked again on the server.
      const clip = path.join(dir, 'motion.mp4');
      const seconds = Number(await run(resolveFfprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', source])) || 10;
      const frame = "scale='min(1280,iw)':-2,scale='if(lt(min(iw,ih),360),360*iw/min(iw,ih),iw)':-2,fps=24,tpad=stop_mode=clone:stop_duration=3";
      await run(resolveFfmpegBin(), ['-y', '-i', source, '-t', String(Math.min(10, Math.max(3, seconds))), '-an', '-vf', frame, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip]);
      progress(5, 'Uploading…');
      const [image_url, video_url] = await Promise.all([uploadImage(imageData, 'panel.png'), cloud.upload(fs.readFileSync(clip), 'video/mp4', 'motion.mp4')]);
      return { base64: asMp4(await cloud.run('motion_transfer', { image_url, video_url, prompt }, { signal, onProgress: progress, expectedMs: 200_000 })) };
    });
  });

  handle('cloud-lipsync', async ({ imageData, audioPath, prompt }, { progress, signal }) => {
    const source = assertSafePath(audioPath);
    progress(2, 'Preparing the voice line…');
    return withTemp(async (dir) => {
      const wav = path.join(dir, 'line.wav');
      await run(resolveFfmpegBin(), ['-y', '-i', source, '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', wav]);
      progress(5, 'Uploading…');
      const [image_url, audio_url] = await Promise.all([uploadImage(imageData, 'panel.png'), cloud.upload(fs.readFileSync(wav), 'audio/wav', 'line.wav')]);
      return { base64: asMp4(await cloud.run('lipsync', { image_url, audio_url, prompt }, { signal, onProgress: progress, expectedMs: 180_000 })) };
    });
  });

  handle('analyze-video-motion', async ({ videoPath }) => {
    const source = assertSafePath(videoPath);
    return withTemp(async (dir) => {
      const seconds = Number(await run(resolveFfprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', source])) || 5;
      await run(resolveFfmpegBin(), ['-y', '-i', source, '-vf', `fps=${(6 / seconds).toFixed(4)},scale=512:-2`, '-frames:v', '6', '-q:v', '3', path.join(dir, 'frame%02d.jpg')]);
      const frames = fs.readdirSync(dir).sort().map((f) => fs.readFileSync(path.join(dir, f)).toString('base64'));
      if (!frames.length) throw new Error('No frames could be read from this video');
      const { description } = await cloud.call('describe_motion', { frames, prompt: DESCRIBE_PROMPT });
      return { motionDescription: description };
    });
  });

  // Veo runs on the user's own Fal account, so it talks to Fal directly with their key.
  handle('fal-veo', async ({ imageData, prompt }, { progress, signal }) => {
    const key = store.get('veoApiKey', '');
    if (!key) throw new CloudError('veo_key', 'Add your own Fal.ai key in Settings to use Veo');
    const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };
    const request = async (url, init = {}) => {
      const r = await fetchFn(url, { ...init, headers });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401 || r.status === 403) throw new CloudError('veo_key', 'Fal.ai did not accept your key, or your Fal.ai balance is empty. Check it in Settings.');
      if (!r.ok) throw new CloudError('provider', `Veo refused the request (${r.status}): ${JSON.stringify(body.detail ?? body).slice(0, 200)}`);
      return body;
    };
    progress(3, 'Uploading your panel…');
    const bytes = dataUrlToBuffer(imageData);
    const { upload_url, file_url } = await request('https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
      method: 'POST', body: JSON.stringify({ content_type: imageType(bytes), file_name: 'panel.png' }),
    });
    const put = await fetchFn(upload_url, { method: 'PUT', headers: { 'Content-Type': imageType(bytes) }, body: bytes });
    if (!put.ok) throw new CloudError('upload', `The panel could not be uploaded (${put.status})`);
    const job = await request('https://queue.fal.run/fal-ai/veo3.1/fast/image-to-video', {
      method: 'POST', body: JSON.stringify({ image_url: file_url, prompt: prompt || MOTION_PROMPT, duration: '6s', generate_audio: false }),
    });
    for (let i = 0; i < 240; i++) {
      if (signal.aborted) {
        await fetchFn(job.cancel_url, { method: 'PUT', headers }).catch(() => {});
        throw new CloudError('canceled', 'Canceled');
      }
      const s = await request(job.status_url).catch((e) => { if (e.code === 'veo_key') throw e; return {}; });
      if (s.status === 'COMPLETED') {
        if (s.error) throw new CloudError('failed', `Veo failed: ${s.error}`);
        const result = await request(job.response_url);
        if (!result.video?.url) throw new CloudError('failed', 'Veo finished without a video');
        progress(93, 'Downloading…');
        return { base64: asMp4(await cloud.download(result.video.url)) };
      }
      progress(Math.min(90, 10 + i * 3), s.status === 'IN_QUEUE' ? 'Waiting in line at Veo…' : 'Veo is generating your clip…');
      await new Promise((r) => setTimeout(r, 4000));
    }
    throw new CloudError('timeout', 'Veo took too long. Check your Fal.ai dashboard before you try again.');
  });

  handle('save-veo-key', async ({ key }) => { store.set('veoApiKey', String(key ?? '').trim()); return {}; });
  handle('check-veo-key', async () => ({ configured: !!store.get('veoApiKey', '') }));

  // ── Script reading ────────────────────────────────────────────────────────

  handle('cloud-parse', async ({ kind, systemPrompt, text }) => ({
    content: (await cloud.call('parse', { kind, system_prompt: systemPrompt, text }, { timeoutMs: 120_000 })).content,
  }));

  // ── Voices ────────────────────────────────────────────────────────────────

  const elevenKey = () => store.get('elevenLabsApiKey', '');

  handle('clone-voice', async ({ audioSamplePath, name, language }) => {
    if (!name?.trim()) throw new CloudError('bad_request', 'Give the voice a name');
    const source = assertSafePath(audioSamplePath);
    if (elevenKey()) {
      const form = new FormData();
      form.append('name', name);
      form.append('files', new Blob([fs.readFileSync(source)]), path.basename(source));
      const r = await fetchFn('https://api.elevenlabs.io/v1/voices/add', { method: 'POST', headers: { 'xi-api-key': elevenKey() }, body: form });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.voice_id) throw new CloudError('provider', j.detail?.message ?? `ElevenLabs refused the request (${r.status})`);
      return { voiceId: j.voice_id, name, provider: 'elevenlabs' };
    }
    return withTemp(async (dir) => {
      const wav = path.join(dir, 'sample.wav');
      await run(resolveFfmpegBin(), ['-y', '-i', source, '-t', '30', '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', wav]);
      const audio_url = await cloud.upload(fs.readFileSync(wav), 'audio/wav', 'sample.wav');
      const { voice_id } = await cloud.call('clone_voice', { audio_url, name, language });
      return { voiceId: voice_id, name, provider: 'cartesia' };
    });
  });

  handle('generate-cloned-voice', async ({ text, voiceId, provider, language }) => {
    if (!text?.trim() || !voiceId) throw new CloudError('bad_request', 'A line and a voice are required');
    const dir = path.join(userDataDir(), 'voices');
    fs.mkdirSync(dir, { recursive: true });
    if (provider === 'elevenlabs') {
      if (!elevenKey()) throw new CloudError('no_key', 'Add your ElevenLabs key in Settings to use this voice');
      const r = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: 'POST', headers: { 'xi-api-key': elevenKey(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
      });
      if (!r.ok) throw new CloudError('provider', `ElevenLabs refused the request (${r.status})`);
      const file = path.join(dir, `voice_${Date.now()}.mp3`);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return { audioPath: file };
    }
    const { audio_base64 } = await cloud.call('speak', { voice_id: voiceId, text, language });
    const file = path.join(dir, `voice_${Date.now()}.wav`);
    fs.writeFileSync(file, Buffer.from(audio_base64, 'base64'));
    return { audioPath: file };
  });

  handle('check-voice-clone-providers', async () => {
    const elevenlabs = !!elevenKey();
    const cartesia = !!config('SUPABASE_URL');
    return { cartesia, elevenlabs, preferred: elevenlabs ? 'elevenlabs' : cartesia ? 'cartesia' : null };
  });
  handle('save-elevenlabs-key', async ({ key }) => { store.set('elevenLabsApiKey', String(key ?? '').trim()); return {}; });

  // ── Style training (Studio) ───────────────────────────────────────────────

  handle('start-style-training', async ({ imagePaths, triggerWord }, { progress }) => {
    if (!Array.isArray(imagePaths) || imagePaths.length < 4) throw new CloudError('bad_request', 'Add at least 4 images');
    const files = {};
    imagePaths.slice(0, 20).forEach((p, i) => {
      const source = assertSafePath(p);
      files[`image_${String(i + 1).padStart(2, '0')}${path.extname(source).toLowerCase() || '.png'}`] = new Uint8Array(fs.readFileSync(source));
    });
    progress(5, 'Uploading your images…');
    // Images are already compressed, so the zip is only a container.
    const data_url = await cloud.upload(Buffer.from(zipSync(files, { level: 0 })), 'application/zip', 'training.zip');
    progress(10, 'Starting the training…');
    const { generation_id } = await cloud.call('submit', { feature: 'lora', params: { data_url, trigger_word: triggerWord } }, { timeoutMs: 120_000 });
    return { generationId: generation_id };
  });

  handle('poll-style-training', async ({ generationId }) => {
    try {
      const s = await cloud.call('status', { generation_id: generationId });
      return { status: s.status, loraUrl: s.result?.url ?? null, trainingError: s.error ?? null };
    } catch (e) {
      // A dropped connection must not end a training that is still running.
      if (['network', 'provider_busy', 'internal', 'license_check'].includes(e.code)) return { status: 'running', loraUrl: null, trainingError: null };
      throw e;
    }
  });

  /** Keeps a copy of the trained style on this computer. */
  handle('save-style-file', async ({ loraUrl, name }) => {
    const dir = path.join(userDataDir(), 'loras');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${String(name).replace(/[^\w-]/g, '_')}.safetensors`);
    fs.writeFileSync(file, await cloud.download(loraUrl));
    return { loraPath: file };
  });

  // ── Licence, credits, checkout ────────────────────────────────────────────

  ipcMain.handle('validate-license', async (_event, key) => {
    const licenseKey = String(key ?? '').trim();
    if (!licenseKey) return { valid: false, error: 'Please enter a license key.' };
    try {
      const { balance } = await cloud.call('activate', {}, { licenseKey });
      const old = license.read();
      const same = old?.key === licenseKey ? old : null;
      const saved = {
        key: licenseKey, tier: balance.tier, email: balance.email ?? same?.email ?? '',
        activatedAt: same?.activatedAt ?? Date.now(), expiresAt: null, lastValidatedAt: Date.now(), lastCreditedAt: same?.lastCreditedAt ?? Date.now(),
      };
      license.write(saved);
      return { valid: true, tier: saved.tier, email: saved.email, expiresAt: null };
    } catch (err) {
      // Only a clear "no" from the server may end a licence; an outage may not.
      const rejected = ['license_inactive', 'license_unknown', 'no_license'].includes(err.code);
      return { valid: false, rejected, error: err.message };
    }
  });

  const cachedBalance = () => store.get('credits', { subscriptionCredits: 0, topUpCredits: 0 });
  ipcMain.handle('get-credits', async () => {
    if (!license.read()) return { subscriptionCredits: 0, topUpCredits: 0 };
    try { await cloud.call('balance'); } catch (err) { console.warn('[credits] using the last known balance:', err.message); }
    return cachedBalance();
  });

  handle('redeem-topup', async ({ code }) => ({ credits: (await cloud.call('redeem_topup', { code: String(code ?? '').trim() })).credits }));

  const checkout = {
    pro: config('DODO_PRO_CHECKOUT_URL') || 'https://checkout.dodopayments.com/buy/pdt_0NfSlPakjsXHejKSZgxND',
    studio: config('DODO_STUDIO_CHECKOUT_URL') || 'https://checkout.dodopayments.com/buy/pdt_0NfSlpx2ktThlKQivLq6X',
    pro_annual: config('DODO_PRO_ANNUAL_CHECKOUT_URL'),
    studio_annual: config('DODO_STUDIO_ANNUAL_CHECKOUT_URL'),
    starter: config('DODO_STARTER_CREDITS_URL'),
    standard: config('DODO_STANDARD_CREDITS_URL'),
    power: config('DODO_POWER_CREDITS_URL'),
  };

  // The server decides what was bought from the product itself; the key only says who for.
  handle('open-checkout', async ({ item }) => {
    if (!checkout[item]) throw new CloudError('not_configured', 'This purchase option is not available yet');
    const url = new URL(checkout[item]);
    const key = license.read()?.key;
    if (key) url.searchParams.set('metadata_license_key', key);
    await shell.openExternal(url.toString());
    return {};
  });
  handle('open-customer-portal', async () => { await shell.openExternal(config('DODO_CUSTOMER_PORTAL_URL') || 'https://customer.dodopayments.com'); return {}; });
}
