/**
 * InkPlot 3-Stage Hybrid Privacy-Preserving AI Pipeline.
 *
 * Pure TypeScript — strictly decoupled from React and DOM APIs.
 *
 * Pipeline architecture:
 *   Stage 1 (Local Vision OCR)       -> Local OpenAI-compatible server only (images NEVER leave the machine)
 *   Stage 2 (Google Gemini Solver)   -> Cloud Gemini REST API (strictly text-only, zero images)
 *   Stage 3 (Local Mistral Humanizer)-> Local OpenAI-compatible server + deterministic A4 layout engine
 */

import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  DEFAULT_STYLE_PROFILE,
  PAPER_GRID,
  type AiOutputMode,
  type AiPipelineSettings,
  type GeminiAnswerItem,
  type OcrItem,
  type OcrResult,
  type PaperMode,
  type TextBlock,
  type TextBlockAlign,
  type TextBlockKind,
} from './types';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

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
}

export interface LocalConnectionResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export type DemoStage = 'stage1' | 'stage2' | 'stage3';

export interface DemoPipelineResult {
  ocr: OcrResult;
  answers: GeminiAnswerItem[];
  blocks: TextBlock[];
  pageCount: number;
}

export type StandaloneBlockKind = 'task' | 'bullet' | 'text' | 'margin-note';

export interface StandaloneLayoutBlock {
  kind: StandaloneBlockKind;
  label?: string;
  text: string;
  indentLevel?: number;
  underline?: boolean;
  gapLinesAfter?: number;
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
// 2. Stage 1 — Local Vision OCR
// ---------------------------------------------------------------------------

const STAGE1_SYSTEM_PROMPT =
  'You are a precise worksheet OCR extractor. Respond ONLY with strict valid JSON and no markdown fences or extra commentary.';

const STAGE1_USER_PROMPT = [
  'Analyze this flattened A4 worksheet image and extract every question/task plus the bounding box of its empty answer space (blank lines, fill-in box, or gap where a student writes the answer).',
  'Return ONLY valid JSON matching this exact schema:',
  '{',
  '  "title": "Worksheet title or topic",',
  '  "items": [',
  '    {',
  '      "id": "1",',
  '      "question": "Full exact question text",',
  '      "box_2d": [ymin, xmin, ymax, xmax]',
  '    }',
  '  ]',
  '}',
  'Rules:',
  '- box_2d coordinates MUST be integers normalized to 0..1000 relative to the full A4 image ([ymin, xmin, ymax, xmax]).',
  '- If a question has no dedicated blank/answer box on the worksheet, set "box_2d": null.',
  '- Keep original language (e.g. German or English) accurately, including umlauts (ä, ö, ü, ß).',
  '- Output ONLY the JSON object.',
].join('\n');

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

    items.push({ id, question, box_2d });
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
// 3. Stage 2 — Google Gemini Text-Only Solver
// ---------------------------------------------------------------------------

const STAGE2_SYSTEM_PROMPT = [
  'You are an accurate academic tutor solving worksheet questions.',
  'Answer each item accurately, clearly, and in the SAME language as the question (e.g., German for German questions, English for English questions).',
  'Return ONLY a valid JSON array matching: [{"id": "<item id>", "raw_answer": "<accurate factual answer>"}].',
  'Include every item id exactly once. Do not include markdown code fences.',
].join(' ');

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

