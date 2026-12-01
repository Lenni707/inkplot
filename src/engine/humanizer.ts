/**
 * InkPlot Handwriting Humanizer Engine.
 * Transforms structured TextBlocks + HandwritingProfile + HumanizerSettings
 * into plotter-ready monoline RenderedStroke[] in exact A4 millimeters.
 *
 * Pure TypeScript, zero React or DOM dependencies.
 */

import {
  GLYPH_METRICS,
  STANDARD_LIGATURES,
  STANDARD_WORDS,
  type GlyphVariant,
  type HandwritingProfile,
  type HumanizerSettings,
  type RenderedStroke,
  type TextBlock,
} from './types';
import {
  createSeededRng,
  createSimplex2D,
  cubicBezierPoints,
  gaussian,
  generateHandDrawnUnderline,
  strokeLength,
  type Point2D,
} from './geometry';
import { getFallbackGlyph } from './hersheyFont';

export interface HumanizeStats {
  strokeCount: number;
  penDownMm: number;
  travelMm: number;
  glyphCount: number;
  ligatureHits: number;
}

export interface HumanizeResult {
  strokes: RenderedStroke[];
  stats: HumanizeStats;
}

interface GlyphShape {
  strokes: readonly (readonly Point2D[])[];
  advanceWidth: number;
  entryPoint?: Point2D;
  exitPoint?: Point2D;
}

interface MatchedToken {
  text: string;
  isSpace: boolean;
  isLigature: boolean;
  connectableStart: boolean;
  connectableEnd: boolean;
  glyph: GlyphShape;
  baseAdvanceMm: number;
}

interface WrappedLine {
  tokens: MatchedToken[];
  naturalWidthMm: number;
  squeezeFactor: number;
}

const STANDARD_LIGATURES_SET = new Set<string>(STANDARD_LIGATURES);
const STANDARD_WORDS_SET = new Set<string>(STANDARD_WORDS.map((w) => w.toLowerCase()));
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const LOWER_CONNECTABLE_RE = /^[a-zäöüß]$/;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Deterministic 32-bit FNV-1a string hash for per-block PRNG seeding.
 */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function requiresWordBoundary(key: string): boolean {
  if (STANDARD_LIGATURES_SET.has(key) || STANDARD_LIGATURES_SET.has(key.toLowerCase())) {
    return false;
  }
  if (STANDARD_WORDS_SET.has(key.toLowerCase())) {
    return true;
  }
  return key.length >= 4 || /\s/.test(key);
}

/**
 * Picks a GlyphVariant using `rng`, guaranteeing we never pick the same variant ID
 * twice in a row whenever 2 or more variants exist for `key`.
 */
function pickVariantNoRepeat(
  key: string,
  variants: readonly GlyphVariant[],
  lastVariantByKey: Map<string, string>,
  rng: () => number
): GlyphVariant {
  if (variants.length === 1) {
    lastVariantByKey.set(key, variants[0].id);
    return variants[0];
  }

  const lastId = lastVariantByKey.get(key);
  let pool: readonly GlyphVariant[] = variants;
  if (lastId !== undefined) {
    const filtered = variants.filter((v) => v.id !== lastId);
    if (filtered.length > 0) {
      pool = filtered;
    }
  }

  const chosen = pool[Math.floor(rng() * pool.length)];
  lastVariantByKey.set(key, chosen.id);
  return chosen;
}

function isConnectableChar(ch: string): boolean {
  return LOWER_CONNECTABLE_RE.test(ch);
}

/**
 * Computes base advance width in mm for a glyph token including letter/word spacing.
 */
function computeTokenAdvanceMm(
  isSpace: boolean,
  glyphAdvance: number,
  fontSizeMm: number,
  settings: HumanizerSettings
): number {
  if (isSpace) {
    return Math.max(0.1, 0.32 * Math.max(0.25, settings.wordSpacing)) * fontSizeMm;
  }
  return Math.max(0.08, glyphAdvance + settings.letterSpacing) * fontSizeMm;
}

/**
 * Greedily tokenizes a paragraph string into ligatures, whole words, single glyphs, and spaces.
 */
