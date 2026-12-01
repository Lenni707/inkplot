import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_HUMANIZER_SETTINGS,
  PAPER_GRID,
  type AiPipelineSettings,
  type ExternalPaperMode,
  type HandwritingProfile,
  type PaperMode,
  type SheetProject,
  type ThemeMode,
} from './types';

const STORAGE_KEYS = {
  profiles: 'inkplot:profiles:v1',
  activeProfileId: 'inkplot:activeProfileId:v1',
  projects: 'inkplot:projects:v1',
  activeProjectId: 'inkplot:activeProjectId:v1',
  aiSettings: 'inkplot:aiSettings:v1',
  theme: 'inkplot:theme:v1',
} as const;

const IDB_NAME = 'inkplot_assets_v1';
const IDB_STORE = 'scans';
const IDB_SENTINEL_PREFIX = '__idb_scan__:';

/** In-memory fallback cache for large scan images when localStorage quota is exceeded */
const memoryScanCache = new Map<string, string>();

export interface StorageSaveResult {
  ok: boolean;
  quotaFallback?: boolean;
  error?: string;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!(err instanceof DOMException)) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function safeGetItem(key: string): string | null {
  if (!hasLocalStorage()) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): StorageSaveResult {
  if (!hasLocalStorage()) {
    return { ok: false, error: 'localStorage unavailable' };
  }
  try {
    window.localStorage.setItem(key, value);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      quotaFallback: isQuotaExceededError(err),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function openScanDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveScanAsset(projectId: string, dataUrl: string): Promise<void> {
  memoryScanCache.set(projectId, dataUrl);
  const db = await openScanDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(dataUrl, projectId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadScanAsset(projectId: string): Promise<string | undefined> {
  const mem = memoryScanCache.get(projectId);
  if (mem) return mem;
  const db = await openScanDb();
  if (!db) return undefined;
  return new Promise<string | undefined>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(projectId);
      req.onsuccess = () => {
        const val = typeof req.result === 'string' ? req.result : undefined;
        if (val) memoryScanCache.set(projectId, val);
        db.close();
        resolve(val);
      };
      req.onerror = () => {
        db.close();
        resolve(undefined);
      };
    } catch {
      db.close();
      resolve(undefined);
    }
  });
}

export async function deleteScanAsset(projectId: string): Promise<void> {
  memoryScanCache.delete(projectId);
  const db = await openScanDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(projectId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createEmptyProfile(name = 'My Handwriting'): HandwritingProfile {
  return {
    id: generateId('prof'),
    name,
    glyphs: {},
    ligatures: {},
    updatedAt: Date.now(),
  };
}

function isPaperMode(value: unknown): value is PaperMode {
  return value === 'liniert' || value === 'kariert' || value === 'blank' || value === 'scan';
}

function sanitizeExternalPaperMode(value: unknown): ExternalPaperMode {
  if (value === 'liniert' || value === 'kariert' || value === 'blank') {
    return value;
  }
  return 'liniert';
}

function sanitizePagePaperModes(value: unknown): Record<number, PaperMode> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<number, PaperMode> = {};
  let hasEntries = false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const idx = Number(k);
    if (Number.isInteger(idx) && idx >= 0 && isPaperMode(v)) {
      result[idx] = v;
      hasEntries = true;
    }
  }
  return hasEntries ? result : undefined;
}

export function createDefaultProject(name = 'Untitled Sheet'): SheetProject {
  return {
    id: generateId('proj'),
    name,
    paperMode: 'liniert',
    externalPaperMode: 'liniert',
    showMargins: true,
    snapToLine: true,
    penPreset: 'blue-gel',
    pageCount: 1,
    blocks: [
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: 'InkPlot Handwriting Studio',
        xMm: PAPER_GRID.marginLeftMm + 2,
        yMm: PAPER_GRID.marginTopMm + PAPER_GRID.liniertSpacingMm,
        widthMm: 168,
        fontSizeMm: 7.5,
        lineHeightMm: PAPER_GRID.liniertSpacingMm,
        underline: true,
        kind: 'title',
        align: 'left',
      },
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: 'Type or paste your notes here, or scan a worksheet with the AI Solver. Every stroke exports as exact 1:1 A4 monoline SVG for pen plotters and 3D printers.',
        xMm: PAPER_GRID.marginLeftMm + 2,
        yMm: PAPER_GRID.marginTopMm + PAPER_GRID.liniertSpacingMm * 3,
        widthMm: 168,
        fontSizeMm: 6.2,
        lineHeightMm: PAPER_GRID.liniertSpacingMm,
        kind: 'text',
        align: 'left',
      },
    ],
    humanizer: { ...DEFAULT_HUMANIZER_SETTINGS },
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Profiles persistence
// ---------------------------------------------------------------------------

export function loadProfiles(): HandwritingProfile[] {
  const raw = safeGetItem(STORAGE_KEYS.profiles);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidProfile);
  } catch {
    return [];
  }
}

