/**
 * Free voices.
 *
 * Two engines: Microsoft's online voices through the edge-tts Python tool, and the
 * voices built into the operating system. The online service has changed its access
 * check before and stopped older edge-tts versions from working, so the built-in
 * voices take over whenever it fails.
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

/** Older versions are refused by the service (HTTP 403). */
export const MIN_EDGE_TTS = '7.4.2';

export function versionAtLeast(version, minimum) {
  const a = (version.match(/\d+/g) ?? []).map(Number);
  const b = minimum.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  return true;
}

export function runTool(bin, args, { input, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let proc;
    try { proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs }); } catch (e) { resolve({ ok: false, out, err: e.message }); return; }
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => resolve({ ok: false, out, err: e.message }));
    proc.on('close', (code) => resolve({ ok: code === 0, out, err: err.trim().split('\n').pop() ?? '' }));
    proc.stdin.on('error', () => { /* the tool exited early */ });
    proc.stdin.end(input ?? '');
  });
}

/** Parses `say -v ?` into { name, locale }. */
export function parseSayVoices(text) {
  return text.split('\n').map((l) => l.match(/^(.+?)\s{2,}([a-z]{2,3})[_-]([A-Z0-9]{2,3})\b/)).filter(Boolean)
    .map((m) => ({ name: m[1].trim(), locale: `${m[2]}-${m[3]}` }));
}

// `say` does not report gender, so the common voices are listed here.
const MAC_FEMALE = ['Samantha', 'Ava', 'Allison', 'Zoe', 'Susan', 'Karen', 'Moira', 'Tessa', 'Serena', 'Kate', 'Veena', 'Isha', 'Amélie', 'Audrey', 'Anna', 'Petra', 'Alice', 'Mónica', 'Paulina', 'Luciana', 'Joana', 'Kyoko', 'Yuna', 'Tingting', 'Meijia', 'Lekha', 'Milena', 'Kathy'];
const MAC_MALE = ['Alex', 'Tom', 'Evan', 'Nathan', 'Daniel', 'Oliver', 'Arthur', 'Rishi', 'Lee', 'Fred', 'Aaron', 'Ralph', 'Thomas', 'Nicolas', 'Markus', 'Yannick', 'Luca', 'Jorge', 'Juan', 'Diego', 'Felipe', 'Otoya', 'Hattori', 'Reed', 'Rocko', 'Eddy'];

