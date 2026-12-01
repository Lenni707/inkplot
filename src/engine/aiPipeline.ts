/**
 * InkPlot Rebalanced 3-Stage Hybrid Privacy-Preserving AI Pipeline.
 *
 * Pure TypeScript — strictly decoupled from React and DOM APIs.
 *
 * Pipeline architecture:
 *   Stage 1 (Local Vision OCR)          -> Local OpenAI-compatible server only (images NEVER leave the machine)
 *   Stage 2 (Google Gemini Designer)    -> Cloud Gemini REST API via client key or secure server-side /proxy/gemini
 *                                          Handles reasoning, math solving, student humanization, box fitting, and standalone layout.
 *   Stage 3 (Local Mistral Polish, opt) -> Optional fast local final polish pass for personal prose voice (math & layout locked).
 */

import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  DEFAULT_STYLE_PROFILE,
  PAPER_GRID,
  type AiOutputMode,
  type AiPipelineSettings,
  type ExternalPaperMode,
  type GeminiAnswerItem,
  type OcrItem,
  type OcrResult,
  type PaperMode,
  type TargetSheet,
  type TextBlock,
  type TextBlockAlign,
  type TextBlockKind,
} from './types';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface ServerEnvStatus {
  hasServerGeminiKey: boolean;
}

export interface BoxBudget {
  widthMm: number;
  heightMm: number;
  maxChars: number;
  maxLines: number;
}

export interface Stage2ItemDraft {
  id: string;
  text: string;
  kind: 'text' | 'math';
  targetSheet: TargetSheet;
  overflowToExternal?: boolean;
  box_2d: [number, number, number, number] | null;
  budget: BoxBudget | null;
}

export interface Stage2DraftResult {
  blocks: TextBlock[];
  pageCount: number;
  pagePaperModes: Record<number, PaperMode>;
  answers: GeminiAnswerItem[];
  itemDrafts: Stage2ItemDraft[];
  standaloneSpec?: StandaloneLayoutSpec;
}

export interface Stage2DesignerParams {
  ocr: OcrResult;
  mode: AiOutputMode;
  paperMode: PaperMode;
  externalPaperMode?: ExternalPaperMode;
  settings: AiPipelineSettings;
  signal?: AbortSignal;
}

export interface Stage3PolishParams {
  draft: Stage2DraftResult;
  mode: AiOutputMode;
  paperMode: PaperMode;
  settings: AiPipelineSettings;
  signal?: AbortSignal;
}

export interface Stage3HumanizerParams {
  ocr: OcrResult;
  answers: GeminiAnswerItem[];
  mode: AiOutputMode;
  paperMode: PaperMode;
  settings: AiPipelineSettings;
  signal?: AbortSignal;
}

export interface Stage3Result {
  blocks: TextBlock[];
  pageCount: number;
  pagePaperModes: Record<number, PaperMode>;
}

export interface LocalConnectionResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export type DemoStage = 'stage1' | 'stage2' | 'stage3';

export interface DemoPipelineOptions {
  enableStage3?: boolean;
  externalPaperMode?: ExternalPaperMode;
}

export interface DemoPipelineResult {
  ocr: OcrResult;
  answers: GeminiAnswerItem[];
  blocks: TextBlock[];
  pageCount: number;
  pagePaperModes: Record<number, PaperMode>;
}

export type StandaloneBlockKind = 'task' | 'bullet' | 'text' | 'margin-note';

export interface StandaloneLayoutBlock {
  kind: StandaloneBlockKind;
  label?: string;
  text: string;
  indentLevel?: number;
  underline?: boolean;
  gapLinesAfter?: number;
  isMath?: boolean;
}

export interface StandaloneLayoutSpec {
  date?: string;
  title: string;
  blocks: StandaloneLayoutBlock[];
}

export interface BoxFitResult {
  fontSizeMm: number;
  lineHeightMm: number;
  estimatedLines: number;
}

// ---------------------------------------------------------------------------
// Internal Types & Type Guards
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundMm(value: number): number {
  return Math.round(value * 100) / 100;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. Strict JSON Extractor Helper
// ---------------------------------------------------------------------------

/**
 * Finds all balanced JSON object/array slices starting from `{` or `[`,
 * accurately skipping characters inside JSON string literals and escapes.
 */
function findBalancedJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  const len = text.length;

  for (let start = 0; start < len; start++) {
    const opener = text[start];
    if (opener !== '{' && opener !== '[') continue;

    const stack: string[] = [opener === '{' ? '}' : ']'];
    let inString = false;
    let escaped = false;

    for (let i = start + 1; i < len; i++) {
      const ch = text[i];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        stack.push('}');
      } else if (ch === '[') {
        stack.push(']');
      } else if (ch === '}' || ch === ']') {
        if (stack.length > 0 && stack[stack.length - 1] === ch) {
          stack.pop();
          if (stack.length === 0) {
            candidates.push(text.slice(start, i + 1));
            break;
          }
        } else {
          // Mismatched bracket; abandon this start position
          break;
        }
      }
    }
  }

  return candidates;
}

/**
 * Removes trailing commas before `}` or `]` outside string literals as a last-resort
 * fallback for quirky local LLM JSON outputs.
 */
function stripTrailingCommas(jsonText: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];

    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < jsonText.length && /\s/.test(jsonText[j])) {
        j++;
      }
      if (j < jsonText.length && (jsonText[j] === '}' || jsonText[j] === ']')) {
        continue;
      }
    }

    result += ch;
  }

  return result;
}

function tryJsonParse(candidate: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = candidate.trim();
  if (!trimmed) return { ok: false };

  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    // Fallback: remove trailing commas
    const sanitized = stripTrailingCommas(trimmed);
    if (sanitized !== trimmed) {
      try {
        return { ok: true, value: JSON.parse(sanitized) as unknown };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }
}

/**
 * Safely extracts and parses JSON from an LLM response that may wrap JSON
 * inside markdown code fences (` ```json ... ``` `) or include leading/trailing prose.
 * Throws a clear, descriptive Error if no valid JSON payload can be extracted.
 */
export function extractJsonFromLlmResponse<T = unknown>(
  raw: string,
  context = 'LLM response',
): T {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${context}: Model returned an empty response instead of JSON.`);
  }

  // 1. Direct parse
  const direct = tryJsonParse(trimmed);
  if (direct.ok) {
    return direct.value as T;
  }

  // 2. Markdown fenced code blocks (prefer ```json blocks first)
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\n?([\s\S]*?)```/g;
  const jsonFences: string[] = [];
  const otherFences: string[] = [];
  let match: RegExpExecArray | null = fenceRegex.exec(trimmed);
  while (match !== null) {
    const lang = (match[1] ?? '').toLowerCase();
    const body = (match[2] ?? '').trim();
    if (body) {
      if (lang === 'json' || lang === 'jsonc') {
        jsonFences.push(body);
      } else {
        otherFences.push(body);
      }
    }
    match = fenceRegex.exec(trimmed);
  }

  for (const block of [...jsonFences, ...otherFences]) {
    const parsed = tryJsonParse(block);
    if (parsed.ok) {
      return parsed.value as T;
    }
    // Sometimes prose sits inside a fence before the JSON object
    for (const inner of findBalancedJsonCandidates(block)) {
      const innerParsed = tryJsonParse(inner);
      if (innerParsed.ok) {
        return innerParsed.value as T;
      }
    }
  }

  // 3. Balanced JSON object/array extraction from raw text with surrounding prose
  const candidates = findBalancedJsonCandidates(trimmed);
  for (const candidate of candidates) {
    const parsed = tryJsonParse(candidate);
    if (parsed.ok) {
      return parsed.value as T;
    }
  }

  const preview = trimmed.replace(/\s+/g, ' ').slice(0, 220);
  throw new Error(
    `${context}: Could not parse valid JSON from model output. Received: "${preview}${trimmed.length > 220 ? '…' : ''}"`,
  );
}

// ---------------------------------------------------------------------------
// Endpoint, Auth, Fetch & Error Helpers
// ---------------------------------------------------------------------------

function normalizeBaseUrl(baseUrl: string, label: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error(`${label}: Endpoint Base URL is empty. Configure it in AI Settings.`);
  }
  return trimmed;
}

function buildJsonHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const trimmedKey = apiKey?.trim();
  if (trimmedKey) {
    headers['Authorization'] = `Bearer ${trimmedKey}`;
  }
  return headers;
}

function isOllamaEndpoint(baseUrl: string, preset?: string): boolean {
  if (preset === 'ollama' || preset === 'proxy-ollama') {
    return true;
  }
  const lower = baseUrl.toLowerCase();
  return lower.includes('11434') || lower.includes('proxy/ollama');
}

function deriveOllamaRootUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return trimmed.replace(/\/v1$/i, '');
}

function formatNetworkError(error: unknown, context: string, endpointUrl: string): Error {
  if (isAbortError(error)) {
    return error instanceof Error ? error : new DOMException('Request aborted', 'AbortError');
  }

  const baseMessage = error instanceof Error ? error.message : String(error);

  if (error instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(baseMessage)) {
    const hint = endpointUrl.includes('generativelanguage.googleapis.com')
      ? 'Check your internet connection and verify the Gemini API key.'
      : 'Verify your local LLM server is running, CORS is enabled (e.g. OLLAMA_ORIGINS=*), or switch to a Docker/Vite /proxy/... preset.';
    return new Error(`${context}: Could not reach ${endpointUrl}. ${hint}`);
  }

  return error instanceof Error ? error : new Error(`${context}: ${baseMessage}`);
}

async function readErrorBodySummary(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    if (!text) return `${response.status} ${response.statusText}`.trim();

    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        if (isRecord(parsed.error)) {
          const msg = asNonEmptyString(parsed.error.message);
          if (msg) return msg;
        }
        const topMsg = asNonEmptyString(parsed.message) ?? asNonEmptyString(parsed.error);
        if (topMsg) return topMsg;
      }
    } catch {
      // Fall through to plain text preview
    }

    return text.replace(/\s+/g, ' ').slice(0, 240);
  } catch {
    return `${response.status} ${response.statusText}`.trim();
  }
}

function extractOpenAiContent(payload: unknown, context: string): string {
  if (!isRecord(payload)) {
    throw new Error(`${context}: Unexpected non-object response from local server.`);
  }

  if (isRecord(payload.error)) {
    const errMsg = asNonEmptyString(payload.error.message);
    if (errMsg) {
      throw new Error(`${context}: Server returned error — ${errMsg}`);
    }
  }

  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error(`${context}: Server response contained no completion choices.`);
  }

  const firstChoice = choices[0];
  if (!isRecord(firstChoice)) {
    throw new Error(`${context}: Malformed choice object in server response.`);
  }

  const message = firstChoice.message;
  if (!isRecord(message)) {
    throw new Error(`${context}: Server choice did not include a message payload.`);
  }

  const content = message.content;
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (isRecord(part) && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
    if (parts.length > 0) {
      return parts.join('\n');
    }
  }

  throw new Error(`${context}: Server message did not contain readable text content.`);
}

// ---------------------------------------------------------------------------
// Apple Silicon M1 16GB Memory Saver Helper
// ---------------------------------------------------------------------------

/**
 * Best-effort Ollama model unload (`keep_alive: 0`) to release Apple Silicon
 * unified memory between Stage 1 (Vision OCR) and Stage 3 (Mistral Humanizer).
 * Fails silently on non-Ollama / OpenAI-only servers (e.g. llama.cpp, LM Studio).
 */
export async function unloadOllamaModel(baseUrl: string, model: string): Promise<void> {
  const trimmedUrl = baseUrl.trim();
  const trimmedModel = model.trim();
  if (!trimmedUrl || !trimmedModel) return;

  const ollamaRoot = deriveOllamaRootUrl(trimmedUrl);
  const unloadUrl = `${ollamaRoot}/api/generate`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    await fetch(unloadUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: trimmedModel,
        prompt: '',
        keep_alive: 0,
        stream: false,
      }),
      signal: controller.signal,
    });
  } catch {
    // Intentionally silent — OpenAI-only servers do not implement /api/generate
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Server-Side Env Status Check (.env.local GEMINI_API_KEY detection)
// ---------------------------------------------------------------------------

/**
 * Checks whether the local Vite dev/preview server has a server-side
 * `GEMINI_API_KEY` configured in `.env.local` / `.env`.
 * Never receives or exposes the key itself; safely resolves to `false` on errors.
 */
export async function checkServerEnvStatus(): Promise<ServerEnvStatus> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);

  try {
    const response = await fetch('/api/env-status', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) {
      return { hasServerGeminiKey: false };
    }
    const payload = (await response.json()) as unknown;
    return {
      hasServerGeminiKey: isRecord(payload) && payload.hasServerGeminiKey === true,
    };
  } catch {
    return { hasServerGeminiKey: false };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Math Detection, Monoline Sanitization & Token Preservation Guards
// ---------------------------------------------------------------------------

const MATH_KEYWORD_REGEX =
  /\b(berechne|l[oö]se\s+die\s+gleichung|l[oö]se\s+nach|gleichungssystem|quadratische\s+gleichung|termvereinfachung|vereinfache|ableitung|integral|nullstellen|scheitelpunkt|steigung|pythagoras|fl[aä]cheninhalt|umfang|volumen|prozentwert|grundwert|zinssatz|solve\s+for|solve\s+the\s+equation|calculate|simplify|factorize|differentiate|integrate|quadratic|derivative|perimeter|hypotenuse|equation)\b/i;

const MATH_FORMULA_REGEX =
  /(?:[a-zA-Z]\s*\(\s*[a-zA-Z]\s*\)\s*=|\d+\s*[a-zA-Z]\s*[+\-*/=^]|[a-zA-Z]\s*\^\s*\d+|\d+\s*[+\-*/÷×^]\s*\d+|=\s*(?:\?|_+|\d|-?\d|[a-zA-Z]\b)|[≈≤≥±√∫∑])/;

/**
 * Conservative heuristic to identify math/calculation/formula questions
 * without false-positives on prose containing chemical formulas (CO2, H2O) or simple counts.
 */
function looksLikeMathQuestion(question: string): boolean {
  const trimmed = question.trim();
  if (!trimmed) return false;
  if (MATH_FORMULA_REGEX.test(trimmed)) return true;
  if (MATH_KEYWORD_REGEX.test(trimmed)) return true;
  return false;
}

/**
 * Conservative heuristic to detect whether a generated text block contains an
 * algebraic/numeric calculation so Stage 3 polish never alters math steps.
 */
function looksLikeMathExpression(text: string): boolean {
  const withoutArrows = text.replace(/->|=>|→/g, ' ');
  if (/[≈≤≥±√∫∑]/.test(withoutArrows)) return true;
  if (/(?:^|\s)[a-zA-Z]\s*\(\s*[a-zA-Z0-9]\s*\)\s*=/.test(withoutArrows)) return true;
  if (/\d+\s*[a-zA-Z]?\s*[+\-*/÷×^]\s*-?\d+/.test(withoutArrows)) return true;
  if (/(?:^|[\s(])[a-zA-Z]\s*=\s*-?\d+(?:[.,]\d+)?/.test(withoutArrows)) return true;
  if (/[a-zA-Z0-9]\s*\^\s*\d+/.test(withoutArrows)) return true;
  return false;
}

function inferOcrItemKind(rawKind: unknown, question: string): 'text' | 'math' {
  if (typeof rawKind === 'string') {
    const lower = rawKind.trim().toLowerCase();
    if (
      lower === 'math' ||
      lower === 'equation' ||
      lower === 'calculation' ||
      lower === 'formula' ||
      lower === 'numeric'
    ) {
      return 'math';
    }
    if (
      lower === 'text' ||
      lower === 'prose' ||
      lower === 'short-answer' ||
      lower === 'essay'
    ) {
      return 'text';
    }
  }
  return looksLikeMathQuestion(question) ? 'math' : 'text';
}

/**
 * Extracts a canonical sorted multiset of all numeric values, signed negatives,
 * and math operator tokens from text. Used as a hard code-level safety guard in
 * Stage 3 so local polishing can never mutate numbers or equations.
 */
function extractMathAndNumericTokens(text: string): string[] {
  const tokens: string[] = [];
  // Remove arrow tokens before scanning operators so `->` / `=>` aren't treated as `-` or `=`
  const normalized = text.replace(/->|=>|→/g, ' ');

  // 1. All numeric values (integers and decimals with `.` or `,`)
  const numberMatches = normalized.match(/\d+(?:[.,]\d+)?/g);
  if (numberMatches) {
    for (const num of numberMatches) {
      tokens.push(`N:${num}`);
    }
  }

  // 2. Negative sign attached directly to a number (e.g. `-7`, `= -3.5`)
  const negativeRegex = /(?:^|[\s=([+*/÷×,])(-\d+(?:[.,]\d+)?)/g;
  let negMatch: RegExpExecArray | null = negativeRegex.exec(normalized);
  while (negMatch !== null) {
    tokens.push(`NEG:${negMatch[1]}`);
    negMatch = negativeRegex.exec(normalized);
  }

  // 3. Explicit subtraction between math operands (e.g. `3x - 7`, `10 - 4`)
  const subMatches = normalized.match(/[0-9a-zA-Z)]\s+-\s+[0-9a-zA-Z(]/g);
  if (subMatches) {
    for (let i = 0; i < subMatches.length; i++) {
      tokens.push('OP:-');
    }
  }

  // 4. Explicit math symbols & operators
  const opMatches = normalized.match(/[=≈≤≥±^°÷×*+/]/g);
  if (opMatches) {
    for (const op of opMatches) {
      tokens.push(`OP:${op}`);
    }
  }

  tokens.sort();
  return tokens;
}

/**
 * Returns true iff `polished` preserves every single numeric value and math
 * operator token from `original` without dropping, changing, or inventing any.
 */
export function preservesMathAndNumericTokens(original: string, polished: string): boolean {
  const origTokens = extractMathAndNumericTokens(original);
  const nextTokens = extractMathAndNumericTokens(polished);

  if (origTokens.length !== nextTokens.length) {
    return false;
  }
  for (let i = 0; i < origTokens.length; i++) {
    if (origTokens[i] !== nextTokens[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Converts stray LaTeX math syntax into clean monoline plotter-safe characters
 * while preserving ordinary text and currency values.
 */
export function sanitizeMonolineText(text: string): string {
  let out = stripMarkdownArtifacts(text);

  // Convert common LaTeX commands to clean monoline Unicode/ASCII
  out = out
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '($1)/($2)')
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, 'sqrt($1)')
    .replace(/\\(?:cdot|times)\b/g, '*')
    .replace(/\\div\b/g, '/')
    .replace(/\\approx\b/g, '≈')
    .replace(/\\(?:leq|le)\b/g, '≤')
    .replace(/\\(?:geq|ge)\b/g, '≥')
    .replace(/\\pm\b/g, '±')
    .replace(/\\(?:rightarrow|Rightarrow|to)\b/g, '->')
    .replace(/\\circ\b/g, '°')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\\,/g, ' ');

  // Strip inline $...$ LaTeX wrappers only when inner content looks algebraic/symbolic
  out = out.replace(/\$([^$\n]{1,120})\$/g, (full, inner: string) => {
    if (/[=^\\+\-*/≈≤≥±()]/.test(inner)) {
      return inner.trim();
    }
    return full;
  });

  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// 2. Stage 1 — Local Vision OCR (Full-Task Detection & Per-Task Placement)
// ---------------------------------------------------------------------------

const STAGE1_SYSTEM_PROMPT = [
  'You are a thorough, high-precision worksheet OCR & layout analyzer.',
  'Scan the ENTIRE A4 worksheet image from top to bottom and extract EVERY SINGLE task and sub-task (e.g. 1., 1a), 1b), 2a), 2b), 3., bonus/extra tasks) — including tasks that have NO printed answer space.',
  'For each task, decide whether the student should write the answer directly on the worksheet ("worksheet") or on a separate notebook/external sheet ("external").',
  'Respond ONLY with strict valid JSON and no markdown fences or extra commentary.',
].join(' ');

const STAGE1_USER_PROMPT = [
  'Scan the entire flattened A4 worksheet image from top to bottom and extract EVERY task and sub-task (including sub-parts like 2a, 2b and bonus tasks), even if a task has no blank answer lines.',
  'Return ONLY valid JSON matching this exact schema:',
  '{',
  '  "title": "Worksheet title or topic",',
  '  "items": [',
  '    {',
  '      "id": "1a",',
  '      "question": "Full exact question text",',
  '      "kind": "text" | "math",',
  '      "box_2d": [ymin, xmin, ymax, xmax] | null,',
  '      "targetSheet": "worksheet" | "external",',
  '      "placementReason": "3-6 word visual reason"',
  '    }',
  '  ]',
  '}',
  'Rules:',
  '- Do NOT skip any task or sub-task, even at the bottom or in a sidebar/bonus box, and even when no blank answer space is printed.',
  '- Set "kind" to "math" for equations, calculations, numeric/algebraic problems, or formula blanks; otherwise set "kind" to "text".',
  '- box_2d coordinates MUST be integers normalized to 0..1000 relative to the full A4 image ([ymin, xmin, ymax, xmax]) covering the empty answer space (blank line, dotted line, table cell, or fill-in box). If there is no dedicated answer space, set "box_2d": null.',
  '- Set "targetSheet" per task based on visual layout:',
  '  * "worksheet" when there is a visible blank, dotted line, table cell, or box (box_2d non-null) large enough for the answer.',
  '  * "external" when there is no answer area (box_2d: null), the text says "auf einem Extrablatt" / "im Heft" / "on a separate sheet", OR the task clearly requires a multi-step math derivation or full paragraph that will not fit in the printed space.',
  '- Set "placementReason" to a short 3-6 word rationale (e.g. "printed answer lines", "table cell blank", "no box / long proof", "says auf Extrablatt").',
  '- Keep original language (e.g. German or English) accurately, including umlauts (ä, ö, ü, ß).',
  '- Output ONLY the JSON object.',
].join('\n');

const EXTERNAL_SHEET_CUE_REGEX =
  /\b(extrablatt|extra\s+blatt|im\s+heft|ins\s+heft|auf\s+einem\s+(?:eigenen|separaten)\s+blatt|beiblatt|separate\s+sheet|on\s+a\s+separate\s+paper|in\s+your\s+notebook)\b/i;

function inferTargetSheet(
  rawTarget: unknown,
  box2d: [number, number, number, number] | null,
  question: string,
): TargetSheet {
  if (typeof rawTarget === 'string') {
    const lower = rawTarget.trim().toLowerCase();
    if (
      lower === 'worksheet' ||
      lower === 'scan' ||
      lower === 'inline' ||
      lower === 'gap-fill' ||
      lower === 'sheet'
    ) {
      return 'worksheet';
    }
    if (
      lower === 'external' ||
      lower === 'separate' ||
      lower === 'standalone' ||
      lower === 'notebook' ||
      lower === 'heft' ||
      lower === 'extrablatt'
    ) {
      return 'external';
    }
  }
  if (EXTERNAL_SHEET_CUE_REGEX.test(question)) {
    return 'external';
  }
  return box2d ? 'worksheet' : 'external';
}

function defaultPlacementReason(
  targetSheet: TargetSheet,
  box2d: [number, number, number, number] | null,
  question: string,
): string {
  if (targetSheet === 'worksheet') {
    return box2d ? 'printed answer box' : 'inline worksheet space';
  }
  if (EXTERNAL_SHEET_CUE_REGEX.test(question)) {
    return 'requested on external sheet';
  }
  return box2d ? 'tight box / long solution' : 'no answer box on sheet';
}

function normalizeBox2d(raw: unknown): [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 4) {
    return null;
  }

  const nums: number[] = [];
  for (const val of raw) {
    const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
    if (!Number.isFinite(n)) return null;
    nums.push(clamp(Math.round(n), 0, 1000));
  }

  let [ymin, xmin, ymax, xmax] = nums;
  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

  // Discard degenerate boxes too small to hold handwriting
  if (ymax - ymin < 6 || xmax - xmin < 10) {
    return null;
  }

  return [ymin, xmin, ymax, xmax];
}

function validateOcrResult(parsed: unknown): OcrResult {
  let rawTitle = 'Worksheet';
  let rawItems: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (isRecord(parsed)) {
    rawTitle = asNonEmptyString(parsed.title) ?? asNonEmptyString(parsed.topic) ?? 'Worksheet';
    if (Array.isArray(parsed.items)) {
      rawItems = parsed.items;
    } else if (Array.isArray(parsed.questions)) {
      rawItems = parsed.questions;
    } else if (Array.isArray(parsed.tasks)) {
      rawItems = parsed.tasks;
    }
  } else {
    throw new Error('Stage 1 OCR: Expected a JSON object with "title" and "items".');
  }

  const usedIds = new Set<string>();
  const items: OcrItem[] = [];

  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i];
    if (!isRecord(entry)) continue;

    const question =
      asNonEmptyString(entry.question) ??
      asNonEmptyString(entry.text) ??
      asNonEmptyString(entry.prompt);
    if (!question) continue;

    let id =
      asNonEmptyString(entry.id) ??
      (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : null) ??
      String(items.length + 1);

    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}.${suffix}`)) {
        suffix++;
      }
      id = `${id}.${suffix}`;
    }
    usedIds.add(id);

    const boxRaw = entry.box_2d ?? entry.box ?? entry.bbox ?? null;
    const box_2d = boxRaw === null ? null : normalizeBox2d(boxRaw);
    const kind = inferOcrItemKind(entry.kind ?? entry.type, question);
    const targetSheet = inferTargetSheet(
      entry.targetSheet ?? entry.target_sheet ?? entry.placement,
      box_2d,
      question,
    );
    const rawReason =
      asNonEmptyString(entry.placementReason) ??
      asNonEmptyString(entry.placement_reason) ??
      asNonEmptyString(entry.reason);
    const placementReason =
      rawReason !== null
        ? rawReason.slice(0, 64)
        : defaultPlacementReason(targetSheet, box_2d, question);

    items.push({ id, question, box_2d, kind, targetSheet, placementReason });
  }

  if (items.length === 0) {
    throw new Error(
      'Stage 1 OCR: No worksheet questions were extracted. Check image clarity or switch to Direct Questions mode.',
    );
  }

  return { title: rawTitle, items };
}

