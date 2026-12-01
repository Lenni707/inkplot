/**
 * Pure geometry, curve smoothing, glyph normalization, seeded PRNG,
 * and 2D Simplex noise utilities for InkPlot.
 * Zero React or DOM dependencies.
 */

export interface Pt {
  x: number;
  y: number;
  t?: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface GlyphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface GlyphGuides {
  capHeight: number;
  xHeight: number;
  baseline: number;
  descender: number;
}

export interface NormalizedGlyph {
  strokes: Pt[][];
  bounds: GlyphBounds;
  advanceWidth: number;
  entryPoint?: Point2D;
  exitPoint?: Point2D;
}

export const DEFAULT_GLYPH_GUIDES: Readonly<GlyphGuides> = {
  capHeight: 0.15,
  xHeight: 0.42,
  baseline: 0.72,
  descender: 0.92,
};

function dist(a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.hypot(dx, dy);
}

/**
 * Deduplicates consecutive points closer than `minDist` while preserving endpoints.
 */
function deduplicatePoints(points: readonly Pt[], minDist = 1e-5): Pt[] {
  if (points.length <= 1) {
    return points.map((p) => (p.t !== undefined ? { x: p.x, y: p.y, t: p.t } : { x: p.x, y: p.y }));
  }
  const out: Pt[] = [points[0].t !== undefined ? { x: points[0].x, y: points[0].y, t: points[0].t } : { x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    if (dist(prev, curr) >= minDist || i === points.length - 1) {
      if (i === points.length - 1 && dist(prev, curr) < minDist && out.length > 1) {
        out[out.length - 1] = curr.t !== undefined ? { x: curr.x, y: curr.y, t: curr.t } : { x: curr.x, y: curr.y };
      } else {
        out.push(curr.t !== undefined ? { x: curr.x, y: curr.y, t: curr.t } : { x: curr.x, y: curr.y });
      }
    }
  }
  return out;
}

/**
 * Gentle centripetal Catmull-Rom spline smoothing (alpha = 0.5) for recorded strokes.
 * Preserves start and end points and avoids cusps/overshoots on sharp turns.
 */
export function catmullRomSmooth(
  points: readonly Pt[],
  subdivisionsPerSegment = 4,
  alpha = 0.5
): Pt[] {
  const clean = deduplicatePoints(points);
  if (clean.length <= 2 || subdivisionsPerSegment <= 1) {
    return clean;
  }

  const n = clean.length;
  // Phantom control points by linear reflection at both ends
  const pStart: Pt = {
    x: 2 * clean[0].x - clean[1].x,
    y: 2 * clean[0].y - clean[1].y,
  };
  const pEnd: Pt = {
    x: 2 * clean[n - 1].x - clean[n - 2].x,
    y: 2 * clean[n - 1].y - clean[n - 2].y,
  };

  const extended: Pt[] = [pStart, ...clean, pEnd];
  const result: Pt[] = [];

  const getNextKnot = (ti: number, a: Point2D, b: Point2D): number => {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    return ti + Math.pow(Math.max(d, 1e-6), alpha);
  };

  for (let i = 1; i < extended.length - 2; i++) {
    const p0 = extended[i - 1];
    const p1 = extended[i];
    const p2 = extended[i + 1];
    const p3 = extended[i + 2];

    const t0 = 0;
    const t1 = getNextKnot(t0, p0, p1);
    const t2 = getNextKnot(t1, p1, p2);
    const t3 = getNextKnot(t2, p2, p3);

    const steps = i === extended.length - 3 ? subdivisionsPerSegment : subdivisionsPerSegment - 1;

    for (let s = 0; s <= steps; s++) {
      const u = s / subdivisionsPerSegment;
      const t = t1 + u * (t2 - t1);

      const lerpPt = (a: Point2D, b: Point2D, ta: number, tb: number, tt: number): Point2D => {
        const denom = tb - ta;
        if (Math.abs(denom) < 1e-9) {
          return { x: a.x, y: a.y };
        }
        const w1 = (tb - tt) / denom;
        const w2 = (tt - ta) / denom;
        return {
          x: w1 * a.x + w2 * b.x,
          y: w1 * a.y + w2 * b.y,
        };
      };

      const a1 = lerpPt(p0, p1, t0, t1, t);
      const a2 = lerpPt(p1, p2, t1, t2, t);
      const a3 = lerpPt(p2, p3, t2, t3, t);

      const b1 = lerpPt(a1, a2, t0, t2, t);
      const b2 = lerpPt(a2, a3, t1, t3, t);

      const c = lerpPt(b1, b2, t1, t2, t);

      if (p1.t !== undefined && p2.t !== undefined) {
        result.push({ x: c.x, y: c.y, t: p1.t + u * (p2.t - p1.t) });
      } else {
        result.push({ x: c.x, y: c.y });
      }
    }
  }

  return result;
}

/**
 * Perpendicular distance from point `p` to line segment `a -> b`.
 */
function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 * Keeps endpoints intact and removes redundant collinear/micro-jitter points.
 */
export function rdpSimplify(points: readonly Pt[], epsilon: number): Pt[] {
  if (points.length <= 2 || epsilon <= 0) {
    return points.map((p) => (p.t !== undefined ? { x: p.x, y: p.y, t: p.t } : { x: p.x, y: p.y }));
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  // Iterative stack avoids call-stack limits on very dense pointer recordings
  const stack: Array<[number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const range = stack.pop();
    if (!range) break;
    const [start, end] = range;
    if (end - start <= 1) continue;

    let maxDist = -1;
    let maxIdx = -1;
    const a = points[start];
    const b = points[end];

    for (let i = start + 1; i < end; i++) {
      const d = pointToSegmentDistance(points[i], a, b);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }

    if (maxDist > epsilon && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx]);
      stack.push([maxIdx, end]);
    }
  }

  const out: Pt[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) {
      const p = points[i];
      out.push(p.t !== undefined ? { x: p.x, y: p.y, t: p.t } : { x: p.x, y: p.y });
    }
  }
  return out;
}

