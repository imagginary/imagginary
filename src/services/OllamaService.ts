import { StructuredPrompt, ScriptReading, ScriptShot } from '../types';
import FILM_DICTIONARY, { lookupFilmTerm } from '../data/FilmLanguageDictionary';
import { getOllamaUrl } from '../config/services';
import { settingsService } from './SettingsService';
import { licenseService } from './LicenseService';
import { CloudFeatureError, runCloud } from './CloudService';
import { clockTimes } from './shotText';
import { namesIn, textByName } from './scriptCharacters';

const FALLBACK_MODELS = ['qwen2.5:7b', 'qwen2.5:3b', 'qwen2.5:1.5b', 'llama3.2:3b', 'llama3.1:8b', 'mistral:7b', 'phi3:mini'];

// Ollama inference temperature settings — tuned per use case
const TEMP_STRUCTURED = 0.1;  // Deterministic structured JSON output (character names)
const TEMP_BALANCED   = 0.3;  // Balanced — creative but consistent (shot and screenplay parsing)

// ── Parsing rules — shared across parseShot and parseScreenplay ───────────────

const RULE_TIME_OF_DAY = `CRITICAL RULE — TIME OF DAY:
Before doing anything else, scan the input for a Fountain scene heading (a line starting with INT. or EXT.).
If found, extract the time token at the end of the heading (NIGHT, DAY, DAWN, DUSK, MORNING, EVENING, MIDDAY, AFTERNOON).
Use that token directly as timeOfDay — do NOT override it with mood, lighting, atmosphere, or context.
CONTINUOUS, LATER, MOMENTS LATER and SAME are not times of day: use the time of the scene before instead (after a DAWN scene, CONTINUOUS is dawn).
If no scene heading exists, then infer timeOfDay from context.
Examples:
  "INT. DETECTIVE'S OFFICE — NIGHT" → timeOfDay: "night"
  "EXT. CITY STREET — DAWN" → timeOfDay: "dawn"
  "INT. KITCHEN — DAY" → timeOfDay: "day"`;

const RULE_CHARACTER_COUNT = `CRITICAL RULE — CHARACTERS:
Only include characters explicitly named or described in the action line.
Do not add characters that are not mentioned.
If the action describes one person acting alone, the subject must describe one person only.
If the script says "Detective Kane sits at his desk" — subject is "Detective Kane alone at desk", not "two detectives".`;

const RULE_MOOD_GENRE = `RULE — MOOD:
Read the full scene context before assigning mood.
If the scene heading or content indicates crime/thriller/detective/murder — default mood to "tense", "dramatic", or "noir" unless dialogue explicitly indicates otherwise.
Do not assign "intimate" or "romantic" to crime scenes unless romance is explicitly described.`;

// ── Static system prompts for lightweight tasks ───────────────────────────────

const EXTRACT_CHARACTERS_PROMPT =
`You are a screenplay analyst. Extract character names from script text.
Return ONLY a JSON array of character name strings. No explanation, no markdown.
Example: ["KANE", "DETECTIVE", "WOMAN"]`;

// ── Shot-parsing system prompt (built once at module load) ────────────────────

function buildDictionaryContext(): string {
  const shotTypes = FILM_DICTIONARY.filter((t) => t.category === 'shot-type')
    .map((t) => `${t.term} (${t.aliases.slice(0, 2).join(', ')}): ${t.promptTranslation}`)
    .join('\n');
  const angles = FILM_DICTIONARY.filter((t) => t.category === 'camera-angle')
    .map((t) => `${t.term} (${t.aliases.slice(0, 2).join(', ')}): ${t.promptTranslation}`)
    .join('\n');
  const lighting = FILM_DICTIONARY.filter((t) => t.category === 'lighting')
    .map((t) => `${t.term}: ${t.promptTranslation}`)
    .join('\n');
  const moods = FILM_DICTIONARY.filter((t) => t.category === 'mood')
    .map((t) => `${t.term}: ${t.promptTranslation}`)
    .join('\n');

  return `SHOT TYPES:\n${shotTypes}\n\nCAMERA ANGLES:\n${angles}\n\nLIGHTING:\n${lighting}\n\nMOODS:\n${moods}`;
}