/**
 * Stage 1: Extracts worksheet questions and normalized `box_2d` answer coordinates
 * from a flattened A4 scan using a local OpenAI-compatible Vision endpoint.
 * Strictly never transmits images to cloud APIs.
 */
export async function runStage1Ocr(
  imageDataUrl: string,
  settings: AiPipelineSettings,
  signal?: AbortSignal,
): Promise<OcrResult> {
  const trimmedImage = imageDataUrl.trim();
  if (!trimmedImage) {
    throw new Error('Stage 1 OCR: No worksheet scan image provided.');
  }

  const baseUrl = normalizeBaseUrl(settings.stage1.baseUrl, 'Stage 1 OCR');
  if (/generativelanguage\.googleapis\.com/i.test(baseUrl)) {
    throw new Error(
      'Stage 1 OCR: Privacy violation blocked — worksheet images must only be sent to a local Vision endpoint, never to Gemini.',
    );
  }

  const model = settings.stage1.model.trim();
  if (!model) {
    throw new Error('Stage 1 OCR: Vision model name is empty. Configure it in AI Settings.');
  }

  const normalizedImageUrl = trimmedImage.startsWith('data:')
    ? trimmedImage
    : `data:image/jpeg;base64,${trimmedImage}`;

  const endpointUrl = `${baseUrl}/chat/completions`;
  const headers = buildJsonHeaders(settings.stage1.apiKey);

  let response: Response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: STAGE1_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: STAGE1_USER_PROMPT },
              {
                type: 'image_url',
                image_url: { url: normalizedImageUrl },
              },
            ],
          },
        ],
      }),
      signal,
    });
  } catch (error) {
    throw formatNetworkError(error, 'Stage 1 OCR', endpointUrl);
  }

  if (!response.ok) {
    const detail = await readErrorBodySummary(response);
    throw new Error(`Stage 1 OCR: Local server returned HTTP ${response.status} (${detail}).`);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    throw new Error('Stage 1 OCR: Local server returned invalid JSON response.');
  }

  const content = extractOpenAiContent(payload, 'Stage 1 OCR');
  const parsed = extractJsonFromLlmResponse<unknown>(content, 'Stage 1 OCR');
  const result = validateOcrResult(parsed);

  // M1 16GB Memory Saver: free Vision model from Ollama unified RAM before Stage 3
  if (
    settings.m1MemorySaver &&
    !signal?.aborted &&
    isOllamaEndpoint(settings.stage1.baseUrl, settings.stage1.preset)
  ) {
    await unloadOllamaModel(settings.stage1.baseUrl, model);
  }

  return result;
}

// ---------------------------------------------------------------------------
// 3. Stage 2 — Google Gemini Text-Only Designer & Solver
// ---------------------------------------------------------------------------

const STAGE2_SOLVER_SYSTEM_PROMPT = [
  'You are an accurate academic tutor solving worksheet questions.',
  'Answer each item accurately, clearly, and in the SAME language as the question (e.g., German for German questions, English for English questions).',
  'For math problems, show clean step-by-step monoline math using =, +, -, *, /, ->, ≈, ≤, ≥, °, ±, ^ (NO LaTeX or Markdown).',
  'Return ONLY a valid JSON array matching: [{"id": "<item id>", "raw_answer": "<accurate factual answer>"}].',
  'Include every item id exactly once. Do not include markdown code fences.',
].join(' ');