/**
 * Normalizes raw glyph strokes relative to typographic guides.
 *
 * Works seamlessly whether input strokes & guides are in canvas pixel units
 * (e.g. baseline = 288, capHeight = 60 on a 400px pad) or already in 0..1 units
 * (e.g. baseline = 0.72, capHeight = 0.15).
 *
 * - Scales isotropically so `guides.capHeight -> 0.15` and `guides.baseline -> 0.72`.
 * - Shifts left edge (`minX`) to `0` while preserving vertical placement relative to guides.
 * - Computes `bounds`, natural `advanceWidth`, and `entryPoint` / `exitPoint`.
 */
export function normalizeGlyphStrokes(
  strokes: readonly (readonly Pt[])[],
  guides: Partial<GlyphGuides> = DEFAULT_GLYPH_GUIDES
): NormalizedGlyph {
  const nonEmpty = strokes.filter((s) => s.length > 0);
  if (nonEmpty.length === 0) {
    return {
      strokes: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      advanceWidth: 0.32,
    };
  }

  const g: GlyphGuides = {
    capHeight: guides.capHeight ?? DEFAULT_GLYPH_GUIDES.capHeight,
    xHeight: guides.xHeight ?? DEFAULT_GLYPH_GUIDES.xHeight,
    baseline: guides.baseline ?? DEFAULT_GLYPH_GUIDES.baseline,
    descender: guides.descender ?? DEFAULT_GLYPH_GUIDES.descender,
  };

  const targetCapSpan = DEFAULT_GLYPH_GUIDES.baseline - DEFAULT_GLYPH_GUIDES.capHeight; // 0.57
  const rawCapSpan = g.baseline - g.capHeight;
  const scale = rawCapSpan > 1e-5 ? targetCapSpan / rawCapSpan : 1;

  let rawMinX = Infinity;
  for (const stroke of nonEmpty) {
    for (const p of stroke) {
      if (p.x < rawMinX) rawMinX = p.x;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const normalizedStrokes: Pt[][] = nonEmpty.map((stroke) =>
    stroke.map((p) => {
      const nx = (p.x - rawMinX) * scale;
      const ny = DEFAULT_GLYPH_GUIDES.baseline + (p.y - g.baseline) * scale;
      if (nx < minX) minX = nx;
      if (ny < minY) minY = ny;
      if (nx > maxX) maxX = nx;
      if (ny > maxY) maxY = ny;
      return p.t !== undefined ? { x: nx, y: ny, t: p.t } : { x: nx, y: ny };
    })
  );

  const width = Math.max(0, maxX - minX);
  // Subtle right sidebearing proportional to natural glyph width
  const rightBearing = width < 0.08 ? 0.12 : 0.08;
  const advanceWidth = Math.max(0.16, width + rightBearing);

  // Entry point: start of the first stroke
  const firstPt = normalizedStrokes[0][0];
  const entryPoint: Point2D = { x: firstPt.x, y: firstPt.y };

  // Exit point: prefer the last stroke whose endpoint sits in the main body
  // (avoids snapping cursive connectors onto high dots/umlauts/t-bars drawn last)
  const bodyTop = DEFAULT_GLYPH_GUIDES.xHeight - 0.06;
  const bodyBottom = DEFAULT_GLYPH_GUIDES.descender + 0.08;
  let exitPoint: Point2D | undefined;
  for (let i = normalizedStrokes.length - 1; i >= 0; i--) {
    const s = normalizedStrokes[i];
    const last = s[s.length - 1];
    if (last.y >= bodyTop && last.y <= bodyBottom) {
      exitPoint = { x: last.x, y: last.y };
      break;
    }
  }
  if (!exitPoint) {
    const lastStroke = normalizedStrokes[normalizedStrokes.length - 1];
    const lastPt = lastStroke[lastStroke.length - 1];
    exitPoint = { x: lastPt.x, y: lastPt.y };
  }

  return {
    strokes: normalizedStrokes,
    bounds: { minX, minY, maxX, maxY },
    advanceWidth,
    entryPoint,
    exitPoint,
  };
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Standard normal N(0, 1) sample via Box-Muller transform.
 */
export function gaussian(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

const F2 = 0.5 * (Math.sqrt(3.0) - 1.0);
const G2 = (3.0 - Math.sqrt(3.0)) / 6.0;

const GRAD2: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
  [1, 0],
  [-1, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0, 1],
  [0, -1],
];

/**
 * Dependency-free, deterministic 2D Simplex gradient noise returning values in [-1, 1].
 */
export function createSimplex2D(seed: number): (x: number, y: number) => number {
  const rng = createSeededRng(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    p[i] = i;
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }

  const perm = new Uint8Array(512);
  const permMod12 = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
    permMod12[i] = perm[i] % 12;
  }

  return (xin: number, yin: number): number => {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);

    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1.0 + 2.0 * G2;
    const y2 = y0 - 1.0 + 2.0 * G2;

    const ii = i & 255;
    const jj = j & 255;

    let n0 = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      t0 *= t0;
      const g0 = GRAD2[permMod12[ii + perm[jj]]];
      n0 = t0 * t0 * (g0[0] * x0 + g0[1] * y0);
    }

    let n1 = 0;
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      t1 *= t1;
      const g1 = GRAD2[permMod12[ii + i1 + perm[jj + j1]]];
      n1 = t1 * t1 * (g1[0] * x1 + g1[1] * y1);
    }

    let n2 = 0;
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      t2 *= t2;
      const g2 = GRAD2[permMod12[ii + 1 + perm[jj + 1]]];
      n2 = t2 * t2 * (g2[0] * x2 + g2[1] * y2);
    }

    const value = 70.0 * (n0 + n1 + n2);
    return value > 1 ? 1 : value < -1 ? -1 : value;
  };
}