export function saveProfiles(profiles: HandwritingProfile[]): StorageSaveResult {
  try {
    return safeSetItem(STORAGE_KEYS.profiles, JSON.stringify(profiles));
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function loadActiveProfileId(): string | null {
  return safeGetItem(STORAGE_KEYS.activeProfileId);
}

export function saveActiveProfileId(id: string | null): void {
  if (!hasLocalStorage()) return;
  try {
    if (id) {
      window.localStorage.setItem(STORAGE_KEYS.activeProfileId, id);
    } else {
      window.localStorage.removeItem(STORAGE_KEYS.activeProfileId);
    }
  } catch {
    // ignore storage errors for active selection pointer
  }
}

// ---------------------------------------------------------------------------
// Projects persistence (with QuotaExceededError fallback for scan images)
// ---------------------------------------------------------------------------

export function loadProjects(): SheetProject[] {
  const raw = safeGetItem(STORAGE_KEYS.projects);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidProject).map((proj) => {
      const pagePaperModes = sanitizePagePaperModes(proj.pagePaperModes);
      const normalized: SheetProject = {
        ...proj,
        externalPaperMode: sanitizeExternalPaperMode(proj.externalPaperMode),
        ...(pagePaperModes ? { pagePaperModes } : { pagePaperModes: undefined }),
        humanizer: { ...DEFAULT_HUMANIZER_SETTINGS, ...proj.humanizer },
      };
      if (
        typeof normalized.scanImageDataUrl === 'string' &&
        normalized.scanImageDataUrl.startsWith(IDB_SENTINEL_PREFIX)
      ) {
        const cached = memoryScanCache.get(normalized.id);
        normalized.scanImageDataUrl = cached;
      }
      return normalized;
    });
  } catch {
    return [];
  }
}

/**
 * Restores any scan images offloaded to IndexedDB after a QuotaExceededError.
 */
export async function hydrateProjectScans(projects: SheetProject[]): Promise<SheetProject[]> {
  return Promise.all(
    projects.map(async (project) => {
      if (
        project.scanImageDataUrl &&
        !project.scanImageDataUrl.startsWith(IDB_SENTINEL_PREFIX)
      ) {
        return project;
      }
      const stored = await loadScanAsset(project.id);
      if (stored) {
        return { ...project, scanImageDataUrl: stored };
      }
      return project;
    })
  );
}

