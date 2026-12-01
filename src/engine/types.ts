/**
 * InkPlot core domain types and constants.
 * Pure TypeScript — strictly decoupled from React and DOM APIs.
 */

export interface Point {
  x: number;
  y: number;
  /** Optional capture timestamp in milliseconds */
  t?: number;
}

/** Monoline vector stroke represented as an ordered list of points */
export type Stroke = Point[];

export interface GlyphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Normalized vertical coordinate guides inside a 0..1 vertical unit space,
 * with horizontal origin at x = 0.
 */
export const GLYPH_METRICS = {
  capHeight: 0.15,
  xHeight: 0.4,
  baseline: 0.72,
  descender: 0.92,
} as const;

export interface GlyphVariant {
  id: string;
  strokes: Stroke[];
  bounds: GlyphBounds;
  advanceWidth: number;
  entryPoint?: { x: number; y: number };
  exitPoint?: { x: number; y: number };
  createdAt: number;
}

export interface HandwritingProfile {
  id: string;
  name: string;
  /** Single-character glyph variants keyed by character (e.g. 'a', 'A', 'ä', '1') */
  glyphs: Record<string, GlyphVariant[]>;
  /** Multi-character ligature or frequent-word variants (e.g. 'ch', 'sch', 'der') */
  ligatures: Record<string, GlyphVariant[]>;
  updatedAt: number;
}

export interface HumanizerSettings {
  /** Deterministic PRNG seed */
  seed: number;
  /** 0..1 amplitude of subtle vertical baseline wave */
  baselineWave: number;
  /** -1..1 gentle upward/downward line slope across the page */
  lineSlope: number;
  /** 0..1 per-glyph slant angle jitter */
  slantVariance: number;
  /** 0..1 per-glyph scale jitter */
  scaleVariance: number;
  /** 0..1 per-glyph horizontal kerning jitter */
  kerningVariance: number;
  /** 0..1 organic stroke control-point perturbation */
  strokeMorph: number;
  /** 0..1 horizontal compression near right margin of a text block */
  endOfLineSqueeze: number;
  /** 0..1 natural left-margin drift from line to line */
  marginWander: number;
  /** Whether to synthesize smooth connectors between adjacent cursive glyphs */
  cursiveConnectors: boolean;
  /** Maximum normalized distance (in em) to bridge with a cursive connector */
  connectorMaxDist: number;
  /** Multiplier for space width between words (e.g. 1.0 = default) */
  wordSpacing: number;
  /** Extra tracking between glyphs in em units (e.g. 0.0 = default, -0.15..0.35) */
  letterSpacing: number;
}

export type PenPresetId = 'blue-gel' | 'black-fineliner' | 'royal-fountain';

export interface PenPreset {
  id: PenPresetId;
  name: string;
  color: string;
  widthMm: number;
  opacity: number;
  /** 0..1 subtle ink pooling emphasis at stroke starts/ends in canvas preview */
  poolingStrength: number;
}

export type PaperMode = 'liniert' | 'kariert' | 'blank' | 'scan';

export type ExternalPaperMode = 'liniert' | 'kariert' | 'blank';

export type TargetSheet = 'worksheet' | 'external';

export type TextBlockKind =
  | 'text'
  | 'title'
  | 'date'
  | 'task'
  | 'bullet'
  | 'margin-note';

export type TextBlockAlign = 'left' | 'right' | 'center';

export interface TextBlock {
  id: string;
  pageIndex: number;
  text: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm?: number;
  fontSizeMm: number;
  lineHeightMm: number;
  underline?: boolean;
  kind?: TextBlockKind;
  align?: TextBlockAlign;
  indentMm?: number;
}

/**
 * Plotter-ready monoline stroke in exact A4 millimeter coordinates
 * (X: 0..210 mm, Y: 0..297 mm).
 */
export interface RenderedStroke {
  points: { x: number; y: number }[];
  widthMm?: number;
  blockId?: string;
  pageIndex: number;
  isUnderline?: boolean;
  isConnector?: boolean;
}

export interface OcrItem {
  id: string;
  question: string;
  /** Normalized bounding box [ymin, xmin, ymax, xmax] in 0..1000 space, or null */
  box_2d: [number, number, number, number] | null;
  /** Detected question category: 'math' for equations/calculations/formulas, 'text' otherwise */
  kind?: 'text' | 'math';
  /** Target placement surface: 'worksheet' (gap-fill on scan) or 'external' (separate sheet) */
  targetSheet: TargetSheet;
  /** Short 3-6 word placement rationale from Stage 1 (e.g. "printed answer lines", "no box / long proof") */
  placementReason?: string;
}

export interface OcrResult {
  title: string;
  items: OcrItem[];
}

export interface GeminiAnswerItem {
  id: string;
  raw_answer: string;
}

export type AiEndpointPreset =
  | 'llama.cpp'
  | 'ollama'
  | 'lmstudio'
  | 'proxy-llama'
  | 'proxy-ollama'
  | 'custom';

export interface AiStageEndpointConfig {
  baseUrl: string;
  model: string;
  preset: AiEndpointPreset;
  apiKey?: string;
}

export interface AiStage3EndpointConfig extends AiStageEndpointConfig {
  reuseStage1Url: boolean;
  /** Optional local final polish pass (false by default for fast 2-stage results on M1 16GB) */
  enabled: boolean;
}

export interface AiPipelineSettings {
  stage1: AiStageEndpointConfig;
  stage2: {
    apiKey: string;
    model: string;
  };
  stage3: AiStage3EndpointConfig;
  styleProfile: string;
  /** When enabled, guides users on 16GB Apple Silicon Macs to swap Stage 1 & Stage 3 models sequentially */
  m1MemorySaver: boolean;
}