/** Best built-in Mac voice for a locale and gender. */
export function pickSayVoice(voices, locale, gender) {
  const base = (v) => v.name.replace(/\s*\(.*$/, '');
  const list = gender === 'male' ? MAC_MALE : MAC_FEMALE;
  const other = gender === 'male' ? MAC_FEMALE : MAC_MALE;
  const lang = locale.split('-')[0];
  const score = (v) => {
    if (v.locale.split('-')[0] !== lang) return -1;
    const rank = list.indexOf(base(v));
    return (rank >= 0 ? 100 - rank : other.includes(base(v)) ? 0 : 10)
      + (v.locale === locale ? 40 : 0)
      + (/\((premium|enhanced)\)/i.test(v.name) ? 20 : 0);
  };
  return voices.map((v) => [score(v), v]).filter(([s]) => s >= 0).sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
}

const localeOf = (edgeVoice) => edgeVoice.match(/^[a-z]{2,3}-[A-Z]{2}/)?.[0] ?? 'en-US';

/** Speaks with the operating system's own voices. Returns an error text or null. */
export async function speakWithSystem({ text, edgeVoice, gender, outWav, platform = process.platform }) {
  const locale = localeOf(edgeVoice);
  if (platform === 'darwin') {
    const { out } = await runTool('/usr/bin/say', ['-v', '?']);
    const voice = pickSayVoice(parseSayVoices(out), locale, gender);
    if (!voice) return `No built-in voice for ${locale} on this Mac. You can add one in System Settings → Accessibility → Spoken Content.`;
    const r = await runTool('/usr/bin/say', ['-v', voice.name, '-o', outWav, '--data-format=LEI16@22050', '-f', '-'], { input: text });
    return r.ok && fs.existsSync(outWav) ? null : (r.err || 'The built-in voice failed');
  }
  if (platform === 'win32') {
    // Values are passed through the environment and standard input, never inside the script.
    // No commands from PowerShell's modules: next to a newer PowerShell the wrong ones load.
    const script = `[void][Reflection.Assembly]::LoadWithPartialName('System.Speech')
$s = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$g = [System.Speech.Synthesis.VoiceGender]$args[1]
try { $s.SelectVoiceByHints($g, [System.Speech.Synthesis.VoiceAge]::Adult, 0, [System.Globalization.CultureInfo]$args[2]) } catch {}
$s.SetOutputToWaveFile($args[0])
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$s.Speak([Console]::In.ReadToEnd())
$s.Dispose()`;
    const file = `${outWav}.ps1`;
    fs.writeFileSync(file, script);
    const r = await runTool('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, outWav, gender === 'male' ? 'Male' : 'Female', locale], { input: text });
    fs.rmSync(file, { force: true });
    return r.ok && fs.existsSync(outWav) ? null : (r.err || 'The built-in voice failed');
  }
  const r = await runTool('espeak-ng', ['-v', `${locale.toLowerCase()}`, '-w', outWav, '--stdin'], { input: text });
  return r.ok && fs.existsSync(outWav) ? null : 'No built-in voice was found. Install espeak-ng, or set up the online voices.';
}

export function registerVoiceHandlers({ ipcMain, app, resolveEdgeTtsBin, resolveFfmpegBin, resolvePip, findResource }) {
  let edge = null; // { version, usable }, checked once per start and after an install

  async function edgeStatus(fresh = false) {
    if (edge && !fresh) return edge;
    const r = await runTool(resolveEdgeTtsBin(), ['--version'], { timeoutMs: 15_000 });
    const version = r.ok ? (r.out || r.err).trim() : '';
    edge = { version, usable: !!version && versionAtLeast(version, MIN_EDGE_TTS) };
    return edge;
  }

  /** Writes a WAV. Returns which engine spoke. */
  async function speak({ text, edgeVoice, gender, outWav }) {
    let onlineError = null;
    if ((await edgeStatus()).usable) {
      const mp3 = `${outWav}.mp3`;
      const r = await runTool(resolveEdgeTtsBin(), [`--voice=${edgeVoice}`, `--text=${text}`, `--write-media=${mp3}`]);
      if (r.ok && fs.existsSync(mp3) && fs.statSync(mp3).size > 500) {
        const conv = await runTool(resolveFfmpegBin(), ['-y', '-i', mp3, '-ar', '22050', '-ac', '1', outWav]);
        fs.rmSync(mp3, { force: true });
        if (conv.ok) return { engine: 'online' };
        onlineError = conv.err;
      } else {
        fs.rmSync(mp3, { force: true });
        onlineError = r.err;
      }
      console.warn('[voice] online voice failed, using a built-in voice:', onlineError);
    }
    const error = await speakWithSystem({ text, edgeVoice, gender, outWav });
    if (error) throw new Error(error);
    if (fs.statSync(outWav).size < 1024) throw new Error('The voice file is empty. Please try again.');
    return { engine: 'system' };
  }

  ipcMain.handle('check-voice-engine', async () => {
    const s = await edgeStatus(true);
    return { available: true, online: s.usable, version: s.version || null, needsUpdate: !!s.version && !s.usable };
  });

  ipcMain.handle('get-voice-library', () => {
    try {
      const file = findResource('voices', 'index.json');
      return file ? { success: true, voices: JSON.parse(fs.readFileSync(file, 'utf8')) } : { success: false, error: 'The voice list is missing from this build' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('generate-voice', async (event, { text, edgeVoice, gender } = {}) => {
    if (!text?.trim() || !edgeVoice) return { success: false, error: 'Write a line and pick a voice first' };
    const progress = (pct) => { try { event.sender.send('voice-progress', pct); } catch { /* window closed */ } };
    try {
      progress(15);
      const dir = path.join(app.getPath('userData'), 'voices');
      fs.mkdirSync(dir, { recursive: true });
      const wavPath = path.join(dir, `voice_${Date.now()}.wav`);
      const { engine } = await speak({ text: text.trim(), edgeVoice, gender, outWav: wavPath });
      progress(100);
      return { success: true, wavPath, engine };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('preview-voice', async (_event, { edgeVoice, gender } = {}) => {
    if (!edgeVoice) return { success: false, error: 'Pick a voice first' };
    try {
      const previewPath = path.join(app.getPath('temp'), `imagginary_preview_${Date.now()}.wav`);
      const { engine } = await speak({ text: 'A detective walks into a rain-soaked alley at midnight.', edgeVoice, gender, outWav: previewPath });
      return { success: true, previewPath, engine };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('get-edge-tts-voices', async () => {
    if (!(await edgeStatus()).usable) return [];
    const { out } = await runTool(resolveEdgeTtsBin(), ['--list-voices']);
    return out.trim().split('\n').slice(2).map((l) => l.split(/\s{2,}/)).filter((c) => c.length >= 2 && /^[a-z]{2,3}-/.test(c[0]))
      .map(([name, gender]) => ({ name: name.trim(), gender: gender.trim(), locale: name.split('-').slice(0, 2).join('-') }));
  });

  ipcMain.handle('install-voice-engine', async (event) => {
    const say = (msg) => { try { event.sender.send('install-progress', msg); } catch { /* window closed */ } };
    say('Installing the online voices…');
    const r = await runTool(resolvePip(), ['install', '--upgrade', `edge-tts>=${MIN_EDGE_TTS}`], { timeoutMs: 300_000 });
    const s = await edgeStatus(true);
    return s.usable ? { success: true } : { success: false, error: r.err || 'The online voices could not be installed. Built-in voices still work.' };
  });
}
