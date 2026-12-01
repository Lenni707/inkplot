# InkPlot — 3D Printer Plotter & G-Code Vibecoding Guide

This guide is a complete, implementation-ready specification for turning any Cartesian or CoreXY 3D printer (Ender 3, Prusa MK3S+/MK4/Mini, Bambu A1, Voron, Klipper/Marlin rigs) into a precision handwriting pen plotter powered directly by **InkPlot**.

InkPlot's rendering engine was purposefully designed so **all output strokes are already exact A4 millimeter polylines**. Adding 3D-printer G-code export and direct USB/Wi-Fi plotting requires **zero changes to the handwriting engine or humanizer** — you only drop in two pure TypeScript engine modules and three small UI additions.

---

## 1. Architecture & Wiring into InkPlot

InkPlot's humanizer produces an array of `RenderedStroke` objects (defined in `src/engine/types.ts`) for each A4 page:

```ts
// Already defined in src/engine/types.ts
export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;

export interface RenderedStroke {
  points: { x: number; y: number }[]; // Exact A4 millimeters: x ∈ [0, 210], y ∈ [0, 297], top-left origin
  widthMm?: number;
  blockId?: string;
  pageIndex: number;
  isUnderline?: boolean;
  isConnector?: boolean;
}
```

### Data Flow

```text
TextBlocks + HandwritingProfile + HumanizerSettings
                      │
                      ▼
       src/engine/humanizer.ts  (existing)
                      │
                      ▼
       RenderedStroke[]  (A4 mm, top-left origin: 0..210 × 0..297)
           │                                   │
           ▼                                   ▼
   src/engine/svgExport.ts            src/engine/gcode.ts  [NEW]
      (existing SVG)                  • Top-left → Bottom-left Y flip
                                      • Pen mount offset & bounds check
                                      • Optional 2-Pass A4 Split (bed Y < 297mm)
                                      • Optional nearest-neighbor & RDP simplify
                                      • Safety filter (blocks heating M-codes)
                                      • Stats & estimated write time
                                               │
                           ┌───────────────────┴───────────────────┐
                           ▼                                       ▼
                 Download .gcode File                 src/engine/printer.ts  [NEW]
               (single or Part 1 & 2)                 • WebSerial (USB Marlin)
                                                      • Moonraker (Klipper Wi-Fi)
                                                      • OctoPrint (Wi-Fi)
```

### Files to Create vs. Update

| File | Action | Responsibility |
| --- | --- | --- |
| `src/engine/gcode.ts` | **Create** | Pure TypeScript G-code compiler, coordinate transform, 2-pass A4 splitter, safety validator, stats |
| `src/engine/printer.ts` | **Create** | `PrinterConnection` interface + WebSerial, Moonraker, and OctoPrint adapters |
| `src/components/PlotterPanel.tsx` | **Create** | Right-inspector tab/panel for plotter settings, stats, live G-code preview, `.gcode` export |
| `src/components/PrinterModal.tsx` | **Create** | Connection modal (USB / Wi-Fi), Z jog test buttons, live print progress, pause/cancel |
| `src/components/A4Canvas.tsx` | **Update** | Optional dashed Printer Bed Boundary overlay + red highlight for out-of-bounds strokes |
| `src/App.tsx` | **Update** | Wire `PlotterConfig` state (persisted in `localStorage`), Header Printer status pill, and panel/modal |

---

## 2. Module 1: `src/engine/gcode.ts` (Movement & G-Code Compiler)

Keep this module **100% pure TypeScript with zero React/DOM imports** so it is trivial to unit-test. You can reuse `rdpSimplify` from `src/engine/geometry.ts`.

### 2.1 TypeScript Interfaces