export type AiStageStatus =
  | 'idle'
  | 'stage1'
  | 'review'
  | 'stage2'
  | 'stage3'
  | 'done'
  | 'error';

export type AiOutputMode = 'auto' | 'gap-fill' | 'standalone';

export interface SheetProject {
  id: string;
  name: string;
  paperMode: PaperMode;
  /** Optional per-page paper mode map for hybrid projects (e.g. { 0: 'scan', 1: 'liniert' }) */
  pagePaperModes?: Record<number, PaperMode>;
  /** Preferred paper mode for external continuation sheets */
  externalPaperMode?: ExternalPaperMode;
  showMargins: boolean;
  snapToLine: boolean;
  penPreset: PenPresetId;
  pageCount: number;
  blocks: TextBlock[];
  scanImageDataUrl?: string;
  humanizer: HumanizerSettings;
  updatedAt: number;
}

export type ThemeMode = 'light' | 'dark' | 'system';

/** Exact ISO 216 A4 sheet dimensions in millimeters */
export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;

/** German DIN 16552 school paper grid constants in millimeters */
export const PAPER_GRID = {
  liniertSpacingMm: 9,
  kariertSpacingMm: 5,
  marginLeftMm: 22,
  marginRightMm: 16,
  marginTopMm: 20,
  marginBottomMm: 20,
} as const;

export const PEN_PRESETS: Record<PenPresetId, PenPreset> = {
  'blue-gel': {
    id: 'blue-gel',
    name: 'Blue Gel 0.5mm',
    color: '#1b3f8b',
    widthMm: 0.45,
    opacity: 0.92,
    poolingStrength: 0.35,
  },
  'black-fineliner': {
    id: 'black-fineliner',
    name: 'Black Fineliner 0.4mm',
    color: '#1a1d24',
    widthMm: 0.38,
    opacity: 0.96,
    poolingStrength: 0.2,
  },
  'royal-fountain': {
    id: 'royal-fountain',
    name: 'Royal Blue Fountain',
    color: '#1d4ed8',
    widthMm: 0.55,
    opacity: 0.86,
    poolingStrength: 0.65,
  },
};

export const AI_ENDPOINT_PRESETS: Record<
  Exclude<AiEndpointPreset, 'custom'>,
  {
    label: string;
    baseUrl: string;
    defaultStage1Model: string;
    defaultStage3Model: string;
  }
> = {
  'llama.cpp': {
    label: 'llama.cpp (localhost:8080)',
    baseUrl: 'http://localhost:8080/v1',
    defaultStage1Model: 'qwen2.5-vl',
    defaultStage3Model: 'ministral-8b',
  },
  ollama: {
    label: 'Ollama (localhost:11434)',
    baseUrl: 'http://localhost:11434/v1',
    defaultStage1Model: 'qwen2.5vl:7b',
    defaultStage3Model: 'ministral-8b',
  },
  lmstudio: {
    label: 'LM Studio (localhost:1234)',
    baseUrl: 'http://localhost:1234/v1',
    defaultStage1Model: 'qwen2.5-vl-7b-instruct',
    defaultStage3Model: 'ministral-8b-instruct',
  },
  'proxy-llama': {
    label: 'Docker/Vite Proxy → llama.cpp',
    baseUrl: '/proxy/llama/v1',
    defaultStage1Model: 'qwen2.5-vl',
    defaultStage3Model: 'ministral-8b',
  },
  'proxy-ollama': {
    label: 'Docker/Vite Proxy → Ollama',
    baseUrl: '/proxy/ollama/v1',
    defaultStage1Model: 'qwen2.5vl:7b',
    defaultStage3Model: 'ministral-8b',
  },
};

export const DEFAULT_HUMANIZER_SETTINGS: HumanizerSettings = {
  seed: 42,
  baselineWave: 0.3,
  lineSlope: 0.1,
  slantVariance: 0.25,
  scaleVariance: 0.18,
  kerningVariance: 0.22,
  strokeMorph: 0.2,
  endOfLineSqueeze: 0.3,
  marginWander: 0.22,
  cursiveConnectors: true,
  connectorMaxDist: 0.55,
  wordSpacing: 1.0,
  letterSpacing: 0.0,
};

export const DEFAULT_STYLE_PROFILE =
  'Write in natural, concise student handwriting style. Use plain everyday wording, short clear sentences, and occasional natural abbreviations (e.g. z.B., bzw., ca.). Never use Markdown syntax, bullet symbols like ** or #, or stiff AI phrases.';

export const DEFAULT_AI_SETTINGS: AiPipelineSettings = {
  stage1: {
    baseUrl: 'http://localhost:8080/v1',
    model: 'qwen2.5-vl',
    preset: 'llama.cpp',
  },
  stage2: {
    apiKey: '',
    model: 'gemini-2.5-flash',
  },
  stage3: {
    baseUrl: 'http://localhost:8080/v1',
    model: 'ministral-8b',
    preset: 'llama.cpp',
    reuseStage1Url: true,
    enabled: false,
  },
  styleProfile: DEFAULT_STYLE_PROFILE,
  m1MemorySaver: true,
};

export const STANDARD_LIGATURES: readonly string[] = [
  'ch',
  'sch',
  'ie',
  'ei',
  'en',
  'er',
  'st',
  'll',
  'tt',
  'th',
] as const;

export const STANDARD_WORDS: readonly string[] = [
  'der',
  'die',
  'das',
  'und',
  'ist',
  'the',
  'and',
] as const;
