/**
 * Built-in humanistic single-line (monoline) Hershey-style stroke font for InkPlot.
 * Pure TypeScript, zero React or external dependencies.
 *
 * Coordinate system (0..1 vertical unit space, horizontal origin near 0):
 *   capHeight = 0.15
 *   xHeight   = 0.42
 *   baseline  = 0.72
 *   descender = 0.92
 */

export interface FontPoint {
  x: number;
  y: number;
}

export interface HersheyGlyph {
  strokes: FontPoint[][];
  advanceWidth: number;
  entryPoint?: FontPoint;
  exitPoint?: FontPoint;
}

export const HERSHEY_GUIDES = {
  capHeight: 0.15,
  xHeight: 0.42,
  baseline: 0.72,
  descender: 0.92,
} as const;

const CAP = HERSHEY_GUIDES.capHeight; // 0.15
const X = HERSHEY_GUIDES.xHeight; // 0.42
const BASE = HERSHEY_GUIDES.baseline; // 0.72
const DESC = HERSHEY_GUIDES.descender; // 0.92
const MID_X = (X + BASE) / 2; // 0.57
const MID_CAP = (CAP + BASE) / 2; // 0.435

type XY = readonly [number, number];

function pt(x: number, y: number): FontPoint {
  return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) };
}

function poly(coords: readonly XY[]): FontPoint[] {
  return coords.map(([x, y]) => pt(x, y));
}

function cubic(p0: XY, p1: XY, p2: XY, p3: XY, steps = 10): FontPoint[] {
  const out: FontPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const a = mt2 * mt;
    const b = 3 * mt2 * t;
    const c = 3 * mt * t2;
    const d = t2 * t;
    out.push(
      pt(
        a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
        a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]
      )
    );
  }
  return out;
}

function quad(p0: XY, p1: XY, p2: XY, steps = 8): FontPoint[] {
  const out: FontPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push(
      pt(
        mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
        mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]
      )
    );
  }
  return out;
}

/**
 * Elliptical arc in screen coordinates (0 deg = +x right, 90 deg = +y down).
 * Increasing degrees move clockwise; decreasing degrees move counter-clockwise.
 */
function arc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  steps = 14
): FontPoint[] {
  const out: FontPoint[] = [];
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = (endDeg * Math.PI) / 180;
  for (let i = 0; i <= steps; i++) {
    const a = startRad + ((endRad - startRad) * i) / steps;
    out.push(pt(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
  }
  return out;
}

/**
 * Joins contiguous sub-paths into one continuous stroke, removing seam duplicates.
 */
function join(...parts: FontPoint[][]): FontPoint[] {
  const out: FontPoint[] = [];
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      const p = part[i];
      if (out.length > 0) {
        const last = out[out.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) < 1e-3) {
          continue;
        }
      }
      out.push(p);
    }
  }
  return out;
}

/**
 * Tiny diagonal micro-stroke for dots/periods/umlauts so SVG & plotters always render ink.
 */
function dot(cx: number, cy: number): FontPoint[] {
  return [pt(cx - 0.009, cy - 0.011), pt(cx + 0.009, cy + 0.011)];
}

function makeGlyph(
  strokes: FontPoint[][],
  advanceWidth: number,
  entryPoint?: FontPoint,
  exitPoint?: FontPoint
): HersheyGlyph {
  let entry = entryPoint;
  let exit = exitPoint;
  if (!entry && strokes.length > 0 && strokes[0].length > 0) {
    const p = strokes[0][0];
    entry = { x: p.x, y: p.y };
  }
  if (!exit && strokes.length > 0) {
    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = strokes[i];
      if (s.length === 0) continue;
      const last = s[s.length - 1];
      if (last.y >= X - 0.06 && last.y <= DESC + 0.06) {
        exit = { x: last.x, y: last.y };
        break;
      }
    }
    if (!exit) {
      const lastStroke = strokes[strokes.length - 1];
      if (lastStroke.length > 0) {
        const last = lastStroke[lastStroke.length - 1];
        exit = { x: last.x, y: last.y };
      }
    }
  }
  return {
    strokes,
    advanceWidth,
    ...(entry ? { entryPoint: entry } : {}),
    ...(exit ? { exitPoint: exit } : {}),
  };
}

function withUmlaut(base: HersheyGlyph, dotY: number, leftX: number, rightX: number): HersheyGlyph {
  return {
    strokes: [...base.strokes.map((s) => s.map((p) => ({ ...p }))), dot(leftX, dotY), dot(rightX, dotY)],
    advanceWidth: base.advanceWidth,
    ...(base.entryPoint ? { entryPoint: { ...base.entryPoint } } : {}),
    ...(base.exitPoint ? { exitPoint: { ...base.exitPoint } } : {}),
  };
}

function translateStrokes(strokes: readonly (readonly FontPoint[])[], dx: number, dy: number): FontPoint[][] {
  return strokes.map((s) => s.map((p) => pt(p.x + dx, p.y + dy)));
}

// ---------- Base Lowercase Letters (a-z) ----------

const glyphA = makeGlyph(
  [
    join(
      arc(0.20, MID_X, 0.15, 0.15, 322, 24, 14),
      poly([[0.34, 0.62], [0.36, X + 0.01]]),
      cubic([0.36, X + 0.01], [0.35, 0.56], [0.35, 0.68], [0.41, BASE], 8)
    ),
  ],
  0.48,
  pt(0.06, 0.57),
  pt(0.41, BASE)
);