```ts
import { A4_HEIGHT_MM, A4_WIDTH_MM, type RenderedStroke } from './types';

export interface PlotterConfig {
  /** Printer build plate X width in mm (e.g. 220 Ender 3, 235 Ender 3 S1, 250 Prusa MK4, 180 Prusa Mini) */
  bedWidthMm: number;
  /** Printer build plate Y depth in mm (e.g. 220 Ender 3, 210 Prusa MK4, 256 Bambu A1, 180 Prusa Mini) */
  bedHeightMm: number;

  /**
   * Offset from nozzle (0,0) to pen tip + paper corner alignment (mm).
   * Positive X shifts strokes right; positive Y shifts strokes toward the rear (+Y) of the bed.
   */
  penOffsetX: number;
  penOffsetY: number;

  /** Z height (mm) when pen is lifted clear of the paper (default: 4.0) */
  zUpMm: number;
  /** Z height (mm) when pen tip touches paper with light spring preload (default: 0.5) */
  zDownMm: number;

  /** Drawing feedrate in mm/min (default: 1500 -> F1500 = 25 mm/s) */
  drawFeedrate: number;
  /** Rapid pen-up travel feedrate in mm/min (default: 4000 -> F4000 = 66.7 mm/s) */
  travelFeedrate: number;
  /** Z-axis lift/lower feedrate in mm/min (default: 600 -> F600 = 10 mm/s) */
  zFeedrate: number;

  /** Reorder strokes greedily by nearest neighbor to minimize pen-up travel (default: false = natural reading order) */
  optimizeTravelOrder: boolean;
  /** Optional Ramer-Douglas-Peucker simplification tolerance in mm (default: 0.05; 0 disables) */
  simplifyEpsilonMm: number;

  /** Enable 2-Pass A4 Split Mode when bedHeightMm < 297 */
  splitA4TwoPass: boolean;
  /** Distance from bed front edge (Y=0) to bottom-most plotted line in 2-Pass mode (default: 10 mm) */
  splitAnchorYMm: number;
  /** Optional manual split line in A4 mm from top (0..297); if omitted, auto-picked in an empty line gap */
  splitLineYMm?: number;
  /** Draw tiny 3 mm registration tick marks on the margin edge to help align Pass 2 */
  includeAlignmentMarks: boolean;

  /** Skip strokes outside [0..bedWidthMm, 0..bedHeightMm] instead of emitting unsafe coordinates (default: true) */
  skipOutOfBounds: boolean;

  /** Custom Start & End G-code templates (MUST NEVER contain M104/M109/M140/M190 heating commands) */
  startGcode: string;
  endGcode: string;
}

export interface GcodeStats {
  strokeCount: number;
  skippedStrokeCount: number;
  pointCount: number;
  drawDistanceMm: number;
  travelDistanceMm: number;
  zHopCount: number;
  /** Estimated plotting duration in seconds (feedrates + Z-hops + 15% cornering overhead) */
  estimatedSeconds: number;
  outOfBoundsStrokeIndices: number[];
  boundsMm: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null;
}

export interface GcodeCompileResult {
  gcode: string;
  stats: GcodeStats;
  warnings: string[];
  /** Non-empty if startGcode/endGcode contained forbidden heating commands */
  safetyErrors: string[];
}

export interface SplitGcodeResult {
  /** Exact A4 Y-coordinate (mm from top) where the page was split */
  splitYMm: number;
  /** Exact distance (mm) the user must slide the A4 sheet toward the rear (+Y) before Pass 2 */
  paperShiftYMm: number;
  /** Top half of the A4 page (y_mm <= splitYMm) */
  part1: GcodeCompileResult;
  /** Bottom half of the A4 page (y_mm > splitYMm), re-based for Pass 2 */
  part2: GcodeCompileResult;
}
```

### 2.2 Popular Printer Bed Presets & Safe Defaults

```ts
export const PRINTER_PRESETS = [
  { id: 'ender3', name: 'Creality Ender 3 / V2', bedWidthMm: 220, bedHeightMm: 220 },
  { id: 'ender3-s1', name: 'Creality Ender 3 S1 / Pro', bedWidthMm: 235, bedHeightMm: 235 },
  { id: 'prusa-mk4', name: 'Prusa MK3S+ / MK4', bedWidthMm: 250, bedHeightMm: 210 },
  { id: 'bambu-a1', name: 'Bambu Lab A1 / P1 / X1', bedWidthMm: 256, bedHeightMm: 256 },
  { id: 'prusa-mini', name: 'Prusa MINI+', bedWidthMm: 180, bedHeightMm: 180 },
  { id: 'cr10', name: 'Creality CR-10 / Large Bed', bedWidthMm: 300, bedHeightMm: 300 },
] as const;

export const DEFAULT_START_GCODE = [
  '; === InkPlot Pen Plotter Start G-Code ===',
  '; SAFETY: NO nozzle or bed heating commands!',
  'G21 ; Millimeters',
  'G90 ; Absolute positioning',
  'G0 Z10.0 F600 ; Lift pen clear before homing',
  'G28 ; Home X, Y, Z (remove Z if pen sits lower than nozzle and home manually)',
  '; M420 S1 ; Optional: enable saved mesh bed leveling (uncomment if calibrated)',
  'G0 Z4.0 F600 ; Move to pen-up height',
].join('\n');

export const DEFAULT_END_GCODE = [
  '; === InkPlot Pen Plotter End G-Code ===',
  'G0 Z15.0 F600 ; Lift pen well clear of paper',
  'G0 X0 Y200 F4000 ; Present finished sheet (keep Y <= bedHeightMm)',
  'M84 ; Disable steppers',
].join('\n');

export const DEFAULT_PLOTTER_CONFIG: PlotterConfig = {
  bedWidthMm: 220,
  bedHeightMm: 220,
  penOffsetX: 0,
  penOffsetY: 0,
  zUpMm: 4.0,
  zDownMm: 0.5,
  drawFeedrate: 1500,
  travelFeedrate: 4000,
  zFeedrate: 600,
  optimizeTravelOrder: false,
  simplifyEpsilonMm: 0.05,
  splitA4TwoPass: true, // Auto-enabled because 220 < 297
  splitAnchorYMm: 10,
  includeAlignmentMarks: true,
  skipOutOfBounds: true,
  startGcode: DEFAULT_START_GCODE,
  endGcode: DEFAULT_END_GCODE,
};
```