const SYSTEM_PROMPT = `You are a professional cinematographer and storyboard artist.
You parse shot descriptions written by filmmakers and extract structured visual information.

You know the complete film language vocabulary including shot types, camera angles, lighting setups, and cinematic moods.

${buildDictionaryContext()}

${RULE_TIME_OF_DAY}

${RULE_CHARACTER_COUNT}

${RULE_MOOD_GENRE}

Your task is to analyze a shot description and return a JSON object with these exact fields:
- subject: the main character(s) AND their primary action in the shot. Include what they are doing, not just who they are. Examples:
  "husband stabbing wife with knife" not "husband"
  "detective examining crime scene" not "detective"
  "two men fighting, one punching the other" not "two men"
  "woman running through dark alley" not "woman"
- background: the setting and environment
- mood: the emotional atmosphere (one or two descriptive words)
- lighting: describe the lighting setup
- angle: the camera angle
- shotType: the type of shot
- timeOfDay: time of day if relevant (dawn/morning/midday/afternoon/golden-hour/dusk/night/midnight)
- additionalDetails: any other important visual details

Rules:
1. Respond ONLY with valid JSON, no explanation, no markdown, no code blocks
2. Be specific and descriptive - these will become image generation prompts
3. Use cinematic language for prompt compatibility
4. If a field is not specified, make a reasonable artistic choice
5. The subject must include both WHO is in the shot AND WHAT they are doing. A subject with no action is incomplete. "man" is wrong. "man aiming gun at another man" is correct.
6. Keep each field concise but descriptive (max 20 words per field)
7. timeOfDay: if the description contains an explicit time token from a scene heading
   (NIGHT, DAY, DAWN, DUSK, MORNING, EVENING) use it directly — do NOT infer timeOfDay
   from mood, weather, atmosphere, or tone. Only infer when no explicit token is present.`;

/** Finds the JSON in a model's answer: plain, in a code block, or with words around it. */
export function extractJSON(content: string): unknown {
  const text = content.replace(/^[\s\S]*?```(?:json)?\s*([\s\S]*?)```[\s\S]*$/i, '$1').trim();
  const candidates = [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)];
  // Try the outermost bracket first, so a list inside an object is not taken for the whole.
  if (text.indexOf('[') >= 0 && (text.indexOf('{') < 0 || text.indexOf('[') < text.indexOf('{'))) candidates.splice(1, 2, candidates[2], candidates[1]);
  for (const c of candidates) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* try the next */ }
  }
  return null;
}

export class OllamaService {
  private availableModel: string | null = null;
  private isConnected = false;

  /** Returns the model to use: user setting → discovered installed model → hardcoded default. */
  private getModel(): string {
    return settingsService.getKey('ollamaModel') || this.availableModel || 'qwen2.5:3b';
  }

