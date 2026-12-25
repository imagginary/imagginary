# Imagginary

**Local-first AI storyboard generator for filmmakers, screenwriters, and anyone with a story to tell.**

Type a shot. Get a cinematic storyboard panel in under 60 seconds. Free and open source. It runs on your own machine, or in the cloud with Pro.

![Imagginary hero panels](https://imagginary.com/og-image.png)

---

## The story was always in your head. Now it has a frame.

Every great film began as a vision no one else could see. Imagginary gives that vision a frame — before you have a budget, a crew, or a single day of production.

Describe a shot in plain language. Imagginary understands cinema — Dutch angle, rack focus, chiaroscuro, golden hour — and renders a professional storyboard panel in seconds. Chain panels into a sequence. Import a screenplay. Export an animatic. Pitch your film before you have cast anyone.

No subscription needed. No API keys. No prompting expertise. The free app runs everything on your machine.

---

## Features

**Natural language to cinematic panel**
Write what you see. "A detective stands in the rain, street lamp behind her, rack focus from her face to the neon sign." Imagginary parses cinematic intent and generates the frame.

**Film Dictionary**
300+ cinematic vocabulary terms built in. Shot types, camera angles, lighting setups, moods, film movements. Say "Kurosawa composition" or "chiaroscuro" — it knows exactly what you mean.

**Character Studio**
Define a character once. Their costume, silhouette, and appearance stay consistent across every panel in your sequence.

**Script Reader**
Paste a screenplay excerpt. Imagginary reads every scene, generates panels automatically, and sequences them into a complete storyboard.

**Style Vault**
Lock a visual aesthetic across your entire project. Film Noir. Graphic Novel. Animation Keyframe. Every panel belongs to the same film.

**Animatic Export**
Panels assembled into a playable MP4 with timing, or a motion comic with camera moves and background sound. Pitch it before you have cast anyone.

**Local by default**
The free app runs via Ollama and ComfyUI on your hardware. Your screenplay, your characters, your vision — none of it passes through a server.

### Pro and Studio

Pro and Studio draw in the cloud, so they need no local models and no graphics card. Shots, scripts and pictures are then sent to our server and the AI providers behind it.

- **Pro** — 1,400 credits a month: region edits, poses, motion clips, video transfer, voices with lip sync, PDF and FCPXML export
- **Studio** — 6,000 credits a month: everything in Pro, plus your own trained styles, broadcast resolution and shared projects

A panel costs 1 credit, one in best quality 4 and a motion clip 23. Unused credits roll over for up to 2 months, and credits come back when a job fails. All prices are in [`pricing.ts`](supabase/functions/_shared/pricing.ts).

---

## Download

**[Download the latest version](https://github.com/imagginary/imagginary/releases/latest)** for Mac (Apple Silicon), Windows or Linux.

---

## Getting Started

### Requirements

For drawing on your own machine (Pro and Studio need none of this):

- Mac with Apple Silicon (M1 or newer, macOS 13 or later), 64-bit Windows or 64-bit Linux
- 16GB RAM minimum, 32GB recommended
- 10GB free disk space, 20GB on Windows with an NVIDIA card
- On Windows, an NVIDIA card makes drawing much faster. Without one, a panel takes minutes
- Python 3 ([python.org](https://www.python.org/downloads/)), on Mac and Linux. Windows gets it from the app

### Install

- **Mac:** open the `.dmg` file, drag Imagginary to your Applications folder, then open it there
- **Windows:** open `Imagginary-Setup.exe`. It installs by itself. If Windows says "Windows protected your PC", press More info, then Run anyway: the installer is not registered with Microsoft yet
- **Linux:** allow the `.AppImage` file to run as a program, then open it

The app opens at once. With a Pro or Studio key you can draw right away, and nothing else is downloaded.

Without a key, Imagginary sets up drawing on your own computer in the background. A bar above the shot field shows how far it is. It downloads about 6GB, only once:
- a small language model that reads your shots (qwen2.5, about 2GB). It runs in Ollama, which is part of the app on Mac and Windows. On Linux, install [Ollama](https://ollama.com) first.
- ComfyUI, which draws, if you do not have it yet (about 1.5GB with everything it needs)
- the drawing model DreamShaper 8 (about 2GB)

How long that takes depends on your connection. Meanwhile you can write, import and arrange your shots. You can stop it and go on later, also in Settings, and it continues where it stopped.

### Your first panel

1. Say what you are making and describe your first shot
2. Press Generate. If the setup is still running, your shot is saved and you can draw it when the bar is gone
3. In the cloud a panel takes a few seconds, on your own computer usually about a minute

---

## Building from Source

### Prerequisites

- Node.js 24 or later (the tests run TypeScript files directly)
- npm
- Ollama installed and running
- ComfyUI installed at `~/ComfyUI` with DreamShaper 8

### Setup

```bash
git clone https://github.com/imagginary/imagginary.git
cd imagginary
npm install
```

### Development

```bash
npm run dev
```

This starts webpack in watch mode and opens the Electron app pointing to localhost:3000.

```bash
npm run typecheck   # types
npm test            # server, credits, webhooks and app client, with stand-in providers
npm run credits     # what each feature costs and what each plan earns
npm run compare-models   # draws the same shots with several models, on your own Fal.ai key
```

### Build

```bash
npm run dist
```

The built DMG appears in `release/`.

### Ollama binary (for packaged builds)

The packaged app bundles an Ollama binary. For local dev, Imagginary uses your system Ollama from PATH.

To build a fully bundled DMG:
```bash
# Place the Ollama binary at:
resources/ollama/mac/ollama
chmod +x resources/ollama/mac/ollama
npm run dist
```

### ffmpeg binary (for Animatic export)

Animatic MP4 export requires ffmpeg. The app looks for it in this order:

1. **Bundled binary** at `resources/bin/ffmpeg` (Mac/Linux) or `resources/bin/ffmpeg.exe` (Windows)
2. **System PATH** — used automatically in development if ffmpeg is installed

For packaged builds, you must place an ffmpeg binary in `resources/bin/` before running `npm run dist`:

```bash
# Mac (Apple Silicon) — download a static build from https://evermeet.cx/ffmpeg/
cp /path/to/ffmpeg resources/bin/ffmpeg
chmod +x resources/bin/ffmpeg

# Windows — download from https://www.gyan.dev/ffmpeg/builds/
copy ffmpeg.exe resources\bin\ffmpeg.exe
```

ffmpeg is **not** downloaded at runtime. It must be present at build time. The `resources/bin/` directory is tracked in git with a `.gitkeep` file; the binaries themselves are excluded via `.gitignore`.

---

## Architecture

Imagginary has three layers:

| Layer | What it is | What the creator sees |
|---|---|---|
| Director Interface | Electron + React + TypeScript | A clean panel viewer, character library, and shot input |
| Intelligence Layer | Ollama (qwen2.5) + Film Dictionary | The AI that understands what they mean |
| Generation Engine | ComfyUI + Stable Diffusion (DreamShaper 8) | Cinematic storyboard panels |

ComfyUI never surfaces to the user. No workflow configuration. No checkpoint management. No SD terminology required.

---

## What is open source

The entire application is MIT licensed:
- Director Interface (Electron + React)
- Intelligence Layer (Ollama integration + Film Dictionary)
- Generation pipeline (ComfyUI integration)

- Cloud backend for Pro and Studio (`supabase/`)

The app holds no provider keys. They live only in the backend. To run your own, apply the files in `supabase/migrations`, set the secrets listed in `.github/workflows/deploy-supabase.yml`, deploy the functions and put your `SUPABASE_URL` in `.env`.

---

## Contributing

Contributions are welcome. The most impactful thing you can contribute right now is Film Dictionary terms.

### Contributing Film Dictionary terms

The Film Dictionary lives in `src/data/FilmLanguageDictionary.ts`. Each entry follows this structure:

```typescript
{
  term: "chiaroscuro",
  category: "lighting",
  promptBoost: "dramatic chiaroscuro lighting, deep shadows, single light source, high contrast",
  description: "Strong contrast between light and dark areas",
}
```

Open a PR with new terms. Good candidates: cinematography techniques, animation principles, colour theory terms, director-specific styles.

### Bug reports

Open an issue with:
- macOS version
- Hardware (M1/M2/M3, RAM)
- What happened vs what you expected
- Console logs if available

### Feature requests

Open an issue describing the creator outcome you want, not the technical implementation.

---

## Roadmap

| Phase | Feature | Status |
|---|---|---|
| 0-8 | Core app, panel engine, Film Dictionary, Character Studio, Animatic, Script Reader, Style Vault | Done |
| 6 | Motion layer: cloud clips, video transfer, motion library | Done |
| 10 | Cloud generation (Pro and Studio) | Done |
| 14 | Bundled one-click installer | Done |

---

## Community

- **Help** - write to support@imagginary.com or open an [issue](https://github.com/imagginary/imagginary/issues)
- **Twitter/X** - follow [@imagginaryapp](https://twitter.com/imagginaryapp) for updates
- **imagginary.com** — website and documentation

---

## License

MIT. See [LICENSE](LICENSE).

The panels you generate are yours. Imagginary uses DreamShaper 8 by default, released under a permissive licence for commercial use.

---

*Built for filmmakers. Not for AI enthusiasts.*