> **CRITICAL SAFETY RULE — ZERO HEATING COMMANDS**
> Never allow `M104` (set hotend temp), `M109` (wait hotend temp), `M140` (set bed temp), or `M190` (wait bed temp) in generated or user-edited Start/End G-code. Heating the nozzle or bed with a plastic pen holder and paper taped to the build plate can melt mounts, ruin pens, or ignite paper.
>
> Implement a mandatory guard in `src/engine/gcode.ts`:
>
> ```ts
> const FORBIDDEN_HEATING_REGEX = /^\s*(M104|M109|M140|M190)\b/im;
>
> export function findHeatingCommands(gcode: string): string[] {
>   return gcode
>     .split(/\r?\n/)
>     .map((line) => line.replace(/;.*$/, '').trim())
>     .filter((line) => FORBIDDEN_HEATING_REGEX.test(line));
> }
> ```
>
> Block export and printer streaming whenever `findHeatingCommands(fullGcode).length > 0`!

### 2.3 Coordinate Transform (A4 Top-Left → 3D Printer Bottom-Left)

- **InkPlot A4 canvas**: Origin `(0, 0)` is **top-left** of the A4 sheet. `X` goes right `0 → 210 mm`, `Y` goes **down** `0 → 297 mm`.
- **3D printer bed (Marlin / Klipper)**: Origin `(0, 0)` is **front-left** (bottom-left when viewed from above). `X` goes right `0 → bedWidthMm`, `Y` goes **up / toward rear** `0 → bedHeightMm`.

#### Single-Pass Transform (for beds with `bedHeightMm >= 297`, e.g., CR-10 300×300)

```ts
function a4ToPrinterSinglePass(
  pt: { x: number; y: number },
  config: PlotterConfig
): { x: number; y: number } {
  return {
    x: pt.x + config.penOffsetX,
    y: (A4_HEIGHT_MM - pt.y) + config.penOffsetY,
  };
}
```

#### Bed Bounds Validation

Every transformed point `(x, y)` must satisfy:

```ts
function isPointInBounds(x: number, y: number, config: PlotterConfig): boolean {
  return x >= 0 && x <= config.bedWidthMm && y >= 0 && y <= config.bedHeightMm;
}
```

- Check every point of every stroke before emitting G-code.
- Record out-of-bounds stroke indices in `stats.outOfBoundsStrokeIndices` so `A4Canvas.tsx` can paint them red.
- If `config.skipOutOfBounds === true`, omit out-of-bounds strokes from the emitted G-code and increment `stats.skippedStrokeCount` (so the carriage never slams into endstops).

### 2.4 Stroke-to-G-Code Emission Rules

For each valid transformed stroke `pts`:

1. **Skip empty strokes** (`pts.length === 0`).
2. **Single-point dots** (`pts.length === 1`, e.g. periods or `i`/`j` dots):
   - Rapid travel to `(x0, y0)` at `travelFeedrate`
   - Lower pen `G1 Z{zDownMm} F{zFeedrate}`
   - Optional short dwell `G4 P30` (30 ms so gel ink transfers cleanly)
   - Lift pen `G0 Z{zUpMm} F{zFeedrate}`
3. **Multi-point polylines** (`pts.length >= 2`):
   - Rapid travel with pen up: `G0 X{x0} Y{y0} F{travelFeedrate}`
   - Lower pen: `G1 Z{zDownMm} F{zFeedrate}`
   - Emit `G1 X{xi} Y{yi} F{drawFeedrate}` on the first draw segment, then `G1 X{xi} Y{yi}` for subsequent points in the same stroke (skip micro-moves `< 0.02 mm` to avoid Marlin serial buffer stalls).
   - Lift pen: `G0 Z{zUpMm} F{zFeedrate}`
4. Format coordinates with `.toFixed(2)` or `.toFixed(3)` (0.01 mm precision is sharper than stepper microstepping and keeps `.gcode` files compact).

### 2.5 Path Optimization Tips

