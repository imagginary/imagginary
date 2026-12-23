/**
 * One person's side of a shared project. It knows which version of every part the team has,
 * sends what changed here, and fetches pictures piece by piece.
 *
 * There is no server that keeps the project: everything comes from a teammate who has it open.
 */
import { applyParts, applyPicture, findPicture, missingPictures, partsOf, stable, type Part } from './sharedProject';
import type { Project } from '../types';

export interface SessionLink {
  send(event: string, payload: Record<string, unknown>): void;
  /** How many teammates are connected. */
  peers(): number;
  getProject(): Project;
  setProject(change: (project: Project) => Project): void;
  /** Makes a picture small enough to send, and back. The second one also saves it and returns the path. */
  pack(picture: string): Promise<string>;
  unpack(picture: string): Promise<{ data: string; path: string | null }>;
  /** Called once, when a project joined by link has arrived. */
  onLoaded?(): void;
  now?(): number;
}

/** Supabase drops messages over 256 KB without a word, so stay well below. */
const MESSAGE_CHARS = 150_000;
const PIECE_CHARS = 180_000;
/** The free plan closes a channel at 100 messages a second, counting every receiver. */
const PIECE_MS = 120;
const PICTURE_TIMEOUT = 12_000;
const MAX_PIECES = 80;
const PICTURE = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;

export class SharedSession {
  /**
   * The version of every part that the team has. `step` counts the updates from teammates: the
   * project carries the last one it contains, because the screen shows an update a little later.
   * Until then, the old text here is not a change of ours.
   */
  private known = new Map<string, { at: number; by: string; json: string; step: number }>();
  private step: number;
  private loading: boolean;
  private incoming = new Map<string, { pieces: string[]; count: number }>();
  private asked: string | null = null;
  private failed = new Map<string, number>(); // picture → when to ask again
  private outgoing: string[] = [];
  private sending: { id: string; pieces: number } | null = null;
  private seen = new Map<string, number>(); // pictures and answers a teammate is sending right now
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private pictureTimer: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  /** `load`: this person joined by link, so the team's project replaces the one that is open here. */
  constructor(private userId: string, private projectId: string, private link: SessionLink, { load = false } = {}) {
    this.loading = load;
    this.step = link.getProject().sharedStep ?? 0;
    if (!load) for (const [key, part] of partsOf(link.getProject())) this.known.set(key, { at: part.changed, by: '', json: stable(part.value), step: 0 });
  }

  get isLoading(): boolean { return this.loading; }

  /** The shared project, or null while another one is on the screen. That one is nobody's business. */
  private project(): Project | null {
    const project = this.link.getProject();
    return !this.loading && project.id === this.projectId ? project : null;
  }

  start(): void { this.link.send('hello', { from: this.userId }); }

  /** Someone new is here: maybe they have what is still missing. */
  peerJoined(): void {
    this.failed.clear();
    if (this.loading) this.start();
    this.later(500, () => this.fetchPictures());
  }

  close(): void {
    this.closed = true;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }

  /** Sends every part that is different from what the team has. */
  changed(): void {
    const project = this.closed ? null : this.project();
    if (!project) return;
    const parts: Part[] = [];
    const now = this.now();
    const mine = partsOf(project);
    for (const key of new Set([...mine.keys(), ...this.known.keys()])) {
      const value = mine.get(key)?.value ?? null;
      const json = stable(value);
      const known = this.known.get(key);
      if (known && (known.json === json || known.step > (project.sharedStep ?? 0))) continue;
      const at = Math.max(now, (known?.at ?? 0) + 1);
      this.known.set(key, { at, by: this.userId, json, step: 0 });
      parts.push({ key, at, by: this.userId, value });
    }
    this.sendParts(parts);
  }

  receive(event: string, payload: Record<string, unknown>): void {
    if (this.closed) return;
    const from = String(payload.from ?? '');
    if (event === 'hello') this.answer(from);
    else if (event === 'parts') this.receiveParts(payload);
    else if (event === 'want') this.wanted(String(payload.id));
    else if (event === 'piece') this.receivePiece(payload);
  }

  // ── Text and layout ───────────────────────────────────────────────────────

  /** Every part as the team knows it. */
  private all(): Part[] {
    return [...this.known].map(([key, { at, by, json }]) => ({ key, at, by, value: JSON.parse(json) as Part['value'] }));
  }