function tokenizeParagraph(
  paragraph: string,
  profile: HandwritingProfile | null,
  sortedLigatureKeys: readonly string[],
  lastVariantByKey: Map<string, string>,
  rng: () => number,
  fontSizeMm: number,
  settings: HumanizerSettings
): MatchedToken[] {
  const tokens: MatchedToken[] = [];
  let idx = 0;

  while (idx < paragraph.length) {
    const ch = paragraph[idx];

    if (ch === ' ' || ch === '\t') {
      const spaceGlyph: GlyphShape = { strokes: [], advanceWidth: 0.32 };
      tokens.push({
        text: ' ',
        isSpace: true,
        isLigature: false,
        connectableStart: false,
        connectableEnd: false,
        glyph: spaceGlyph,
        baseAdvanceMm: computeTokenAdvanceMm(true, spaceGlyph.advanceWidth, fontSizeMm, settings),
      });
      idx += 1;
      continue;
    }

    // 1. Greedy longest-key-first ligature / whole-word matching
    let matchedLigatureKey: string | null = null;
    if (profile && sortedLigatureKeys.length > 0) {
      for (const key of sortedLigatureKeys) {
        if (!paragraph.startsWith(key, idx)) continue;
        if (requiresWordBoundary(key)) {
          const prevChar = idx > 0 ? paragraph[idx - 1] : undefined;
          const nextChar = idx + key.length < paragraph.length ? paragraph[idx + key.length] : undefined;
          if (isWordChar(prevChar) || isWordChar(nextChar)) {
            continue;
          }
        }
        matchedLigatureKey = key;
        break;
      }
    }

    if (matchedLigatureKey !== null && profile) {
      const variants = profile.ligatures[matchedLigatureKey];
      const chosen = pickVariantNoRepeat(
        `lig:${matchedLigatureKey}`,
        variants,
        lastVariantByKey,
        rng
      );
      const firstChar = matchedLigatureKey[0];
      const lastChar = matchedLigatureKey[matchedLigatureKey.length - 1];
      tokens.push({
        text: matchedLigatureKey,
        isSpace: false,
        isLigature: true,
        connectableStart: isConnectableChar(firstChar),
        connectableEnd: isConnectableChar(lastChar),
        glyph: chosen,
        baseAdvanceMm: computeTokenAdvanceMm(false, chosen.advanceWidth, fontSizeMm, settings),
      });
      idx += matchedLigatureKey.length;
      continue;
    }

    // 2. Single-character profile glyph or Hershey fallback
    let glyphShape: GlyphShape;
    const recorded = profile?.glyphs[ch];
    if (recorded && recorded.length > 0) {
      glyphShape = pickVariantNoRepeat(`chr:${ch}`, recorded, lastVariantByKey, rng);
    } else {
      glyphShape = getFallbackGlyph(ch);
    }

    tokens.push({
      text: ch,
      isSpace: false,
      isLigature: false,
      connectableStart: isConnectableChar(ch),
      connectableEnd: isConnectableChar(ch),
      glyph: glyphShape,
      baseAdvanceMm: computeTokenAdvanceMm(false, glyphShape.advanceWidth, fontSizeMm, settings),
    });
    idx += 1;
  }

  return tokens;
}

/**
 * Splits a token stream into words separated by whitespace tokens, then wraps
 * cleanly into `availableWidthMm` with natural end-of-line squeeze (up to 12%).
 */