const glyphB = makeGlyph(
  [
    join(
      poly([[0.07, CAP], [0.06, BASE]]),
      poly([[0.06, BASE], [0.07, 0.53]]),
      arc(0.21, MID_X, 0.15, 0.15, 205, 505, 16)
    ),
  ],
  0.45,
  pt(0.06, 0.45),
  pt(0.35, 0.64)
);

const glyphC = makeGlyph(
  [arc(0.20, MID_X, 0.15, 0.15, 322, 42, 14)],
  0.41,
  pt(0.06, 0.57),
  pt(0.31, 0.67)
);

const glyphD = makeGlyph(
  [
    join(
      arc(0.20, MID_X, 0.15, 0.15, 322, 28, 14),
      poly([[0.34, 0.62], [0.36, CAP]]),
      cubic([0.36, CAP], [0.35, 0.46], [0.35, 0.68], [0.41, BASE], 10)
    ),
  ],
  0.48,
  pt(0.06, 0.57),
  pt(0.41, BASE)
);

const glyphE = makeGlyph(
  [
    join(
      poly([[0.06, 0.58], [0.34, 0.55]]),
      arc(0.20, MID_X, 0.15, 0.15, 352, 42, 16)
    ),
  ],
  0.43,
  pt(0.06, 0.58),
  pt(0.32, 0.67)
);

const glyphF = makeGlyph(
  [
    join(
      cubic([0.32, 0.19], [0.27, 0.13], [0.16, 0.14], [0.15, 0.25], 8),
      poly([[0.15, 0.25], [0.14, BASE]])
    ),
    poly([[0.04, 0.43], [0.28, 0.42]]),
  ],
  0.34,
  pt(0.05, 0.43),
  pt(0.28, 0.42)
);

const glyphG = makeGlyph(
  [
    join(
      arc(0.20, MID_X, 0.15, 0.15, 322, 24, 14),
      poly([[0.34, 0.62], [0.36, X + 0.01], [0.35, 0.79]]),
      arc(0.20, 0.79, 0.15, 0.13, 0, 152, 12)
    ),
  ],
  0.45,
  pt(0.06, 0.57),
  pt(0.35, 0.66)
);

const glyphH = makeGlyph(
  [
    join(
      poly([[0.06, CAP], [0.06, BASE]]),
      poly([[0.06, BASE], [0.06, 0.53]]),
      cubic([0.06, 0.53], [0.10, 0.40], [0.29, 0.40], [0.32, 0.52], 10),
      cubic([0.32, 0.52], [0.33, 0.62], [0.32, 0.69], [0.37, BASE], 6)
    ),
  ],
  0.45,
  pt(0.06, 0.50),
  pt(0.37, BASE)
);

const glyphI = makeGlyph(
  [
    cubic([0.09, X + 0.01], [0.09, 0.56], [0.09, 0.69], [0.14, BASE], 6),
    dot(0.095, 0.28),
  ],
  0.22,
  pt(0.09, X + 0.01),
  pt(0.14, BASE)
);

const glyphJ = makeGlyph(
  [
    join(
      poly([[0.18, X + 0.01], [0.18, 0.80]]),
      arc(0.08, 0.80, 0.10, 0.12, 0, 145, 10)
    ),
    dot(0.185, 0.28),
  ],
  0.27,
  pt(0.18, X + 0.01),
  pt(0.18, 0.68)
);

const glyphK = makeGlyph(
  [
    poly([[0.06, CAP], [0.06, BASE]]),
    join(
      poly([[0.32, X + 0.01], [0.07, 0.58]]),
      cubic([0.14, 0.54], [0.22, 0.62], [0.29, 0.69], [0.36, BASE], 6)
    ),
  ],
  0.43,
  pt(0.06, 0.54),
  pt(0.36, BASE)
);

const glyphL = makeGlyph(
  [cubic([0.09, CAP], [0.08, 0.45], [0.08, 0.69], [0.15, BASE], 8)],
  0.22,
  pt(0.08, 0.52),
  pt(0.15, BASE)
);

const glyphM = makeGlyph(
  [
    join(
      poly([[0.05, X + 0.01], [0.05, BASE]]),
      poly([[0.05, BASE], [0.05, 0.52]]),
      cubic([0.05, 0.52], [0.09, 0.40], [0.24, 0.40], [0.27, 0.52], 8),
      poly([[0.27, 0.52], [0.27, BASE]]),
      poly([[0.27, BASE], [0.27, 0.52]]),
      cubic([0.27, 0.52], [0.31, 0.40], [0.46, 0.40], [0.49, 0.52], 8),
      cubic([0.49, 0.52], [0.50, 0.62], [0.49, 0.69], [0.54, BASE], 6)
    ),
  ],
  0.61,
  pt(0.05, X + 0.02),
  pt(0.54, BASE)
);

const glyphN = makeGlyph(
  [
    join(
      poly([[0.06, X + 0.01], [0.06, BASE]]),
      poly([[0.06, BASE], [0.06, 0.52]]),
      cubic([0.06, 0.52], [0.10, 0.40], [0.29, 0.40], [0.32, 0.52], 10),
      cubic([0.32, 0.52], [0.33, 0.62], [0.32, 0.69], [0.37, BASE], 6)
    ),
  ],
  0.45,
  pt(0.06, X + 0.02),
  pt(0.37, BASE)
);

const glyphO = makeGlyph(
  [arc(0.20, MID_X, 0.15, 0.15, 330, -35, 18)],
  0.44,
  pt(0.06, 0.57),
  pt(0.34, 0.50)
);

