# InkPlot — Personal Handwriting Studio

**InkPlot** is a local-first web studio that captures your personal handwriting as clean single-line (monoline) vector strokes, synthesizes realistic organic A4 handwritten sheets with a deterministic Humanizer engine, assists with scanned worksheets via a hybrid local + cloud AI pipeline, and exports crisp `210mm × 297mm` SVGs ready for printing or 3D-printer pen plotting.

> **Looking for 3D Printer G-Code & USB/Wi-Fi plotting?**
> See the dedicated, vibecode-ready technical guide in **[`3D_PRINTER_GUIDE.md`](./3D_PRINTER_GUIDE.md)**.

---

## Key Features

- **Handwriting Vault & Stroke Recorder**: Record your own characters (`A–Z`, `a–z`, `0–9`, German `ä ö ü ß`, punctuation, ligatures, and whole words) with multiple variants per glyph, live Catmull-Rom smoothing, and a built-in single-line Hershey fallback font so everything works immediately out of the box.
- **Organic Humanizer Engine**: Deterministic seed-based natural variations — sinusoidal baseline wave, subtle line slope, per-character slant/scale/kerning variance, 2D Simplex noise stroke morphing, cursive cubic-Bézier connectors, end-of-line squeeze, and margin wander.
- **True-to-Scale A4 Canvas & SVG Export**: `Liniert`, `Kariert`, `Blank`, and `Scan` paper modes with 4-corner perspective rectification for phone photos of worksheets, multiple pen presets (Blue Gel, Black Fineliner, Royal Fountain), and exact `210mm × 297mm` vector SVG export.
- **3-Stage Hybrid AI Worksheet Assistant**:
  1. **Stage 1 (Local Vision OCR)**: Extracts tasks & bounding boxes from scanned worksheets locally (privacy-first, zero image uploads to the cloud).
  2. **Stage 2 (Cloud Reasoning — Gemini)**: Solves the extracted text questions using your own Gemini API key.
  3. **Stage 3 (Local Humanization)**: Rewrites answers locally into your personal student/handwritten voice, then places them onto the A4 canvas.

---

## Quick Start

### Option A: Docker (Recommended on Apple Silicon M1 16GB)

Runs InkPlot as an ultra-lightweight `nginx:1.27-alpine` container (`< 256 MB` RAM) with built-in CORS-free reverse proxies to your native macOS Metal AI servers:

```bash
docker compose up -d --build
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

## Apple Silicon M1 16GB Local AI Setup Guide

### Why Run AI Natively on macOS Metal (Not Inside Docker)?

Docker Desktop on macOS runs Linux containers inside a virtual machine **without direct Apple Metal GPU passthrough**. Running LLMs/VLMs inside Docker falls back to slow CPU inference and consumes extra VM memory.

Instead, InkPlot uses the optimal M1 16GB split:
- **InkPlot UI** runs in Docker (`mem_limit: 256m`, native `linux/arm64`) — leaving **~15.7 GB of unified memory free**.
- **Local AI models** run **natively on macOS** with full Apple Metal GPU acceleration (`Ollama`, `llama.cpp`, or `LM Studio`).
- InkPlot's `nginx.conf` bridges directly to `host.docker.internal` via CORS-free proxy paths (`/proxy/ollama/`, `/proxy/llama/`, `/proxy/lmstudio/`) with `25 MB` upload limits and `300 s` timeouts.

### Recommended Models for 16GB Unified Memory

| Pipeline Stage | Role | Recommended Quantized Models | Approx. RAM |
| --- | --- | --- | --- |
| **Stage 1 (Local)** | Worksheet Vision OCR | `qwen2.5vl:3b` (fastest) or `qwen2.5vl:7b` (best accuracy) | ~2.5 GB / ~5.5 GB |
| **Stage 2 (Cloud)** | Reasoning & Solutions | Google Gemini (`gemini-2.5-flash` via API key) | 0 GB local |
| **Stage 3 (Local)** | Personal Style Rewrite | `ministral:8b` or `mistral:7b-instruct-q4_K_M` | ~4.5–5.5 GB |

### Critical M1 16GB Memory Tuning (Avoid Swapping!)

If Stage 1 (Vision) and Stage 3 (Text) stay loaded in RAM simultaneously, peak usage can exceed 11–12 GB and trigger macOS swap pressure. Configure your local server to **keep only 1 model loaded at a time** (and keep **M1 Memory Saver** enabled in InkPlot's AI Settings):

#### Option 1: Ollama (Easiest)

1. Install Ollama natively for macOS (`brew install --cask ollama` or [ollama.com](https://ollama.com)).
2. Pull the recommended models:
   ```bash
   ollama pull qwen2.5vl:7b     # or qwen2.5vl:3b for faster OCR
   ollama pull ministral:8b     # or mistral:7b-instruct-q4_K_M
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

*(With `llama-server`, switch the loaded model between Stage 1 and Stage 3, or point Stage 1 and Stage 3 to two different ports/servers if you run smaller 3B/4B models.)*

#### Option 3: LM Studio

1. Download a Q4_K_M quant of **Qwen2.5-VL-7B** (or **3B**) and **Ministral-8B** (or **Mistral-7B-Instruct**).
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
├── Dockerfile              # Multi-stage node:22-alpine -> nginx:1.27-alpine (arm64/amd64)
├── docker-compose.yml      # Runs on localhost:3000 with 256m RAM cap + optional dev profile
├── nginx.conf              # SPA routing, gzip, 25M upload limit, /proxy/{llama,ollama,lmstudio}/
├── 3D_PRINTER_GUIDE.md     # Complete spec & vibecode prompts for G-code & 3D printer plotting
├── src/
│   ├── engine/             # Pure TypeScript modules (types, geometry, perspective, hersheyFont,
│   │                       #   humanizer, aiPipeline, svgExport, storage)
│   ├── components/         # React UI (A4Canvas, GlyphVault, AiAssistant, Inspector, etc.)
│   └── App.tsx             # Main studio layout & state
└── package.json
```

---

## Next Step: 3D Printer Plotting

InkPlot's engine already generates strokes in exact A4 millimeters (`0..210` X, `0..297` Y). Whenever you are ready to hook up a 3D printer with a pen mount, open **[`3D_PRINTER_GUIDE.md`](./3D_PRINTER_GUIDE.md)** — it includes exact TypeScript interfaces, safe non-heating G-code templates, the 2-Pass A4 Split algorithm for `220×220` beds, WebSerial / Moonraker / OctoPrint blueprints, and 3 copy-paste vibecode prompts.