async function callGeminiJsonApi(params: {
  settings: AiPipelineSettings;
  systemInstruction: string;
  userPrompt: string;
  temperature: number;
  signal?: AbortSignal;
}): Promise<string> {
  const { settings, systemInstruction, userPrompt, temperature, signal } = params;
  const model = settings.stage2.model.trim() || 'gemini-2.5-flash';
  const clientApiKey = settings.stage2.apiKey.trim();
  const useServerProxy = clientApiKey.length === 0;

  const endpointUrl = useServerProxy
    ? `/proxy/gemini/v1beta/models/${encodeURIComponent(model)}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (!useServerProxy) {
    headers['x-goog-api-key'] = clientApiKey;
  }

  let response: Response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature,
        },
      }),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error instanceof Error ? error : new DOMException('Request aborted', 'AbortError');
    }
    if (useServerProxy) {
      throw new Error(
        'Stage 2 Gemini: Could not reach the local /proxy/gemini server endpoint. Add GEMINI_API_KEY=... to .env.local (with Vite dev server running) or paste your Gemini API key in AI Settings.',
      );
    }
    throw formatNetworkError(error, 'Stage 2 Gemini', 'https://generativelanguage.googleapis.com');
  }

  if (!response.ok) {
    const detail = await readErrorBodySummary(response);
    if (useServerProxy && (response.status === 401 || /GEMINI_API_KEY not set/i.test(detail))) {
      throw new Error(
        'Stage 2 Gemini: No Gemini API key configured. Either set GEMINI_API_KEY=... in .env.local (and restart Vite) or paste a Gemini API key in AI Settings.',
      );
    }
    if (useServerProxy && response.status === 404) {
      throw new Error(
        'Stage 2 Gemini: Server proxy /proxy/gemini is unavailable in this environment. Paste your Gemini API key in AI Settings or run via `npm run dev`.',
      );
    }
    throw new Error(`Stage 2 Gemini: API returned HTTP ${response.status} (${detail}).`);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    throw new Error('Stage 2 Gemini: API returned malformed JSON.');
  }

  return extractGeminiResponseText(payload);
}

function extractGeminiResponseText(payload: unknown): string {
  if (!isRecord(payload)) {
    throw new Error('Stage 2 Gemini: Unexpected non-object response from Gemini API.');
  }

  if (isRecord(payload.error)) {
    const errMsg = asNonEmptyString(payload.error.message);
    if (errMsg) {
      throw new Error(`Stage 2 Gemini: API error — ${errMsg}`);
    }
  }

  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    if (isRecord(payload.promptFeedback)) {
      const blockReason = asNonEmptyString(payload.promptFeedback.blockReason);
      if (blockReason) {
        throw new Error(`Stage 2 Gemini: Request was blocked by safety filter (${blockReason}).`);
      }
    }
    throw new Error('Stage 2 Gemini: API returned no answer candidates.');
  }

  const first = candidates[0];
  if (!isRecord(first)) {
    throw new Error('Stage 2 Gemini: Malformed candidate object.');
  }

  const content = first.content;
  if (!isRecord(content) || !Array.isArray(content.parts)) {
    const finishReason = asNonEmptyString(first.finishReason);
    throw new Error(
      `Stage 2 Gemini: Candidate contained no text parts${finishReason ? ` (finishReason: ${finishReason})` : ''}.`,
    );
  }

  const textParts: string[] = [];
  for (const part of content.parts) {
    if (isRecord(part) && typeof part.text === 'string') {
      textParts.push(part.text);
    }
  }

  const joined = textParts.join('\n').trim();
  if (!joined) {
    throw new Error('Stage 2 Gemini: Model returned empty text.');
  }

  return joined;
}

function validateGeminiAnswers(parsed: unknown, ocr: OcrResult): GeminiAnswerItem[] {
  let rawArray: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawArray = parsed;
  } else if (isRecord(parsed)) {
    if (Array.isArray(parsed.answers)) {
      rawArray = parsed.answers;
    } else if (Array.isArray(parsed.items)) {
      rawArray = parsed.items;
    } else if (Array.isArray(parsed.results)) {
      rawArray = parsed.results;
    }
  }

  if (rawArray.length === 0) {
    throw new Error('Stage 2 Gemini: Expected a non-empty JSON array of { id, raw_answer }.');
  }

  const answerById = new Map<string, string>();
  const orderedFallback: GeminiAnswerItem[] = [];

  for (let i = 0; i < rawArray.length; i++) {
    const entry = rawArray[i];
    if (!isRecord(entry)) continue;

    const rawId =
      asNonEmptyString(entry.id) ??
      (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : null) ??
      ocr.items[i]?.id ??
      String(i + 1);

    const rawAnswer =
      asNonEmptyString(entry.raw_answer) ??
      asNonEmptyString(entry.answer) ??
      asNonEmptyString(entry.solution) ??
      asNonEmptyString(entry.text);

    if (!rawAnswer) continue;

    const cleaned = sanitizeMonolineText(rawAnswer);
    answerById.set(rawId, cleaned);
    orderedFallback.push({ id: rawId, raw_answer: cleaned });
  }

  if (orderedFallback.length === 0) {
    throw new Error('Stage 2 Gemini: Could not extract any valid answers from response.');
  }

  // Align outputs with OCR item order when possible
  const aligned: GeminiAnswerItem[] = [];
  for (let i = 0; i < ocr.items.length; i++) {
    const item = ocr.items[i];
    const matched = answerById.get(item.id) ?? orderedFallback[i]?.raw_answer;
    if (matched) {
      aligned.push({ id: item.id, raw_answer: matched });
    }
  }

  return aligned.length > 0 ? aligned : orderedFallback;
}

/**
 * Legacy Stage 2 helper: Sends ONLY plain text questions (never images!) to Google Gemini
 * REST API (via client API key or `/proxy/gemini` server proxy) to obtain factual solutions.
 */
export async function runStage2GeminiSolver(
  ocr: OcrResult,
  settings: AiPipelineSettings,
  signal?: AbortSignal,
): Promise<GeminiAnswerItem[]> {
  if (!ocr.items || ocr.items.length === 0) {
    throw new Error('Stage 2 Gemini: No questions to solve.');
  }

  // Strictly text-only payload — never includes image data
  const textOnlyInput = {
    title: ocr.title,
    items: ocr.items.map((item) => ({
      id: item.id,
      question: item.question,
      kind: item.kind ?? (looksLikeMathQuestion(item.question) ? 'math' : 'text'),
    })),
  };

  const responseText = await callGeminiJsonApi({
    settings,
    systemInstruction: STAGE2_SOLVER_SYSTEM_PROMPT,
    userPrompt: `Solve these worksheet items accurately and return JSON [{"id": string, "raw_answer": string}]:\n\n${JSON.stringify(textOnlyInput, null, 2)}`,
    temperature: 0.2,
    signal,
  });

  const parsed = extractJsonFromLlmResponse<unknown>(responseText, 'Stage 2 Gemini');
  return validateGeminiAnswers(parsed, ocr);
}

function buildStage2GapFillPrompt(
  ocr: OcrResult,
  itemsWithBudgets: readonly {
    id: string;
    question: string;
    kind: 'text' | 'math';
    budget: BoxBudget | null;
  }[],
  styleProfile: string,
): { system: string; user: string } {
  const system = [
    'You are InkPlot Stage 2 — an expert academic solver, math tutor, and natural student handwriting editor.',
    'You receive strictly text-only worksheet questions (no images) plus exact millimeter box budgets where each handwritten answer must physically fit on an A4 sheet.',
    `Student writing style profile: ${styleProfile}`,
    'Return ONLY strict valid JSON matching this exact schema:',
    '{',
    '  "answers": [',
    '    {',
    '      "id": "<item id>",',
    '      "text": "<accurate, humanized, box-fitted answer>",',
    '      "kind": "text" | "math"',
    '    }',
    '  ]',
    '}',
    'Strict rules:',
    '1. Language & accuracy: Answer every item accurately in the SAME language as the question (e.g. German for German questions, English for English questions). Include every item id exactly once.',
    '2. Math items (kind: "math"): Solve completely with clear intermediate steps and final result (respecting budget.maxLines and budget.maxChars). Use ONLY clean monoline plotter-safe characters: =, +, -, *, /, ->, ≈, ≤, ≥, °, ±, ^, (, ). STRICTLY NO LaTeX (\\frac, \\sqrt, \\cdot, $...$) and NO Markdown.',
    '3. Prose items (kind: "text"): Write directly in authentic, concise student handwriting style matching the style profile (plain everyday wording, natural abbreviations like z.B., bzw., ca., -> where appropriate, zero robotic AI fluff).',
    '4. Box fitting: When budget is provided, size "text" explicitly so it fits comfortably within budget.maxChars characters and budget.maxLines lines (use \\n line breaks only when budget.maxLines > 1).',
    '5. Formatting: NEVER use Markdown (**, __, *, #, backticks, or code fences). Output ONLY the JSON object.',
  ].join('\n');

  const user = [
    `Worksheet title: ${ocr.title}`,
    'Solve, humanize, and fit each item within its physical A4 box budget:',
    JSON.stringify({ items: itemsWithBudgets }, null, 2),
  ].join('\n\n');

  return { system, user };
}

function buildStage2StandalonePrompt(
  ocr: OcrResult,
  itemsPayload: readonly { id: string; question: string; kind: 'text' | 'math' }[],
  paperMode: PaperMode,
  styleProfile: string,
): { system: string; user: string } {
  const paperLabel =
    paperMode === 'liniert'
      ? 'Liniert (9mm ruled German school paper)'
      : paperMode === 'kariert'
        ? 'Kariert (5mm squared German school paper / 10mm line spacing)'
        : 'Blank A4 sheet';

  const system = [
    'You are InkPlot Stage 2 — an expert academic solver, math tutor, and handwritten student sheet designer.',
    `Target paper: ${paperLabel}.`,
    `Student writing style profile: ${styleProfile}`,
    'Return ONLY strict valid JSON matching this exact schema:',
    '{',
    '  "date": "DD.MM.YYYY",',
    '  "title": "Concise handwritten sheet title",',
    '  "answers": [',
    '    { "id": "1", "text": "Concise solved answer for item 1", "kind": "text" | "math" }',
    '  ],',
    '  "blocks": [',
    '    {',
    '      "kind": "task" | "bullet" | "text" | "margin-note",',
    '      "label": "1." | "a)" | "-" | "->",',
    '      "text": "Natural student handwritten text or clean monoline math steps",',
    '      "indentLevel": 0 | 1 | 2,',
    '      "underline": false,',
    '      "gapLinesAfter": 0 | 1,',
    '      "isMath": false',
    '    }',
    '  ]',
    '}',
    'Strict rules:',
    '1. Language & accuracy: Solve every item accurately in the SAME language as the worksheet questions. Include all item solutions in both "answers" and "blocks".',
    '2. Math items (kind: "math"): Show clear step-by-step calculations and the final answer on clean lines, setting "isMath": true on every block containing equations, formulas, or calculations. Use ONLY clean monoline plotter-safe characters (=, +, -, *, /, ->, ≈, ≤, ≥, °, ±, ^). STRICTLY NO LaTeX (\\frac, \\sqrt, \\cdot, $...$) and NO Markdown.',
    '3. Natural student wording: Phrase explanations directly in authentic student handwriting style matching the style profile (plain phrasing, natural abbreviations like z.B., bzw., ca., ->, zero AI fluff).',
    '4. Authentic notebook layout: Numbered tasks ("1.", "2.", "a)"), indented bullets for multi-part explanations, natural blank lines (gapLinesAfter: 1 after major tasks), and 1-2 brief margin/arrow notes (kind: "margin-note", e.g. "→ Merke: ...").',
    '5. Formatting: NEVER use Markdown syntax (**, __, *, #, ```). Output ONLY the JSON object.',
  ].join('\n');

  const user = [
    `Today's date: ${formatGermanDate()}`,
    `Worksheet title: ${ocr.title}`,
    'Solve all items and design a complete multi-page-safe handwritten student sheet:',
    JSON.stringify({ items: itemsPayload }, null, 2),
  ].join('\n\n');

  return { system, user };
}

function parseStage2GapFillDrafts(
  parsed: unknown,
  ocr: OcrResult,
  budgetsByIndex: readonly (BoxBudget | null)[],
): { itemDrafts: Stage2ItemDraft[]; answers: GeminiAnswerItem[]; answerMap: Map<string, string> } {
  let rawArray: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawArray = parsed;
  } else if (isRecord(parsed)) {
    if (Array.isArray(parsed.answers)) {
      rawArray = parsed.answers;
    } else if (Array.isArray(parsed.items)) {
      rawArray = parsed.items;
    } else if (Array.isArray(parsed.results)) {
      rawArray = parsed.results;
    }
  }

  if (rawArray.length === 0) {
    throw new Error('Stage 2 Gemini: Expected a non-empty JSON list of solved answers.');
  }

  const byId = new Map<string, { text: string; kind?: 'text' | 'math' }>();
  const ordered: { id: string; text: string; kind?: 'text' | 'math' }[] = [];

  for (let i = 0; i < rawArray.length; i++) {
    const entry = rawArray[i];
    if (!isRecord(entry)) continue;

    const id =
      asNonEmptyString(entry.id) ??
      (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : null) ??
      ocr.items[i]?.id ??
      String(i + 1);

    const rawText =
      asNonEmptyString(entry.text) ??
      asNonEmptyString(entry.answer) ??
      asNonEmptyString(entry.raw_answer) ??
      asNonEmptyString(entry.solution);
    if (!rawText) continue;

    const cleaned = sanitizeMonolineText(rawText);
    const parsedKind =
      typeof entry.kind === 'string'
        ? entry.kind.trim().toLowerCase() === 'math'
          ? 'math'
          : entry.kind.trim().toLowerCase() === 'text'
            ? 'text'
            : undefined
        : undefined;

    byId.set(id, { text: cleaned, kind: parsedKind });
    ordered.push({ id, text: cleaned, kind: parsedKind });
  }

  if (ordered.length === 0) {
    throw new Error('Stage 2 Gemini: Could not extract any valid answers from Gemini output.');
  }

  const itemDrafts: Stage2ItemDraft[] = [];
  const answers: GeminiAnswerItem[] = [];
  const answerMap = new Map<string, string>();

  for (let i = 0; i < ocr.items.length; i++) {
    const item = ocr.items[i];
    const matched = byId.get(item.id) ?? ordered[i];
    const text = matched?.text ?? '';
    if (!text) continue;

    const baseKind = item.kind ?? (looksLikeMathQuestion(item.question) ? 'math' : 'text');
    const resolvedKind: 'text' | 'math' =
      baseKind === 'math' || matched?.kind === 'math' || looksLikeMathExpression(text)
        ? 'math'
        : 'text';

    itemDrafts.push({
      id: item.id,
      text,
      kind: resolvedKind,
      targetSheet: 'worksheet',
      box_2d: item.box_2d,
      budget: budgetsByIndex[i] ?? null,
    });
    answers.push({ id: item.id, raw_answer: text });
    answerMap.set(item.id, text);
  }

  if (answers.length === 0) {
    for (let i = 0; i < ordered.length; i++) {
      const entry = ordered[i];
      const kind: 'text' | 'math' =
        entry.kind === 'math' || looksLikeMathExpression(entry.text) ? 'math' : 'text';
      itemDrafts.push({
        id: entry.id,
        text: entry.text,
        kind,
        targetSheet: 'worksheet',
        box_2d: null,
        budget: null,
      });
      answers.push({ id: entry.id, raw_answer: entry.text });
      answerMap.set(entry.id, entry.text);
    }
  }

  return { itemDrafts, answers, answerMap };
}

function resolveExternalPaperMode(
  paperMode: PaperMode,
  externalPaperMode?: ExternalPaperMode,
): ExternalPaperMode {
  if (
    externalPaperMode === 'liniert' ||
    externalPaperMode === 'kariert' ||
    externalPaperMode === 'blank'
  ) {
    return externalPaperMode;
  }
  if (paperMode === 'kariert' || paperMode === 'blank') {
    return paperMode;
  }
  return 'liniert';
}

function isLikelyGermanWorksheet(ocr: OcrResult, styleProfile: string): boolean {
  const combined = `${ocr.title} ${ocr.items.map((i) => i.question).join(' ')} ${styleProfile}`.toLowerCase();
  if (/[äöüß]/.test(combined)) return true;
  if (/\b(aufgabe|nenne|berechne|erklare|lose|gleichung|warum|biologie|mathe|physik|chemie|geschichte|deutsch|gymnasium|extrablatt|z\.b\.|bzw\.)\b/.test(combined)) {
    return true;
  }
  return false;
}

function buildStage2AutoHybridPrompt(
  ocr: OcrResult,
  itemsPayload: readonly {
    id: string;
    question: string;
    kind: 'text' | 'math';
    targetSheet: TargetSheet;
    placementReason?: string;
    budget: BoxBudget | null;
  }[],
  externalPaperMode: ExternalPaperMode,
  styleProfile: string,
  germanPointer: string,
): { system: string; user: string } {
  const paperLabel =
    externalPaperMode === 'liniert'
      ? 'Liniert (9mm ruled German school paper)'
      : externalPaperMode === 'kariert'
        ? 'Kariert (5mm squared German school paper / 10mm line spacing)'
        : 'Blank A4 sheet';

  const system = [
    'You are InkPlot Stage 2 — an expert academic solver, math tutor, and synced multi-surface handwriting designer.',
    'You receive the COMPLETE list of worksheet tasks in ONE call — some routed to "worksheet" (printed blanks on Page 1) and some routed to "external" (a separate continuation notebook sheet).',
    `External continuation paper: ${paperLabel}.`,
    `Student writing style profile: ${styleProfile}`,
    'Return ONLY strict valid JSON matching this exact schema:',
    '{',
    '  "worksheetAnswers": [',
    '    {',
    '      "id": "<item id>",',
    '      "text": "<concise fitted answer for worksheet box, OR short pointer if overflowToExternal is true>",',
    '      "kind": "text" | "math",',
    '      "overflowToExternal": false',
    '    }',
    '  ],',
    '  "externalSheet": {',
    '    "date": "DD.MM.YYYY",',
    '    "title": "Concise continuation sheet title",',
    '    "blocks": [',
    '      {',
    '        "kind": "task" | "bullet" | "text" | "margin-note",',
    '        "label": "2b)" | "3." | "-" | "->",',
    '        "text": "Natural student handwritten text or clean monoline math steps",',
    '        "indentLevel": 0 | 1 | 2,',
    '        "underline": false,',
    '        "gapLinesAfter": 0 | 1,',
    '        "isMath": false',
    '      }',
    '    ]',
    '  },',
    '  "answers": [',
    '    { "id": "<item id>", "text": "<complete solved answer summary>", "kind": "text" | "math" }',
    '  ]',
    '}',
    'Strict rules:',
    '1. Cross-referenced coherence: Solve ALL worksheet and external tasks together so every sub-task stays 100% consistent (e.g. task 2b on the external sheet must use the exact result from 2a on the worksheet!).',
    '2. Worksheet items (targetSheet: "worksheet"): Fit "text" cleanly within budget.maxChars and budget.maxLines. ONLY if a solution genuinely cannot fit without becoming unreadable, set "overflowToExternal": true, put the tiny pointer "' +
      germanPointer +
      '" in worksheetAnswers, AND write the full solution inside externalSheet.blocks with its matching task label.',
    '3. External items (targetSheet: "external", plus any overflowToExternal: true items): Lay them out inside externalSheet.blocks with exact matching labels (e.g. "2b)", "3."), indented math steps/bullets, natural blank line gaps (gapLinesAfter: 1 after major tasks), and 1-2 short margin/arrow notes. If NO items go on the external sheet, set "externalSheet": null.',
    '4. Math items (kind: "math"): Solve completely with clear intermediate steps and final result. Set "isMath": true on every externalSheet block containing equations, formulas, or calculations. Use ONLY clean monoline plotter-safe characters (=, +, -, *, /, ->, ≈, ≤, ≥, °, ±, ^). STRICTLY NO LaTeX (\\frac, \\sqrt, \\cdot, $...$) and NO Markdown.',
    '5. Natural student wording: Match the style profile and original worksheet language (plain everyday phrasing, natural abbreviations like z.B., bzw., ca., ->, zero robotic AI fluff).',
    '6. Include EVERY item id in "answers". Output ONLY the JSON object.',
  ].join('\n');

  const user = [
    `Today's date: ${formatGermanDate()}`,
    `Worksheet title: ${ocr.title}`,
    'Solve all tasks coherently and route each answer to its assigned surface:',
    JSON.stringify({ items: itemsPayload }, null, 2),
  ].join('\n\n');

  return { system, user };
}