const glyphP = makeGlyph(
  [
    join(
      poly([[0.06, X + 0.01], [0.06, DESC]]),
      poly([[0.06, DESC], [0.06, 0.52]]),
      arc(0.21, MID_X, 0.15, 0.15, 205, 505, 16)
    ),
  ],
  0.44,
  pt(0.06, 0.48),
  pt(0.35, 0.63)
);

const glyphQ = makeGlyph(
  [
    join(
      arc(0.20, MID_X, 0.15, 0.15, 322, 24, 14),
      poly([[0.34, 0.62], [0.36, X + 0.01], [0.35, DESC], [0.41, 0.85]])
    ),
  ],
  0.46,
  pt(0.06, 0.57),
  pt(0.35, 0.68)
);

const glyphR = makeGlyph(
  [
    join(
      poly([[0.07, X + 0.01], [0.07, BASE]]),
      poly([[0.07, BASE], [0.07, 0.54]]),
      cubic([0.07, 0.54], [0.10, 0.42], [0.21, 0.40], [0.28, 0.45], 8)
    ),
  ],
  0.34,
  pt(0.07, 0.48),
  pt(0.28, 0.45)
);

const glyphS = makeGlyph(
  [
    join(
      cubic([0.32, 0.46], [0.27, 0.40], [0.08, 0.41], [0.07, 0.49], 8),
      cubic([0.07, 0.49], [0.06, 0.56], [0.33, 0.56], [0.33, 0.64], 8),
      cubic([0.33, 0.64], [0.33, 0.73], [0.12, 0.74], [0.05, 0.68], 8)
    ),
  ],
  0.41,
  pt(0.07, 0.67),
  pt(0.32, 0.66)
);

const glyphT = makeGlyph(
  [
    cubic([0.14, 0.23], [0.14, 0.52], [0.13, 0.73], [0.26, 0.71], 10),
    poly([[0.04, 0.43], [0.27, 0.42]]),
  ],
  0.34,
  pt(0.05, 0.43),
  pt(0.26, 0.71)
);

const glyphU = makeGlyph(
  [
    join(
      cubic([0.06, X + 0.01], [0.05, 0.60], [0.07, 0.72], [0.18, BASE], 8),
      cubic([0.18, BASE], [0.28, BASE], [0.32, 0.63], [0.34, X + 0.01], 8),
      cubic([0.34, X + 0.01], [0.34, 0.56], [0.34, 0.68], [0.39, BASE], 6)
    ),
  ],
  0.46,
  pt(0.06, X + 0.02),
  pt(0.39, BASE)
);

const glyphV = makeGlyph(
  [
    join(
      quad([0.04, X + 0.01], [0.11, 0.58], [0.19, BASE], 6),
      quad([0.19, BASE], [0.27, 0.58], [0.34, X + 0.01], 6)
    ),
  ],
  0.41,
  pt(0.04, X + 0.02),
  pt(0.34, X + 0.02)
);

const glyphW = makeGlyph(
  [
    join(
      poly([[0.04, X + 0.01], [0.13, BASE]]),
      poly([[0.13, BASE], [0.25, 0.49]]),
      poly([[0.25, 0.49], [0.36, BASE]]),
      poly([[0.36, BASE], [0.47, X + 0.01]])
    ),
  ],
  0.54,
  pt(0.04, X + 0.02),
  pt(0.47, X + 0.02)
);

const glyphX = makeGlyph(
  [
    quad([0.05, X + 0.01], [0.19, 0.57], [0.33, BASE], 5),
    quad([0.33, X + 0.01], [0.19, 0.57], [0.05, BASE], 5),
  ],
  0.40,
  pt(0.05, X + 0.02),
  pt(0.33, BASE)
);

const glyphY = makeGlyph(
  [
    join(
      cubic([0.05, X + 0.01], [0.06, 0.63], [0.10, 0.72], [0.20, 0.71], 8),
      cubic([0.20, 0.71], [0.29, 0.70], [0.33, 0.58], [0.35, X + 0.01], 8),
      cubic([0.35, X + 0.01], [0.34, 0.76], [0.28, DESC], [0.08, 0.90], 10)
    ),
  ],
  0.43,
  pt(0.05, X + 0.02),
  pt(0.34, 0.66)
);

const glyphZ = makeGlyph(
  [
    poly([
      [0.06, X + 0.02],
      [0.33, X + 0.01],
      [0.05, BASE],
      [0.34, BASE],
    ]),
  ],
  0.41,
  pt(0.06, X + 0.02),
  pt(0.34, BASE)
);

// German sharp s (ß)
const glyphEszett = makeGlyph(
  [
    join(
      cubic([0.06, 0.84], [0.07, 0.56], [0.07, 0.34], [0.10, 0.24], 8),
      cubic([0.10, 0.24], [0.14, 0.13], [0.32, 0.13], [0.34, 0.26], 10),
      cubic([0.34, 0.26], [0.35, 0.36], [0.25, 0.42], [0.18, 0.44], 8),
      cubic([0.18, 0.44], [0.35, 0.45], [0.40, 0.58], [0.34, 0.67], 10),
      cubic([0.34, 0.67], [0.29, 0.74], [0.17, 0.73], [0.13, 0.67], 8)
    ),
  ],
  0.46,
  pt(0.06, 0.72),
  pt(0.35, 0.66)
);

// ---------- Uppercase Letters (A-Z) ----------