    answerById.set(rawId, rawAnswer);
    orderedFallback.push({ id: rawId, raw_answer: rawAnswer });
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
 * Stage 2: Sends ONLY plain text questions (never images!) to Google Gemini REST API
 * to obtain accurate academic solutions.
 */
export async function runStage2GeminiSolver(
  ocr: OcrResult,
  settings: AiPipelineSettings,
  signal?: AbortSignal,
): Promise<GeminiAnswerItem[]> {
  const apiKey = settings.stage2.apiKey.trim();
  if (!apiKey) {
    throw new Error('Stage 2 Gemini: Gemini API key is missing. Add it in AI Settings.');
  }

  if (!ocr.items || ocr.items.length === 0) {
    throw new Error('Stage 2 Gemini: No questions to solve.');
  }

  const model = settings.stage2.model.trim() || 'gemini-2.5-flash';
  const endpointUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Strictly text-only payload — never includes image data or bounding boxes
  const textOnlyInput = {
    title: ocr.title,
    items: ocr.items.map((item) => ({
      id: item.id,
      question: item.question,
    })),
  };

  let response: Response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: STAGE2_SYSTEM_PROMPT }],
        },
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Solve these worksheet items accurately and return JSON [{"id": string, "raw_answer": string}]:\n\n${JSON.stringify(textOnlyInput, null, 2)}`,
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
      signal,
    });
  } catch (error) {
    throw formatNetworkError(error, 'Stage 2 Gemini', 'https://generativelanguage.googleapis.com');
  }

  if (!response.ok) {
    const detail = await readErrorBodySummary(response);
    throw new Error(`Stage 2 Gemini: API returned HTTP ${response.status} (${detail}).`);
  }

  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    throw new Error('Stage 2 Gemini: API returned malformed JSON.');
  }

  const responseText = extractGeminiResponseText(payload);
  const parsed = extractJsonFromLlmResponse<unknown>(responseText, 'Stage 2 Gemini');
  return validateGeminiAnswers(parsed, ocr);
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

  const targetFont = heightMm <= 11.5 ? clamp(heightMm * 0.56, 3.6, 5.0) : 4.6;
  const targetLineH = heightMm <= 11.5 ? heightMm : clamp(targetFont * 1.48, 6.2, 7.6);
  const approxLines = Math.max(1, Math.floor((heightMm + 1.0) / targetLineH));
  const charsPerLine = Math.max(8, Math.floor(widthMm / (targetFont * 0.58)));
  const approxMaxChars = Math.max(12, approxLines * charsPerLine);

  return { xMm, yMm, widthMm, heightMm, approxMaxChars };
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
    const cleanText = stripMarkdownArtifacts(rawText);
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
  return {
    blocks,
    pageCount: Math.max(1, maxPageIndex + 1),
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
): Stage3Result {
  const metrics = getPaperMetrics(paperMode);
  const contentX = PAPER_GRID.marginLeftMm;
  const contentWidth = A4_WIDTH_MM - PAPER_GRID.marginLeftMm - PAPER_GRID.marginRightMm;
  const maxY = A4_HEIGHT_MM - PAPER_GRID.marginBottomMm;
  const topY = metrics.startYMm;

  const blocks: TextBlock[] = [];
  let pageIndex = 0;
  let cursorY = topY;

  // 1. Date top-right on Page 0
  const dateText = stripMarkdownArtifacts(spec.date ?? '') || formatGermanDate();
  const dateWidth = 54;
  blocks.push({
    id: 'ai-sheet-date',
    pageIndex: 0,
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
    pageIndex: 0,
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

  const maxPageIndex = blocks.reduce((acc, b) => Math.max(acc, b.pageIndex), 0);
  return {
    blocks,
    pageCount: Math.max(1, maxPageIndex + 1),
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
    const cleaned = stripMarkdownArtifacts(rawAnswer);
    if (!cleaned) continue;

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
      });
    } else {
      const [first, ...rest] = lines;
      blocks.push({
        kind: 'task',
        label,
        text: first,
        indentLevel: 0,
        gapLinesAfter: 0,
      });
      for (let r = 0; r < rest.length; r++) {
        const line = rest[r];
        const isBullet = /^[-–•]/.test(line);
        blocks.push({
          kind: isBullet ? 'bullet' : 'text',
          text: line.replace(/^[-–•]\s*/, ''),
          indentLevel: 1,
          gapLinesAfter: r === rest.length - 1 ? 1 : 0,
        });
      }
    }
  }

  return {
    date: formatGermanDate(),
    title: stripMarkdownArtifacts(ocr.title) || 'Aufgaben',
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
    parsed = extractJsonFromLlmResponse<unknown>(rawContent, 'Stage 3 Standalone');
  } catch {
    return buildDeterministicStandaloneFallback(ocr, answers);
  }

  let date: string | undefined;
  let title = stripMarkdownArtifacts(ocr.title) || 'Aufgaben';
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
      const cleaned = stripMarkdownArtifacts(entry);
      if (cleaned) {
        normalizedBlocks.push({ kind: 'text', text: cleaned, gapLinesAfter: 1 });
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

    normalizedBlocks.push({
      kind,
      label,
      text: stripMarkdownArtifacts(text),
      indentLevel,
      underline: entry.underline === true,
      gapLinesAfter,
    });
  }

  if (normalizedBlocks.length === 0) {
    return buildDeterministicStandaloneFallback(ocr, answers);
  }

  return {
    date: date ?? formatGermanDate(),
    title: stripMarkdownArtifacts(title),
    blocks: normalizedBlocks,
  };
}

// ---------------------------------------------------------------------------
// 5. Stage 3 — Local Mistral Humanizer & Sheet Layout Designer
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
    throw new Error('Stage 3 Mistral: Humanizer model name is empty. Configure it in AI Settings.');
  }

  const apiKey = settings.stage3.reuseStage1Url
    ? (settings.stage3.apiKey?.trim() || settings.stage1.apiKey?.trim() || undefined)
    : (settings.stage3.apiKey?.trim() || undefined);

  return { baseUrl, model, apiKey };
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
      map.set(id, stripMarkdownArtifacts(text));
    }
  }

  return map;
}

/**
 * Stage 3: Uses a local Mistral-class OpenAI-compatible model to rewrite Gemini's
 * answers in the user's personal writing style, then lays them out into exact A4
 * millimeter `TextBlock[]` for either Worksheet Gap-Fill or Standalone Sheet mode.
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

function getDemoFixture(english: boolean): {
  ocr: OcrResult;
  answers: GeminiAnswerItem[];
  gapFillHumanized: Map<string, string>;
  standaloneSpec: StandaloneLayoutSpec;
} {
  if (english) {
    const ocr: OcrResult = {
      title: 'Biology — Photosynthesis & Cellular Respiration',
      items: [
        {
          id: '1',
          question: 'State the overall word equation for photosynthesis.',
          box_2d: [165, 115, 225, 895],
        },
        {
          id: '2',
          question: 'Name the cell organelle where photosynthesis takes place and the green pigment involved.',
          box_2d: [295, 115, 365, 895],
        },
        {
          id: '3',
          question: 'Compare the light-dependent reactions and the Calvin cycle briefly.',
          box_2d: [435, 115, 555, 895],
        },
        {
          id: '4',
          question: 'Why do plants still carry out cellular respiration at night?',
          box_2d: [625, 115, 725, 895],
        },
        {
          id: '5',
          question: 'Give two environmental factors that limit the rate of photosynthesis.',
          box_2d: [790, 115, 885, 895],
        },
      ],
    };

    const answers: GeminiAnswerItem[] = [
      {
        id: '1',
        raw_answer: 'Carbon dioxide + water + light energy -> glucose + oxygen.',
      },
      {
        id: '2',
        raw_answer: 'Photosynthesis occurs in chloroplasts using the green pigment chlorophyll.',
      },
      {
        id: '3',
        raw_answer:
          'Light-dependent reactions happen in the thylakoid membranes, splitting water to release O2 and forming ATP and NADPH. The Calvin cycle happens in the stroma and uses ATP and NADPH to fix CO2 into glucose.',
      },
      {
        id: '4',
        raw_answer:
          'Plants need a continuous supply of ATP for growth, active transport, and cell repair even when no light is available for photosynthesis.',
      },
      {
        id: '5',
        raw_answer:
          'Light intensity, carbon dioxide concentration, and temperature (enzyme activity).',
      },
    ];

    const gapFillHumanized = new Map<string, string>([
      ['1', 'CO2 + Water + Light -> Glucose + O2'],
      ['2', 'Organelle: Chloroplasts | Pigment: Chlorophyll'],
      [
        '3',
        'Light reaction (thylakoids): splits H2O, releases O2, makes ATP + NADPH.\nCalvin cycle (stroma): uses ATP & NADPH to turn CO2 into glucose.',
      ],
      [
        '4',
        'Cells still need ATP at night for growth, transport, and repair when photosynthesis stops.',
      ],
      ['5', '1) Light intensity  2) CO2 concentration (also temperature)'],
    ]);

    const standaloneSpec: StandaloneLayoutSpec = {
      date: formatGermanDate(),
      title: 'Biology — Photosynthesis & Respiration',
      blocks: [
        {
          kind: 'task',
          label: '1.',
          text: 'Overall equation: Carbon dioxide + Water + Light -> Glucose + Oxygen',
          indentLevel: 0,
          gapLinesAfter: 1,
        },
        {
          kind: 'task',
          label: '2.',
          text: 'Location & pigment:',
          indentLevel: 0,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'Takes place inside the chloroplasts of green plant cells.',
          indentLevel: 1,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'Chlorophyll absorbs red & blue light and reflects green.',
          indentLevel: 1,
          gapLinesAfter: 1,
        },
        {
          kind: 'task',
          label: '3.',
          text: 'Two main stages compared:',
          indentLevel: 0,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: 'a)',
          text: 'Light-dependent reaction (thylakoid membranes): splits water, releases O2, produces ATP and NADPH.',
          indentLevel: 1,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: 'b)',
          text: 'Calvin cycle (stroma): light-independent, uses ATP & NADPH to fix CO2 into glucose.',
          indentLevel: 1,
          gapLinesAfter: 0,
        },
        {
          kind: 'margin-note',
          label: '→',
          text: 'Key link: ATP & NADPH connect both stages!',
          gapLinesAfter: 1,
        },
        {
          kind: 'task',
          label: '4.',
          text: 'Respiration at night: Plants always need ATP for active transport, growth, and repair, so mitochondria break down stored glucose even without sunlight.',
          indentLevel: 0,
          gapLinesAfter: 1,
        },
        {
          kind: 'task',
          label: '5.',
          text: 'Limiting factors:',
          indentLevel: 0,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'Light intensity (less light = slower light reaction).',
          indentLevel: 1,
          gapLinesAfter: 0,
        },
        {
          kind: 'bullet',
          label: '-',
          text: 'CO2 concentration and temperature (affects Calvin cycle enzymes).',
          indentLevel: 1,
          gapLinesAfter: 1,
        },
      ],
    };

    return { ocr, answers, gapFillHumanized, standaloneSpec };
  }

  // Authentic German Gymnasium worksheet demo (Biologie — Fotosynthese & Zellatmung)
  const ocr: OcrResult = {
    title: 'Biologie — Fotosynthese & Zellatmung',
    items: [
      {
        id: '1',
        question: 'Nenne die Wortgleichung der Fotosynthese.',
        box_2d: [165, 115, 225, 895],
      },
      {
        id: '2',
        question: 'In welchem Zellorganell läuft die Fotosynthese ab und welcher Farbstoff ist daran beteiligt?',
        box_2d: [295, 115, 365, 895],
      },
      {
        id: '3',
        question: 'Unterscheide kurz Lichtreaktion und Sekundärreaktion (Calvin-Zyklus).',
        box_2d: [435, 115, 555, 895],
      },
      {
        id: '4',
        question: 'Warum betreiben Pflanzen auch nachts Zellatmung?',
        box_2d: [625, 115, 725, 895],
      },
      {
        id: '5',
        question: 'Nenne zwei abiotische Faktoren, die die Fotosyntheserate beeinflussen.',
        box_2d: [790, 115, 885, 895],
      },
    ],
  };

  const answers: GeminiAnswerItem[] = [
    {
      id: '1',
      raw_answer: 'Kohlenstoffdioxid + Wasser + Lichtenergie -> Glucose + Sauerstoff.',
    },
    {
      id: '2',
      raw_answer: 'Die Fotosynthese findet in den Chloroplasten statt; der grüne Farbstoff ist Chlorophyll.',
    },
    {
      id: '3',
      raw_answer:
        'Die Lichtreaktion findet in den Thylakoidmembranen statt: Wasser wird gespalten (O2 entsteht) und es werden ATP sowie NADPH gebildet. Im Calvin-Zyklus im Stroma wird CO2 mithilfe von ATP und NADPH zu Glucose aufgebaut.',
    },
    {
      id: '4',
      raw_answer:
        'Pflanzen benötigen rund um die Uhr Energie in Form von ATP für Wachstum, Stofftransport und Zellerhaltung, auch wenn ohne Licht keine Fotosynthese möglich ist.',
    },
    {
      id: '5',
      raw_answer: 'Lichtintensität, Temperatur (Enzymaktivität) und CO2-Konzentration.',
    },
  ];

  const gapFillHumanized = new Map<string, string>([
    ['1', 'CO2 + Wasser + Licht -> Glucose + Sauerstoff'],
    ['2', 'Organell: Chloroplasten | Farbstoff: Chlorophyll'],
    [
      '3',
      'Lichtreaktion (Thylakoide): spaltet H2O, bildet O2, ATP & NADPH.\nCalvin-Zyklus (Stroma): baut mit ATP/NADPH aus CO2 Glucose auf.',
    ],
    [
      '4',
      'Pflanzen brauchen auch nachts ständig ATP (z.B. für Wachstum & Transport), wenn kein Licht da ist.',
    ],
    ['5', 'z.B. Lichtintensität und Temperatur (bzw. CO2-Gehalt)'],
  ]);

  const standaloneSpec: StandaloneLayoutSpec = {
    date: formatGermanDate(),
    title: 'Biologie — Fotosynthese & Zellatmung',
    blocks: [
      {
        kind: 'task',
        label: '1.',
        text: 'Wortgleichung: Kohlenstoffdioxid + Wasser + Licht -> Glucose + Sauerstoff',
        indentLevel: 0,
        gapLinesAfter: 1,
      },
      {
        kind: 'task',
        label: '2.',
        text: 'Ort & Farbstoff:',
        indentLevel: 0,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Läuft in den Chloroplasten grüner Pflanzenzellen ab.',
        indentLevel: 1,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Chlorophyll nimmt Lichtenergie (v.a. blau & rot) auf.',
        indentLevel: 1,
        gapLinesAfter: 1,
      },
      {
        kind: 'task',
        label: '3.',
        text: 'Vergleich der Teilreaktionen:',
        indentLevel: 0,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: 'a)',
        text: 'Lichtreaktion (Thylakoidmembran): Fotolyse von Wasser, O2 wird frei, Bildung von ATP & NADPH.',
        indentLevel: 1,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: 'b)',
        text: 'Calvin-Zyklus (Stroma): lichtunabhängig, nutzt ATP & NADPH um CO2 zu Glucose zu fixieren.',
        indentLevel: 1,
        gapLinesAfter: 0,
      },
      {
        kind: 'margin-note',
        label: '→',
        text: 'Merke: ATP & NADPH verbinden beide Phasen!',
        gapLinesAfter: 1,
      },
      {
        kind: 'task',
        label: '4.',
        text: 'Zellatmung bei Nacht: Auch ohne Licht brauchen Zellen dauerhaft ATP, z.B. für Wachstum, Reparatur & Stofftransport. Deshalb bauen Mitochondrien gespeicherte Glucose ab.',
        indentLevel: 0,
        gapLinesAfter: 1,
      },
      {
        kind: 'task',
        label: '5.',
        text: 'Einflussfaktoren (abiotisch):',
        indentLevel: 0,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Lichtintensität (begrenzt die Lichtreaktion).',
        indentLevel: 1,
        gapLinesAfter: 0,
      },
      {
        kind: 'bullet',
        label: '-',
        text: 'Temperatur (Enzymaktivität) bzw. CO2-Konzentration der Luft.',
        indentLevel: 1,
        gapLinesAfter: 1,
      },
    ],
  };

  return { ocr, answers, gapFillHumanized, standaloneSpec };
}

/**
 * Runs a realistic 3-stage demo (~1.1s total) so anyone can experience the full
 * InkPlot AI workflow in Gap-Fill or Standalone mode without running local LLMs
 * or entering a Gemini API key.
 */
export async function runDemoPipeline(
  mode: AiOutputMode,
  paperMode: PaperMode,
  styleProfile: string,
  onProgress?: (stage: DemoStage) => void,
): Promise<DemoPipelineResult> {
  const fixture = getDemoFixture(prefersEnglishDemo(styleProfile));

  onProgress?.('stage1');
  await sleep(340);

  onProgress?.('stage2');
  await sleep(400);

  onProgress?.('stage3');
  await sleep(360);

  const layoutResult =
    mode === 'gap-fill'
      ? buildGapFillBlocks(fixture.ocr, fixture.gapFillHumanized, fixture.answers)
      : layoutStandaloneSheet(fixture.standaloneSpec, paperMode);

  return {
    ocr: fixture.ocr,
    answers: fixture.answers,
    blocks: layoutResult.blocks,
    pageCount: layoutResult.pageCount,
  };
}