/**
 * Rebalanced Stage 2: Sends strictly text-only questions + exact box budgets + per-task
 * placement (`worksheet` vs `external`) + style profile to Google Gemini (using client key
 * or server-side `.env.local` proxy) to produce accurate factual & math answers, natural
 * student wording, and synced multi-page A4 `TextBlock[]` + `pagePaperModes`.
 */
export async function runStage2GeminiDesigner(
  params: Stage2DesignerParams,
): Promise<Stage2DraftResult> {
  const { ocr, mode, paperMode, settings, signal } = params;

  if (!ocr.items || ocr.items.length === 0) {
    throw new Error('Stage 2 Gemini: No questions to solve.');
  }

  const styleProfile = settings.styleProfile.trim() || DEFAULT_STYLE_PROFILE;
  const resolvedExternalPaperMode = resolveExternalPaperMode(paperMode, params.externalPaperMode);

  const budgetsByIndex: (BoxBudget | null)[] = ocr.items.map((item) =>
    item.box_2d ? computeBoxBudget(item.box_2d) : null,
  );

  const resolvedKinds: ('text' | 'math')[] = ocr.items.map((item) =>
    item.kind === 'math' || item.kind === 'text'
      ? item.kind
      : looksLikeMathQuestion(item.question)
        ? 'math'
        : 'text',
  );

  // -------------------------------------------------------------------------
  // Mode 1: Forced Worksheet Only ('gap-fill')
  // -------------------------------------------------------------------------
  if (mode === 'gap-fill') {
    const itemsWithBudgets = ocr.items.map((item, i) => ({
      id: item.id,
      question: item.question,
      kind: resolvedKinds[i],
      budget: budgetsByIndex[i],
    }));

    const prompts = buildStage2GapFillPrompt(ocr, itemsWithBudgets, styleProfile);
    const responseText = await callGeminiJsonApi({
      settings,
      systemInstruction: prompts.system,
      userPrompt: prompts.user,
      temperature: 0.25,
      signal,
    });

    const parsed = extractJsonFromLlmResponse<unknown>(responseText, 'Stage 2 Gemini');
    const { itemDrafts, answers, answerMap } = parseStage2GapFillDrafts(
      parsed,
      ocr,
      budgetsByIndex,
    );
    const layoutResult = buildGapFillBlocks(
      ocr,
      answerMap,
      answers,
      resolvedExternalPaperMode,
    );

    return {
      blocks: layoutResult.blocks,
      pageCount: layoutResult.pageCount,
      pagePaperModes: layoutResult.pagePaperModes,
      answers,
      itemDrafts,
    };
  }

  // -------------------------------------------------------------------------
  // Mode 2: Forced External Sheet Only ('standalone')
  // -------------------------------------------------------------------------
  if (mode === 'standalone') {
    const itemsPayload = ocr.items.map((item, i) => ({
      id: item.id,
      question: item.question,
      kind: resolvedKinds[i],
    }));

    const prompts = buildStage2StandalonePrompt(
      ocr,
      itemsPayload,
      resolvedExternalPaperMode,
      styleProfile,
    );
    const responseText = await callGeminiJsonApi({
      settings,
      systemInstruction: prompts.system,
      userPrompt: prompts.user,
      temperature: 0.3,
      signal,
    });

    const parsed = extractJsonFromLlmResponse<unknown>(responseText, 'Stage 2 Gemini Standalone');

    let answers: GeminiAnswerItem[] = [];
    if (isRecord(parsed) && Array.isArray(parsed.answers) && parsed.answers.length > 0) {
      try {
        answers = validateGeminiAnswers(parsed.answers, ocr);
      } catch {
        answers = [];
      }
    }

    const standaloneSpec = parseStandaloneSpecWithFallback(responseText, ocr, answers);

    if (answers.length === 0) {
      const fallbackTexts = standaloneSpec.blocks.map((b) => formatStandaloneBlockText(b));
      answers = ocr.items.map((item, idx) => ({
        id: item.id,
        raw_answer: fallbackTexts[idx] ?? fallbackTexts.join('\n') ?? '',
      }));
    }

    const answerById = new Map<string, string>();
    for (const a of answers) {
      answerById.set(a.id, a.raw_answer);
    }

    const itemDrafts: Stage2ItemDraft[] = ocr.items.map((item, i) => {
      const text = answerById.get(item.id) ?? answers[i]?.raw_answer ?? '';
      const kind: 'text' | 'math' =
        resolvedKinds[i] === 'math' || looksLikeMathExpression(text) ? 'math' : 'text';
      return {
        id: item.id,
        text,
        kind,
        targetSheet: 'external',
        box_2d: item.box_2d,
        budget: budgetsByIndex[i],
      };
    });

    const layoutResult = layoutStandaloneSheet(standaloneSpec, resolvedExternalPaperMode, 0);

    return {
      blocks: layoutResult.blocks,
      pageCount: layoutResult.pageCount,
      pagePaperModes: layoutResult.pagePaperModes,
      answers,
      itemDrafts,
      standaloneSpec,
    };
  }

  // -------------------------------------------------------------------------
  // Mode 3: Synced Auto Placement ('auto' — Worksheet + External in ONE call)
  // -------------------------------------------------------------------------
  const resolvedTargets: TargetSheet[] = ocr.items.map((item) =>
    item.targetSheet === 'worksheet' || item.targetSheet === 'external'
      ? item.targetSheet
      : item.box_2d
        ? 'worksheet'
        : 'external',
  );

  const overflowPointer = isLikelyGermanWorksheet(ocr, styleProfile)
    ? '→ s. Extrablatt'
    : '→ see ext. sheet';

  const itemsPayload = ocr.items.map((item, i) => ({
    id: item.id,
    question: item.question,
    kind: resolvedKinds[i],
    targetSheet: resolvedTargets[i],
    placementReason: item.placementReason,
    budget: resolvedTargets[i] === 'worksheet' ? budgetsByIndex[i] : null,
  }));

  const prompts = buildStage2AutoHybridPrompt(
    ocr,
    itemsPayload,
    resolvedExternalPaperMode,
    styleProfile,
    overflowPointer,
  );

  const responseText = await callGeminiJsonApi({
    settings,
    systemInstruction: prompts.system,
    userPrompt: prompts.user,
    temperature: 0.28,
    signal,
  });

  const parsed = extractJsonFromLlmResponse<unknown>(responseText, 'Stage 2 Gemini Auto');

  // 1. Extract overall answers summary
  const summaryAnswerById = new Map<string, string>();
  let summaryAnswers: GeminiAnswerItem[] = [];
  if (isRecord(parsed) && Array.isArray(parsed.answers) && parsed.answers.length > 0) {
    try {
      summaryAnswers = validateGeminiAnswers(parsed.answers, ocr);
      for (const a of summaryAnswers) {
        summaryAnswerById.set(a.id, a.raw_answer);
      }
    } catch {
      summaryAnswers = [];
    }
  }

  // 2. Extract per-item worksheet answers & overflowToExternal flags
  const worksheetEntryById = new Map<
    string,
    { text: string; kind?: 'text' | 'math'; overflowToExternal: boolean }
  >();
  if (isRecord(parsed) && Array.isArray(parsed.worksheetAnswers)) {
    for (let i = 0; i < parsed.worksheetAnswers.length; i++) {
      const entry = parsed.worksheetAnswers[i];
      if (!isRecord(entry)) continue;
      const id =
        asNonEmptyString(entry.id) ??
        (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : null);
      if (!id) continue;
      const rawText =
        asNonEmptyString(entry.text) ??
        asNonEmptyString(entry.answer) ??
        asNonEmptyString(entry.raw_answer) ??
        '';
      const cleaned = rawText ? sanitizeMonolineText(rawText) : '';
      const overflowToExternal =
        entry.overflowToExternal === true || entry.overflow_to_external === true;
      const parsedKind =
        typeof entry.kind === 'string'
          ? entry.kind.trim().toLowerCase() === 'math'
            ? 'math'
            : entry.kind.trim().toLowerCase() === 'text'
              ? 'text'
              : undefined
          : undefined;
      worksheetEntryById.set(id, { text: cleaned, kind: parsedKind, overflowToExternal });
    }
  }

  // 3. Partition items for worksheet (Page 0) vs external sheet (Page 1+ or Page 0)
  const worksheetItems: OcrItem[] = [];
  const worksheetAnswerMap = new Map<string, string>();
  const worksheetFallbackAnswers: GeminiAnswerItem[] = [];

  const externalItems: OcrItem[] = [];
  const externalFallbackAnswers: GeminiAnswerItem[] = [];

  const itemDrafts: Stage2ItemDraft[] = [];
  const finalAnswers: GeminiAnswerItem[] = [];

  for (let i = 0; i < ocr.items.length; i++) {
    const item = ocr.items[i];
    const targetSheet = resolvedTargets[i];
    const wsEntry = worksheetEntryById.get(item.id);
    const summaryText = summaryAnswerById.get(item.id) ?? wsEntry?.text ?? '';
    const overflowToExternal =
      targetSheet === 'worksheet' && wsEntry?.overflowToExternal === true;

    const resolvedKind: 'text' | 'math' =
      resolvedKinds[i] === 'math' ||
      wsEntry?.kind === 'math' ||
      looksLikeMathExpression(summaryText)
        ? 'math'
        : 'text';

    if (targetSheet === 'worksheet') {
      const wsText = overflowToExternal
        ? wsEntry?.text && wsEntry.text.length <= 28
          ? wsEntry.text
          : overflowPointer
        : wsEntry?.text || summaryText;

      if (wsText) {
        worksheetItems.push(item);
        worksheetAnswerMap.set(item.id, wsText);
        worksheetFallbackAnswers.push({ id: item.id, raw_answer: wsText });
      }

      if (overflowToExternal) {
        externalItems.push(item);
        externalFallbackAnswers.push({
          id: item.id,
          raw_answer: summaryText || wsText,
        });
      }

      itemDrafts.push({
        id: item.id,
        text: wsText || summaryText,
        kind: resolvedKind,
        targetSheet: 'worksheet',
        overflowToExternal: overflowToExternal || undefined,
        box_2d: item.box_2d,
        budget: budgetsByIndex[i],
      });
      finalAnswers.push({
        id: item.id,
        raw_answer: summaryText || wsText,
      });
    } else {
      externalItems.push(item);
      externalFallbackAnswers.push({
        id: item.id,
        raw_answer: summaryText,
      });
      itemDrafts.push({
        id: item.id,
        text: summaryText,
        kind: resolvedKind,
        targetSheet: 'external',
        box_2d: item.box_2d,
        budget: null,
      });
      finalAnswers.push({
        id: item.id,
        raw_answer: summaryText,
      });
    }
  }

  // 4. Layout Worksheet surface (Page 0)
  let worksheetBlocks: TextBlock[] = [];
  let maxWorksheetPage = -1;
  const pagePaperModes: Record<number, PaperMode> = {};

  if (worksheetItems.length > 0) {
    const wsResult = buildGapFillBlocks(
      { title: ocr.title, items: worksheetItems },
      worksheetAnswerMap,
      worksheetFallbackAnswers,
      resolvedExternalPaperMode,
    );
    worksheetBlocks = wsResult.blocks;
    maxWorksheetPage = wsResult.blocks.reduce((acc, b) => Math.max(acc, b.pageIndex), 0);
    Object.assign(pagePaperModes, wsResult.pagePaperModes);
  }

  // 5. Layout External continuation sheet (Page 1+ when worksheet exists, else Page 0)
  const rawExternalSheet = isRecord(parsed) ? parsed.externalSheet : undefined;
  const hasExternalPayload =
    isRecord(rawExternalSheet) &&
    Array.isArray(rawExternalSheet.blocks) &&
    rawExternalSheet.blocks.length > 0;

  let externalBlocks: TextBlock[] = [];
  let standaloneSpec: StandaloneLayoutSpec | undefined;

  if (externalItems.length > 0 || hasExternalPayload) {
    const externalOcr: OcrResult = {
      title: ocr.title,
      items: externalItems.length > 0 ? externalItems : ocr.items,
    };
    const externalJsonSource = hasExternalPayload
      ? JSON.stringify(rawExternalSheet)
      : '';
    standaloneSpec = externalJsonSource
      ? parseStandaloneSpecWithFallback(externalJsonSource, externalOcr, externalFallbackAnswers)
      : buildDeterministicStandaloneFallback(externalOcr, externalFallbackAnswers);

    const externalStartPage = worksheetBlocks.length > 0 ? maxWorksheetPage + 1 : 0;
    const extResult = layoutStandaloneSheet(
      standaloneSpec,
      resolvedExternalPaperMode,
      externalStartPage,
    );
    externalBlocks = extResult.blocks;
    Object.assign(pagePaperModes, extResult.pagePaperModes);
  }

  // Ensure every answer item has a non-empty raw_answer even if Gemini only filled externalSheet.blocks
  if (standaloneSpec && standaloneSpec.blocks.length > 0) {
    const combinedExtText = standaloneSpec.blocks.map((b) => formatStandaloneBlockText(b)).join('\n');
    for (let i = 0; i < finalAnswers.length; i++) {
      if (!finalAnswers[i].raw_answer) {
        finalAnswers[i] = { id: finalAnswers[i].id, raw_answer: combinedExtText };
      }
    }
  }

  const combinedBlocks = [...worksheetBlocks, ...externalBlocks];
  const maxPageIndex = combinedBlocks.reduce((acc, b) => Math.max(acc, b.pageIndex), 0);
  const pageCount = Math.max(1, maxPageIndex + 1);

  if (Object.keys(pagePaperModes).length === 0) {
    pagePaperModes[0] = worksheetItems.length > 0 ? 'scan' : resolvedExternalPaperMode;
  }

  return {
    blocks: combinedBlocks,
    pageCount,
    pagePaperModes,
    answers: finalAnswers,
    itemDrafts,
    standaloneSpec,
  };
}

// ---------------------------------------------------------------------------
// 4. Text Sanitization, Fitting & Deterministic A4 Layout Helpers
// ---------------------------------------------------------------------------

/**
 * Strips stray Markdown syntax (`**`, `__`, `#`, backticks) that local LLMs
 * occasionally emit even when instructed to write plain handwritten text.
 */
export function stripMarkdownArtifacts(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[*•]\s+/gm, '- ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Estimates wrapped line count using word wrapping consistent with InkPlot's
 * proportional single-line handwriting metrics (~0.56 em average char width).
 */
function estimateWrappedLineCount(text: string, widthMm: number, fontSizeMm: number): number {
  const safeWidth = Math.max(10, widthMm);
  const avgCharWidth = Math.max(1.2, fontSizeMm * 0.56);
  const charsPerLine = Math.max(4, Math.floor(safeWidth / avgCharWidth));

  const paragraphs = text.split('\n');
  let totalLines = 0;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      totalLines += 1;
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLen = 0;
    let paraLines = 1;

    for (const word of words) {
      const wLen = word.length;
      if (currentLen === 0) {
        if (wLen > charsPerLine) {
          const extra = Math.ceil(wLen / charsPerLine) - 1;
          paraLines += extra;
          currentLen = wLen % charsPerLine || charsPerLine;
        } else {
          currentLen = wLen;
        }
      } else if (currentLen + 1 + wLen <= charsPerLine) {
        currentLen += 1 + wLen;
      } else {
        paraLines += 1;
        if (wLen > charsPerLine) {
          const extra = Math.ceil(wLen / charsPerLine) - 1;
          paraLines += extra;
          currentLen = wLen % charsPerLine || charsPerLine;
        } else {
          currentLen = wLen;
        }
      }
    }

    totalLines += paraLines;
  }

  return Math.max(1, totalLines);
}

/**
 * Splits a very long text into smaller chunks so that no single TextBlock
 * ever exceeds a full printable A4 page height.
 */