/**
 * Samples a cubic Bézier curve from `p0` to `p3` using control points `p1`, `p2`.
 * Returns `steps + 1` points including both endpoints.
 */
export function cubicBezierPoints(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  steps = 8
): Point2D[] {
  const count = Math.max(1, Math.floor(steps));
  const out: Point2D[] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const a = mt2 * mt;
    const b = 3 * mt2 * t;
    const c = 3 * mt * t2;
    const d = t2 * t;
    out.push({
      x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
      y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    });
  }
  return out;
}

/**
 * Euclidean polyline arc length for a single stroke.
 */
export function strokeLength(points: readonly Point2D[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
}

/**
 * Combined Euclidean arc length across multiple strokes.
 */
export function totalStrokeLength(strokes: readonly (readonly Point2D[])[]): number {
  let total = 0;
  for (const s of strokes) {
    total += strokeLength(s);
  }
  return total;
}

/**
 * Generates a slightly imperfect, natural hand-drawn single-line underline stroke
 * from `(x1, y)` to `(x2, y)` with gentle organic bow, slight slant, and micro-waver.
 */
export function generateHandDrawnUnderline(
  x1: number,
  y: number,
  x2: number,
  seed: number
): Point2D[] {
  const span = x2 - x1;
  const absSpan = Math.abs(span);
  if (absSpan < 1e-4) {
    return [{ x: x1, y }, { x: x2, y }];
  }

  const rng = createSeededRng(seed);
  const noise = createSimplex2D(seed ^ 0x9e3779b9);

  // Scale-aware amplitude: natural ~0.15-0.45mm wobble on A4 coordinates, scaled down for small spaces
  const amp = Math.min(0.45, Math.max(0.004, absSpan * 0.0075));
  const startOvershoot = (rng() - 0.5) * amp * 1.4;
  const endOvershoot = (rng() - 0.35) * amp * 2.0; // slight natural flick past the end
  const slopeDelta = (rng() - 0.48) * amp * 1.1; // subtle natural upward/downward drift
  const bow = (rng() - 0.45) * amp * 1.25; // gentle wrist arc
  const noiseOffset = rng() * 100;

  const steps = Math.min(64, Math.max(12, Math.round(absSpan / 2.5)));
  const startX = x1 + startOvershoot;
  const endX = x2 + endOvershoot;

  const points: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = startX + (endX - startX) * t;

    // Gentle parabolic wrist arc + subtle overall tilt
    const arcY = 4 * t * (1 - t) * bow;
    const tiltY = (t - 0.5) * slopeDelta;
    // Smooth low-frequency hand waver + faint higher-frequency tremor
    const lowWave = noise(t * 2.4 + noiseOffset, 0.35) * amp * 0.55;
    const microWave = noise(t * 9.0 + noiseOffset, 4.1) * amp * 0.14;
    // Subtle pen lift flick at the very end
    const endFlick = t > 0.88 ? -((t - 0.88) / 0.12) * amp * 0.35 : 0;

    points.push({
      x,
      y: y + arcY + tiltY + lowWave + microWave + endFlick,
    });
  }

  return points;
}