  private sendParts(parts: Part[], to?: string): void {
    let batch: Part[] = [];
    let size = 0;
    const flush = (last: boolean) => {
      if (batch.length || (last && to)) this.link.send('parts', { from: this.userId, parts: batch, to, last });
      batch = [];
      size = 0;
    };
    // The project part names the order of the panels, so it comes after them.
    const sorted = [...parts].sort((a, b) => Number(a.key === 'project') - Number(b.key === 'project'));
    for (const part of sorted) {
      const chars = JSON.stringify(part).length;
      if (size && size + chars > MESSAGE_CHARS) flush(false);
      batch.push(part);
      size += chars;
    }
    flush(true);
  }

  /** A teammate says hello: one of us sends everything. The others see that and stay quiet. */
  private answer(to: string): void {
    this.later(Math.random() * 100 * this.link.peers(), () => {
      if (!this.project() || this.recently(`hello:${to}`)) return;
      this.changed();
      this.sendParts(this.all(), to);
    });
  }

  private receiveParts({ parts: sent, to, last }: { parts?: Part[]; to?: string; last?: boolean }): void {
    if (!Array.isArray(sent)) return;
    const parts = sent.filter((p) => typeof p?.key === 'string' && Number.isFinite(p.at) && typeof p.by === 'string');
    if (to && to !== this.userId) this.seen.set(`hello:${to}`, this.now());

    if (this.loading) {
      if (to !== this.userId) return; // wait for the whole project
      this.waitingParts.push(...parts);
      if (!last) return;
      const all = this.waitingParts;
      this.waitingParts = [];
      if (!all.some((p) => p.key === 'project')) return;
      this.loading = false;
      this.show(all, (project) => ({ ...project, id: this.projectId, filePath: null, panels: [], characters: [] }));
      this.link.onLoaded?.();
      this.later(300, () => this.fetchPictures());
      return;
    }

    this.changed(); // what was typed here a moment ago counts as well
    const newer = parts.filter((p) => {
      const known = this.known.get(p.key);
      return !known || p.at > known.at || (p.at === known.at && p.by > known.by);
    });
    if (newer.length) {
      this.show(newer);
      this.later(300, () => this.fetchPictures());
    }
    if (to !== this.userId) return;

    // The answer to our hello. Whatever is newer here, or new to them, goes back.
    parts.forEach((p) => this.theirs.set(p.key, p.at));
    if (!last) return;
    this.sendParts(this.all().filter((p) => p.at > (this.theirs.get(p.key) ?? -1)));
    this.theirs.clear();
  }

  /** Puts parts from a teammate on the screen. `from` turns the project here into the one they belong to. */
  private show(parts: Part[], from?: (project: Project) => Project): void {
    const step = ++this.step;
    for (const p of parts) this.known.set(p.key, { at: p.at, by: p.by, json: stable(p.value), step });
    this.link.setProject((project) => {
      if (!from && project.id !== this.projectId) return project;
      return { ...applyParts(from ? from(project) : project, parts), sharedStep: step };
    });
  }

  private waitingParts: Part[] = [];
  private theirs = new Map<string, number>();

  // ── Pictures ──────────────────────────────────────────────────────────────

  /** Asks for one missing picture at a time. */
  fetchPictures(): void {
    const project = this.closed ? null : this.project();
    if (!project) return;
    const missing = missingPictures(project);
    // One at a time. When a picture was drawn again in the meantime, the old one is not worth waiting for.
    if (!missing.length || (this.asked && missing.includes(this.asked))) return;

    const twice = missing.find((id) => findPicture(project, id)); // another panel here has the same picture
    if (twice) {
      const { data, path } = findPicture(project, twice)!;
      this.put(twice, data, path);
      return;
    }

    const now = this.now();
    const next = missing.find((id) => (this.failed.get(id) ?? 0) <= now);
    if (!next) {
      const soonest = Math.min(...missing.map((id) => this.failed.get(id) ?? 0));
      if (this.retry) { clearTimeout(this.retry); this.timers.delete(this.retry); }
      this.retry = this.later(soonest - now + 100, () => this.fetchPictures());
      return;
    }
    this.asked = next;
    // Somebody else asked for it, and its first piece came here as well: just wait for the rest.
    if (!this.incoming.get(next)?.pieces[0]) this.link.send('want', { from: this.userId, id: next });
    this.waitForPieces();
  }