function splitTextToMaxLines(
  text: string,
  widthMm: number,
  fontSizeMm: number,
  maxLinesPerChunk: number,
): string[] {
  const limit = Math.max(2, maxLinesPerChunk);
  if (estimateWrappedLineCount(text, widthMm, fontSizeMm) <= limit) {
    return [text];
  }

  const chunks: string[] = [];
  const paragraphs = text.split('\n');
  let buffer = '';

  const flush = (): void => {
    const cleaned = buffer.trim();
    if (cleaned) chunks.push(cleaned);
    buffer = '';
  };

  for (const para of paragraphs) {
    const candidate = buffer ? `${buffer}\n${para}` : para;
    if (estimateWrappedLineCount(candidate, widthMm, fontSizeMm) <= limit) {
      buffer = candidate;
      continue;
    }

    flush();

    if (estimateWrappedLineCount(para, widthMm, fontSizeMm) <= limit) {
      buffer = para;
      continue;
    }

    // Split overly long single paragraph by words
    const words = para.split(/\s+/).filter(Boolean);
    let wordBuf = '';
    for (const word of words) {
      const next = wordBuf ? `${wordBuf} ${word}` : word;
      if (estimateWrappedLineCount(next, widthMm, fontSizeMm) <= limit) {
        wordBuf = next;
      } else {
        if (wordBuf) chunks.push(wordBuf);
        wordBuf = word;
      }
    }
    if (wordBuf) {
      buffer = wordBuf;
    }
  }

  flush();
  return chunks.length > 0 ? chunks : [text];
}

/**
 * Auto-fits `fontSizeMm` and `lineHeightMm` so handwritten text fits cleanly
 * inside an A4 worksheet gap-fill bounding box (`widthMm` x `heightMm`).
 */
export function fitTextToBox(text: string, widthMm: number, heightMm: number): BoxFitResult {
  const safeWidth = Math.max(14, widthMm);
  const safeHeight = Math.max(6, heightMm);
  const isSingleLineBox = safeHeight <= 11.5;

  const maxFont = isSingleLineBox ? clamp(safeHeight * 0.62, 3.4, 5.4) : 5.4;
  const minFont = 3.0;

  for (let fontSize = maxFont; fontSize >= minFont - 0.001; fontSize -= 0.2) {
    const f = roundMm(Math.max(minFont, fontSize));
    const lineHeight = roundMm(
      isSingleLineBox
        ? Math.min(safeHeight, Math.max(f * 1.25, f + 1.0))
        : clamp(f * 1.48, f + 1.4, 8.6),
    );
    const lines = estimateWrappedLineCount(text, safeWidth, f);
    const neededHeight = lines === 1 ? f * 1.18 : (lines - 1) * lineHeight + f * 1.22;

    if (neededHeight <= safeHeight * 1.04) {
      return {
        fontSizeMm: f,
        lineHeightMm: lineHeight,
        estimatedLines: lines,
      };
    }
  }

  const fallbackFont = minFont;
  const fallbackLineHeight = roundMm(Math.min(safeHeight, 4.3));
  return {
    fontSizeMm: fallbackFont,
    lineHeightMm: fallbackLineHeight,
    estimatedLines: estimateWrappedLineCount(text, safeWidth, fallbackFont),
  };
}

interface BoxMetricsMm {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  approxMaxChars: number;
  maxLines: number;
}

function box2dToMmMetrics(box2d: [number, number, number, number]): BoxMetricsMm {
  const [ymin, xmin, ymax, xmax] = box2d;
  const rawX = (xmin / 1000) * A4_WIDTH_MM;
  const rawY = (ymin / 1000) * A4_HEIGHT_MM;
  const rawW = ((xmax - xmin) / 1000) * A4_WIDTH_MM;
  const rawH = ((ymax - ymin) / 1000) * A4_HEIGHT_MM;

  const padX = Math.min(1.8, rawW * 0.035);
  const padY = Math.min(1.2, rawH * 0.08);

  const xMm = roundMm(clamp(rawX + padX, 4, A4_WIDTH_MM - 18));
  const yMm = roundMm(clamp(rawY + padY, 4, A4_HEIGHT_MM - 10));
  const widthMm = roundMm(clamp(rawW - padX * 2, 14, A4_WIDTH_MM - xMm - 4));
  const heightMm = roundMm(clamp(rawH - padY * 2, 6, A4_HEIGHT_MM - yMm - 4));

  // Realistic student handwriting size (~4.2-5.5mm; gracefully adapts for very tight boxes)
  const targetFont =
    heightMm <= 11.5
      ? heightMm < 7.5
        ? clamp(heightMm * 0.58, 3.6, 4.4)
        : clamp(heightMm * 0.56, 4.2, 5.4)
      : 4.6;
  const targetLineH = heightMm <= 11.5 ? heightMm : clamp(targetFont * 1.48, 6.4, 7.6);
  const maxLines =
    heightMm <= 11.5 ? 1 : Math.max(1, Math.floor((heightMm + 1.0) / targetLineH));
  const charsPerLine = Math.max(8, Math.floor(widthMm / (targetFont * 0.58)));
  const approxMaxChars = Math.max(12, maxLines * charsPerLine);

  return { xMm, yMm, widthMm, heightMm, approxMaxChars, maxLines };
}

/**
 * Computes exact physical A4 millimeter dimensions and realistic handwritten
 * line/character budgets for a normalized `box_2d` `[ymin, xmin, ymax, xmax]` (0..1000).
 */
export function computeBoxBudget(box2d: [number, number, number, number]): BoxBudget {
  const metrics = box2dToMmMetrics(box2d);
  return {
    widthMm: metrics.widthMm,
    heightMm: metrics.heightMm,
    maxChars: metrics.approxMaxChars,
    maxLines: metrics.maxLines,
  };
}

/**
 * Deterministic Gap-Fill layout builder: converts OCR items + humanized answers
 * into exact A4 millimeter `TextBlock[]` fitted to each blank box, stacking any
 * unboxed items (`box_2d === null`) neatly below or onto overflow pages.
 */
export function buildGapFillBlocks(
  ocr: OcrResult,
  answerMap: ReadonlyMap<string, string>,
  fallbackAnswers: readonly GeminiAnswerItem[],
  overflowPaperMode: ExternalPaperMode = 'liniert',
): Stage3Result {
  const fallbackMap = new Map<string, string>();
  for (const a of fallbackAnswers) {
    fallbackMap.set(a.id, a.raw_answer);
  }

  const blocks: TextBlock[] = [];
  const unboxedItems: { item: OcrItem; text: string }[] = [];
  let lowestBoxBottomMm: number = PAPER_GRID.marginTopMm;

  for (let i = 0; i < ocr.items.length; i++) {
    const item = ocr.items[i];
    const rawText =
      answerMap.get(item.id) ??
      fallbackMap.get(item.id) ??
      fallbackAnswers[i]?.raw_answer ??
      '';
    const cleanText = sanitizeMonolineText(rawText);
    if (!cleanText) continue;

    if (item.box_2d) {
      const box = box2dToMmMetrics(item.box_2d);
      const fit = fitTextToBox(cleanText, box.widthMm, box.heightMm);

      blocks.push({
        id: `ai-gap-${item.id}-${i}`,
        pageIndex: 0,
        text: cleanText,
        xMm: box.xMm,
        yMm: box.yMm,
        widthMm: box.widthMm,
        heightMm: box.heightMm,
        fontSizeMm: fit.fontSizeMm,
        lineHeightMm: fit.lineHeightMm,
        kind: 'text',
        align: 'left',
      });

      lowestBoxBottomMm = Math.max(lowestBoxBottomMm, box.yMm + box.heightMm);
    } else {
      unboxedItems.push({ item, text: cleanText });
    }
  }

  // Stack items with box_2d === null neatly below existing boxes or onto next page
  let pageIndex = 0;
  const contentX = PAPER_GRID.marginLeftMm;
  const contentWidth = A4_WIDTH_MM - PAPER_GRID.marginLeftMm - PAPER_GRID.marginRightMm;
  const maxY = A4_HEIGHT_MM - PAPER_GRID.marginBottomMm;
  const lineStepMm = 7.5;
  const fontSizeMm = 4.8;

  let cursorY =
    blocks.length > 0 ? Math.min(maxY, lowestBoxBottomMm + 8) : PAPER_GRID.marginTopMm + 12;

  for (let i = 0; i < unboxedItems.length; i++) {
    const { item, text } = unboxedItems[i];
    const prefixPattern = new RegExp(`^${item.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.):\\s]`);
    const prefixed = prefixPattern.test(text) ? text : `${item.id}) ${text}`;

    const maxLinesPerPage = Math.max(4, Math.floor((maxY - PAPER_GRID.marginTopMm) / lineStepMm));
    const chunks = splitTextToMaxLines(prefixed, contentWidth, fontSizeMm, maxLinesPerPage);

    for (let c = 0; c < chunks.length; c++) {
      const chunkText = chunks[c];
      const lines = estimateWrappedLineCount(chunkText, contentWidth, fontSizeMm);
      const blockHeight = roundMm(lines * lineStepMm);

      if (cursorY + blockHeight > maxY) {
        pageIndex += 1;
        cursorY = PAPER_GRID.marginTopMm;
      }

      blocks.push({
        id: `ai-gap-unboxed-${item.id}-${i}-${c}`,
        pageIndex,
        text: chunkText,
        xMm: contentX,
        yMm: roundMm(cursorY),
        widthMm: contentWidth,
        heightMm: blockHeight,
        fontSizeMm,
        lineHeightMm: lineStepMm,
        kind: 'task',
        align: 'left',
      });

      cursorY += blockHeight + (c === chunks.length - 1 ? 4.5 : 0);
    }
  }

  const maxPageIndex = blocks.reduce((acc, b) => Math.max(acc, b.pageIndex), 0);
  const pageCount = Math.max(1, maxPageIndex + 1);
  const pagePaperModes: Record<number, PaperMode> = { 0: 'scan' };
  for (let p = 1; p < pageCount; p++) {
    pagePaperModes[p] = overflowPaperMode;
  }
  return {
    blocks,
    pageCount,
    pagePaperModes,
  };
}

// ---------------------------------------------------------------------------
// Standalone Sheet Layout Engine (Liniert / Kariert / Blank Multi-Page A4)
// ---------------------------------------------------------------------------

interface PaperMetrics {
  lineStepMm: number;
  bodyFontMm: number;
  titleFontMm: number;
  dateFontMm: number;
  marginNoteFontMm: number;
  startYMm: number;
}

function getPaperMetrics(paperMode: PaperMode): PaperMetrics {
  switch (paperMode) {
    case 'liniert':
      return {
        lineStepMm: PAPER_GRID.liniertSpacingMm, // 9 mm exact DIN ruled spacing
        bodyFontMm: 5.3,
        titleFontMm: 6.3,
        dateFontMm: 4.6,
        marginNoteFontMm: 4.2,
        startYMm: PAPER_GRID.marginTopMm,
      };
    case 'kariert':
      return {
        lineStepMm: PAPER_GRID.kariertSpacingMm * 2, // 10 mm = 2 x 5mm grid rows
        bodyFontMm: 5.1,
        titleFontMm: 6.1,
        dateFontMm: 4.5,
        marginNoteFontMm: 4.0,
        startYMm: PAPER_GRID.marginTopMm, // 20 mm = exact multiple of 5 mm grid
      };
    case 'blank':
    case 'scan':
    default:
      return {
        lineStepMm: 8.5,
        bodyFontMm: 5.2,
        titleFontMm: 6.3,
        dateFontMm: 4.6,
        marginNoteFontMm: 4.1,
        startYMm: PAPER_GRID.marginTopMm,
      };
  }
}

function formatGermanDate(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  return `${dd}.${mm}.${yyyy}`;
}