function wrapParagraphTokens(
  tokens: readonly MatchedToken[],
  availableWidthMm: number,
  endOfLineSqueeze: number
): WrappedLine[] {
  if (tokens.length === 0) {
    return [{ tokens: [], naturalWidthMm: 0, squeezeFactor: 1 }];
  }

  // Group into alternating word / space segments
  const segments: Array<{ isSpace: boolean; tokens: MatchedToken[]; widthMm: number }> = [];
  for (const tok of tokens) {
    const last = segments[segments.length - 1];
    if (last && last.isSpace === tok.isSpace) {
      last.tokens.push(tok);
      last.widthMm += tok.baseAdvanceMm;
    } else {
      segments.push({ isSpace: tok.isSpace, tokens: [tok], widthMm: tok.baseAdvanceMm });
    }
  }

  const maxSqueezeRatio = 0.12 * clamp(endOfLineSqueeze, 0, 1);
  const maxWidthAllowed = availableWidthMm / Math.max(0.85, 1 - maxSqueezeRatio);

  const lines: WrappedLine[] = [];
  let currentTokens: MatchedToken[] = [];
  let currentWidth = 0;

  const pushCurrentLine = (forceSqueezeCheck: boolean): void => {
    // Trim trailing spaces from wrapped line
    while (currentTokens.length > 0 && currentTokens[currentTokens.length - 1].isSpace) {
      const removed = currentTokens.pop();
      if (removed) currentWidth -= removed.baseAdvanceMm;
    }
    const width = Math.max(0, currentWidth);
    let squeezeFactor = 1;
    if (width > availableWidthMm && availableWidthMm > 0) {
      squeezeFactor = clamp(availableWidthMm / width, 1 - maxSqueezeRatio, 1);
    } else if (forceSqueezeCheck && width > availableWidthMm * 0.88 && maxSqueezeRatio > 0) {
      // Subtle organic tightness when a line lands very close to the right margin
      const closeness = (width - availableWidthMm * 0.88) / (availableWidthMm * 0.12);
      squeezeFactor = 1 - closeness * maxSqueezeRatio * 0.18;
    }
    lines.push({
      tokens: currentTokens,
      naturalWidthMm: width,
      squeezeFactor,
    });
    currentTokens = [];
    currentWidth = 0;
  };

  for (const seg of segments) {
    if (seg.isSpace) {
      // Avoid leading spaces on wrapped continuation lines (preserve on first line)
      if (currentTokens.length === 0 && lines.length > 0) {
        continue;
      }
      currentTokens.push(...seg.tokens);
      currentWidth += seg.widthMm;
      continue;
    }

    const projected = currentWidth + seg.widthMm;
    if (currentTokens.length === 0) {
      // Single word longer than line width: break by token if it exceeds even squeezed width
      if (seg.widthMm > maxWidthAllowed && seg.tokens.length > 1) {
        for (const t of seg.tokens) {
          if (currentTokens.length > 0 && currentWidth + t.baseAdvanceMm > availableWidthMm) {
            pushCurrentLine(false);
          }
          currentTokens.push(t);
          currentWidth += t.baseAdvanceMm;
        }
      } else {
        currentTokens.push(...seg.tokens);
        currentWidth += seg.widthMm;
      }
      continue;
    }

    if (projected <= availableWidthMm) {
      currentTokens.push(...seg.tokens);
      currentWidth = projected;
    } else if (projected <= maxWidthAllowed && maxSqueezeRatio > 0) {
      // Fits naturally with end-of-line squeeze!
      currentTokens.push(...seg.tokens);
      currentWidth = projected;
    } else {
      // Wrap onto next line
      pushCurrentLine(true);
      if (seg.widthMm > maxWidthAllowed && seg.tokens.length > 1) {
        for (const t of seg.tokens) {
          if (currentTokens.length > 0 && currentWidth + t.baseAdvanceMm > availableWidthMm) {
            pushCurrentLine(false);
          }
          currentTokens.push(t);
          currentWidth += t.baseAdvanceMm;
        }
      } else {
        currentTokens.push(...seg.tokens);
        currentWidth = seg.widthMm;
      }
    }
  }

  if (currentTokens.length > 0 || lines.length === 0) {
    pushCurrentLine(false);
  }

  return lines;
}

interface InternalBlockResult {
  strokes: RenderedStroke[];
  glyphCount: number;
  ligatureHits: number;
}