  private waitForPieces(): void {
    if (this.pictureTimer) { clearTimeout(this.pictureTimer); this.timers.delete(this.pictureTimer); }
    this.pictureTimer = this.later(PICTURE_TIMEOUT, () => {
      if (!this.asked) return;
      // Some pieces got lost: ask again. No piece at all: nobody who has it is here, so try the others first.
      this.failed.set(this.asked, this.now() + (this.incoming.has(this.asked) ? 0 : 30_000));
      this.incoming.delete(this.asked);
      this.asked = null;
      this.fetchPictures();
    });
  }

  private wanted(id: string): void {
    const project = this.project();
    if (!project || !findPicture(project, id)) return;
    const asked = this.now();
    this.later(Math.random() * 100 * this.link.peers(), () => {
      if ((this.seen.get(`picture:${id}`) ?? -1) >= asked) return; // a teammate is faster
      // Once the first piece is gone, whoever asks now has missed it and needs a new round.
      const missed = this.sending?.id === id && this.sending.pieces > 0;
      if (this.outgoing.indexOf(id, missed ? 1 : 0) >= 0) return;
      this.outgoing.push(id);
      void this.sendPictures();
    });
  }

  private async sendPictures(): Promise<void> {
    if (this.sending) return;
    try {
      while (this.outgoing.length && !this.closed) {
        const id = this.outgoing[0];
        this.sending = { id, pieces: 0 };
        const project = this.project();
        const picture = project && findPicture(project, id);
        const data = picture ? await this.link.pack(picture.data).catch(() => null) : null;
        const of = Math.ceil((data?.length ?? 0) / PIECE_CHARS);
        for (let n = 0; data && n < of && !this.closed; n++) {
          this.link.send('piece', { from: this.userId, id, n, of, data: data.slice(n * PIECE_CHARS, (n + 1) * PIECE_CHARS) });
          this.sending.pieces++;
          await new Promise<void>((resolve) => { this.later(Math.max(PIECE_MS, 25 * this.link.peers()), resolve); });
        }
        this.outgoing.shift();
      }
    } finally {
      this.sending = null;
    }
  }

  private receivePiece({ id, n, of, data }: { id?: string; n?: number; of?: number; data?: string }): void {
    if (typeof id !== 'string' || typeof data !== 'string' || !Number.isInteger(n) || !Number.isInteger(of)) return;
    if (n! < 0 || of! < 1 || n! >= of! || of! > MAX_PIECES) return;
    this.seen.set(`picture:${id}`, this.now());
    const project = this.project();
    if (!project || !missingPictures(project).includes(id)) return;
    const entry = this.incoming.get(id) ?? { pieces: [], count: 0 };
    if (entry.pieces[n!] === undefined) { entry.pieces[n!] = data; entry.count++; }
    this.incoming.set(id, entry);
    if (id === this.asked) this.waitForPieces();
    if (entry.count < of!) return;
    this.incoming.delete(id);
    void this.finish(id, entry.pieces.join(''));
  }

  private async finish(id: string, packed: string): Promise<void> {
    try {
      if (!PICTURE.test(packed)) throw new Error('not a picture');
      const { data, path } = await this.link.unpack(packed);
      if (this.closed) return;
      if (this.asked === id) this.asked = null;
      this.put(id, data, path);
    } catch {
      this.failed.set(id, this.now() + 30_000);
      if (this.asked === id) this.asked = null;
      this.later(50, () => this.fetchPictures());
    }
  }

  /** Shows a picture, then goes on with the next missing one. */
  private put(id: string, data: string, path: string | null): void {
    this.failed.set(id, this.now() + 3000); // it is on its way to the screen: do not ask again
    this.link.setProject((project) => (project.id === this.projectId ? applyPicture(project, id, data, path) : project));
    this.later(50, () => this.fetchPictures());
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private now(): number { return this.link.now?.() ?? Date.now(); }
  private recently(what: string): boolean { return this.now() - (this.seen.get(what) ?? -1e9) < 3000; }

  private later(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.closed) run(); }, ms);
    this.timers.add(timer);
    return timer;
  }
}