function formatStandaloneBlockText(block: StandaloneLayoutBlock): string {
  const cleanText = stripMarkdownArtifacts(block.text);
  const label = block.label?.trim();

  if (!label) {
    if (block.kind === 'bullet' && !/^[-–•→>]/.test(cleanText)) {
      return `- ${cleanText}`;
    }
    if (block.kind === 'margin-note' && !/^(→|->|=>|NB|Merke:|Wichtig:|Note:)/i.test(cleanText)) {
      return `→ ${cleanText}`;
    }
    return cleanText;
  }

  // Avoid double-prefixing if text already starts with the label
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^${escapedLabel}\\s*`, 'i').test(cleanText)) {
    return cleanText;
  }

  return `${label} ${cleanText}`;
}

/**
 * Deterministic multi-page A4 sheet layout engine for Standalone Humanized Sheets.
 * Places date top-right, underlined title, numbered tasks, indented bullets,
 * natural blank-line gaps, and margin/arrow notes aligned to Liniert (9mm) or
 * Kariert (5mm grid / 10mm line height), automatically flowing onto new A4 pages.
 */
export function layoutStandaloneSheet(
  spec: StandaloneLayoutSpec,
  paperMode: PaperMode,
  startPageIndex = 0,
): Stage3Result {
  const safeStartPage = Math.max(0, Math.floor(startPageIndex));
  const metrics = getPaperMetrics(paperMode);
  const contentX = PAPER_GRID.marginLeftMm;
  const contentWidth = A4_WIDTH_MM - PAPER_GRID.marginLeftMm - PAPER_GRID.marginRightMm;
  const maxY = A4_HEIGHT_MM - PAPER_GRID.marginBottomMm;
  const topY = metrics.startYMm;

  const blocks: TextBlock[] = [];
  let pageIndex = safeStartPage;
  let cursorY = topY;

  // 1. Date top-right on first external page
  const dateText = stripMarkdownArtifacts(spec.date ?? '') || formatGermanDate();
  const dateWidth = 54;
  blocks.push({
    id: 'ai-sheet-date',
    pageIndex: safeStartPage,
    text: dateText,
    xMm: roundMm(A4_WIDTH_MM - PAPER_GRID.marginRightMm - dateWidth),
    yMm: roundMm(topY),
    widthMm: dateWidth,
    heightMm: metrics.lineStepMm,
    fontSizeMm: metrics.dateFontMm,
    lineHeightMm: metrics.lineStepMm,
    kind: 'date',
    align: 'right',
  });

  // 2. Hand-drawn underlined title
  const cleanTitle = stripMarkdownArtifacts(spec.title) || 'Aufgaben';
  cursorY = topY + metrics.lineStepMm;
  const titleLines = estimateWrappedLineCount(cleanTitle, contentWidth, metrics.titleFontMm);
  const titleHeight = roundMm(titleLines * metrics.lineStepMm);

  blocks.push({
    id: 'ai-sheet-title',
    pageIndex: safeStartPage,
    text: cleanTitle,
    xMm: contentX,
    yMm: roundMm(cursorY),
    widthMm: contentWidth,
    heightMm: titleHeight,
    fontSizeMm: metrics.titleFontMm,
    lineHeightMm: metrics.lineStepMm,
    underline: true,
    kind: 'title',
    align: 'left',
  });

  // Natural blank line after underlined title
  cursorY += titleHeight + metrics.lineStepMm;

  // 3. Body blocks with automatic multi-page overflow
  const maxLinesPerPage = Math.max(4, Math.floor((maxY - topY) / metrics.lineStepMm));

  for (let i = 0; i < spec.blocks.length; i++) {
    const rawBlock = spec.blocks[i];
    const displayText = formatStandaloneBlockText(rawBlock);
    if (!displayText) continue;

    const kind: TextBlockKind = rawBlock.kind;
    const indentLevel = clamp(Math.round(rawBlock.indentLevel ?? 0), 0, 3);
    const gapLinesAfter = clamp(Math.round(rawBlock.gapLinesAfter ?? 0), 0, 2);

    let xMm: number = contentX;
    let widthMm: number = contentWidth;
    let fontSizeMm: number = metrics.bodyFontMm;
    let align: TextBlockAlign = 'left';

    if (kind === 'bullet') {
      const effectiveIndent = Math.max(1, indentLevel) * 7;
      xMm = roundMm(contentX + effectiveIndent);
      widthMm = roundMm(Math.max(60, contentWidth - effectiveIndent));
    } else if (kind === 'margin-note') {
      fontSizeMm = metrics.marginNoteFontMm;
      if (displayText.length <= 24) {
        widthMm = 68;
        xMm = roundMm(A4_WIDTH_MM - PAPER_GRID.marginRightMm - widthMm);
        align = 'right';
      } else {
        const noteIndent = 10;
        xMm = roundMm(contentX + noteIndent);
        widthMm = roundMm(contentWidth - noteIndent - 4);
      }
    } else if (indentLevel > 0) {
      const effectiveIndent = indentLevel * 6;
      xMm = roundMm(contentX + effectiveIndent);
      widthMm = roundMm(Math.max(60, contentWidth - effectiveIndent));
    }

    const chunks = splitTextToMaxLines(displayText, widthMm, fontSizeMm, maxLinesPerPage);

    for (let c = 0; c < chunks.length; c++) {
      const chunkText = chunks[c];
      const lines = estimateWrappedLineCount(chunkText, widthMm, fontSizeMm);
      const blockHeight = roundMm(lines * metrics.lineStepMm);

      if (cursorY + blockHeight > maxY) {
        pageIndex += 1;
        cursorY = topY;
      }

      const textBlock: TextBlock = {
        id: `ai-sheet-b${i}${chunks.length > 1 ? `-${c}` : ''}`,
        pageIndex,
        text: chunkText,
        xMm,
        yMm: roundMm(cursorY),
        widthMm,
        heightMm: blockHeight,
        fontSizeMm,
        lineHeightMm: metrics.lineStepMm,
        kind,
        align,
      };

      if (rawBlock.underline && c === 0) {
        textBlock.underline = true;
      }

      blocks.push(textBlock);
      cursorY += blockHeight;
    }

    if (gapLinesAfter > 0) {
      cursorY += gapLinesAfter * metrics.lineStepMm;
    }
  }

  const maxPageIndex = blocks.reduce((acc, b) => Math.max(acc, b.pageIndex), safeStartPage);
  const pageCount = Math.max(safeStartPage + 1, maxPageIndex + 1);
  const pagePaperModes: Record<number, PaperMode> = {};
  for (let p = safeStartPage; p < pageCount; p++) {
    pagePaperModes[p] = paperMode;
  }
  return {
    blocks,
    pageCount,
    pagePaperModes,
  };
}

/**
 * Deterministic fallback when local Mistral returns simplified or unexpected JSON
 * in Standalone mode — always produces a clean, authentic student layout spec.
 */
function buildDeterministicStandaloneFallback(
  ocr: OcrResult,
  answers: readonly GeminiAnswerItem[],
): StandaloneLayoutSpec {
  const answerById = new Map<string, string>();
  for (const a of answers) {
    answerById.set(a.id, a.raw_answer);
  }

  const blocks: StandaloneLayoutBlock[] = [];

  for (let i = 0; i < ocr.items.length; i++) {
    const item = ocr.items[i];
    const rawAnswer = answerById.get(item.id) ?? answers[i]?.raw_answer ?? '';
    const cleaned = sanitizeMonolineText(rawAnswer);
    if (!cleaned) continue;

    const itemIsMath =
      item.kind === 'math' || looksLikeMathQuestion(item.question) || looksLikeMathExpression(cleaned);
    const label = /^\d+$/.test(item.id) ? `${item.id}.` : `${item.id})`;
    const lines = cleaned
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 1) {
      blocks.push({
        kind: 'task',
        label,
        text: lines[0],
        indentLevel: 0,
        gapLinesAfter: 1,
        isMath: itemIsMath,
      });
    } else {
      const [first, ...rest] = lines;
      blocks.push({
        kind: 'task',
        label,
        text: first,
        indentLevel: 0,
        gapLinesAfter: 0,
        isMath: itemIsMath || looksLikeMathExpression(first),
      });
      for (let r = 0; r < rest.length; r++) {
        const line = rest[r];
        const isBullet = /^[-–•]/.test(line);
        const lineText = line.replace(/^[-–•]\s*/, '');
        blocks.push({
          kind: isBullet ? 'bullet' : 'text',
          text: lineText,
          indentLevel: 1,
          gapLinesAfter: r === rest.length - 1 ? 1 : 0,
          isMath: itemIsMath || looksLikeMathExpression(lineText),
        });
      }
    }
  }

  return {
    date: formatGermanDate(),
    title: sanitizeMonolineText(ocr.title) || 'Aufgaben',
    blocks,
  };
}

function normalizeStandaloneKind(value: unknown): StandaloneBlockKind {
  if (typeof value !== 'string') return 'text';
  const lower = value.toLowerCase().trim();
  if (lower === 'task' || lower === 'question' || lower === 'heading' || lower === 'aufgabe') {
    return 'task';
  }
  if (lower === 'bullet' || lower === 'list' || lower === 'point' || lower === 'item') {
    return 'bullet';
  }
  if (lower === 'margin-note' || lower === 'margin_note' || lower === 'note' || lower === 'aside') {
    return 'margin-note';
  }
  return 'text';
}

function parseStandaloneSpecWithFallback(
  rawContent: string,
  ocr: OcrResult,
  answers: readonly GeminiAnswerItem[],
): StandaloneLayoutSpec {
  let parsed: unknown;
  try {
    parsed = extractJsonFromLlmResponse<unknown>(rawContent, 'Standalone Sheet');
  } catch {
    return buildDeterministicStandaloneFallback(ocr, answers);
  }

  let date: string | undefined;
  let title = sanitizeMonolineText(ocr.title) || 'Aufgaben';
  let rawBlocks: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawBlocks = parsed;
  } else if (isRecord(parsed)) {
    date = asNonEmptyString(parsed.date) ?? undefined;
    title =
      asNonEmptyString(parsed.title) ??
      asNonEmptyString(parsed.underlined_title) ??
      asNonEmptyString(parsed.heading) ??
      title;

    if (Array.isArray(parsed.blocks)) {
      rawBlocks = parsed.blocks;
    } else if (Array.isArray(parsed.items)) {
      rawBlocks = parsed.items;
    } else if (Array.isArray(parsed.sections)) {
      rawBlocks = parsed.sections;
    }
  }

  const normalizedBlocks: StandaloneLayoutBlock[] = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    const entry = rawBlocks[i];

    if (typeof entry === 'string') {
      const cleaned = sanitizeMonolineText(entry);
      if (cleaned) {
        normalizedBlocks.push({
          kind: 'text',
          text: cleaned,
          gapLinesAfter: 1,
          isMath: looksLikeMathExpression(cleaned),
        });
      }
      continue;
    }

    if (!isRecord(entry)) continue;

    const text =
      asNonEmptyString(entry.text) ??
      asNonEmptyString(entry.content) ??
      asNonEmptyString(entry.answer) ??
      asNonEmptyString(entry.raw_answer);
    if (!text) continue;

    const cleanedText = sanitizeMonolineText(text);
    const kind = normalizeStandaloneKind(entry.kind ?? entry.type);
    const label =
      asNonEmptyString(entry.label) ??
      asNonEmptyString(entry.prefix) ??
      (kind === 'task' && asNonEmptyString(entry.id) ? `${String(entry.id)}.` : undefined);

    const indentLevel =
      typeof entry.indentLevel === 'number' && Number.isFinite(entry.indentLevel)
        ? clamp(Math.round(entry.indentLevel), 0, 3)
        : typeof entry.indent === 'number' && Number.isFinite(entry.indent)
          ? clamp(Math.round(entry.indent), 0, 3)
          : undefined;

    const gapLinesAfter =
      typeof entry.gapLinesAfter === 'number' && Number.isFinite(entry.gapLinesAfter)
        ? clamp(Math.round(entry.gapLinesAfter), 0, 2)
        : kind === 'task' || kind === 'text'
          ? 1
          : 0;

    const isMath =
      entry.isMath === true ||
      entry.is_math === true ||
      (typeof entry.kind === 'string' && entry.kind.trim().toLowerCase() === 'math') ||
      looksLikeMathExpression(cleanedText);

    normalizedBlocks.push({
      kind,
      label,
      text: cleanedText,
      indentLevel,
      underline: entry.underline === true,
      gapLinesAfter,
      isMath,
    });
  }

  if (normalizedBlocks.length === 0) {
    return buildDeterministicStandaloneFallback(ocr, answers);
  }

  return {
    date: date ?? formatGermanDate(),
    title: sanitizeMonolineText(title),
    blocks: normalizedBlocks,
  };
}

// ---------------------------------------------------------------------------
// 5. Stage 3 — Optional Local Mistral Lightweight Polish Pass (+ Legacy Helper)
// ---------------------------------------------------------------------------

function resolveStage3Endpoint(settings: AiPipelineSettings): {
  baseUrl: string;
  model: string;
  apiKey?: string;
} {
  const rawBaseUrl = settings.stage3.reuseStage1Url
    ? settings.stage1.baseUrl
    : settings.stage3.baseUrl;
  const baseUrl = normalizeBaseUrl(rawBaseUrl, 'Stage 3 Mistral');

  const model = settings.stage3.model.trim();
  if (!model) {
    throw new Error('Stage 3 Mistral: Polish model name is empty. Configure it in AI Settings.');
  }

  const apiKey = settings.stage3.reuseStage1Url
    ? (settings.stage3.apiKey?.trim() || settings.stage1.apiKey?.trim() || undefined)
    : (settings.stage3.apiKey?.trim() || undefined);

  return { baseUrl, model, apiKey };
}

interface PolishTarget {
  blockIndex: number;
  id: string;
  surface: TargetSheet;
  originalText: string;
  maxChars: number;
  leadingPrefix: string;
  enforceBudget: boolean;
}

function extractLeadingLabelPrefix(text: string): string {
  const match = text.match(/^((?:\d+[a-z]?[.)]|[a-zA-Z]\)|[-–•]|→|->)\s+)/);
  return match ? match[1] : '';
}

function findGapFillDraftForBlock(
  block: TextBlock,
  itemDrafts: readonly Stage2ItemDraft[],
): { draftItem: Stage2ItemDraft | null; isBoxed: boolean } {
  const unboxedMatch = block.id.match(/^ai-gap-unboxed-(.+)-(\d+)-(\d+)$/);
  if (unboxedMatch) {
    const idPart = unboxedMatch[1];
    const idx = Number(unboxedMatch[2]);
    const matched = itemDrafts.find((d) => d.id === idPart) ?? itemDrafts[idx] ?? null;
    return { draftItem: matched, isBoxed: false };
  }

  const boxedMatch = block.id.match(/^ai-gap-(.+)-(\d+)$/);
  if (boxedMatch) {
    const idPart = boxedMatch[1];
    const idx = Number(boxedMatch[2]);
    const matched = itemDrafts.find((d) => d.id === idPart) ?? itemDrafts[idx] ?? null;
    return { draftItem: matched, isBoxed: true };
  }

  return { draftItem: null, isBoxed: typeof block.heightMm === 'number' };
}

function collectStage3PolishTargets(
  draft: Stage2DraftResult,
  mode: AiOutputMode,
): PolishTarget[] {
  const targets: PolishTarget[] = [];

  for (let i = 0; i < draft.blocks.length; i++) {
    const block = draft.blocks[i];
    const text = block.text.trim();
    if (!text) continue;

    const isWorksheetBlock =
      block.id.startsWith('ai-gap-') ||
      (mode === 'gap-fill' && !block.id.startsWith('ai-sheet-'));

    if (isWorksheetBlock) {
      const { draftItem, isBoxed } = findGapFillDraftForBlock(block, draft.itemDrafts);
      // Skip math items and tiny overflow pointers completely — untouched by Stage 3
      if (
        draftItem?.kind === 'math' ||
        draftItem?.overflowToExternal === true ||
        looksLikeMathExpression(text) ||
        /^→\s*(?:s\.\s*extrablatt|see\s+ext\.\s*sheet)/i.test(text)
      ) {
        continue;
      }

      const budgetChars = isBoxed && draftItem?.budget ? draftItem.budget.maxChars : null;
      targets.push({
        blockIndex: i,
        id: block.id,
        surface: 'worksheet',
        originalText: block.text,
        maxChars: budgetChars ?? Math.max(24, block.text.length),
        leadingPrefix: isBoxed ? '' : extractLeadingLabelPrefix(block.text),
        enforceBudget: budgetChars !== null,
      });
      continue;
    }

    // External sheet block: never touch date or title headers
    if (block.kind === 'date' || block.kind === 'title') {
      continue;
    }

    const specMatch = block.id.match(/^ai-sheet-b(\d+)(?:-(\d+))?$/);
    const specBlock =
      specMatch && draft.standaloneSpec
        ? draft.standaloneSpec.blocks[Number(specMatch[1])]
        : undefined;

    // Skip math blocks completely — math is 100% untouched by Stage 3
    if (specBlock?.isMath === true || looksLikeMathExpression(text)) {
      continue;
    }

    targets.push({
      blockIndex: i,
      id: block.id,
      surface: 'external',
      originalText: block.text,
      maxChars: Math.max(16, block.text.length),
      leadingPrefix: extractLeadingLabelPrefix(block.text),
      enforceBudget: false,
    });
  }

  return targets;
}

function buildStage3PolishPrompts(
  targets: readonly PolishTarget[],
  styleProfile: string,
): { system: string; user: string } {
  const entriesPayload = targets.map((t) => ({
    id: t.id,
    surface: t.surface,
    text: t.originalText,
    maxChars: t.maxChars,
  }));

  const system = [
    'You are InkPlot Stage 3 — a fast, lightweight personal-voice handwriting polisher.',
    'You receive already-solved, already-fitted student prose entries across worksheet blanks ("worksheet") and external continuation sheets ("external"). Math steps have been excluded.',
    `Personal style profile: ${styleProfile}`,
    'Task: Lightly tweak phrasing, casual student tone, and natural abbreviations (e.g. z.B., bzw., ca., ->) consistently across BOTH worksheet and external entries without changing facts, meaning, structure, placement, or length.',
    'Strict rules:',
    '- NEVER change, add, or drop ANY numbers, units, chemical subscripts (CO2, H2O, O2), or symbols.',
    '- NEVER exceed maxChars for any entry. Keep each entry equal or slightly shorter in length.',
    '- Preserve any leading item label/prefix (like "1.", "2b)", "a)", "-", "→") exactly as given.',
    '- Keep the exact same language as each input entry.',
    '- NEVER use Markdown formatting (**, __, *, #, backticks).',
    '- Return ONLY strict valid JSON matching: {"entries": [{"id": string, "text": string}]}.',
  ].join('\n');

  const user = [
    'Lightly polish these prose entries in one consistent personal student voice and return ONLY JSON:',
    JSON.stringify({ entries: entriesPayload }, null, 2),
  ].join('\n\n');

  return { system, user };
}

function parseStage3PolishMap(rawContent: string): Map<string, string> {
  const map = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = extractJsonFromLlmResponse<unknown>(rawContent, 'Stage 3 Polish');
  } catch {
    return map;
  }

  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isRecord(parsed)) {
    if (Array.isArray(parsed.entries)) {
      list = parsed.entries;
    } else if (Array.isArray(parsed.answers)) {
      list = parsed.answers;
    } else if (Array.isArray(parsed.items)) {
      list = parsed.items;
    } else if (Array.isArray(parsed.blocks)) {
      list = parsed.blocks;
    }
  }

  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const id = asNonEmptyString(entry.id);
    const text =
      asNonEmptyString(entry.text) ??
      asNonEmptyString(entry.polished) ??
      asNonEmptyString(entry.content);
    if (id && text) {
      map.set(id, sanitizeMonolineText(text));
    }
  }

  return map;
}

/**
 * Rebalanced Stage 3: Fast, optional local Mistral prose-polish pass across both
 * worksheet and external sheet surfaces in one consistent personal voice.
 *
 * - When `settings.stage3.enabled` is false, immediately returns `draft` with zero network calls.
 * - Sends ONLY lightweight prose blocks (skipping all `kind === 'math'` / `isMath === true` and overflow pointers).
 * - Enforces hard code-level safety guards:
 *   1. Surface & Layout Structure Lock (block count, surface, pageIndex, pagePaperModes, coordinates, dimensions, kind, underline unchanged).
 *   2. Numeric/Math Token Guard (rejects any polish that mutates numbers or math operators).
 *   3. Character Budget & Line-Count Guard (rejects any worksheet polish exceeding `Math.ceil(maxChars * 1.05)` or overflowing layout bounds).
 */
export async function runStage3MistralPolish(
  params: Stage3PolishParams,
): Promise<Stage3Result> {
  const { draft, mode, settings, signal } = params;
  const lockedPagePaperModes: Record<number, PaperMode> = { ...draft.pagePaperModes };

  // Fast 2-stage default: skip Stage 3 completely when disabled
  if (!settings.stage3.enabled) {
    return {
      blocks: draft.blocks,
      pageCount: draft.pageCount,
      pagePaperModes: lockedPagePaperModes,
    };
  }

  const targets = collectStage3PolishTargets(draft, mode);
  if (targets.length === 0) {
    // Nothing to polish (e.g., all items are math or headers) — zero network call
    return {
      blocks: draft.blocks,
      pageCount: draft.pageCount,
      pagePaperModes: lockedPagePaperModes,
    };
  }

  const { baseUrl, model, apiKey } = resolveStage3Endpoint(settings);
  const styleProfile = settings.styleProfile.trim() || DEFAULT_STYLE_PROFILE;
  const endpointUrl = `${baseUrl}/chat/completions`;
  const headers = buildJsonHeaders(apiKey);
  const prompts = buildStage3PolishPrompts(targets, styleProfile);

  let response: Response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.35,
        messages: [
          { role: 'system', content: prompts.system },
          { role: 'user', content: prompts.user },
        ],
      }),
      signal,
    });
  } catch (error) {
    throw formatNetworkError(error, 'Stage 3 Mistral', endpointUrl);
  }

  if (!response.ok) {
    const detail = await readErrorBodySummary(response);
    throw new Error(`Stage 3 Mistral: Local server returned HTTP ${response.status} (${detail}).`);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    throw new Error('Stage 3 Mistral: Local server returned invalid JSON response.');
  }

  const content = extractOpenAiContent(payload, 'Stage 3 Mistral');
  const polishedMap = parseStage3PolishMap(content);

  // Hard Guard 1: Clone blocks preserving exact surface, pageIndex, coordinates, sizes, kinds & underline
  const nextBlocks: TextBlock[] = draft.blocks.map((block) => ({ ...block }));

  for (const target of targets) {
    const rawCandidate = polishedMap.get(target.id);
    if (!rawCandidate) continue;

    let candidate = rawCandidate.trim();
    if (!candidate) continue;

    // Restore leading label prefix (e.g. "1.", "2b)", "- ", "→ ") if Mistral dropped it
    if (target.leadingPrefix && !candidate.startsWith(target.leadingPrefix.trim())) {
      candidate = `${target.leadingPrefix}${candidate}`;
    }

    // Hard Guard 2: Reject any polish that alters numeric values or math operators
    if (!preservesMathAndNumericTokens(target.originalText, candidate)) {
      continue;
    }

    const block = nextBlocks[target.blockIndex];

    // Hard Guard 3: Never exceed worksheet box_2d character budget or overflow block bounds
    if (target.surface === 'worksheet' && target.enforceBudget) {
      const hardCharLimit = Math.ceil(target.maxChars * 1.05);
      if (candidate.length > hardCharLimit) {
        continue;
      }
      if (typeof block.heightMm === 'number') {
        const lines = estimateWrappedLineCount(candidate, block.widthMm, block.fontSizeMm);
        const neededHeight =
          lines === 1
            ? block.fontSizeMm * 1.18
            : (lines - 1) * block.lineHeightMm + block.fontSizeMm * 1.22;
        if (neededHeight > block.heightMm * 1.06) {
          continue;
        }
      }
    } else {
      const softCharLimit = Math.ceil(target.maxChars * 1.08);
      if (candidate.length > softCharLimit) {
        continue;
      }
      const origLines = estimateWrappedLineCount(block.text, block.widthMm, block.fontSizeMm);
      const nextLines = estimateWrappedLineCount(candidate, block.widthMm, block.fontSizeMm);
      if (nextLines > origLines) {
        continue;
      }
    }

    nextBlocks[target.blockIndex] = {
      ...block,
      text: candidate,
    };
  }

  return {
    blocks: nextBlocks,
    pageCount: draft.pageCount,
    pagePaperModes: lockedPagePaperModes,
  };
}

function buildGapFillPrompts(
  ocr: OcrResult,
  answers: readonly GeminiAnswerItem[],
  styleProfile: string,
): { system: string; user: string } {
  const answerById = new Map<string, string>();
  for (const a of answers) {
    answerById.set(a.id, a.raw_answer);
  }

  const itemsPayload = ocr.items.map((item, idx) => {
    const rawAnswer = answerById.get(item.id) ?? answers[idx]?.raw_answer ?? '';
    const boxMetrics = item.box_2d ? box2dToMmMetrics(item.box_2d) : null;

    return {
      id: item.id,
      question: item.question,
      raw_answer: rawAnswer,
      box_mm: boxMetrics
        ? {
            widthMm: boxMetrics.widthMm,
            heightMm: boxMetrics.heightMm,
            approxMaxChars: boxMetrics.approxMaxChars,
          }
        : null,
    };
  });

  const system = [
    'You rewrite factual answers into authentic, natural handwritten student phrasing for filling blanks on a printed worksheet.',
    `Writing style profile: ${styleProfile}`,
    'Strict rules:',
    '- Preserve factual accuracy from raw_answer and keep the same language as the question.',
    '- Fit each answer concisely within approxMaxChars when box_mm is provided.',
    '- NEVER use Markdown formatting (no **, *, #, backticks, or code fences).',
    '- Output ONLY valid JSON matching: {"answers": [{"id": string, "text": string}]}.',
  ].join('\n');

  const user = [
    `Worksheet title: ${ocr.title}`,
    'Humanize each answer to fit its worksheet blank and return ONLY JSON:',
    JSON.stringify({ items: itemsPayload }, null, 2),
  ].join('\n\n');

  return { system, user };
}

function buildStandalonePrompts(
  ocr: OcrResult,
  answers: readonly GeminiAnswerItem[],
  paperMode: PaperMode,
  styleProfile: string,
): { system: string; user: string } {
  const answerById = new Map<string, string>();
  for (const a of answers) {
    answerById.set(a.id, a.raw_answer);
  }

  const itemsPayload = ocr.items.map((item, idx) => ({
    id: item.id,
    question: item.question,
    raw_answer: answerById.get(item.id) ?? answers[idx]?.raw_answer ?? '',
  }));

  const paperLabel =
    paperMode === 'liniert'
      ? 'Liniert (9mm ruled German school paper)'
      : paperMode === 'kariert'
        ? 'Kariert (5mm squared German school paper)'
        : 'Blank A4 sheet';

  const system = [
    'You design complete, authentic handwritten student notebook sheets from solved worksheet items.',
    `Target paper: ${paperLabel}.`,
    `Writing style profile: ${styleProfile}`,
    'Return ONLY valid JSON matching this exact schema:',
    '{',
    '  "date": "DD.MM.YYYY",',
    '  "title": "Concise sheet title",',
    '  "blocks": [',
    '    {',
    '      "kind": "task" | "bullet" | "text" | "margin-note",',
    '      "label": "1." | "a)" | "-" | "->",',
    '      "text": "Natural student handwritten text",',
    '      "indentLevel": 0 | 1 | 2,',
    '      "underline": false,',
    '      "gapLinesAfter": 0 | 1',
    '    }',
    '  ]',
    '}',
    'Strict rules:',
    '- Keep all facts accurate and in the same language as the questions.',
    '- Structure like a real student sheet: numbered tasks ("1.", "a)", "b)"), indented bullets for multi-part explanations, natural blank line gaps (gapLinesAfter: 1 after major tasks), and 1-2 short margin/arrow notes (kind: "margin-note", e.g. "→ Merke: ..." or "→ wichtig!").',
    '- NEVER use Markdown syntax (**, *, #, ```). Plain handwritten text only.',
    '- Output ONLY the JSON object.',
  ].join('\n');

  const user = [
    `Today's date: ${formatGermanDate()}`,
    `Worksheet title: ${ocr.title}`,
    'Solved items to transform into a standalone handwritten sheet:',
    JSON.stringify(itemsPayload, null, 2),
  ].join('\n\n');

  return { system, user };
}

