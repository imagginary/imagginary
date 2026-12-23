// Phase 15 — Voice Layer (edge-tts)

export interface VoiceProfile {
  id: string;
  name: string;
  description: string;
  gender: 'male' | 'female';
  language: string;    // BCP-47 locale, e.g. "en-US", "hi-IN"
  edgeVoice: string;   // edge-tts voice name, e.g. "en-US-ChristopherNeural"
  isCustom?: boolean;
  tier?: 'pro' | 'studio';
  elevenLabsVoiceId?: string;
  cartesiaVoiceId?: string;
  provider?: 'elevenlabs' | 'cartesia';
}

export interface EdgeVoice {
  name: string;    // e.g. "en-US-ChristopherNeural"
  gender: string;  // "Male" | "Female"
  locale: string;  // e.g. "en-US"
}

export interface VoiceEngineStatus {
  /** The online voices work. Without them, the computer's built-in voices are used. */
  online: boolean;
  version: string | null;
  needsUpdate: boolean;
}

class VoiceService {
  async getAvailableVoices(): Promise<VoiceProfile[]> {
    try {
      const result = await window.electronAPI?.getVoiceLibrary?.();
      if (result?.success && Array.isArray(result.voices)) {
        return result.voices as VoiceProfile[];
      }
    } catch {
      // fall through to empty
    }
    return [];
  }

  /** Speaks a line and returns the audio file. `builtIn` is true when a built-in voice had to be used. */
  async generateVoice(text: string, voice: VoiceProfile, onProgress?: (pct: number) => void): Promise<{ path: string; builtIn: boolean }> {
    const api = window.electronAPI;
    if (!api) throw new Error('Voices need the desktop app');

    const cloneId = voice.elevenLabsVoiceId ?? voice.cartesiaVoiceId;
    if (voice.isCustom && cloneId) {
      const result = await api.generateClonedVoice({
        text, voiceId: cloneId, provider: voice.provider ?? 'cartesia', language: voice.language?.split('-')[0] || 'en',
      });
      if (result.success && result.audioPath) return { path: result.audioPath, builtIn: false };
      throw new Error(result.error ?? 'The cloned voice could not speak this line');
    }

    const stop = onProgress ? api.onVoiceProgress(onProgress) : undefined;
    try {
      const result = await api.generateVoice({ text, edgeVoice: voice.edgeVoice, gender: voice.gender });
      if (result.success && result.wavPath) return { path: result.wavPath, builtIn: result.engine === 'system' };
      throw new Error(result.error ?? 'Voice generation failed');
    } finally {
      stop?.();
    }
  }

  /** Speaks a short sample line and returns the audio file. */
  async previewVoice(edgeVoice: string, gender?: string): Promise<string> {
    const result = await window.electronAPI?.previewVoice({ edgeVoice, gender });
    if (result?.success && result.previewPath) return result.previewPath;
    throw new Error(result?.error ?? 'This voice could not be played');
  }

  /** Fetch the full ~320-voice catalogue from edge-tts */
  async getAllEdgeVoices(): Promise<EdgeVoice[]> {
    try {
      const result = await window.electronAPI?.getEdgeTtsVoices?.();
      return Array.isArray(result) ? result : [];
    } catch {
      return [];
    }
  }

  /** Makes a voice from a recording. `language` is a two-letter code. */
  async cloneVoice(audioSamplePath: string, name: string, language: string): Promise<{ voiceId: string; name: string; provider: 'cartesia' | 'elevenlabs' }> {
    const result = await window.electronAPI?.cloneVoice({ audioSamplePath, name, language });
    if (!result?.success || !result.voiceId || !result.provider) throw new Error(result?.error ?? 'Voice cloning failed');
    return { voiceId: result.voiceId, name: result.name ?? name, provider: result.provider };
  }

  async checkEngine(): Promise<VoiceEngineStatus> {
    return (await window.electronAPI?.checkVoiceEngine()) ?? { online: false, version: null, needsUpdate: false };
  }

  /** Installs or updates the online voices. Throws with the reason if that fails. */
  async installEngine(onProgress?: (msg: string) => void): Promise<void> {
    const api = window.electronAPI;
    if (!api) throw new Error('Voices need the desktop app');
    const stop = onProgress ? api.onInstallProgress(onProgress) : undefined;
    try {
      const result = await api.installVoiceEngine();
      if (!result.success) throw new Error(result.error ?? 'The online voices could not be installed');
    } finally {
      stop?.();
    }
  }
}

export const voiceService = new VoiceService();