1. **Natural Reading Order vs. Nearest-Neighbor Reordering (`optimizeTravelOrder`)**:
   - **Natural Order (`false`, default)**: Writes left-to-right, line-by-line, just like a human — great for watching and checking alignment mid-job.
   - **Nearest-Neighbor (`true`)**: Starting from `(0, 0)`, repeatedly pick the unvisited stroke whose **start OR end point** is closest to the current pen position (if the end point is closer, reverse the stroke's points before emitting). Usually cuts pen-up travel distance by **30–55%**.
2. **Polyline Decimation (`simplifyEpsilonMm`)**:
   - Before compiling, run `rdpSimplify(stroke.points, config.simplifyEpsilonMm)` (from `src/engine/geometry.ts`). At `0.05 mm`, curves remain visually indistinguishable from smooth splines while cutting G-code line count by ~40%, preventing Marlin 8-bit/32-bit planner buffer stuttering.

### 2.6 2-Pass A4 Split Mode (Exact Algorithm)

Most home 3D printers have a Y bed depth smaller than A4's `297 mm` height (e.g., Ender 3 = `220 mm`, Prusa MK4 = `210 mm`, Prusa Mini = `180 mm`). **2-Pass A4 Split Mode** solves this cleanly without scaling down your A4 sheet.

#### Physical Paper Geometry

```text
          PASS 1 (Top half: y_mm ∈ [0, splitY])            PASS 2 (Bottom half: y_mm ∈ (splitY, 297])
          ─────────────────────────────────────            ──────────────────────────────────────────
  Y=220 ┌─────────────────────────────────────┐    Y=220 ┌─────────────────────────────────────┐
        │   ╔═══════════════════════════╗     │          │         (Top half overhangs rear)   │
        │   ║  A4 TOP (y_mm = 0)        ║     │          │   ╔═══════════════════════════╗     │
        │   ║  Plotted in Pass 1        ║     │          │   ║  splitY line (aligned!)   ║     │
        │   ║                           ║     │          │   ║  Plotted in Pass 2        ║     │
  Y=10  │ ─ ╠═══════════════════════════╣ ─── │    Y=10  │ ─ ╚═══════════════════════════╝ ─── │
  Y=0   └───║  (Bottom overhangs front) ║─────┘    Y=0   └─────────────────────────────────────┘
            ╚═══════════════════════════╝
        ▲ Taped straightedge rail along X=0               ▲ Slide paper straight BACK (+Y) by
                                                            exact shiftY = 297 - splitY mm!
```

#### Step-by-Step Algorithm (`compileSplitA4Gcode`)

1. **Compute Usable Y Span**:
   - `usableY = config.bedHeightMm - config.splitAnchorYMm - 5` (leave 5 mm rear safety margin).
   - Requirement: `usableY >= A4_HEIGHT_MM / 2` (i.e. `>= 148.5 mm`, so any bed with `bedHeightMm >= 165 mm` — including Ender 3 `220 mm`, Prusa MK4 `210 mm`, and Prusa Mini `180 mm` — works!).
   - *Note for Prusa Mini (`180 × 180`)*: Since A4 width is `210 mm > 180 mm`, warn the user to keep InkPlot margins `>= 15 mm` on each side (text width `<= 180 mm`) and set `penOffsetX = -15`.
2. **Choose Smart Split Line `splitYMm`** (measured in A4 mm from top):
   - Valid range where BOTH halves fit on the bed:
     - `minSplitY = A4_HEIGHT_MM - usableY`
     - `maxSplitY = usableY`
   - If `config.splitLineYMm` is explicitly provided and within `[minSplitY, maxSplitY]`, use it.
   - Otherwise, scan candidate Y values near `148.5 mm` in `0.5 mm` steps inside `[minSplitY, maxSplitY]` and pick the candidate Y that **intersects the fewest strokes** (ideally `0` — right in the blank gap between two lines of handwriting!).
3. **Partition Strokes into Part 1 & Part 2**:
   - For each stroke with bounding box `[sMinY, sMaxY]`:
     - If `sMaxY <= splitYMm` → **Part 1 (Top)**.
     - If `sMinY > splitYMm` → **Part 2 (Bottom)**.
     - If a stroke straddles `splitYMm` (e.g., a tall vertical line or descender):
       - **Clip/split the polyline** at `y = splitYMm` by computing linear segment intersections `t = (splitYMm - p1.y) / (p2.y - p1.y)`, `ix = p1.x + t * (p2.x - p1.x)`, putting the upper sub-polyline in Part 1 and the lower sub-polyline in Part 2.
4. **Coordinate Mapping for Both Passes**:
   - **Pass 1 (Top half: `y_mm ∈ [0, splitYMm]`)**:
     ```ts
     printerX = pt.x + config.penOffsetX;
     printerY = config.splitAnchorYMm + (splitYMm - pt.y) + config.penOffsetY;
     // y_mm = splitYMm maps to Y = splitAnchorYMm (front)
     // y_mm = 0        maps to Y = splitAnchorYMm + splitYMm (rear)
     ```
   - **Physical Slide Between Passes**:
     - `paperShiftYMm = A4_HEIGHT_MM - splitYMm` (e.g., `148.5 mm` if split at midpoint).
     - Keep the left edge of the A4 sheet flush against a taped ruler/straightedge along X, and slide the sheet toward the rear (`+Y`) by exactly `paperShiftYMm` so the bottom edge of the A4 (`y_mm = 297`) now sits at `Y = splitAnchorYMm`.
   - **Pass 2 (Bottom half: `y_mm ∈ (splitYMm, 297]`)**:
     ```ts
     printerX = pt.x + config.penOffsetX;
     printerY = config.splitAnchorYMm + (A4_HEIGHT_MM - pt.y) + config.penOffsetY;
     // y_mm = 297      maps to Y = splitAnchorYMm (front)
     // y_mm = splitYMm maps to Y = splitAnchorYMm + (297 - splitYMm) (matches moved Pass 1 split line!)
     ```
   - **Optional Alignment Marks**: If `includeAlignmentMarks` is true, emit two tiny 3 mm ticks at `x = 3 mm` and `x = A4_WIDTH_MM - 3 mm` on `y = splitYMm` in Pass 1 (at `Y = splitAnchorYMm`), and tell the user to slide the paper back until those ticks align with `Y = splitAnchorYMm + paperShiftYMm` (marked with masking tape on the bed).

### 2.7 Stats & Estimated Write Time Calculator

Track current pen position `(curX, curY)` starting at `(0, 0)`:

```ts
let drawDistanceMm = 0;
let travelDistanceMm = 0;
let zHopCount = 0;

// For each emitted stroke:
// 1. Travel from (curX, curY) -> (pts[0].x, pts[0].y)
travelDistanceMm += Math.hypot(pts[0].x - curX, pts[0].y - curY);
// 2. Pen down + draw segments + pen up
zHopCount += 2; // 1 down + 1 up
for (let i = 1; i < pts.length; i++) {
  drawDistanceMm += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
}
curX = pts[pts.length - 1].x;
curY = pts[pts.length - 1].y;

const zTravelPerHop = Math.abs(config.zUpMm - config.zDownMm);
const drawSec = (drawDistanceMm / config.drawFeedrate) * 60;
const travelSec = (travelDistanceMm / config.travelFeedrate) * 60;
const zSec = ((zHopCount * zTravelPerHop) / config.zFeedrate) * 60;

// 1.15× factor accounts for stepper acceleration/deceleration at tight handwriting corners
const estimatedSeconds = Math.ceil((drawSec + travelSec + zSec) * 1.15);
```

---

## 3. Module 2: `src/engine/printer.ts` (Open Printer Connection Layer)

Design a clean adapter interface so the UI does not care whether the printer is connected over USB (WebSerial), Klipper Wi-Fi (Moonraker), or OctoPrint Wi-Fi.

### 3.1 `PrinterConnection` Interface

```ts
export type PrinterAdapterType = 'webserial' | 'moonraker' | 'octoprint';

export type PrinterState =
  | 'disconnected'
  | 'connecting'
  | 'idle'
  | 'printing'
  | 'paused'
  | 'error';

export interface PrinterStatus {
  state: PrinterState;
  adapter: PrinterAdapterType | null;
  printerName?: string;
  progress: number; // 0..100
  currentLine?: number;
  totalLines?: number;
  message?: string;
}

export type PrinterConnectOptions =
  | { type: 'webserial'; baudRate: 115200 | 250000 }
  | { type: 'moonraker'; baseUrl: string; apiKey?: string } // e.g. http://mainsailos.local:7125
  | { type: 'octoprint'; baseUrl: string; apiKey: string }; // e.g. http://octopi.local

export interface PrinterConnection {
  readonly type: PrinterAdapterType;
  connect(options: PrinterConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * Stream or upload-and-start a compiled G-code program.
   * Must reject immediately if findHeatingCommands(gcode) is non-empty!
   */
  streamGcode(
    gcode: string,
    filename: string,
    onProgress?: (status: PrinterStatus) => void
  ): Promise<void>;
  sendCommand(gcodeLine: string): Promise<string>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(): Promise<void>;
  getStatus(): PrinterStatus;
  onStatusChange(listener: (status: PrinterStatus) => void): () => void;
}
```

### 3.2 Adapter Blueprints

#### Adapter A: WebSerial (USB — Marlin / RepRap / Klipper Serial)

- **Browser API**: `navigator.serial` (Chromium-based browsers: Chrome, Edge, Brave, Arc).
- **Flow**:
  1. Check `'serial' in navigator`; throw a helpful message on Safari/Firefox instructing the user to download `.gcode` or use Chrome/Edge.
  2. `const port = await navigator.serial.requestPort();`
  3. `await port.open({ baudRate: options.baudRate });` (Marlin defaults are `115200` or `250000`).
  4. Pipe `port.readable` through `new TextDecoderStream()` and split incoming chunks on `\n`.
  5. Pipe `new TextEncoderStream()` to `port.writable`.
  6. **Marlin `ok` Handshake Loop** (critical — never blast all lines at once or the controller's 128-byte serial buffer overflows!):
     - Strip `;` comments and blank lines.
     - Before sending each line, check if `paused` (await a resume promise) or `cancelled` (send `G0 Z15 F600` to lift pen safely and abort loop).
     - Write `line + '\n'`.
     - Wait until the reader receives a line starting with `ok` (ignore `echo:busy: processing` lines while long moves complete; timeout after 60 s).
     - Emit `onProgress` every ~10 lines with `progress = (currentLine / totalLines) * 100`.

#### Adapter B: Moonraker (Klipper Wi-Fi)

- **Upload & Start**:
  1. Build `FormData` with `new Blob([gcode], { type: 'text/plain' })` under field `file` (filename e.g. `inkplot_page1.gcode`), `root: 'gcodes'`, `print: 'true'`.
  2. `POST ${baseUrl}/server/files/upload` (optional `X-Api-Key` header if configured).
  3. Alternatively upload with `print: 'false'` and start explicitly via `POST ${baseUrl}/printer/print/start?filename=inkplot_page1.gcode`.
- **Live Status (WebSocket)**:
  - Connect to `ws://${host}/websocket` (or `wss://` if HTTPS).
  - Send JSON-RPC `printer.objects.subscribe` for `{ print_stats: null, virtual_sdcard: null }`.
  - Map `virtual_sdcard.progress * 100` to `PrinterStatus.progress` and `print_stats.state` (`printing`, `paused`, `complete`, `cancelled`, `error`).
- **Control Endpoints**:
  - Single command (for Z jog tests): `POST ${baseUrl}/printer/gcode/script?script=G0%20Z10%20F600`
  - Pause: `POST ${baseUrl}/printer/print/pause`
  - Resume: `POST ${baseUrl}/printer/print/resume`
  - Cancel: `POST ${baseUrl}/printer/print/cancel`

#### Adapter C: OctoPrint (Wi-Fi)

- **Headers**: Every request includes `X-Api-Key: ${options.apiKey}`.
- **Upload & Start**:
  - `POST ${baseUrl}/api/files/local` with `FormData`: `file` (Blob), `select: 'true'`, `print: 'true'`.
- **Live Status (Polling)**:
  - Poll `GET ${baseUrl}/api/job` every 2 seconds while printing; read `progress.completion` and `state`.
- **Control Endpoints**:
  - Single command: `POST ${baseUrl}/api/printer/command` with JSON `{ commands: [gcodeLine] }`
  - Pause / Resume: `POST ${baseUrl}/api/job` with `{ command: 'pause', action: 'pause' | 'resume' }`
  - Cancel: `POST ${baseUrl}/api/job` with `{ command: 'cancel' }`

### 3.3 CORS & Browser Security Notes

1. **WebSerial Secure Context**: `navigator.serial` only works on `https://` or `http://localhost` / `http://127.0.0.1` (both `npm run dev` on `:5173` and Docker on `http://localhost:3000` qualify!). It will NOT work over plain `http://192.168.x.x`.
2. **Moonraker CORS**: Add InkPlot's origin to your printer's `moonraker.conf`:
   ```ini
   [authorization]
   cors_domains:
       http://localhost:3000
       http://localhost:5173
       *.local
   ```
3. **OctoPrint CORS**: In `~/.octoprint/config.yaml`, enable:
   ```yaml
   api:
     allowCrossOrigin: true
   ```
4. **Mixed Content**: If you ever host InkPlot over HTTPS while talking to a local HTTP printer, route printer requests through an nginx reverse proxy location in `nginx.conf` (just like `/proxy/ollama/`).

---

## 4. UI Components to Add Later

### 4.1 Plotter Config Panel (`src/components/PlotterPanel.tsx`)

Add a **"3D Plotter"** tab inside the right Inspector sidebar (alongside Typography/Humanizer/Export):

- **Printer Preset Dropdown**: Quick-fill bed dimensions (`Ender 3 220×220`, `Prusa MK4 250×210`, `Bambu A1 256×256`, `Prusa Mini 180×180`, `CR-10 300×300`, `Custom`).
- **Bed & Offset Inputs**: `Bed Width (mm)`, `Bed Height (mm)`, `Pen Offset X (mm)`, `Pen Offset Y (mm)`.
- **Z Heights & Feedrates**: `Z-Up (mm)`, `Z-Down (mm)`, `Draw Speed (F)`, `Travel Speed (F)`, `Z Speed (F)`.
- **Path & Split Controls**:
  - Toggle: **Show Printer Bed Overlay** on the A4 canvas.
  - Toggle: **Optimize Travel Order** (nearest-neighbor).
  - Toggle: **2-Pass A4 Split Mode** (auto-suggested with badge whenever `bedHeightMm < 297`, displays calculated `splitYMm` and required `paperShiftYMm`).
- **Editable Start / End G-Code**: Collapsible monospace `<textarea>`s with a live **red safety banner** if any `M104`/`M109`/`M140`/`M190` command is typed (disables download/print buttons until removed).
- **Live Stats Card**: Stroke count, pen-down distance (`m`), travel distance (`m`), estimated write time (`mm:ss`), and out-of-bounds warning badge if any strokes fall outside the bed.
- **Collapsible G-Code Preview**: First ~120 lines in monospace font with line count.
- **Export & Print Actions**:
  - Single-pass: **Download `.gcode`** + **Send to Printer**.
  - 2-Pass Split Mode: **Download Part 1 (Top)**, **Download Part 2 (Bottom)**, plus **Plot Part 1** / **Plot Part 2** with inline slide-shift reminder (`Slide paper back by 148.5 mm`).

### 4.2 Printer Bed Boundary Overlay (`src/components/A4Canvas.tsx`)

When **Show Printer Bed Overlay** is toggled on in the A4 canvas SVG/overlay layer:

1. **Map Bed Bounds Back to A4 Coordinates** (inverse of the single-pass transform):
   - Printable A4 X range: `[-penOffsetX, bedWidthMm - penOffsetX]`
   - Printable A4 Y range: `[A4_HEIGHT_MM - bedHeightMm + penOffsetY, A4_HEIGHT_MM + penOffsetY]`
   - Render a subtle **dashed rectangle** (`stroke="#2563eb"`, `strokeDasharray="4 3"`) representing the physical bed footprint relative to the A4 sheet.
   - Anchor a small corner badge at the mapped `(0, 0)` bottom-left printer origin (`Origin (0,0)`).
2. **2-Pass Split Line**: When `splitA4TwoPass` is enabled, draw a horizontal dashed amber guide across the page at `y = splitYMm` labeled `Pass 1 ↑ / Pass 2 ↓ (shift +{paperShiftYMm} mm)`.
3. **Out-of-Bounds Highlight**: For any stroke index in `stats.outOfBoundsStrokeIndices`, render that stroke in bright red (`#ef4444`) with a subtle warning tooltip so the user can adjust margins, pen offset, or enable 2-Pass Split before plotting.

### 4.3 Header Printer Status Pill & Connection Modal (`src/components/PrinterModal.tsx`)

- **Header Pill** (in top toolbar next to Export):
  - Grey dot: `Printer: Offline`
  - Green dot: `Ender 3 (USB)` or `Klipper (Idle)`
  - Animated blue dot: `Plotting 42%`
- **Connection Modal** (opens on pill click):
  - Tabs: **USB (WebSerial)** | **Klipper (Moonraker)** | **OctoPrint**.
  - Connection fields (baud rate selector or Host URL + optional API Key) persisted safely in `localStorage`.
  - **Quick Calibration Controls** (when connected & idle):
    - `Home All (G28)`
    - `Pen Up (Z=${zUpMm})` / `Pen Down (Z=${zDownMm})` / `Air-Test Height (Z=${zDownMm + 10})`
    - `Disable Steppers (M84)`
  - **Active Job Bar**: Progress bar, line counter, **Pause / Resume**, and **Emergency Lift & Cancel**.

---

## 5. Hardware Setup & Safety Checklist

### 1. Use a Spring-Loaded Pen Mount (Strongly Recommended)
- Rigidly zip-tying a pen to a 3D printer hotend works only if your bed is dead-flat to `±0.05 mm`.
- Print or build a **compliant / spring-loaded pen holder** (using a ballpoint pen spring or rubber band allowing `2–4 mm` of vertical compliance).
- **Why**: It absorbs minor bed warp, maintains consistent ink pressure across the whole A4 sheet, and prevents crashing the pen nib into your glass or PEI sheet.

### 2. Z-Offset Calibration Checklist
1. Tape a blank A4 sheet flat to the bed.
2. Home the printer (`G28`) **with the pen removed or lifted higher than the nozzle**.
3. Jog nozzle/carriage to `Z = 10 mm`, then insert your pen into the holder so the tip sits ~2 mm below the nozzle.
4. Slowly step Z down in `0.2 mm` increments until the pen tip **just kisses the paper** and leaves a clean dot (with ~0.5 mm spring compression if spring-loaded). Record this Z height as `zDownMm` (typically `0.5 mm`–`2.0 mm` depending on mount).
5. Set `zUpMm = zDownMm + 3.5` (typically `4.0 mm`–`5.5 mm`) so the nib completely clears any slight paper curl during rapid travels.

### 3. Paper Taping & 2-Pass Alignment Guide
- Use **low-tack painter's tape** on the four corners (keep tape within the outer `5 mm` border so the pen never drags through adhesive).
- Remove bulldog binder clips from the bed edges or verify your pen carriage clears them!
- **For 2-Pass A4 Split Mode**:
  1. Tape a thin straightedge (plastic ruler or folded cardstock strip) permanently along the left edge (`X = 0`) of your bed.
  2. Stick a strip of masking tape parallel to the Y-axis on the bed next to the paper and mark two pencil ticks: one at `Y = splitAnchorYMm` (`10 mm`) and one at `Y = splitAnchorYMm + paperShiftYMm` (e.g., `158.5 mm`).
  3. Tape the A4 sheet flush against the X straightedge with its split line (or top edge) registered to Pass 1, run **Part 1**.
  4. Peel corner tape, slide the sheet straight back along the X straightedge until the Pass 1 registration mark lines up with the second tape tick (`+paperShiftYMm`), re-tape corners, and run **Part 2**.

### 4. Mandatory Dry-Run Safety Test (`Z + 10 mm`)
Before plotting on real paper for the first time with a new config:
1. Temporarily add `+10 mm` to both `zDownMm` and `zUpMm` (e.g., `zDownMm = 10.5`, `zUpMm = 14.0`).
2. Run the job and watch the pen **air-plot 10 mm above the bed**:
   - Confirm X/Y directions match the A4 orientation (not mirrored or rotated).
   - Confirm the carriage stays comfortably inside all bed limits and clears all clips/cables.
   - Confirm neither nozzle nor bed heats up.
3. Restore your real `zDownMm` / `zUpMm` and plot!

---

## 6. Ready-to-Paste Vibecode Prompts

When you are ready to implement this later, copy and paste these three prompts one at a time into your AI coding assistant:

### Prompt 1 — Build `src/engine/gcode.ts` + Tests
> Read `3D_PRINTER_GUIDE.md` (Sections 1 & 2) and `src/engine/types.ts` + `src/engine/geometry.ts`.
> Create `src/engine/gcode.ts` as a pure, zero-React TypeScript module implementing:
> 1. All types & presets (`PlotterConfig`, `GcodeStats`, `GcodeCompileResult`, `SplitGcodeResult`, `PRINTER_PRESETS`, `DEFAULT_PLOTTER_CONFIG`, safe `DEFAULT_START_GCODE`/`DEFAULT_END_GCODE`).
> 2. `findHeatingCommands(gcode)` safety guard blocking `M104`, `M109`, `M140`, `M190`.
> 3. `compileGcode(strokes, config)` with A4 top-left → printer bottom-left Y-flip, `penOffsetX/Y`, optional `rdpSimplify`, optional nearest-neighbor stroke ordering, bed bounds checking, single-point dot dab handling, and accurate `GcodeStats` (draw/travel distance, Z-hops, estimated seconds).
> 4. `compileSplitA4Gcode(strokes, config)` implementing the 2-Pass A4 Split algorithm (auto gap split-line detection, polyline clipping at `splitYMm`, Pass 1 & Pass 2 Y re-basing, optional alignment ticks).
> Add a `downloadGcode(gcode, filename)` helper and verify `npm run build` passes cleanly.

### Prompt 2 — Add Plotter UI Panel & Canvas Bed Boundary Overlay
> Read `3D_PRINTER_GUIDE.md` (Section 4.1 & 4.2) and inspect `src/App.tsx`, `src/components/A4Canvas.tsx`, and `src/engine/storage.ts`.
> 1. Persist `PlotterConfig` in `localStorage` via `src/engine/storage.ts`.
> 2. Create `src/components/PlotterPanel.tsx` and wire it as a "3D Plotter" tab in the right Inspector panel with printer presets, bed/offset/Z/feedrate inputs, editable Start/End G-code with live red heating-command safety warnings, 2-Pass A4 Split toggle + shift instructions, live stats readout, collapsible G-code preview, and `.gcode` download buttons (single-pass or Part 1 & Part 2).
> 3. Update `src/components/A4Canvas.tsx` to render an optional dashed Printer Bed Boundary overlay (with `(0,0)` origin badge and 2-Pass split line) and highlight any out-of-bounds strokes in red.
> Verify `npm run build` passes cleanly with zero TypeScript errors.

### Prompt 3 — Add `src/engine/printer.ts` & Header Connection Modal
> Read `3D_PRINTER_GUIDE.md` (Sections 3 & 4.3).
> 1. Create `src/engine/printer.ts` implementing the `PrinterConnection` interface and three adapters: `WebSerialPrinter` (USB with Marlin `ok` handshake flow control), `MoonrakerPrinter` (Klipper upload + WebSocket status + pause/resume/cancel), and `OctoPrintPrinter` (API key upload + job polling + pause/resume/cancel). Enforce `findHeatingCommands(gcode)` before streaming any job.
> 2. Create `src/components/PrinterModal.tsx` with tabs for USB / Moonraker / OctoPrint, connection settings, Z-calibration jog buttons (`G28`, `Pen Up`, `Pen Down`, `Air-Test Z+10`, `M84`), and live job progress with Pause/Resume/Cancel.
> 3. Add a compact Printer Status Pill to the header bar in `src/App.tsx` that opens `PrinterModal` and connects the "Send to Printer" button in `PlotterPanel.tsx`.
> Verify `npm run build` passes cleanly.