function parseGapFillAnswerMap(rawContent: string, ocr: OcrResult): Map<string, string> {
  const map = new Map<string, string>();
  let parsed: unknown;

  try {
    parsed = extractJsonFromLlmResponse<unknown>(rawContent, 'Stage 3 Gap-Fill');
  } catch {
    return map;
  }

  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isRecord(parsed)) {
    if (Array.isArray(parsed.answers)) {
      list = parsed.answers;
    } else if (Array.isArray(parsed.items)) {
      list = parsed.items;
    } else if (Array.isArray(parsed.results)) {
      list = parsed.results;
    }
  }

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!isRecord(entry)) continue;

    const id =
      asNonEmptyString(entry.id) ??
      (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : null) ??
      ocr.items[i]?.id;

    const text =
      asNonEmptyString(entry.text) ??
      asNonEmptyString(entry.humanized_answer) ??
      asNonEmptyString(entry.answer) ??
      asNonEmptyString(entry.content) ??
      asNonEmptyString(entry.raw_answer);

    if (id && text) {
      map.set(id, sanitizeMonolineText(text));
    }
  }

  return map;
}

/**
 * Legacy Stage 3 helper: Rewrites raw Gemini answers via local Mistral and runs layout.
 * New callers should prefer `runStage2GeminiDesigner` + optional `runStage3MistralPolish`.
 */
export async function runStage3MistralHumanizer(
  params: Stage3HumanizerParams,
): Promise<Stage3Result> {
  const { ocr, answers, mode, paperMode, settings, signal } = params;

  if (!ocr.items || ocr.items.length === 0) {
    throw new Error('Stage 3 Mistral: No worksheet items provided.');
  }

  const { baseUrl, model, apiKey } = resolveStage3Endpoint(settings);
  const styleProfile = settings.styleProfile.trim() || DEFAULT_STYLE_PROFILE;
  const endpointUrl = `${baseUrl}/chat/completions`;
  const headers = buildJsonHeaders(apiKey);

  const prompts =
    mode === 'gap-fill'
      ? buildGapFillPrompts(ocr, answers, styleProfile)
      : buildStandalonePrompts(ocr, answers, paperMode, styleProfile);

  let response: Response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.45,
        messages: [
          { role: 'system', content: prompts.system },
          { role: 'user', content: prompts.user },
        ],
      }),
      signal,
    });
  } catch (error) {
    throw formatNetworkError(error, 'Stage 3 Mistral', endpointUrl);
  }

  if (!response.ok) {
    const detail = await readErrorBodySummary(response);
    throw new Error(`Stage 3 Mistral: Local server returned HTTP ${response.status} (${detail}).`);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    throw new Error('Stage 3 Mistral: Local server returned invalid JSON response.');
  }

  const content = extractOpenAiContent(payload, 'Stage 3 Mistral');

  if (mode === 'gap-fill') {
    const humanizedMap = parseGapFillAnswerMap(content, ocr);
    return buildGapFillBlocks(ocr, humanizedMap, answers);
  }

  const standaloneSpec = parseStandaloneSpecWithFallback(content, ocr, answers);
  return layoutStandaloneSheet(standaloneSpec, paperMode);
}

// ---------------------------------------------------------------------------
// 6. Helper & Demo Utilities
// ---------------------------------------------------------------------------

/**
 * Parses directly typed or pasted worksheet questions into an `OcrResult`
 * so users can bypass Stage 1 local Vision OCR completely.
 */