function humanizeBlockInternal(
  block: TextBlock,
  profile: HandwritingProfile | null,
  settings: HumanizerSettings
): InternalBlockResult {
  if (!block.text || block.text.length === 0) {
    return { strokes: [], glyphCount: 0, ligatureHits: 0 };
  }

  const blockHash = fnv1aHash(`${block.id}:${block.pageIndex}`);
  const blockSeed = (Math.imul((settings.seed | 0) ^ 0x9e3779b9, 2654435761) ^ blockHash) >>> 0;
  const rng = createSeededRng(blockSeed);
  const morphNoiseX = createSimplex2D(blockSeed ^ 0x517cc1b7);
  const morphNoiseY = createSimplex2D(blockSeed ^ 0x2f6e2b1d);
  const habitNoise = createSimplex2D(blockSeed ^ 0x85ebca6b);

  const fontSizeMm = Math.max(1.5, block.fontSizeMm);
  const lineHeightMm = Math.max(fontSizeMm * 0.75, block.lineHeightMm);
  const indentMm = Math.max(0, block.indentMm ?? 0);
  const availableWidthMm = Math.max(8, block.widthMm - indentMm);
  const align = block.align ?? 'left';

  // Prepare longest-first ligature key list once per block
  const sortedLigatureKeys: string[] = profile
    ? Object.keys(profile.ligatures)
        .filter((k) => k.length > 0 && (profile.ligatures[k]?.length ?? 0) > 0)
        .sort((a, b) => b.length - a.length)
    : [];

  const lastVariantByKey = new Map<string, string>();
  const paragraphs = block.text.split(/\r?\n/);

  const allLines: WrappedLine[] = [];
  for (const para of paragraphs) {
    const paraTokens = tokenizeParagraph(
      para,
      profile,
      sortedLigatureKeys,
      lastVariantByKey,
      rng,
      fontSizeMm,
      settings
    );
    const wrapped = wrapParagraphTokens(paraTokens, availableWidthMm, settings.endOfLineSqueeze);
    allLines.push(...wrapped);
  }

  const renderedStrokes: RenderedStroke[] = [];
  let glyphCount = 0;
  let ligatureHits = 0;

  const morphAmpMm = clamp(settings.strokeMorph, 0, 1) * fontSizeMm * 0.036;
  const morphFreq = 0.22; // spatial cycles per mm
  const morphPoint = (wx: number, wy: number): Point2D => {
    if (morphAmpMm <= 1e-5) {
      return { x: wx, y: wy };
    }
    return {
      x: wx + morphNoiseX(wx * morphFreq, wy * morphFreq) * morphAmpMm,
      y: wy + morphNoiseY(wx * morphFreq + 19.3, wy * morphFreq + 37.1) * morphAmpMm,
    };
  };

  let runningMarginDrift = 0;

  for (let lineIdx = 0; lineIdx < allLines.length; lineIdx++) {
    const line = allLines[lineIdx];
    const lineBaselineBaseY =
      block.yMm + lineIdx * lineHeightMm + fontSizeMm * GLYPH_METRICS.baseline;

    // Gentle organic left-margin drift from line to line
    if (lineIdx > 0 && settings.marginWander > 0) {
      const step = gaussian(rng) * settings.marginWander * 0.95;
      runningMarginDrift = clamp(
        runningMarginDrift * 0.72 + step,
        -2.8 * settings.marginWander,
        2.8 * settings.marginWander
      );
    }

    const effectiveLineWidth = line.naturalWidthMm * line.squeezeFactor;
    let lineStartX: number;
    if (align === 'center') {
      lineStartX = block.xMm + (block.widthMm - effectiveLineWidth) / 2 + runningMarginDrift * 0.3;
    } else if (align === 'right') {
      lineStartX = block.xMm + block.widthMm - effectiveLineWidth + runningMarginDrift * 0.2;
    } else {
      lineStartX = block.xMm + indentMm + runningMarginDrift;
    }

    const lineWavePhase = rng() * Math.PI * 2;
    const perLineSlopeJitter = gaussian(rng) * settings.baselineWave * 0.35;
    const slopePer100Mm = settings.lineSlope * -2.2 + perLineSlopeJitter;

    const baselineAtX = (xProgressMm: number): number => {
      const waveAmp = clamp(settings.baselineWave, 0, 1) * fontSizeMm * 0.11;
      const wave =
        waveAmp > 0
          ? (Math.sin(xProgressMm * 0.095 + lineWavePhase) * 0.58 +
              habitNoise(xProgressMm * 0.032, lineIdx * 2.1) * 0.42) *
            waveAmp
          : 0;
      const slope = (xProgressMm / 100) * slopePer100Mm;
      return lineBaselineBaseY + wave + slope;
    };

    let cursorX = lineStartX;
    let lineContentMinX = Infinity;
    let lineContentMaxX = -Infinity;

    let prevExitWorld: Point2D | null = null;
    let prevConnectableEnd = false;

    const totalTokens = line.tokens.length;

    for (let tIdx = 0; tIdx < totalTokens; tIdx++) {
      const tok = line.tokens[tIdx];
      const progressFrac = totalTokens > 1 ? tIdx / (totalTokens - 1) : 0;

      // Progressive end-of-line squeeze: gently tighter toward the right half of compressed lines
      let localSqueeze = line.squeezeFactor;
      if (line.squeezeFactor < 0.999) {
        const deficit = 1 - line.squeezeFactor;
        const ramp = 0.65 + 0.7 * progressFrac; // average = 1.0 across the line
        localSqueeze = clamp(1 - deficit * ramp, 0.85, 1);
      }

      if (tok.isSpace) {
        cursorX += tok.baseAdvanceMm * localSqueeze;
        prevExitWorld = null;
        prevConnectableEnd = false;
        continue;
      }

      glyphCount += 1;
      if (tok.isLigature) {
        ligatureHits += 1;
      }

      const xProgressMm = cursorX - lineStartX;
      const baseY = baselineAtX(xProgressMm);

      // Subtle coherent word rhythm + per-glyph variance
      const rhythm = habitNoise(tIdx * 0.35, lineIdx * 3.7);
      const scaleJitter = clamp(
        (gaussian(rng) * 0.75 + rhythm * 0.25) * clamp(settings.scaleVariance, 0, 1) * 0.085,
        -0.18,
        0.18
      );
      const scale = 1 + scaleJitter;

      const slantShear = clamp(
        0.045 +
          (gaussian(rng) * 0.7 + rhythm * 0.3) * clamp(settings.slantVariance, 0, 1) * 0.145,
        -0.25,
        0.3
      );

      // Subtle per-glyph vertical settle jitter on top of smooth baseline wave
      const microY =
        clamp(gaussian(rng) * clamp(settings.baselineWave, 0, 1) * 0.025, -0.06, 0.06) *
        fontSizeMm;

      const transformPoint = (p: Point2D): Point2D => {
        const relY = p.y - GLYPH_METRICS.baseline;
        const scaledX = p.x * scale * localSqueeze;
        const scaledY = relY * scale;
        // Positive slantShear leans top of letters (relY < 0) slightly right
        const shearedX = scaledX - scaledY * slantShear;
        const wx = cursorX + shearedX * fontSizeMm;
        const wy = baseY + microY + scaledY * fontSizeMm;
        return { x: wx, y: wy };
      };

      // Optional cursive connector bridge from previous glyph exit -> current glyph entry
      const entryWorld = tok.glyph.entryPoint ? transformPoint(tok.glyph.entryPoint) : null;
      if (
        settings.cursiveConnectors &&
        prevConnectableEnd &&
        tok.connectableStart &&
        prevExitWorld !== null &&
        entryWorld !== null
      ) {
        const dx = entryWorld.x - prevExitWorld.x;
        const dy = entryWorld.y - prevExitWorld.y;
        const distEm = Math.hypot(dx, dy) / fontSizeMm;

        if (
          dx >= -0.1 * fontSizeMm &&
          distEm > 0.03 &&
          distEm <= Math.max(0.05, settings.connectorMaxDist)
        ) {
          const sag = Math.min(0.075 * fontSizeMm, Math.abs(dx) * 0.2);
          const cp1: Point2D = {
            x: prevExitWorld.x + dx * 0.34,
            y: prevExitWorld.y + dy * 0.2 + sag,
          };
          const cp2: Point2D = {
            x: prevExitWorld.x + dx * 0.68,
            y: entryWorld.y - dy * 0.15 + sag * 0.6,
          };
          const bridgeRaw = cubicBezierPoints(prevExitWorld, cp1, cp2, entryWorld, 6);
          const bridgePoints = bridgeRaw.map((p) => morphPoint(p.x, p.y));

          renderedStrokes.push({
            points: bridgePoints,
            blockId: block.id,
            pageIndex: block.pageIndex,
            isConnector: true,
          });
        }
      }

      // Render glyph strokes
      for (const stroke of tok.glyph.strokes) {
        if (stroke.length === 0) continue;
        const pts: Point2D[] = [];
        for (const p of stroke) {
          const world = transformPoint(p);
          const morphed = morphPoint(world.x, world.y);
          if (morphed.x < lineContentMinX) lineContentMinX = morphed.x;
          if (morphed.x > lineContentMaxX) lineContentMaxX = morphed.x;
          pts.push(morphed);
        }
        renderedStrokes.push({
          points: pts,
          blockId: block.id,
          pageIndex: block.pageIndex,
        });
      }

      prevExitWorld = tok.glyph.exitPoint ? transformPoint(tok.glyph.exitPoint) : null;
      prevConnectableEnd = tok.connectableEnd;

      const kernJitterMm =
        clamp(gaussian(rng) * clamp(settings.kerningVariance, 0, 1) * 0.085, -0.14, 0.16) *
        fontSizeMm;
      cursorX += Math.max(
        fontSizeMm * 0.08,
        tok.baseAdvanceMm * localSqueeze * scale + kernJitterMm
      );
    }

    // Optional hand-drawn underline beneath actual rendered line extent
    if (
      block.underline &&
      Number.isFinite(lineContentMinX) &&
      Number.isFinite(lineContentMaxX) &&
      lineContentMaxX - lineContentMinX > 0.5
    ) {
      const midX = (lineContentMinX + lineContentMaxX) / 2 - lineStartX;
      const underlineY = baselineAtX(midX) + Math.max(1.0, fontSizeMm * 0.2);
      const underlineSeed = (blockSeed ^ Math.imul(lineIdx + 1, 0x27d4eb2d)) >>> 0;
      const underlinePoints = generateHandDrawnUnderline(
        lineContentMinX,
        underlineY,
        lineContentMaxX,
        underlineSeed
      );
      renderedStrokes.push({
        points: underlinePoints,
        blockId: block.id,
        pageIndex: block.pageIndex,
        isUnderline: true,
      });
    }
  }

  return {
    strokes: renderedStrokes,
    glyphCount,
    ligatureHits,
  };
}