const glyphUpperA = makeGlyph(
  [
    poly([[0.04, BASE], [0.25, CAP], [0.46, BASE]]),
    poly([[0.12, 0.53], [0.38, 0.53]]),
  ],
  0.53
);

const glyphUpperB = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    join(
      poly([[0.07, CAP], [0.25, CAP]]),
      arc(0.25, 0.29, 0.14, 0.14, 270, 450, 12),
      poly([[0.25, 0.43], [0.07, 0.43]]),
      poly([[0.07, 0.43], [0.27, 0.43]]),
      arc(0.27, 0.575, 0.16, 0.145, 270, 450, 12),
      poly([[0.27, BASE], [0.07, BASE]])
    ),
  ],
  0.50
);

const glyphUpperC = makeGlyph(
  [arc(0.27, MID_CAP, 0.22, 0.285, 325, 38, 18)],
  0.52
);

const glyphUpperD = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    join(
      poly([[0.07, CAP], [0.21, CAP]]),
      arc(0.21, MID_CAP, 0.23, 0.285, 270, 450, 16),
      poly([[0.21, BASE], [0.07, BASE]])
    ),
  ],
  0.52
);

const glyphUpperE = makeGlyph(
  [
    poly([[0.38, CAP], [0.07, CAP], [0.07, BASE], [0.40, BASE]]),
    poly([[0.07, 0.43], [0.33, 0.43]]),
  ],
  0.47
);

const glyphUpperF = makeGlyph(
  [
    poly([[0.38, CAP], [0.07, CAP], [0.07, BASE]]),
    poly([[0.07, 0.44], [0.33, 0.44]]),
  ],
  0.45
);

const glyphUpperG = makeGlyph(
  [
    join(
      arc(0.27, MID_CAP, 0.22, 0.285, 328, 12, 18),
      poly([[0.48, 0.49], [0.48, 0.46], [0.29, 0.46]])
    ),
  ],
  0.55
);

const glyphUpperH = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    poly([[0.42, CAP], [0.42, BASE]]),
    poly([[0.07, 0.43], [0.42, 0.43]]),
  ],
  0.50
);

const glyphUpperI = makeGlyph(
  [
    poly([[0.13, CAP], [0.13, BASE]]),
    poly([[0.06, CAP], [0.20, CAP]]),
    poly([[0.06, BASE], [0.20, BASE]]),
  ],
  0.27
);

const glyphUpperJ = makeGlyph(
  [
    join(
      poly([[0.31, CAP], [0.31, 0.56]]),
      arc(0.18, 0.56, 0.13, 0.16, 0, 155, 12)
    ),
  ],
  0.40
);

const glyphUpperK = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    poly([[0.42, CAP], [0.08, 0.47]]),
    poly([[0.18, 0.39], [0.44, BASE]]),
  ],
  0.51
);

const glyphUpperL = makeGlyph(
  [poly([[0.07, CAP], [0.07, BASE], [0.39, BASE]])],
  0.45
);

const glyphUpperM = makeGlyph(
  [
    poly([
      [0.06, BASE],
      [0.08, CAP],
      [0.29, 0.54],
      [0.50, CAP],
      [0.52, BASE],
    ]),
  ],
  0.60
);

const glyphUpperN = makeGlyph(
  [
    poly([
      [0.07, BASE],
      [0.07, CAP],
      [0.42, BASE],
      [0.42, CAP],
    ]),
  ],
  0.51
);

const glyphUpperO = makeGlyph(
  [arc(0.27, MID_CAP, 0.22, 0.285, 330, -35, 20)],
  0.56
);

const glyphUpperP = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    join(
      poly([[0.07, CAP], [0.25, CAP]]),
      arc(0.25, 0.305, 0.16, 0.155, 270, 450, 14),
      poly([[0.25, 0.46], [0.07, 0.46]])
    ),
  ],
  0.48
);

const glyphUpperQ = makeGlyph(
  [
    arc(0.27, MID_CAP, 0.22, 0.285, 330, -35, 20),
    quad([0.31, 0.58], [0.41, 0.67], [0.51, 0.76], 6),
  ],
  0.58
);

const glyphUpperR = makeGlyph(
  [
    poly([[0.07, CAP], [0.07, BASE]]),
    join(
      poly([[0.07, CAP], [0.25, CAP]]),
      arc(0.25, 0.30, 0.16, 0.15, 270, 450, 14),
      poly([[0.25, 0.45], [0.07, 0.45]])
    ),
    quad([0.23, 0.45], [0.34, 0.60], [0.43, BASE], 6),
  ],
  0.50
);

const glyphUpperS = makeGlyph(
  [
    join(
      cubic([0.41, 0.23], [0.37, 0.14], [0.11, 0.14], [0.08, 0.27], 10),
      cubic([0.08, 0.27], [0.05, 0.41], [0.43, 0.41], [0.43, 0.57], 10),
      cubic([0.43, 0.57], [0.43, 0.74], [0.14, 0.75], [0.06, 0.64], 10)
    ),
  ],
  0.50
);

const glyphUpperT = makeGlyph(
  [
    poly([[0.04, CAP], [0.44, CAP]]),
    poly([[0.24, CAP], [0.24, BASE]]),
  ],
  0.49
);

const glyphUpperU = makeGlyph(
  [
    join(
      poly([[0.07, CAP], [0.07, 0.53]]),
      arc(0.25, 0.53, 0.18, 0.19, 180, 0, 14),
      poly([[0.43, 0.53], [0.43, CAP]])
    ),
  ],
  0.52
);