export function parseDirectQuestionsToOcr(rawText: string, title?: string): OcrResult {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  let resolvedTitle = title?.trim() || '';

  if (!normalized) {
    return {
      title: resolvedTitle || 'Direct Questions',
      items: [],
    };
  }

  let workingText = normalized;

  // Detect optional top header line if no explicit title was supplied
  if (!resolvedTitle) {
    const lines = workingText.split('\n');
    const firstLine = lines[0]?.trim() ?? '';
    const headingMatch = firstLine.match(/^(?:#{1,3}\s+|(?:Thema|Topic|Titel|Title|Arbeitsblatt):\s*)(.+)$/i);
    if (headingMatch && lines.length > 1) {
      resolvedTitle = headingMatch[1].trim();
      workingText = lines.slice(1).join('\n').trim();
    }
  }

  const lines = workingText.split('\n');
  const numberedLineRegex =
    /^\s*(?:(?:Aufgabe|Task|Frage|Question|Nr\.?|Q)\s*)?(\d+[a-z]?|[a-z])\s*[.):\-]\s+(.+)$/i;

  const numberedLineCount = lines.filter((line) => numberedLineRegex.test(line)).length;
  const items: OcrItem[] = [];
  const usedIds = new Set<string>();

  const makeUniqueId = (candidate: string): string => {
    let id = candidate.trim() || String(items.length + 1);
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}.${suffix}`)) {
        suffix++;
      }
      id = `${id}.${suffix}`;
    }
    usedIds.add(id);
    return id;
  };

  if (numberedLineCount >= 1) {
    let currentId: string | null = null;
    let currentLines: string[] = [];

    const flush = (): void => {
      const q = currentLines.join(' ').replace(/\s+/g, ' ').trim();
      if (q) {
        items.push({
          id: makeUniqueId(currentId ?? String(items.length + 1)),
          question: q,
          box_2d: null,
          kind: looksLikeMathQuestion(q) ? 'math' : 'text',
          targetSheet: 'external',
          placementReason: 'typed questions (no scan)',
        });
      }
      currentId = null;
      currentLines = [];
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        if (currentLines.length > 0) {
          flush();
        }
        continue;
      }

      const match = trimmed.match(numberedLineRegex);
      if (match) {
        if (currentLines.length > 0) {
          flush();
        }
        currentId = match[1];
        currentLines = [match[2].trim()];
      } else if (currentLines.length > 0) {
        currentLines.push(trimmed);
      } else {
        currentId = String(items.length + 1);
        currentLines = [trimmed];
      }
    }
    flush();
  } else {
    // Split by blank-line paragraphs if present, otherwise by non-empty lines
    const paragraphs = workingText
      .split(/\n\s*\n+/)
      .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
      .filter(Boolean);

    const segments =
      paragraphs.length > 1
        ? paragraphs
        : lines.map((l) => l.trim()).filter(Boolean);

    for (let i = 0; i < segments.length; i++) {
      items.push({
        id: makeUniqueId(String(i + 1)),
        question: segments[i],
        box_2d: null,
        kind: looksLikeMathQuestion(segments[i]) ? 'math' : 'text',
        targetSheet: 'external',
        placementReason: 'typed questions (no scan)',
      });
    }
  }

  return {
    title: resolvedTitle || 'Direct Questions',
    items,
  };
}

function extractModelIdsFromPayload(payload: unknown): string[] {
  const ids: string[] = [];

  if (isRecord(payload)) {
    // Standard OpenAI / llama.cpp / LM Studio / Ollama /v1/models format
    if (Array.isArray(payload.data)) {
      for (const item of payload.data) {
        if (isRecord(item)) {
          const id = asNonEmptyString(item.id) ?? asNonEmptyString(item.name);
          if (id) ids.push(id);
        }
      }
    }

    // Native Ollama /api/tags format
    if (Array.isArray(payload.models)) {
      for (const item of payload.models) {
        if (typeof item === 'string' && item.trim()) {
          ids.push(item.trim());
        } else if (isRecord(item)) {
          const id =
            asNonEmptyString(item.name) ??
            asNonEmptyString(item.model) ??
            asNonEmptyString(item.id);
          if (id) ids.push(id);
        }
      }
    }
  }

  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
}

/**
 * Pings `${baseUrl}/models` (with automatic Ollama `/api/tags` fallback when appropriate)
 * to verify local LLM server connectivity and retrieve available model names.
 */
export async function testLocalEndpointConnection(
  baseUrl: string,
  apiKey?: string,
): Promise<LocalConnectionResult> {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, models: [], error: 'Base URL is empty.' };
  }

  const endpointUrl = `${trimmed}/models`;
  const headers = buildJsonHeaders(apiKey);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(endpointUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (response.ok) {
      const payload = (await response.json()) as unknown;
      const models = extractModelIdsFromPayload(payload);
      return { ok: true, models };
    }

    // Fallback for native Ollama root without /v1/models
    if (isOllamaEndpoint(trimmed)) {
      const tagsUrl = `${deriveOllamaRootUrl(trimmed)}/api/tags`;
      const tagsResponse = await fetch(tagsUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      if (tagsResponse.ok) {
        const tagsPayload = (await tagsResponse.json()) as unknown;
        return { ok: true, models: extractModelIdsFromPayload(tagsPayload) };
      }
    }

    const detail = await readErrorBodySummary(response);
    return {
      ok: false,
      models: [],
      error: `HTTP ${response.status}: ${detail}`,
    };
  } catch (error) {
    if (isAbortError(error)) {
      return {
        ok: false,
        models: [],
        error: `Connection timed out reaching ${endpointUrl}.`,
      };
    }

    const formatted = formatNetworkError(error, 'Connection test', endpointUrl);
    return {
      ok: false,
      models: [],
      error: formatted.message,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Demo Pipeline (Instant 3-Stage Showcase without Live Servers or API Keys)
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function prefersEnglishDemo(styleProfile: string): boolean {
  const lower = styleProfile.toLowerCase();
  const hasGermanCue = /german|deutsch|gymnasium|z\.b\.|bzw\.|abitur/.test(lower);
  const hasEnglishCue = /english|concise english|ap |gcse|college/.test(lower);
  return hasEnglishCue && !hasGermanCue;
}

function getDemoFixture(
  english: boolean,
  enableStage3: boolean,
): {
  ocr: OcrResult;
  answers: GeminiAnswerItem[];
  gapFillHumanized: Map<string, string>;
  autoWorksheetOcr: OcrResult;
  autoWorksheetAnswers: Map<string, string>;
  autoExternalSpec: StandaloneLayoutSpec;
  standaloneSpec: StandaloneLayoutSpec;
} {
  if (english) {
    const ocr: OcrResult = {
      title: 'STEM — Photosynthesis & Algebra Practice',
      items: [
        {
          id: '1a',
          question: 'State the overall word equation for photosynthesis.',
          kind: 'text',
          box_2d: [165, 115, 225, 895],
          targetSheet: 'worksheet',
          placementReason: 'printed answer lines',
        },
        {
          id: '1b',
          question: 'Name the cell organelle where photosynthesis takes place and the green pigment involved.',
          kind: 'text',
          box_2d: [295, 115, 365, 895],
          targetSheet: 'worksheet',
          placementReason: 'printed answer box',
        },
        {
          id: '2a',
          question: 'Solve the linear equation 3x - 7 = 14 for x.',
          kind: 'math',
          box_2d: [435, 115, 535, 895],
          targetSheet: 'worksheet',
          placementReason: 'short calculation box',
        },
        {
          id: '2b',
          question: 'Using your result x from 2a), compute f(x) = 2x^2 - 5x + 3 step by step and check all intermediate values.',
          kind: 'math',
          box_2d: [595, 115, 650, 895],
          targetSheet: 'worksheet',
          placementReason: 'tight box / overflows',
        },
        {
          id: '3',
          question: 'Explain in detail why plants still carry out cellular respiration at night and name two key uses of ATP (write on a separate sheet).',
          kind: 'text',
          box_2d: null,
          targetSheet: 'external',
          placementReason: 'no box / long explanation',
        },
      ],
    };

    const answers: GeminiAnswerItem[] = [
      {
        id: '1a',
        raw_answer: 'CO2 + Water + Light -> Glucose + O2',
      },
      {
        id: '1b',
        raw_answer: 'Organelle: Chloroplasts | Pigment: Chlorophyll',
      },
      {
        id: '2a',
        raw_answer: '3x - 7 = 14  |+7\n3x = 21  |/3 -> x = 7',
      },
      {
        id: '2b',
        raw_answer:
          'Insert x = 7 from 2a):\nf(7) = 2*(7^2) - 5*7 + 3\n     = 2*49 - 35 + 3 = 98 - 35 + 3 = 66',
      },
      {
        id: '3',
        raw_answer:
          'Plants need a continuous supply of ATP at night for active transport, growth, and cell repair even without sunlight, so mitochondria break down stored glucose.',
      },
    ];

    const gapFillHumanized = new Map<string, string>([
      ['1a', 'CO2 + Water + Light -> Glucose + O2'],
      [
        '1b',
        enableStage3
          ? 'Chloroplasts (organelle) & Chlorophyll (green pigment)'
          : 'Organelle: Chloroplasts | Pigment: Chlorophyll',
      ],
      ['2a', '3x - 7 = 14  |+7\n3x = 21  |/3 -> x = 7'],
      ['2b', 'x = 7 -> f(7) = 2*49 - 35 + 3 = 66'],
      [
        '3',
        enableStage3
          ? 'Cells always need ATP (e.g. growth & repair) even when there is no light.'
          : 'Cells still need ATP at night for growth, transport, and repair when photosynthesis stops.',
      ],
    ]);

    const autoWorksheetOcr: OcrResult = {
      title: ocr.title,
      items: ocr.items.filter((i) => i.targetSheet === 'worksheet'),
    };

    const autoWorksheetAnswers = new Map<string, string>([
      ['1a', gapFillHumanized.get('1a')!],
      ['1b', gapFillHumanized.get('1b')!],
      ['2a', gapFillHumanized.get('2a')!],
      ['2b', '→ see ext. sheet'],
    ]);

    const autoExternalSpec: StandaloneLayoutSpec = {
      date: formatGermanDate(),
      title: 'STEM — External Sheet (Tasks 2b & 3)',
      blocks: [
        {
          kind: 'task',
          label: '2b)',
          text: 'From 2a): x = 7, substitute into f(x) = 2x^2 - 5x + 3:',
          indentLevel: 0,
          gapLinesAfter: 0,
          isMath: true,
        },
        {
          kind: 'text',
          text: 'f(7) = 2*(7^2) - 5*7 + 3',
          indentLevel: 1,
          gapLinesAfter: 0,
          isMath: true,
        },
        {
          kind: 'text',
          text: 'f(7) = 2*49 - 35 + 3 = 98 - 35 + 3 = 66',
          indentLevel: 1,
          gapLinesAfter: 0,
          isMath: true,
        },
        {
          kind: 'margin-note',
          label: '→',
          text: 'Cross-checked with x = 7 from 2a)!',
          gapLinesAfter: 1,
          isMath: false,
        },
        {
          kind: 'task',
          label: '3.',
          text: enableStage3
            ? 'Night respiration: Even w/o light, plant cells constantly need ATP, so mitochondria break down stored glucose:'
            : 'Cellular respiration at night: Even without sunlight, plant cells need continuous ATP, so mitochondria break down stored glucose:',
          indentLevel: 0,
          gapLinesAfter: 0,
          isMath: false,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'Active transport of minerals & water across cell membranes.',
          indentLevel: 1,
          gapLinesAfter: 0,
          isMath: false,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'Cell growth, protein synthesis, and ongoing tissue repair.',
          indentLevel: 1,
          gapLinesAfter: 1,
          isMath: false,
        },
      ],
    };

    const standaloneSpec: StandaloneLayoutSpec = {
      date: formatGermanDate(),
      title: 'STEM — Photosynthesis & Algebra Practice',
      blocks: [
        {
          kind: 'task',
          label: '1a)',
          text: 'Overall equation: Carbon dioxide + Water + Light -> Glucose + Oxygen',
          indentLevel: 0,
          gapLinesAfter: 0,
          isMath: false,
        },
        {
          kind: 'task',
          label: '1b)',
          text: enableStage3
            ? 'Chloroplasts (organelle) & Chlorophyll (absorbs red & blue light).'
            : 'Location: Chloroplasts | Green pigment: Chlorophyll.',
          indentLevel: 0,
          gapLinesAfter: 1,
          isMath: false,
        },
        {
          kind: 'task',
          label: '2a)',
          text: '3x - 7 = 14  |+7',
          indentLevel: 0,
          gapLinesAfter: 0,
          isMath: true,
        },
        {
          kind: 'text',
          text: '3x = 21  |/3 -> x = 7',
          indentLevel: 1,
          gapLinesAfter: 1,
          isMath: true,
        },
        ...autoExternalSpec.blocks,
      ],
    };

    return {
      ocr,
      answers,
      gapFillHumanized,
      autoWorksheetOcr,
      autoWorksheetAnswers,
      autoExternalSpec,
      standaloneSpec,
    };
  }

  // Authentic German Gymnasium mixed hybrid demo (Worksheet Page 1 + External Sheet Page 2)
  const ocr: OcrResult = {
    title: 'Biologie & Mathe — Fotosynthese & Gleichungen',
    items: [
      {
        id: '1a',
        question: 'Nenne die Wortgleichung der Fotosynthese.',
        kind: 'text',
        box_2d: [165, 115, 225, 895],
        targetSheet: 'worksheet',
        placementReason: 'printed answer lines',
      },
      {
        id: '1b',
        question: 'In welchem Zellorganell läuft die Fotosynthese ab und welcher Farbstoff ist daran beteiligt?',
        kind: 'text',
        box_2d: [295, 115, 365, 895],
        targetSheet: 'worksheet',
        placementReason: 'printed answer box',
      },
      {
        id: '2a',
        question: 'Löse die lineare Gleichung 3x - 7 = 14 nach x auf.',
        kind: 'math',
        box_2d: [435, 115, 535, 895],
        targetSheet: 'worksheet',
        placementReason: 'short calculation box',
      },
      {
        id: '2b',
        question: 'Setze dein Ergebnis x aus 2a) in f(x) = 2x^2 - 5x + 3 ein und berechne den Funktionswert schrittweise.',
        kind: 'math',
        box_2d: [595, 115, 650, 895],
        targetSheet: 'worksheet',
        placementReason: 'tight box / overflows',
      },
      {
        id: '3',
        question: 'Erkläre ausführlich auf einem Extrablatt, warum Pflanzen auch nachts Zellatmung betreiben, und nenne zwei Beispiele für den ATP-Verbrauch.',
        kind: 'text',
        box_2d: null,
        targetSheet: 'external',
        placementReason: 'no box / long explanation',
      },
    ],
  };

  const answers: GeminiAnswerItem[] = [
    {
      id: '1a',
      raw_answer: 'CO2 + Wasser + Licht -> Glucose + Sauerstoff',
    },
    {
      id: '1b',
      raw_answer: 'Organell: Chloroplasten | Farbstoff: Chlorophyll',
    },
    {
      id: '2a',
      raw_answer: '3x - 7 = 14  |+7\n3x = 21  |:3 -> x = 7',
    },
    {
      id: '2b',
      raw_answer:
        'x = 7 aus 2a) einsetzen:\nf(7) = 2*(7^2) - 5*7 + 3\n     = 2*49 - 35 + 3 = 98 - 35 + 3 = 66',
    },
    {
      id: '3',
      raw_answer:
        'Pflanzen brauchen auch nachts rund um die Uhr ATP (z.B. für Wachstum, Stofftransport & Reparatur), weshalb Mitochondrien gespeicherte Glucose abbauen.',
    },
  ];

  const gapFillHumanized = new Map<string, string>([
    ['1a', 'CO2 + Wasser + Licht -> Glucose + Sauerstoff'],
    [
      '1b',
      enableStage3
        ? 'Chloroplasten (Organell) & Chlorophyll (grüner Farbstoff)'
        : 'Organell: Chloroplasten | Farbstoff: Chlorophyll',
    ],
    ['2a', '3x - 7 = 14  |+7\n3x = 21  |:3 -> x = 7'],
    ['2b', 'x = 7 -> f(7) = 2*49 - 35 + 3 = 66'],
    [
      '3',
      enableStage3
        ? 'Zellen brauchen auch nachts ATP (z.B. Wachstum & Transport), ohne Licht.'
        : 'Pflanzen brauchen auch nachts ständig ATP (z.B. für Wachstum & Transport), wenn kein Licht da ist.',
    ],
  ]);

  const autoWorksheetOcr: OcrResult = {
    title: ocr.title,
    items: ocr.items.filter((i) => i.targetSheet === 'worksheet'),
  };

  const autoWorksheetAnswers = new Map<string, string>([
    ['1a', gapFillHumanized.get('1a')!],
    ['1b', gapFillHumanized.get('1b')!],
    ['2a', gapFillHumanized.get('2a')!],
    ['2b', '→ s. Extrablatt'],
  ]);

  const autoExternalSpec: StandaloneLayoutSpec = {
    date: formatGermanDate(),
    title: 'Biologie & Mathe — Extrablatt (Aufg. 2b & 3)',
    blocks: [
      {
        kind: 'task',
        label: '2b)',
        text: 'Aus 2a): x = 7, einsetzen in f(x) = 2x^2 - 5x + 3:',
        indentLevel: 0,
        gapLinesAfter: 0,
        isMath: true,
      },
      {
        kind: 'text',
        text: 'f(7) = 2*(7^2) - 5*7 + 3',
        indentLevel: 1,
        gapLinesAfter: 0,
        isMath: true,
      },
      {
        kind: 'text',
        text: 'f(7) = 2*49 - 35 + 3 = 98 - 35 + 3 = 66',
        indentLevel: 1,
        gapLinesAfter: 0,
        isMath: true,
      },
      {
        kind: 'margin-note',
        label: '→',
        text: 'Merke: x = 7 aus 2a) übernommen!',
        gapLinesAfter: 1,
        isMath: false,
      },
      {
        kind: 'task',
        label: '3.',
        text: enableStage3
          ? 'Zellatmung nachts: Auch ohne Licht brauchen Zellen dauerhaft ATP -> Mitochondrien bauen gespeicherte Glucose ab:'
          : 'Zellatmung bei Nacht: Auch ohne Sonnenlicht brauchen Pflanzenzellen rund um die Uhr ATP, weshalb Mitochondrien gespeicherte Glucose abbauen:',
        indentLevel: 0,
        gapLinesAfter: 0,
        isMath: false,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Aktiver Stofftransport (z.B. Aufnahme von Mineralstoffen).',
        indentLevel: 1,
        gapLinesAfter: 0,
        isMath: false,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Wachstum, Zellteilung bzw. Reparatur von Zellstrukturen.',
        indentLevel: 1,
        gapLinesAfter: 1,
        isMath: false,
      },
    ],
  };

  const standaloneSpec: StandaloneLayoutSpec = {
    date: formatGermanDate(),
    title: 'Biologie & Mathe — Fotosynthese & Gleichungen',
    blocks: [
      {
        kind: 'task',
        label: '1a)',
        text: 'Wortgleichung: Kohlenstoffdioxid + Wasser + Licht -> Glucose + Sauerstoff',
        indentLevel: 0,
        gapLinesAfter: 0,
        isMath: false,
      },
      {
        kind: 'task',
        label: '1b)',
        text: enableStage3
          ? 'Chloroplasten (Organell) & Chlorophyll (nimmt blaues & rotes Licht auf).'
          : 'Ort: Chloroplasten | Farbstoff: Chlorophyll.',
        indentLevel: 0,
        gapLinesAfter: 1,
        isMath: false,
      },
      {
        kind: 'task',
        label: '2a)',
        text: '3x - 7 = 14  |+7',
        indentLevel: 0,
        gapLinesAfter: 0,
        isMath: true,
      },
      {
        kind: 'text',
        text: '3x = 21  |:3 -> x = 7',
        indentLevel: 1,
        gapLinesAfter: 1,
        isMath: true,
      },
      ...autoExternalSpec.blocks,
    ],
  };

  return {
    ocr,
    answers,
    gapFillHumanized,
    autoWorksheetOcr,
    autoWorksheetAnswers,
    autoExternalSpec,
    standaloneSpec,
  };
}

/**
 * Runs a realistic rebalanced demo (~0.75s in 2-stage default, ~1.1s with optional
 * Stage 3 polish enabled). In `'auto'` mode, showcases a hybrid 2-page workflow:
 * Page 1 Worksheet ('scan') with gap-fill + overflow pointer AND Page 2 External Sheet
 * (`externalPaperMode`) with cross-referenced math derivation and structured explanation.
 */
export async function runDemoPipeline(
  mode: AiOutputMode,
  paperMode: PaperMode,
  styleProfile: string,
  onProgress?: (stage: DemoStage) => void,
  options?: DemoPipelineOptions,
): Promise<DemoPipelineResult> {
  const enableStage3 = options?.enableStage3 === true;
  const resolvedExternalPaperMode = resolveExternalPaperMode(
    paperMode,
    options?.externalPaperMode,
  );
  const fixture = getDemoFixture(prefersEnglishDemo(styleProfile), enableStage3);

  onProgress?.('stage1');
  await sleep(320);

  onProgress?.('stage2');
  await sleep(420);

  if (enableStage3) {
    onProgress?.('stage3');
    await sleep(320);
  }

  if (mode === 'gap-fill') {
    const layoutResult = buildGapFillBlocks(
      fixture.ocr,
      fixture.gapFillHumanized,
      fixture.answers,
      resolvedExternalPaperMode,
    );
    return {
      ocr: fixture.ocr,
      answers: fixture.answers,
      blocks: layoutResult.blocks,
      pageCount: layoutResult.pageCount,
      pagePaperModes: layoutResult.pagePaperModes,
    };
  }

  if (mode === 'standalone') {
    const layoutResult = layoutStandaloneSheet(
      fixture.standaloneSpec,
      resolvedExternalPaperMode,
      0,
    );
    return {
      ocr: fixture.ocr,
      answers: fixture.answers,
      blocks: layoutResult.blocks,
      pageCount: layoutResult.pageCount,
      pagePaperModes: layoutResult.pagePaperModes,
    };
  }

  // Hybrid 'auto' mode: Page 1 ('scan') Worksheet + Page 2+ (externalPaperMode) External Sheet
  const wsResult = buildGapFillBlocks(
    fixture.autoWorksheetOcr,
    fixture.autoWorksheetAnswers,
    fixture.answers,
    resolvedExternalPaperMode,
  );
  const extStartPage = wsResult.blocks.length > 0 ? wsResult.pageCount : 0;
  const extResult = layoutStandaloneSheet(
    fixture.autoExternalSpec,
    resolvedExternalPaperMode,
    extStartPage,
  );

  const combinedBlocks = [...wsResult.blocks, ...extResult.blocks];
  const pagePaperModes: Record<number, PaperMode> = {
    ...wsResult.pagePaperModes,
    ...extResult.pagePaperModes,
  };
  const pageCount = Math.max(wsResult.pageCount, extResult.pageCount);

  return {
    ocr: fixture.ocr,
    answers: fixture.answers,
    blocks: combinedBlocks,
    pageCount,
    pagePaperModes,
  };
}