/**
 * Humanizes a single TextBlock into plotter-ready monoline RenderedStroke[] in A4 mm.
 */
export function humanizeBlock(
  block: TextBlock,
  profile: HandwritingProfile | null,
  settings: HumanizerSettings
): RenderedStroke[] {
  return humanizeBlockInternal(block, profile, settings).strokes;
}

/**
 * Humanizes all TextBlocks (optionally filtered to a single `pageIndex`) and
 * returns the combined monoline strokes plus accurate vector & travel stats.
 */
export function humanizeProject(
  blocks: TextBlock[],
  profile: HandwritingProfile | null,
  settings: HumanizerSettings,
  pageIndex?: number
): HumanizeResult {
  const targetBlocks =
    pageIndex === undefined ? blocks : blocks.filter((b) => b.pageIndex === pageIndex);

  const strokes: RenderedStroke[] = [];
  let glyphCount = 0;
  let ligatureHits = 0;

  for (const block of targetBlocks) {
    const res = humanizeBlockInternal(block, profile, settings);
    strokes.push(...res.strokes);
    glyphCount += res.glyphCount;
    ligatureHits += res.ligatureHits;
  }

  let penDownMm = 0;
  let travelMm = 0;
  let prevEnd: Point2D | null = null;
  let prevPage = -1;

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    penDownMm += strokeLength(stroke.points);

    const start = stroke.points[0];
    const end = stroke.points[stroke.points.length - 1];

    if (prevEnd !== null && stroke.pageIndex === prevPage) {
      travelMm += Math.hypot(start.x - prevEnd.x, start.y - prevEnd.y);
    }

    prevEnd = end;
    prevPage = stroke.pageIndex;
  }

  return {
    strokes,
    stats: {
      strokeCount: strokes.length,
      penDownMm: Number(penDownMm.toFixed(2)),
      travelMm: Number(travelMm.toFixed(2)),
      glyphCount,
      ligatureHits,
    },
  };
}