const glyphUpperV = makeGlyph(
  [poly([[0.05, CAP], [0.24, BASE], [0.43, CAP]])],
  0.49
);

const glyphUpperW = makeGlyph(
  [
    poly([
      [0.04, CAP],
      [0.16, BASE],
      [0.31, 0.34],
      [0.45, BASE],
      [0.58, CAP],
    ]),
  ],
  0.64
);

const glyphUpperX = makeGlyph(
  [
    poly([[0.06, CAP], [0.42, BASE]]),
    poly([[0.42, CAP], [0.06, BASE]]),
  ],
  0.49
);

const glyphUpperY = makeGlyph(
  [
    poly([[0.05, CAP], [0.24, 0.44], [0.43, CAP]]),
    poly([[0.24, 0.44], [0.24, BASE]]),
  ],
  0.49
);

const glyphUpperZ = makeGlyph(
  [
    poly([
      [0.06, CAP],
      [0.42, CAP],
      [0.06, BASE],
      [0.43, BASE],
    ]),
  ],
  0.50
);

// ---------- Digits (0-9) ----------

const glyph0 = makeGlyph(
  [arc(0.23, MID_CAP, 0.17, 0.285, 330, -35, 18)],
  0.48
);

const glyph1 = makeGlyph(
  [poly([[0.08, 0.27], [0.22, CAP], [0.22, BASE]])],
  0.36
);

const glyph2 = makeGlyph(
  [
    join(
      cubic([0.07, 0.26], [0.11, 0.13], [0.36, 0.13], [0.39, 0.27], 10),
      cubic([0.39, 0.27], [0.41, 0.40], [0.19, 0.54], [0.06, BASE], 10),
      poly([[0.06, BASE], [0.41, BASE]])
    ),
  ],
  0.48
);

const glyph3 = makeGlyph(
  [
    join(
      cubic([0.07, 0.23], [0.13, 0.13], [0.37, 0.14], [0.38, 0.28], 10),
      cubic([0.38, 0.28], [0.39, 0.39], [0.27, 0.42], [0.18, 0.43], 8),
      cubic([0.18, 0.43], [0.36, 0.43], [0.42, 0.55], [0.39, 0.64], 10),
      cubic([0.39, 0.64], [0.34, 0.74], [0.13, 0.74], [0.06, 0.66], 8)
    ),
  ],
  0.48
);

const glyph4 = makeGlyph(
  [
    poly([[0.32, CAP], [0.05, 0.55], [0.42, 0.55]]),
    poly([[0.32, CAP], [0.32, BASE]]),
  ],
  0.48
);

const glyph5 = makeGlyph(
  [
    join(
      poly([[0.38, CAP], [0.10, CAP], [0.08, 0.42]]),
      cubic([0.08, 0.42], [0.16, 0.35], [0.39, 0.38], [0.40, 0.54], 10),
      cubic([0.40, 0.54], [0.41, 0.72], [0.18, 0.75], [0.06, 0.67], 10)
    ),
  ],
  0.48
);

const glyph6 = makeGlyph(
  [
    join(
      cubic([0.36, 0.20], [0.24, 0.12], [0.07, 0.26], [0.06, 0.53], 12),
      arc(0.23, 0.555, 0.17, 0.165, 185, -175, 16)
    ),
  ],
  0.48
);

const glyph7 = makeGlyph(
  [
    poly([[0.06, CAP], [0.40, CAP], [0.17, BASE]]),
    poly([[0.15, 0.45], [0.35, 0.45]]),
  ],
  0.46
);

const glyph8 = makeGlyph(
  [
    join(
      cubic([0.23, 0.42], [0.06, 0.39], [0.07, 0.15], [0.23, CAP], 10),
      cubic([0.23, CAP], [0.39, 0.15], [0.40, 0.39], [0.23, 0.42], 10),
      cubic([0.23, 0.42], [0.03, 0.45], [0.04, 0.72], [0.23, BASE], 10),
      cubic([0.23, BASE], [0.42, 0.72], [0.43, 0.45], [0.23, 0.42], 10)
    ),
  ],
  0.48
);

const glyph9 = makeGlyph(
  [
    join(
      arc(0.23, 0.315, 0.17, 0.165, 20, -345, 16),
      cubic([0.39, 0.35], [0.39, 0.60], [0.25, 0.74], [0.10, 0.70], 10)
    ),
  ],
  0.48
);

// ---------- Exported Glyph Map ----------

