# InkPlot — Personal Handwriting Studio

**InkPlot** is a local-first web studio that captures your personal handwriting as clean single-line (monoline) vector strokes, synthesizes realistic organic A4 handwritten sheets with a deterministic Humanizer engine, assists with scanned worksheets via a hybrid local + cloud AI pipeline, and exports crisp `210mm × 297mm` SVGs ready for printing or 3D-printer pen plotting.

> **Looking for 3D Printer G-Code & USB/Wi-Fi plotting?**
> See the dedicated, vibecode-ready technical guide in **[`3D_PRINTER_GUIDE.md`](./3D_PRINTER_GUIDE.md)**.

---

## Key Features

- **Handwriting Vault & Stroke Recorder**: Record your own characters (`A–Z`, `a–z`, `0–9`, German `ä ö ü ß`, punctuation, ligatures, and whole words) with multiple variants per glyph, live Catmull-Rom smoothing, and a built-in single-line Hershey fallback font so everything works immediately out of the box.
- **Organic Humanizer Engine**: Deterministic seed-based natural variations — sinusoidal baseline wave, subtle line slope, per-character slant/scale/kerning variance, 2D Simplex noise stroke morphing, cursive cubic-Bézier connectors, end-of-line squeeze, and margin wander.
- **True-to-Scale A4 Canvas & SVG Export**: `Liniert`, `Kariert`, `Blank`, and `Scan` paper modes with 4-corner perspective rectification for phone photos of worksheets, multiple pen presets (Blue Gel, Black Fineliner, Royal Fountain), and exact `210mm × 297mm` vector SVG export.
- **Rebalanced Hybrid AI Worksheet Assistant & Smart Hybrid (`Auto`) Placement**:
  1. **Stage 1 (Local Vision OCR)**: 100% local (zero image uploads to the cloud). Scans the entire page to extract every task and sub-task (`box_2d`, `kind: 'text' | 'math'`), and automatically routes each item to `Worksheet` vs `External Sheet` (with 1-click overrides in the OCR Review modal).
  2. **Stage 2 (Google Gemini — Solver, Humanizer & Designer)**: Solves and designs both surfaces together in one coherent call — factual & step-by-step math solving, natural student phrasing matching your Writing Style profile, exact millimeter box-fitting on the worksheet (with automatic `→ s. Extrablatt` overflow pointers when a solution won't fit), and full multi-page A4 sheet layout for external tasks.
  3. **Stage 3 (Local Mistral — Optional Light Polish)**: Fast, toggleable final personal-voice tweak across both surfaces with consistent student voice that strictly preserves layout, surface routing, math expressions, and millimeter box budgets — **off by default** for instant 2-stage M1 16GB performance!
  4. **Synced Multi-Page A4 Canvas**: Renders `Page 1 · Worksheet` alongside `Page 2+ · External (Liniert/Kariert)` in one project, with per-page paper modes and accurate `210mm × 297mm` SVG export.

---

## Quick Start

### Option A: Docker (Recommended on Apple Silicon M1 16GB)

Runs InkPlot as an ultra-lightweight `nginx:1.27-alpine` container (`< 256 MB` RAM) with built-in CORS-free reverse proxies to your native macOS Metal AI servers and runtime server-side Gemini key proxying:

```bash
docker compose up --build -d
```

Open **[http://localhost:3000](http://localhost:3000)**.

For hot-reload development inside Docker:

```bash
docker compose --profile dev up
# Open http://localhost:5173
```

### Option B: Local Node.js Development

Requires Node.js 20+ (22 recommended):

```bash
npm install
npm run dev
```

Open **[http://localhost:5173](http://localhost:5173)**.

Production build check:

```bash
npm run build
```

---

## Secure API Key Setup (`.env.local`)

InkPlot keeps your Google Gemini API key **out of git, out of Docker images, out of browser JavaScript bundles, and out of `localStorage`**:

1. Copy `.env.example` to `.env.local` (if it doesn't already exist) and lock down file permissions:
   ```bash
   cp -n .env.example .env.local
   chmod 600 .env.local
   ```
2. Add your key from [Google AI Studio](https://aistudio.google.com/apikey) to `.env.local`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   ```
3. Start InkPlot with either `npm run dev` or `docker compose up --build -d`.

### How It Stays Secure

- **Never committed to Git**: `.env.local` is explicitly ignored in `.gitignore` (only `.env.example` is tracked).
- **Never baked into Docker images**: `.env.local` is excluded via `.dockerignore`. At container startup, `docker-compose.yml` mounts the variable at runtime via `env_file` (or your shell's `GEMINI_API_KEY`) and `nginx.conf.template` renders the proxy config in memory/container runtime.
- **Never sent to the browser**: No `VITE_` prefix is used. Both the Vite dev server and the Nginx Docker container expose:
  - `GET /api/env-status` → returns only `{"hasServerGeminiKey": true|false}` (never the key).
  - `POST /proxy/gemini/...` → injects `x-goog-api-key` server-side when forwarding requests to `https://generativelanguage.googleapis.com/`.
- **Optional override**: You can still paste a temporary key directly in **AI Assistant → Settings** if you prefer; when left blank, InkPlot automatically uses the secure server-side `/proxy/gemini/` proxy.

---

## Apple Silicon M1 16GB Local AI Setup Guide

### Why Run AI Natively on macOS Metal (Not Inside Docker)?

Docker Desktop on macOS runs Linux containers inside a virtual machine **without direct Apple Metal GPU passthrough**. Running LLMs/VLMs inside Docker falls back to slow CPU inference and consumes extra VM memory.

Instead, InkPlot uses the optimal M1 16GB split:
- **InkPlot UI** runs in Docker (`mem_limit: 256m`, native `linux/arm64`) — leaving **~15.7 GB of unified memory free**.
- **Local AI models** run **natively on macOS** with full Apple Metal GPU acceleration (`Ollama`, `llama.cpp`, or `LM Studio`).
- InkPlot's `nginx.conf.template` bridges directly to `host.docker.internal` via CORS-free proxy paths (`/proxy/ollama/`, `/proxy/llama/`, `/proxy/lmstudio/`) with `25 MB` upload limits and `300 s` timeouts, plus `/proxy/gemini/` for server-side Gemini key injection.

### Recommended Models for 16GB Unified Memory

| Pipeline Stage | Role | Recommended Quantized Models | Approx. RAM |
| --- | --- | --- | --- |
| **Stage 1 (Local)** | Worksheet Vision OCR (`text` + `math` + `box_2d`) | `qwen2.5vl:3b` (fastest) or `qwen2.5vl:7b` (best accuracy) | ~2.5 GB / ~5.5 GB |
| **Stage 2 (Cloud)** | Solver, Math, Humanizer, Box-Fitter & Sheet Designer | Google Gemini (`gemini-2.5-flash` via `.env.local` proxy) | 0 GB local |
| **Stage 3 (Local, Optional)** | Light Personal-Voice Polish *(Off by default)* | `ministral:8b` or `mistral:7b-instruct-q4_K_M` | ~4.5–5.5 GB *(0 GB when off)* |

### Critical M1 16GB Memory Tuning (Avoid Swapping!)

With **Stage 3 off by default**, only your Stage 1 Vision model ever needs to load in RAM — making the default 2-stage flow fast and effortless on 16 GB. If you enable the optional **Stage 3 Local Mistral Polish**, configure your local server to **keep only 1 model loaded at a time** (and keep **M1 Memory Saver** enabled in InkPlot's AI Settings) so Stage 1 and Stage 3 don't trigger macOS swap pressure:

#### Option 1: Ollama (Easiest)

1. Install Ollama natively for macOS (`brew install --cask ollama` or [ollama.com](https://ollama.com)).
2. Pull the recommended models:
   ```bash
   ollama pull qwen2.5vl:7b     # or qwen2.5vl:3b for faster OCR
   ollama pull ministral:8b     # optional: only needed if you toggle Stage 3 ON
   ```
3. Set M1 16GB memory & CORS environment variables before starting Ollama:
   ```bash
   # If launching Ollama from Terminal:
   OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_KEEP_ALIVE=2m OLLAMA_ORIGINS="*" ollama serve

   # Or persist for the macOS Ollama menu-bar app (then restart Ollama):
   launchctl setenv OLLAMA_MAX_LOADED_MODELS 1
   launchctl setenv OLLAMA_KEEP_ALIVE 2m
   launchctl setenv OLLAMA_ORIGINS "*"
   ```

#### Option 2: `llama.cpp` (`llama-server` with Metal)

```bash
brew install llama.cpp

# Example: launch OpenAI-compatible server on port 8080 with Metal GPU layers
llama-server \
  -hf unsloth/Qwen2.5-VL-7B-Instruct-GGUF:Q4_K_M \
  --port 8080 \
  --ctx-size 4096 \
  -ngl 99
```

*(With `llama-server`, you only need Stage 1 loaded for the default 2-stage flow. If you enable Stage 3, switch the loaded model between Stage 1 and Stage 3, or point Stage 1 and Stage 3 to two different ports/servers if you run smaller 3B/4B models.)*

#### Option 3: LM Studio

1. Download a Q4_K_M quant of **Qwen2.5-VL-7B** (or **3B**) — plus optionally **Ministral-8B** (or **Mistral-7B-Instruct**) if you want Stage 3 polish.
2. Open the **Developer / Local Server** tab, start the server on port `1234`, and enable **CORS** (plus **Auto-evict previous model** to protect 16GB RAM).

### Connecting InkPlot to Your Local Server

In InkPlot's **AI Assistant → Settings**, choose the matching preset:

| Backend | Running via `npm run dev` (Direct) | Running via Docker `localhost:3000` (CORS-free Proxy) |
| --- | --- | --- |
| **Ollama** | `http://localhost:11434/v1` *(needs `OLLAMA_ORIGINS=*`)* | `/proxy/ollama/v1` *(works even without CORS config!)* |
| **llama.cpp** | `http://localhost:8080/v1` | `/proxy/llama/v1` |
| **LM Studio** | `http://localhost:1234/v1` | `/proxy/lmstudio/v1` |

---

## Project Structure

```text
inkplot/
├── .env.example            # Template for GEMINI_API_KEY (safe to commit)
├── .env.local              # Your local GEMINI_API_KEY (chmod 600, gitignored & dockerignored)
├── Dockerfile              # Multi-stage node:22-alpine -> nginx:1.27-alpine (arm64/amd64)
├── docker-compose.yml      # Runs on localhost:3000 with 256m RAM cap, runtime .env.local & dev profile
├── nginx.conf.template     # Runtime envsubst template: /api/env-status, /proxy/gemini/, local AI proxies
├── 3D_PRINTER_GUIDE.md     # Complete spec & vibecode prompts for G-code & 3D printer plotting
├── src/
│   ├── engine/             # Pure TypeScript modules (types, geometry, perspective, hersheyFont,
│   │                       #   humanizer, aiPipeline, svgExport, storage)
│   ├── components/         # React UI (A4Canvas, GlyphVault, AiPipelineDrawer, OcrReviewModal, etc.)
│   └── App.tsx             # Main studio layout & state
└── package.json
```

---

## Next Step: 3D Printer Plotting

InkPlot's engine already generates strokes in exact A4 millimeters (`0..210` X, `0..297` Y). Whenever you are ready to hook up a 3D printer with a pen mount, open **[`3D_PRINTER_GUIDE.md`](./3D_PRINTER_GUIDE.md)** — it includes exact TypeScript interfaces, safe non-heating G-code templates, the 2-Pass A4 Split algorithm for `220×220` beds, WebSerial / Moonraker / OctoPrint blueprints, and 3 copy-paste vibecode prompts.