  /** True if it can read: it runs and has a model. */
  async checkConnection(): Promise<boolean> {
    // In packaged Electron, renderer fetch() is blocked by CSP from file:// origin.
    // Delegate to the main process IPC handler which has no such restriction.
    if (window.electronAPI?.checkOllama) {
      try {
        const result = await window.electronAPI!.checkOllama();
        if (!result.connected) {
          this.isConnected = false;
          return false;
        }
        // Confirmed connected — discover which model is actually installed
        await this.discoverAvailableModel();
        this.isConnected = this.availableModel !== null;
        return this.isConnected;
      } catch {
        this.isConnected = false;
        return false;
      }
    }

    // Fallback: direct fetch for browser dev mode (no Electron)
    try {
      const response = await fetch(`${getOllamaUrl()}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        this.isConnected = false;
        return false;
      }
      await this.discoverAvailableModel();
      this.isConnected = this.availableModel !== null;
      return this.isConnected;
    } catch {
      this.isConnected = false;
      return false;
    }
  }

  private async discoverAvailableModel(): Promise<void> {
    try {
      // Route through the main-process IPC handler — renderer fetch() from file://
      // is blocked by CSP in packaged Electron (see checkConnection comment above).
      const installed = await this.listInstalledModels();
      if (installed.length === 0) {
        console.log('[OllamaService] No models installed.');
        this.availableModel = null;
        return;
      }

      // Priority: user preference → known-good fallbacks → any installed model
      const userPref = settingsService.getKey('ollamaModel');
      const priorityList = userPref
        ? [userPref, 'qwen2.5:3b', ...FALLBACK_MODELS]
        : ['qwen2.5:3b', ...FALLBACK_MODELS];
      const preferred = installed.find((name) => priorityList.includes(name));
      // Last resort: use whatever is installed rather than leaving availableModel null
      this.availableModel = preferred ?? installed[0];
      console.log('[OllamaService] Installed models:', installed.join(', '));
      console.log('[OllamaService] Using model:', this.availableModel);
    } catch {
      // Leave availableModel unchanged if discovery fails
    }
  }

  /**
   * Returns the list of installed Ollama model names.
   * In packaged Electron, routes through IPC to avoid renderer CSP blocks on fetch().
   * Falls back to a direct fetch for browser dev mode.
   */
  private async listInstalledModels(): Promise<string[]> {
    // IPC path (packaged Electron)
    if (window.electronAPI?.ollamaListModels) {
      const result = await window.electronAPI.ollamaListModels();
      return result?.models ?? [];
    }
    // Browser dev-mode fallback
    try {
      const response = await fetch(`${getOllamaUrl()}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return [];
      const data = await response.json() as { models: Array<{ name: string }> };
      return data.models?.map((m) => m.name) ?? [];
    } catch {
      return [];
    }
  }

  async getAvailableModels(): Promise<string[]> {
    return this.listInstalledModels();
  }

  /** Sends one chat request to Ollama. With `json`, the model must answer with a JSON object. */
  private async chat(system: string, user: string, opts: { temperature: number; timeoutMs: number; json?: boolean }): Promise<string> {
    const response = await fetch(`${getOllamaUrl()}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.getModel(),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        stream: false,
        ...(opts.json ? { format: 'json' } : {}),
        options: { temperature: opts.temperature, top_p: 0.9, num_ctx: 8192 },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!response.ok) throw new Error('Ollama could not answer. Check that it is running and has a model installed.');
    return ((await response.json()) as { message?: { content?: string } }).message?.content ?? '';
  }

  /** A short question to the local model, for helpers such as the motion search. */
  ask(system: string, user: string, timeoutMs: number): Promise<string> {
    return this.chat(system, user, { temperature: TEMP_BALANCED, timeoutMs });
  }

  /** Pro and Studio: reads text in the cloud. Without `content`, Ollama takes over. */
  private async cloudParse(kind: 'shot' | 'screenplay', systemPrompt: string, text: string): Promise<{ content?: string; error?: unknown }> {
    if (!licenseService.isPro()) return {};
    try {
      return { content: (await runCloud('cloud-parse', (api) => api.cloudParse({ kind, systemPrompt, text }))).content };
    } catch (err) {
      console.warn('[script] cloud reading failed, using Ollama:', err);
      return { error: err };
    }
  }

  async parseShot(description: string): Promise<StructuredPrompt> {
    const { content: cloud } = await this.cloudParse('shot', SYSTEM_PROMPT, description);
    if (cloud) return this.parseJSON(cloud, description);

    const userPrompt =
`Parse this shot description and return structured JSON.
REMEMBER: If you see INT./EXT. followed by a time token (NIGHT/DAY/DAWN etc), use that exact time — never override it.
Only include characters explicitly mentioned. Match mood to genre.

${description}

Return ONLY valid JSON, no explanation, no markdown:`;

    try {
      return this.parseJSON(await this.chat(SYSTEM_PROMPT, userPrompt, { temperature: TEMP_BALANCED, timeoutMs: 60_000, json: true }), description);
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new Error('Shot parsing timed out. Ollama may be overloaded — please try again.');
      }
      // A cloud user without Ollama can still draw the shot from their own words.
      if (licenseService.isPro()) return this.fallbackParse('', description);
      throw error;
    }
  }

  // ── Phase 7 — Script Reader ───────────────────────────────────────────────

  /**
   * Parse a screenplay excerpt (any format: INT./EXT., Fountain, or plain prose)
   * into an ordered array of storyboard shots.
   * Term lists are derived dynamically from FILM_DICTIONARY — never hardcoded.
   */
  private buildScreenplaySystemPrompt(): string {
    const shotTypes = [...new Set(FILM_DICTIONARY.filter((t) => t.category === 'shot-type').map((t) => t.term))].join(', ');
    const angles    = [...new Set(FILM_DICTIONARY.filter((t) => t.category === 'camera-angle').map((t) => t.term))].join(', ');
    const moods     = [...new Set(FILM_DICTIONARY.filter((t) => t.category === 'mood').map((t) => t.term))].join(', ');
    const lighting  = [...new Set(FILM_DICTIONARY.filter((t) => t.category === 'lighting').map((t) => t.term))].join(', ');

    return `You are a professional storyboard supervisor breaking down a screenplay into shots.
Analyse the script and identify the appropriate number of shots to fully visualise this scene.
Use your judgement — a short scene needs 3-4 shots, a complex multi-beat scene may need up to 12.
Never pad with unnecessary shots. Never truncate a scene that needs more coverage.
Everything the script lets us see is in at least one shot, at its moment in the story: if it says that a train is leaving, one shot shows that train as it leaves.

Return a JSON object with three keys: "characters", saying once how each person looks, "places", saying once how each place looks, and "shots", holding the shots in story order:
{ "characters": { "name": "age, build, hair, clothes and marks — see rule below" },
  "places": { "short name": "the room or landscape, and if it has a clock, the time on it — see rule below" },
  "shots": [
  {
    "order": 1,
    "shotDescription": "one to three sentences that an artist can draw without reading the script — see rule below",
    "shotType": "one of: ${shotTypes}",
    "subject": "who is in the shot and what they are doing",
    "place": "the name of its place, exactly as under places",
    "background": "setting and environment",
    "mood": "one of: ${moods}",
    "lighting": "one of: ${lighting}",
    "angle": "one of: ${angles}",
    "timeOfDay": "time token from the scene heading — see rule below",
    "characterNames": ["any character names spoken or present in this shot"]
  }
] }

RULE — SHOT DESCRIPTION:
The artist sees only this text, one shot at a time. So every description says again: the shot type and angle, who is in the picture and what they are doing at this moment, the place, the light and the time of day.
Name characters by their name. How they and the place look in general stands under "characters" and "places" and is added to every shot, so leave it out here.
Describe one single moment, and only what can be seen. No dialogue, sounds, thoughts or camera moves.
Say what has changed by then and can be seen: a door that opened in an earlier shot is still open.
Say what people hold or carry at this moment, and what has become of it when they no longer do: on the table, in a pocket, on their head.
Before you write the shots, decide for each such thing one side of the person, their right or their left. It is in that hand, and once put down it stands on that same side, in every shot until the script moves it. Then write where that is in the picture. Someone who faces us has their right side on the left of the picture; someone seen from behind has it on the right. For example an umbrella in her right hand: "she faces us, the umbrella in her right hand, on the left of the picture".
When nobody else is there, say so in every shot, for example "the platform is empty apart from Leo".

RULE — ONE LOOK FOR THE WHOLE SCRIPT:
Every shot is drawn separately, so the artist needs the same facts each time. Everything the script says about how people and places look goes in. What it leaves open, you decide once: ordinary, fitting the story, and exact enough to draw twice.
A person: age, build, hair, and their clothes from top to bottom with colours, without prints or lettering. Only what stays the same in every shot: never what they hold, carry or do, or how they feel. For example "woman of about 30, slim, dark hair in a loose bun, plain grey T-shirt, black pyjama trousers, barefoot".
A place: one or two sentences on the kind of room, its main furniture, where its doors and windows are and where they lead, and where the light comes from. Say what is on the left and what is on the right for someone who looks into it, for example "narrow old kitchen seen from the hall: fridge on the right, counter and sink under a window on the left, wooden back door to the garden at the far end". A large thing that stands there during the scene, such as a parked motorbike, belongs to it too. Nothing that changes during the scene. A clock always comes with the time it shows during the scene, for example "a clock that shows almost midnight": without it the artist draws any time. Name the country or city only if the script does.
If someone looks clearly different later on (years older, other clothes), give them a second entry such as "Anna (older)" and use that name in those shots.

RULE — CAMERA:
Keep who and what is in front of or behind someone as the script has it. The shot in which something happens behind a person who has not noticed it yet is seen from the front: write that the person faces us, with their face visible, and that it happens in the background behind their back. For example "Anna faces us and looks down at the letter in her hands; in the background behind her back the gate swings open". Do not make this an over-the-shoulder shot: there the person already looks at it.
Within one place all shots look from the same side, so that what is on the left stays on the left. Only when the story needs the opposite view, say so in that shot and name what is now left and right.
In an over-the-shoulder shot the person in the foreground is seen from behind and faces what we look at.

${RULE_TIME_OF_DAY}

${RULE_CHARACTER_COUNT}

${RULE_MOOD_GENRE}

Accept any format: standard screenplay (INT./EXT.), Fountain, or plain prose story description.

LANGUAGE: write "shotDescription", "subject", "background" and how the characters and places look in the language the script itself is written in. A script in Spanish gets Spanish descriptions, a script in Hindi gets Hindi ones. The other values stay in English, exactly as listed.
Return only the JSON object. No explanation, no markdown, no preamble.`;
  }

  async parseScreenplay(scriptText: string): Promise<ScriptReading> {
    const systemPrompt = this.buildScreenplaySystemPrompt();
    const { content: cloud, error: cloudError } = await this.cloudParse('screenplay', systemPrompt, scriptText);
    const reading = cloud ? this.parseScreenplayJSON(cloud, scriptText) : null;
    if (reading) return reading;
    // A small local model reads even less at once, so it would only return part of the story.
    if (cloudError instanceof CloudFeatureError && cloudError.code === 'too_long') throw cloudError;

    try {
      const content = await this.chat(systemPrompt, scriptText, { temperature: TEMP_BALANCED, timeoutMs: 180_000, json: true });
      return this.parseScreenplayJSON(content, scriptText) ?? { shots: this.screenplayFallback(scriptText), looks: {}, places: {} };
    } catch (error) {
      // Without Ollama, say what went wrong in the cloud, not that Ollama could not be reached.
      if (cloudError) throw cloudError;
      if (cloud) throw new Error('No shots were found in this text. Please check it and try again.');
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new Error('Screenplay parsing timed out. Please try again with a shorter script.');
      }
      throw error;
    }
  }

  /** Reads the model's answer, or null when it holds no shots. */
  private parseScreenplayJSON(content: string, scriptText: string): ScriptReading | null {
    const parsed = extractJSON(content);
    // Asked for {"shots": […]}, but small models also send a bare list, another key or one shot.
    const reply = (parsed && !Array.isArray(parsed) ? parsed : {}) as { shots?: unknown; characters?: unknown; places?: unknown };
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(reply.shots) ? reply.shots
      : Object.values((parsed ?? {}) as Record<string, unknown>).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object'))
        ?? ((parsed as Partial<ScriptShot> | null)?.shotDescription ? [parsed] : []);
    const shots = (list as Partial<ScriptShot>[]).filter((x) => x && typeof x === 'object');
    if (shots.length === 0) return null;
    const times = clockTimes(shots.map((shot) => shot.timeOfDay));
    const looks = textByName(reply.characters), places = textByName(reply.places), placeNames = Object.keys(places);
    return { looks, places, shots: shots.map((shot, i) => ({
      order:               i + 1,
      shotDescription:     shot.shotDescription || shot.subject || scriptText.slice(0, 200),
      timeOfDay:           times[i],
      shotType:            shot.shotType || 'medium shot',
      subject:             shot.subject || 'scene',
      place:               typeof shot.place === 'string' && shot.place.trim() ? shot.place.trim()
        : placeNames.length === 1 ? placeNames[0] : namesIn(`${shot.shotDescription ?? ''} ${shot.background ?? ''}`, placeNames)[0],
      background:          shot.background || 'environment',
      mood:                shot.mood || 'dramatic',
      lighting:            shot.lighting || 'natural light',
      angle:               shot.angle || 'eye level',
      characterNames:      Array.isArray(shot.characterNames) ? shot.characterNames.filter((n) => typeof n === 'string') : namesIn(shot.shotDescription ?? '', Object.keys(looks)),
      assignedCharacterIds: [],
    })) };
  }

  private screenplayFallback(text: string): ScriptShot[] {
    // Best-effort: scan the raw text for a scene heading time token
    const headingMatch = text.match(/\b(INT\.|EXT\.)[^\n]*[-–]\s*(NIGHT|DAY|DAWN|DUSK|MORNING|EVENING)/i);
    const headingToken = headingMatch?.[2]?.toLowerCase() ?? null;
    const timeOfDay = headingToken === 'night' ? 'night'
      : headingToken === 'dawn'    ? 'dawn'
      : headingToken === 'dusk' || headingToken === 'evening' ? 'dusk'
      : headingToken === 'morning' ? 'morning'
      : 'day';

    return [{
      order: 1,
      shotDescription: text.slice(0, 500),
      shotType: 'medium shot',
      subject: 'scene',
      background: 'as described in script',
      mood: 'dramatic',
      lighting: 'natural light',
      angle: 'eye level',
      timeOfDay,
      characterNames: [],
      assignedCharacterIds: [],
    }];
  }

  /**
   * Extract all character names from a script excerpt.
   * Lightweight second pass — more reliable than relying on per-shot extraction.
   */
  async extractCharacterNames(scriptText: string): Promise<string[]> {
    try {
      const parsed = extractJSON(await this.chat(EXTRACT_CHARACTERS_PROMPT, scriptText, { temperature: TEMP_STRUCTURED, timeoutMs: 30_000 }));
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }

  private parseJSON(content: string, description: string): StructuredPrompt {
    const parsed = extractJSON(content) as Partial<StructuredPrompt> | null;
    if (!parsed || Array.isArray(parsed) || !Object.keys(parsed).length) return this.fallbackParse(content, description);
    return {
      subject: parsed.subject || 'figure in scene',
      background: parsed.background || 'environment',
      mood: parsed.mood || 'dramatic',
      lighting: parsed.lighting || 'natural lighting',
      angle: parsed.angle || 'eye level',
      shotType: parsed.shotType || 'medium shot',
      timeOfDay: parsed.timeOfDay || 'day',
      additionalDetails: parsed.additionalDetails,
    };
  }

  private fallbackParse(content: string, description: string): StructuredPrompt {
    const lower = description.toLowerCase();

    // Detect shot type from film dictionary
    let shotType = 'medium shot';
    let angle = 'eye level';
    let timeOfDay = 'day';

    for (const term of FILM_DICTIONARY) {
      const searchTerms = [term.term, ...term.aliases];
      for (const t of searchTerms) {
        if (lower.includes(t.toLowerCase())) {
          if (term.category === 'shot-type') shotType = term.promptTranslation;
          if (term.category === 'camera-angle') angle = term.promptTranslation;
        }
      }
    }

    if (lower.includes('night') || lower.includes('midnight')) timeOfDay = 'night';
    else if (lower.includes('dawn') || lower.includes('sunrise')) timeOfDay = 'dawn';
    else if (lower.includes('dusk') || lower.includes('golden') || lower.includes('sunset')) timeOfDay = 'golden-hour';

    return {
      subject: description.slice(0, 60),
      background: 'cinematic environment',
      mood: lower.includes('noir') || lower.includes('dark') ? 'dark and moody' : 'dramatic',
      lighting: lower.includes('night') ? 'low-key night lighting' : 'natural lighting',
      angle,
      shotType,
      timeOfDay,
      additionalDetails: description,
    };
  }
}

export const ollamaService = new OllamaService();
