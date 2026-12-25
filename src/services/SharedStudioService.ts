// SECURITY MODEL: This app uses Supabase Realtime broadcast only — no tables,
// no storage, no RLS applicable (broadcast channels are not table-backed and
// RLS doesn't govern them). Access control is entirely "possession of the
// Supabase URL + anon key + project_id". The mitigation is user-facing:
// invite links are framed as sensitive (like a shared doc link), and Settings
// provides a one-click path to regenerate the anon key, which invalidates
// all existing invite links instantly.
//
// Nothing is stored on Supabase either: the project and its pictures always come from
// a teammate who has the project open. Limits of the free plan that matter here: 256 KB
// a message and 100 messages a second, counting every receiver (see SharedSession).

import { createClient, RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { Project } from '../types';
import { settingsService } from './SettingsService';
import { load } from './regionEdit';
import { SharedSession } from './SharedSession';

export type SharedStudioEvent =
  | { type: 'loaded' }
  | { type: 'user_joined'; userId: string; userName: string }
  | { type: 'user_left'; userId: string }
  | { type: 'cursor'; userId: string; userName: string; panelId: string | null; x: number; y: number };

export type SharedStudioConnectionStatus = 'connected' | 'disconnected' | 'reconnecting';

/** What the session needs from the app. */
export interface SharedStudioHost {
  onEvent: (event: SharedStudioEvent) => void;
  getProject: () => Project;
  setProject: (change: (project: Project) => Project) => void;
}

const SESSION_EVENTS = ['hello', 'parts', 'want', 'piece'];
const RECONNECT_MS = 3000;

async function drawn(picture: string, type: string, quality?: number): Promise<string> {
  // Not image.decode(): in a window behind another one it may never finish.
  const image = await load(picture);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas.toDataURL(type, quality);
}

/** About a sixth of the size, in the same resolution, with no difference one can see. */
const pack = (picture: string) => drawn(picture, 'image/webp', 0.92);

/** Back to PNG, like every other picture in the app, and saved on this computer. */
async function unpack(picture: string): Promise<{ data: string; path: string | null }> {
  const data = await drawn(picture, 'image/png');
  const name = `shared_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`;
  const saved = await window.electronAPI?.saveImage?.(data.slice(data.indexOf(',') + 1), name);
  return { data, path: saved?.success ? saved.filePath ?? null : null };
}

class SharedStudioService {
  private client: SupabaseClient | null = null;
  private cachedCredentials: { url: string; key: string } | null = null;
  private channel: RealtimeChannel | null = null;
  private session: SharedSession | null = null;
  private host: SharedStudioHost | null = null;
  private projectId: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private userId: string = `user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  private userName: string = 'Anonymous';
  private connectionStatus: SharedStudioConnectionStatus = 'disconnected';
  private onConnectionStatusChange?: (status: SharedStudioConnectionStatus) => void;

  isConfigured(): boolean {
    const s = settingsService.get();
    return !!(s.supabaseUrl && s.supabaseAnonKey);
  }

  setUserName(name: string): void {
    this.userName = name;
  }

  setConnectionStatusListener(cb: (status: SharedStudioConnectionStatus) => void): void {
    this.onConnectionStatusChange = cb;
  }

  getConnectionStatus(): SharedStudioConnectionStatus {
    return this.connectionStatus;
  }

  private setStatus(status: SharedStudioConnectionStatus): void {
    if (this.connectionStatus === status) return;
    this.connectionStatus = status;
    this.onConnectionStatusChange?.(status);
  }

  private getClient(): SupabaseClient | null {
    const s = settingsService.get();
    if (!s.supabaseUrl || !s.supabaseAnonKey) return null;
    // Re-create client if no client exists yet, or if credentials have changed since
    // the client was last created (e.g. a deep-link join saved a new supabaseUrl).
    if (
      !this.client ||
      this.cachedCredentials?.url !== s.supabaseUrl ||
      this.cachedCredentials?.key !== s.supabaseAnonKey
    ) {
      this.client = createClient(s.supabaseUrl, s.supabaseAnonKey);
      this.cachedCredentials = { url: s.supabaseUrl, key: s.supabaseAnonKey };
    }
    return this.client;
  }

  /**
   * Opens a project for the team, or joins one. With `load`, the team's project replaces the
   * one that is open here as soon as a teammate has sent it ("loaded" event).
   */
  async joinProject(projectId: string, host: SharedStudioHost, { load = false } = {}): Promise<boolean> {
    if (!this.getClient()) return false;
    await this.leaveProject();
    this.projectId = projectId;
    this.host = host;
    this.session = new SharedSession(this.userId, projectId, {
      send: (event, payload) => this.send(event, payload),
      peers: () => Math.max(1, Object.keys(this.channel?.presenceState() ?? {}).length - 1),
      getProject: host.getProject,
      setProject: host.setProject,
      onLoaded: () => host.onEvent({ type: 'loaded' }),
      pack,
      unpack,
    }, { load });
    return this.connect();
  }

  /** Resolves to false when the first attempt failed. It keeps trying in the background. */
  private connect(): Promise<boolean> {
    const client = this.getClient();
    if (!client || !this.projectId || !this.session) return Promise.resolve(false);
    const { session, host } = this;
    const channel = client.channel(`project:${this.projectId}`, { config: { broadcast: { self: false } } });
    this.channel = channel;

    for (const event of SESSION_EVENTS) {
      channel.on('broadcast', { event }, ({ payload }) => session.receive(event, payload ?? {}));
    }
    channel.on('broadcast', { event: 'cursor' }, ({ payload }) => {
      host?.onEvent({ type: 'cursor', userId: payload.userId, userName: payload.userName, panelId: payload.panelId, x: payload.x, y: payload.y });
    });
    channel.on('presence', { event: 'join' }, ({ newPresences }) => {
      for (const p of newPresences as unknown as Array<{ userId: string; userName: string }>) {
        if (p.userId === this.userId) continue;
        host?.onEvent({ type: 'user_joined', userId: p.userId, userName: p.userName });
        session.peerJoined();
      }
    });
    channel.on('presence', { event: 'leave' }, ({ leftPresences }) => {
      for (const p of leftPresences as unknown as Array<{ userId: string }>) host?.onEvent({ type: 'user_left', userId: p.userId });
    });

    return new Promise((resolve) => {
      channel.subscribe((status) => {
        if (this.channel !== channel) return; // an older connection
        if (status === 'SUBSCRIBED') {
          this.setStatus('connected');
          void channel.track({ userId: this.userId, userName: this.userName, joinedAt: Date.now() });
          session.start();
          resolve(true);
        } else {
          this.setStatus('reconnecting');
          this.reconnect();
          resolve(false);
        }
      });
    });
  }

  private reconnect(): void {
    if (this.retry) return;
    this.retry = setTimeout(async () => {
      this.retry = null;
      const old = this.channel;
      this.channel = null;
      if (old) await this.client?.removeChannel(old).catch(() => {});
      if (this.session) void this.connect();
    }, RECONNECT_MS);
  }

  /** Without a connection nothing is sent: after it is back, both sides compare what they have. */
  private send(event: string, payload: Record<string, unknown>): void {
    if (this.connectionStatus === 'connected') void this.channel?.send({ type: 'broadcast', event, payload });
  }

  /** Tells the team what is different now. */
  projectChanged(): void { this.session?.changed(); }

  broadcastCursor(panelId: string | null, x: number, y: number): void {
    this.send('cursor', { userId: this.userId, userName: this.userName, panelId, x, y });
  }

  isInSession(): boolean {
    return this.session !== null;
  }

  /** Joined by link, and no teammate has sent the project yet. */
  isLoading(): boolean {
    return !!this.session?.isLoading;
  }

  async leaveProject(): Promise<void> {
    const channel = this.channel;
    this.session?.changed(); // the last words
    this.session?.close();
    this.session = null;
    this.channel = null;
    this.host = null;
    this.projectId = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.setStatus('disconnected');
    if (channel) await this.client?.removeChannel(channel).catch(() => {});
  }

  getUserId(): string { return this.userId; }
  getProjectId(): string | null { return this.projectId; }
}

export const sharedStudioService = new SharedStudioService();