export const HERSHEY_GLYPHS: Record<string, HersheyGlyph> = {
  // Space
  ' ': { strokes: [], advanceWidth: 0.32 },

  // Lowercase a-z
  a: glyphA,
  b: glyphB,
  c: glyphC,
  d: glyphD,
  e: glyphE,
  f: glyphF,
  g: glyphG,
  h: glyphH,
  i: glyphI,
  j: glyphJ,
  k: glyphK,
  l: glyphL,
  m: glyphM,
  n: glyphN,
  o: glyphO,
  p: glyphP,
  q: glyphQ,
  r: glyphR,
  s: glyphS,
  t: glyphT,
  u: glyphU,
  v: glyphV,
  w: glyphW,
  x: glyphX,
  y: glyphY,
  z: glyphZ,

  // German lowercase umlauts & Eszett
  ä: withUmlaut(glyphA, 0.29, 0.14, 0.27),
  ö: withUmlaut(glyphO, 0.29, 0.14, 0.27),
  ü: withUmlaut(glyphU, 0.29, 0.14, 0.27),
  ß: glyphEszett,

  // Uppercase A-Z
  A: glyphUpperA,
  B: glyphUpperB,
  C: glyphUpperC,
  D: glyphUpperD,
  E: glyphUpperE,
  F: glyphUpperF,
  G: glyphUpperG,
  H: glyphUpperH,
  I: glyphUpperI,
  J: glyphUpperJ,
  K: glyphUpperK,
  L: glyphUpperL,
  M: glyphUpperM,
  N: glyphUpperN,
  O: glyphUpperO,
  P: glyphUpperP,
  Q: glyphUpperQ,
  R: glyphUpperR,
  S: glyphUpperS,
  T: glyphUpperT,
  U: glyphUpperU,
  V: glyphUpperV,
  W: glyphUpperW,
  X: glyphUpperX,
  Y: glyphUpperY,
  Z: glyphUpperZ,

  // German uppercase umlauts
  Ä: withUmlaut(glyphUpperA, 0.06, 0.18, 0.32),
  Ö: withUmlaut(glyphUpperO, 0.06, 0.19, 0.35),
  Ü: withUmlaut(glyphUpperU, 0.06, 0.18, 0.33),

  // Digits 0-9
  '0': glyph0,
  '1': glyph1,
  '2': glyph2,
  '3': glyph3,
  '4': glyph4,
  '5': glyph5,
  '6': glyph6,
  '7': glyph7,
  '8': glyph8,
  '9': glyph9,

  // Punctuation
  '.': makeGlyph([dot(0.09, 0.70)], 0.20),
  ',': makeGlyph([quad([0.11, 0.68], [0.11, 0.76], [0.06, 0.82], 5)], 0.21),
  '!': makeGlyph([poly([[0.10, CAP], [0.10, 0.58]]), dot(0.10, 0.70)], 0.22),
  '?': makeGlyph(
    [
      join(
        cubic([0.07, 0.25], [0.10, 0.14], [0.34, 0.14], [0.35, 0.27], 10),
        cubic([0.35, 0.27], [0.36, 0.39], [0.20, 0.43], [0.20, 0.56], 8)
      ),
      dot(0.20, 0.70),
    ],
    0.42
  ),
  ':': makeGlyph([dot(0.10, 0.47), dot(0.10, 0.70)], 0.22),
  ';': makeGlyph(
    [dot(0.11, 0.47), quad([0.11, 0.68], [0.11, 0.76], [0.06, 0.82], 5)],
    0.22
  ),
  '-': makeGlyph([poly([[0.05, 0.54], [0.29, 0.54]])], 0.35),
  '–': makeGlyph([poly([[0.04, 0.54], [0.42, 0.54]])], 0.48),
  '—': makeGlyph([poly([[0.04, 0.54], [0.54, 0.54]])], 0.60),
  _: makeGlyph([poly([[0.03, 0.80], [0.43, 0.80]])], 0.47),
  '(': makeGlyph([cubic([0.22, 0.12], [0.06, 0.32], [0.06, 0.64], [0.22, 0.84], 10)], 0.27),
  ')': makeGlyph([cubic([0.06, 0.12], [0.22, 0.32], [0.22, 0.64], [0.06, 0.84], 10)], 0.27),
  '[': makeGlyph([poly([[0.22, 0.12], [0.09, 0.12], [0.09, 0.84], [0.22, 0.84]])], 0.28),
  ']': makeGlyph([poly([[0.06, 0.12], [0.19, 0.12], [0.19, 0.84], [0.06, 0.84]])], 0.28),
  '{': makeGlyph(
    [
      join(
        cubic([0.24, 0.12], [0.12, 0.13], [0.16, 0.44], [0.06, 0.48], 8),
        cubic([0.06, 0.48], [0.16, 0.52], [0.12, 0.83], [0.24, 0.84], 8)
      ),
    ],
    0.30
  ),
  '}': makeGlyph(
    [
      join(
        cubic([0.06, 0.12], [0.18, 0.13], [0.14, 0.44], [0.24, 0.48], 8),
        cubic([0.24, 0.48], [0.14, 0.52], [0.18, 0.83], [0.06, 0.84], 8)
      ),
    ],
    0.30
  ),
  '/': makeGlyph([poly([[0.32, 0.12], [0.06, 0.82]])], 0.38),
  '\\': makeGlyph([poly([[0.06, 0.12], [0.32, 0.82]])], 0.38),
  '|': makeGlyph([poly([[0.12, 0.10], [0.12, 0.86]])], 0.24),

  // Quotes
  "'": makeGlyph([poly([[0.10, 0.16], [0.08, 0.30]])], 0.20),
  '’': makeGlyph([quad([0.11, 0.16], [0.11, 0.24], [0.07, 0.30], 5)], 0.20),
  '‘': makeGlyph([quad([0.11, 0.16], [0.07, 0.22], [0.07, 0.30], 5)], 0.20),
  '"': makeGlyph(
    [
      poly([[0.08, 0.16], [0.07, 0.30]]),
      poly([[0.21, 0.16], [0.20, 0.30]]),
    ],
    0.30
  ),
  '„': makeGlyph(
    [
      quad([0.09, 0.66], [0.09, 0.74], [0.05, 0.80], 4),
      quad([0.21, 0.66], [0.21, 0.74], [0.17, 0.80], 4),
    ],
    0.30
  ),
  '“': makeGlyph(
    [
      quad([0.10, 0.16], [0.06, 0.22], [0.06, 0.30], 4),
      quad([0.22, 0.16], [0.18, 0.22], [0.18, 0.30], 4),
    ],
    0.30
  ),
  '”': makeGlyph(
    [
      quad([0.09, 0.16], [0.09, 0.24], [0.05, 0.30], 4),
      quad([0.21, 0.16], [0.21, 0.24], [0.17, 0.30], 4),
    ],
    0.30
  ),

  // Math & Operators
  '+': makeGlyph(
    [
      poly([[0.06, 0.52], [0.40, 0.52]]),
      poly([[0.23, 0.35], [0.23, 0.69]]),
    ],
    0.47
  ),
  '=': makeGlyph(
    [
      poly([[0.06, 0.45], [0.40, 0.45]]),
      poly([[0.06, 0.59], [0.40, 0.59]]),
    ],
    0.47
  ),
  '*': makeGlyph(
    [
      poly([[0.19, 0.24], [0.19, 0.52]]),
      poly([[0.07, 0.31], [0.31, 0.45]]),
      poly([[0.31, 0.31], [0.07, 0.45]]),
    ],
    0.38
  ),
  '<': makeGlyph([poly([[0.38, 0.36], [0.07, 0.52], [0.38, 0.68]])], 0.46),
  '>': makeGlyph([poly([[0.07, 0.36], [0.38, 0.52], [0.07, 0.68]])], 0.46),
  '·': makeGlyph([dot(0.12, 0.52)], 0.24),
  '×': makeGlyph(
    [
      poly([[0.08, 0.38], [0.36, 0.66]]),
      poly([[0.36, 0.38], [0.08, 0.66]]),
    ],
    0.44
  ),
  '÷': makeGlyph(
    [
      poly([[0.06, 0.52], [0.40, 0.52]]),
      dot(0.23, 0.38),
      dot(0.23, 0.66),
    ],
    0.47
  ),
  '±': makeGlyph(
    [
      poly([[0.06, 0.46], [0.40, 0.46]]),
      poly([[0.23, 0.30], [0.23, 0.62]]),
      poly([[0.06, 0.70], [0.40, 0.70]]),
    ],
    0.47
  ),
  '≈': makeGlyph(
    [
      cubic([0.05, 0.46], [0.14, 0.38], [0.28, 0.54], [0.40, 0.46], 10),
      cubic([0.05, 0.60], [0.14, 0.52], [0.28, 0.68], [0.40, 0.60], 10),
    ],
    0.47
  ),
  '≠': makeGlyph(
    [
      poly([[0.06, 0.45], [0.40, 0.45]]),
      poly([[0.06, 0.59], [0.40, 0.59]]),
      poly([[0.34, 0.32], [0.12, 0.72]]),
    ],
    0.47
  ),
  '≤': makeGlyph(
    [
      poly([[0.38, 0.33], [0.07, 0.47], [0.38, 0.61]]),
      poly([[0.07, 0.71], [0.38, 0.71]]),
    ],
    0.46
  ),
  '≥': makeGlyph(
    [
      poly([[0.07, 0.33], [0.38, 0.47], [0.07, 0.61]]),
      poly([[0.07, 0.71], [0.38, 0.71]]),
    ],
    0.46
  ),
  '^': makeGlyph([poly([[0.07, 0.34], [0.20, 0.16], [0.33, 0.34]])], 0.40),
  '~': makeGlyph([cubic([0.05, 0.52], [0.15, 0.42], [0.27, 0.62], [0.39, 0.52], 10)], 0.45),

  // Special Symbols
  '@': makeGlyph(
    [
      join(
        arc(0.32, 0.50, 0.11, 0.11, 330, -30, 12),
        poly([[0.42, 0.41], [0.41, 0.59]]),
        cubic([0.41, 0.59], [0.49, 0.61], [0.56, 0.51], [0.55, 0.39], 8),
        arc(0.31, 0.46, 0.24, 0.25, 345, 72, 18)
      ),
    ],
    0.62
  ),
  '#': makeGlyph(
    [
      poly([[0.17, 0.20], [0.11, 0.70]]),
      poly([[0.37, 0.20], [0.31, 0.70]]),
      poly([[0.05, 0.37], [0.44, 0.37]]),
      poly([[0.03, 0.55], [0.42, 0.55]]),
    ],
    0.50
  ),
  '%': makeGlyph(
    [
      poly([[0.46, 0.17], [0.10, BASE]]),
      arc(0.15, 0.27, 0.08, 0.09, 0, 360, 12),
      arc(0.41, 0.61, 0.08, 0.09, 0, 360, 12),
    ],
    0.56
  ),
  '&': makeGlyph(
    [
      join(
        cubic([0.45, 0.68], [0.28, 0.56], [0.10, 0.39], [0.12, 0.26], 10),
        cubic([0.12, 0.26], [0.14, 0.14], [0.32, 0.15], [0.31, 0.28], 10),
        cubic([0.31, 0.28], [0.29, 0.40], [0.05, 0.48], [0.06, 0.61], 10),
        cubic([0.06, 0.61], [0.07, 0.74], [0.28, 0.75], [0.45, 0.50], 10)
      ),
    ],
    0.52
  ),
  '€': makeGlyph(
    [
      arc(0.32, MID_CAP, 0.21, 0.275, 325, 38, 16),
      poly([[0.05, 0.38], [0.37, 0.38]]),
      poly([[0.05, 0.50], [0.34, 0.50]]),
    ],
    0.52
  ),
  $: makeGlyph(
    [
      join(
        cubic([0.39, 0.24], [0.34, 0.15], [0.11, 0.15], [0.08, 0.28], 8),
        cubic([0.08, 0.28], [0.06, 0.41], [0.41, 0.41], [0.41, 0.56], 8),
        cubic([0.41, 0.56], [0.41, 0.72], [0.14, 0.73], [0.06, 0.63], 8)
      ),
      poly([[0.24, 0.09], [0.24, 0.79]]),
    ],
    0.48
  ),
  '°': makeGlyph([arc(0.15, 0.23, 0.075, 0.075, 0, 360, 12)], 0.30),
  '§': makeGlyph(
    [
      join(
        cubic([0.33, 0.21], [0.28, 0.12], [0.09, 0.14], [0.09, 0.26], 8),
        cubic([0.09, 0.26], [0.09, 0.37], [0.36, 0.40], [0.35, 0.53], 8),
        cubic([0.35, 0.53], [0.34, 0.65], [0.10, 0.63], [0.09, 0.51], 8),
        cubic([0.09, 0.51], [0.08, 0.40], [0.35, 0.38], [0.35, 0.50], 6)
      ),
      cubic([0.11, 0.62], [0.22, 0.70], [0.32, 0.74], [0.20, 0.84], 8),
    ],
    0.44
  ),
  '²': makeGlyph(
    [
      join(
        cubic([0.05, 0.21], [0.07, 0.13], [0.22, 0.13], [0.23, 0.22], 6),
        cubic([0.23, 0.22], [0.23, 0.29], [0.12, 0.34], [0.05, 0.41], 6),
        poly([[0.05, 0.41], [0.24, 0.41]])
      ),
    ],
    0.30
  ),
  '³': makeGlyph(
    [
      join(
        cubic([0.05, 0.18], [0.09, 0.13], [0.22, 0.14], [0.22, 0.22], 6),
        cubic([0.22, 0.22], [0.22, 0.27], [0.15, 0.28], [0.11, 0.28], 4),
        cubic([0.11, 0.28], [0.22, 0.29], [0.25, 0.36], [0.22, 0.40], 6),
        cubic([0.22, 0.40], [0.18, 0.43], [0.08, 0.43], [0.05, 0.39], 4)
      ),
    ],
    0.30
  ),

  // Arrows
  '→': makeGlyph(
    [
      poly([[0.04, 0.52], [0.54, 0.52]]),
      poly([[0.40, 0.39], [0.54, 0.52], [0.40, 0.65]]),
    ],
    0.60
  ),
  '←': makeGlyph(
    [
      poly([[0.54, 0.52], [0.04, 0.52]]),
      poly([[0.18, 0.39], [0.04, 0.52], [0.18, 0.65]]),
    ],
    0.60
  ),
  '↔': makeGlyph(
    [
      poly([[0.05, 0.52], [0.55, 0.52]]),
      poly([[0.17, 0.40], [0.05, 0.52], [0.17, 0.64]]),
      poly([[0.43, 0.40], [0.55, 0.52], [0.43, 0.64]]),
    ],
    0.62
  ),
  '⇒': makeGlyph(
    [
      poly([[0.04, 0.46], [0.48, 0.46]]),
      poly([[0.04, 0.58], [0.48, 0.58]]),
      poly([[0.38, 0.36], [0.55, 0.52], [0.38, 0.68]]),
    ],
    0.62
  ),
};