export function saveProjects(projects: SheetProject[]): StorageSaveResult {
  // Always keep scan images backed up in memory cache for current session
  for (const project of projects) {
    if (
      project.scanImageDataUrl &&
      !project.scanImageDataUrl.startsWith(IDB_SENTINEL_PREFIX)
    ) {
      memoryScanCache.set(project.id, project.scanImageDataUrl);
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(projects);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  // First try direct localStorage write
  const direct = safeSetItem(STORAGE_KEYS.projects, serialized);
  if (direct.ok) {
    return direct;
  }

  // On QuotaExceededError, offload large scanImageDataUrl payloads to IndexedDB/memory
  if (direct.quotaFallback) {
    const stripped = projects.map((project) => {
      if (
        project.scanImageDataUrl &&
        !project.scanImageDataUrl.startsWith(IDB_SENTINEL_PREFIX)
      ) {
        void saveScanAsset(project.id, project.scanImageDataUrl);
        return {
          ...project,
          scanImageDataUrl: `${IDB_SENTINEL_PREFIX}${project.id}`,
        };
      }
      return project;
    });

    const fallback = safeSetItem(STORAGE_KEYS.projects, JSON.stringify(stripped));
    return {
      ok: fallback.ok,
      quotaFallback: true,
      error: fallback.error,
    };
  }

  return direct;
}

export function loadActiveProjectId(): string | null {
  return safeGetItem(STORAGE_KEYS.activeProjectId);
}

export function saveActiveProjectId(id: string | null): void {
  if (!hasLocalStorage()) return;
  try {
    if (id) {
      window.localStorage.setItem(STORAGE_KEYS.activeProjectId, id);
    } else {
      window.localStorage.removeItem(STORAGE_KEYS.activeProjectId);
    }
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// AI Settings persistence
// ---------------------------------------------------------------------------

export function loadAiSettings(): AiPipelineSettings {
  const raw = safeGetItem(STORAGE_KEYS.aiSettings);
  if (!raw) {
    return {
      ...DEFAULT_AI_SETTINGS,
      stage1: { ...DEFAULT_AI_SETTINGS.stage1 },
      stage2: { ...DEFAULT_AI_SETTINGS.stage2 },
      stage3: { ...DEFAULT_AI_SETTINGS.stage3 },
    };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AiPipelineSettings>;
    const rawStage3 = parsed.stage3;
    return {
      stage1: { ...DEFAULT_AI_SETTINGS.stage1, ...(parsed.stage1 ?? {}) },
      stage2: { ...DEFAULT_AI_SETTINGS.stage2, ...(parsed.stage2 ?? {}) },
      stage3: {
        ...DEFAULT_AI_SETTINGS.stage3,
        ...(rawStage3 ?? {}),
        enabled:
          typeof rawStage3?.enabled === 'boolean'
            ? rawStage3.enabled
            : DEFAULT_AI_SETTINGS.stage3.enabled,
      },
      styleProfile:
        typeof parsed.styleProfile === 'string'
          ? parsed.styleProfile
          : DEFAULT_AI_SETTINGS.styleProfile,
      m1MemorySaver:
        typeof parsed.m1MemorySaver === 'boolean'
          ? parsed.m1MemorySaver
          : DEFAULT_AI_SETTINGS.m1MemorySaver,
    };
  } catch {
    return {
      ...DEFAULT_AI_SETTINGS,
      stage1: { ...DEFAULT_AI_SETTINGS.stage1 },
      stage2: { ...DEFAULT_AI_SETTINGS.stage2 },
      stage3: { ...DEFAULT_AI_SETTINGS.stage3 },
    };
  }
}

export function saveAiSettings(settings: AiPipelineSettings): StorageSaveResult {
  return safeSetItem(STORAGE_KEYS.aiSettings, JSON.stringify(settings));
}

// ---------------------------------------------------------------------------
// Theme persistence
// ---------------------------------------------------------------------------

export function loadTheme(): ThemeMode {
  const raw = safeGetItem(STORAGE_KEYS.theme);
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'system';
}

export function saveTheme(theme: ThemeMode): void {
  safeSetItem(STORAGE_KEYS.theme, theme);
}

// ---------------------------------------------------------------------------
// JSON Import / Export helpers
// ---------------------------------------------------------------------------

export function isValidProfile(value: unknown): value is HandwritingProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.glyphs === 'object' &&
    p.glyphs !== null &&
    typeof p.ligatures === 'object' &&
    p.ligatures !== null
  );
}

export function isValidProject(value: unknown): value is SheetProject {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.name === 'string' &&
    typeof p.paperMode === 'string' &&
    Array.isArray(p.blocks)
  );
}

export function exportProfileToJson(profile: HandwritingProfile): string {
  return JSON.stringify(
    {
      format: 'inkplot-profile',
      version: 1,
      profile,
    },
    null,
    2
  );
}

export function importProfileFromJson(jsonText: string): HandwritingProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  const candidate =
    parsed && typeof parsed === 'object' && 'profile' in parsed
      ? (parsed as { profile: unknown }).profile
      : parsed;

  if (!isValidProfile(candidate)) {
    throw new Error('File does not contain a valid InkPlot handwriting profile.');
  }

  return {
    ...candidate,
    id: candidate.id || generateId('prof'),
    updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now(),
  };
}

export function exportProjectToJson(project: SheetProject): string {
  return JSON.stringify(
    {
      format: 'inkplot-project',
      version: 1,
      project,
    },
    null,
    2
  );
}

export function importProjectFromJson(jsonText: string): SheetProject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  const candidate =
    parsed && typeof parsed === 'object' && 'project' in parsed
      ? (parsed as { project: unknown }).project
      : parsed;

  if (!isValidProject(candidate)) {
    throw new Error('File does not contain a valid InkPlot sheet project.');
  }

  const pagePaperModes = sanitizePagePaperModes(candidate.pagePaperModes);
  return {
    ...candidate,
    id: candidate.id || generateId('proj'),
    externalPaperMode: sanitizeExternalPaperMode(candidate.externalPaperMode),
    ...(pagePaperModes ? { pagePaperModes } : { pagePaperModes: undefined }),
    pageCount: typeof candidate.pageCount === 'number' && candidate.pageCount >= 1 ? candidate.pageCount : 1,
    humanizer: { ...DEFAULT_HUMANIZER_SETTINGS, ...candidate.humanizer },
    updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : Date.now(),
  };
}

export function downloadJsonFile(data: string | object, filename: string): void {
  if (typeof document === 'undefined') return;
  const content = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.json') ? filename : `${filename}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function readJsonFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsText(file);
  });
}