const UNKNOWN_GLYPH: HersheyGlyph = makeGlyph(
  [
    poly([
      [0.06, 0.26],
      [0.34, 0.26],
      [0.34, BASE],
      [0.06, BASE],
      [0.06, 0.26],
    ]),
  ],
  0.42
);

const CHAR_ALIASES: Record<string, string> = {
  '\u00A0': ' ',
  '\t': ' ',
  '−': '-',
  '‐': '-',
  '‑': '-',
  '•': '·',
  '…': '.',
  '´': "'",
  '`': "'",
};

/**
 * Looks up a built-in monoline Hershey glyph for any character.
 * Handles German umlauts, diacritic stripping (e.g. é -> e), common typographic
 * aliases, and falls back gracefully to a neat box if an exotic symbol is passed.
 */
export function getFallbackGlyph(char: string): HersheyGlyph {
  if (!char) {
    return HERSHEY_GLYPHS[' '];
  }

  const direct = HERSHEY_GLYPHS[char];
  if (direct) {
    return direct;
  }

  const alias = CHAR_ALIASES[char];
  if (alias && HERSHEY_GLYPHS[alias]) {
    return HERSHEY_GLYPHS[alias];
  }

  // Try stripping diacritics (e.g. é -> e, ç -> c, ñ -> n) while preserving German glyphs already matched above
  const baseChar = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (baseChar.length > 0 && HERSHEY_GLYPHS[baseChar[0]]) {
    // If original had a combining acute/grave/circumflex accent, add a subtle accent mark
    const found = HERSHEY_GLYPHS[baseChar[0]];
    if (baseChar[0] !== char) {
      const isUpper = baseChar[0] === baseChar[0].toUpperCase() && baseChar[0] !== baseChar[0].toLowerCase();
      const accentY = isUpper ? 0.06 : 0.29;
      const cx = found.advanceWidth * 0.44;
      return {
        ...found,
        strokes: [
          ...translateStrokes(found.strokes, 0, 0),
          poly([[cx - 0.04, accentY + 0.03], [cx + 0.05, accentY - 0.03]]),
        ],
      };
    }
    return found;
  }

  return UNKNOWN_GLYPH;
}
