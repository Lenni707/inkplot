import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import {
  DEFAULT_HUMANIZER_SETTINGS,
  GLYPH_METRICS,
  PAPER_GRID,
  type AiPipelineSettings,
  type AiStageStatus,
  type ExternalPaperMode,
  type HandwritingProfile,
  type HumanizerSettings,
  type PaperMode,
  type PenPresetId,
  type SheetProject,
  type TextBlock,
  type ThemeMode,
} from './engine/types';
import {
  createDefaultProject,
  createEmptyProfile,
  deleteScanAsset,
  downloadJsonFile,
  exportProfileToJson,
  exportProjectToJson,
  generateId,
  hydrateProjectScans,
  importProfileFromJson,
  importProjectFromJson,
  loadActiveProfileId,
  loadActiveProjectId,
  loadAiSettings,
  loadProfiles,
  loadProjects,
  loadTheme,
  readJsonFile,
  saveActiveProfileId,
  saveActiveProjectId,
  saveAiSettings,
  saveProfiles,
  saveProjects,
  saveScanAsset,
  saveTheme,
} from './engine/storage';
import { humanizeProject } from './engine/humanizer';
import { downloadSvg, exportPageToSvg } from './engine/svgExport';
import { strokeLength } from './engine/geometry';
import type { Quad } from './engine/perspective';

import { Header, type AppMode } from './components/Header';
import { LeftSidebar } from './components/LeftSidebar';
import { A4Canvas } from './components/A4Canvas';
import { InspectorSidebar } from './components/InspectorSidebar';
import { PreviewControls } from './components/PreviewControls';
import { PerspectiveCropModal } from './components/PerspectiveCropModal';
import { HandwritingStudio } from './components/HandwritingStudio';
import {
  AiPipelineDrawer,
  type AiPipelineApplyResult,
} from './components/AiPipelineDrawer';

interface ToastItem {
  id: string;
  tone: 'info' | 'success' | 'error';
  message: string;
}

interface RawScanCacheEntry {
  src: string;
  corners?: Quad;
}

const BASE_WRITE_MM_PER_SEC = 34;

function yForBaseline(lineY: number, fontSizeMm: number): number {
  return Number((lineY - fontSizeMm * GLYPH_METRICS.baseline).toFixed(2));
}

function formatGermanDate(date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function slugifyFilename(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'inkplot-sheet';
}

function createStarterProject(): SheetProject {
  const lh = PAPER_GRID.liniertSpacingMm;
  const line = (n: number) => PAPER_GRID.marginTopMm + lh * n;

  return {
    id: generateId('proj'),
    name: 'Demo Notizen',
    paperMode: 'liniert',
    showMargins: true,
    snapToLine: true,
    penPreset: 'blue-gel',
    pageCount: 1,
    blocks: [
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: formatGermanDate(),
        xMm: 142,
        yMm: yForBaseline(line(1), 5.6),
        widthMm: 50,
        fontSizeMm: 5.6,
        lineHeightMm: lh,
        kind: 'date',
        align: 'right',
      },
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: 'InkPlot — Demo Notizen',
        xMm: PAPER_GRID.marginLeftMm + 2,
        yMm: yForBaseline(line(2), 7.2),
        widthMm: 148,
        fontSizeMm: 7.2,
        lineHeightMm: lh,
        underline: true,
        kind: 'title',
        align: 'left',
      },
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: '1. Aufgabe: Natürliche Handschrift mit Umlauten (ä, ö, ü, ß) direkt als 1:1 A4-Vektorlinien gestalten und als Plotter-SVG exportieren.',
        xMm: PAPER_GRID.marginLeftMm + 2,
        yMm: yForBaseline(line(4), 6.0),
        widthMm: 164,
        fontSizeMm: 6.0,
        lineHeightMm: lh,
        kind: 'task',
        align: 'left',
      },
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: '- Öffne das Handwriting Studio (S), um eigene Buchstaben & Ligaturen aufzunehmen.\n- Starte die 3-Stufen KI-Pipeline für gescannte Arbeitsblätter oder freie Aufgaben.\n- Teste den Preview-Modus (P) für realistische Schreib-Animation & Stift-Presets.',
        xMm: PAPER_GRID.marginLeftMm + 2,
        yMm: yForBaseline(line(8), 5.8),
        widthMm: 164,
        fontSizeMm: 5.8,
        lineHeightMm: lh,
        kind: 'bullet',
        align: 'left',
        indentMm: 3,
      },
      {
        id: generateId('blk'),
        pageIndex: 0,
        text: '→ 210×297mm SVG',
        xMm: 152,
        yMm: yForBaseline(line(14), 5.0),
        widthMm: 40,
        fontSizeMm: 5.0,
        lineHeightMm: lh,
        kind: 'margin-note',
        align: 'right',
      },
    ],
    humanizer: { ...DEFAULT_HUMANIZER_SETTINGS },
    updatedAt: Date.now(),
  };
}

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function App() {
  // -------------------------------------------------------------------------
  // Persistent domain state
  // -------------------------------------------------------------------------
  const [profiles, setProfiles] = useState<HandwritingProfile[]>(() => {
    const loaded = loadProfiles();
    return loaded.length > 0 ? loaded : [createEmptyProfile('My Handwriting')];
  });

  const [activeProfileId, setActiveProfileId] = useState<string>(() => {
    const saved = loadActiveProfileId();
    return saved ?? '';
  });

  const [projects, setProjects] = useState<SheetProject[]>(() => {
    const loaded = loadProjects();
    return loaded.length > 0 ? loaded : [createStarterProject()];
  });

  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    const saved = loadActiveProjectId();
    return saved ?? '';
  });

  const [aiSettings, setAiSettings] = useState<AiPipelineSettings>(() =>
    loadAiSettings()
  );

  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDark());

  // -------------------------------------------------------------------------
  // Workspace UI state
  // -------------------------------------------------------------------------
  const [mode, setMode] = useState<AppMode>('editor');
  const [activePage, setActivePage] = useState<number>(0);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState<boolean>(true);
  const [aiDrawerOpen, setAiDrawerOpen] = useState<boolean>(false);
  const [aiStatus, setAiStatus] = useState<AiStageStatus>('idle');

  // Preview playback state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackProgress, setPlaybackProgress] = useState<number>(1);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(2);
  const [showToolpath, setShowToolpath] = useState<boolean>(false);

  // Scanner & 4-corner perspective cropper state
  const scanFileInputRef = useRef<HTMLInputElement>(null);
  const rawScanCacheRef = useRef<Record<string, RawScanCacheEntry>>({});
  const [cropModalOpen, setCropModalOpen] = useState<boolean>(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [cropInitialCorners, setCropInitialCorners] = useState<Quad | undefined>(
    undefined
  );

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const pushToast = useCallback(
    (message: string, tone: ToastItem['tone'] = 'info') => {
      const id = generateId('toast');
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      const timer = window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        toastTimersRef.current.delete(id);
      }, 3400);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  // -------------------------------------------------------------------------
  // Resolved active entities
  // -------------------------------------------------------------------------
  const activeProfile = useMemo(() => {
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  }, [profiles, activeProfileId]);

  const activeProject = useMemo(() => {
    return projects.find((p) => p.id === activeProjectId) ?? projects[0];
  }, [projects, activeProjectId]);

  const activePagePaperMode: PaperMode =
    activeProject.pagePaperModes?.[activePage] ?? activeProject.paperMode;

  const resolvedDark = theme === 'dark' || (theme === 'system' && systemDark);

  // Keep active IDs synchronized if fallback kicked in
  useEffect(() => {
    if (activeProfile && activeProfile.id !== activeProfileId) {
      setActiveProfileId(activeProfile.id);
    }
  }, [activeProfile, activeProfileId]);

  useEffect(() => {
    if (activeProject && activeProject.id !== activeProjectId) {
      setActiveProjectId(activeProject.id);
    }
  }, [activeProject, activeProjectId]);

  // Clamp activePage when project pageCount shrinks or changes
  useEffect(() => {
    const maxPage = Math.max(0, activeProject.pageCount - 1);
    if (activePage > maxPage) {
      setActivePage(maxPage);
    }
  }, [activeProject.pageCount, activePage]);

  // -------------------------------------------------------------------------
  // Theme synchronization
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedDark);
    document.documentElement.dataset.theme = resolvedDark ? 'dark' : 'light';
  }, [resolvedDark]);

  // -------------------------------------------------------------------------
  // IndexedDB scan hydration & localStorage persistence
  // -------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    void hydrateProjectScans(projects).then((hydrated) => {
      if (cancelled) return;
      const changed = hydrated.some(
        (proj, idx) => proj.scanImageDataUrl !== projects[idx]?.scanImageDataUrl
      );
      if (changed) {
        setProjects(hydrated);
      }
    });
    return () => {
      cancelled = true;
    };
    // Run once on initial mount to restore any IDB-offloaded scans
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    saveProfiles(profiles);
  }, [profiles]);

  useEffect(() => {
    if (activeProfileId) saveActiveProfileId(activeProfileId);
  }, [activeProfileId]);

  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    if (activeProjectId) saveActiveProjectId(activeProjectId);
  }, [activeProjectId]);

  useEffect(() => {
    saveAiSettings(aiSettings);
  }, [aiSettings]);

  useEffect(() => {
    saveTheme(theme);
  }, [theme]);

  // -------------------------------------------------------------------------
  // Project mutator helper
  // -------------------------------------------------------------------------
  const updateActiveProject = useCallback(
    (updater: (prev: SheetProject) => SheetProject) => {
      setProjects((prevList) =>
        prevList.map((proj) =>
          proj.id === activeProject.id
            ? { ...updater(proj), updatedAt: Date.now() }
            : proj
        )
      );
    },
    [activeProject.id]
  );

  // -------------------------------------------------------------------------
  // Humanizer pipeline (60fps memoized per active page)
  // -------------------------------------------------------------------------
  const { strokes, stats } = useMemo(
    () =>
      humanizeProject(
        activeProject.blocks,
        activeProfile,
        activeProject.humanizer,
        activePage
      ),
    [activeProject.blocks, activeProfile, activeProject.humanizer, activePage]
  );

  // Cumulative stroke lengths for accurate drawnStrokes telemetry during playback
  const cumulativeStrokeLengths = useMemo(() => {
    const cum: number[] = [];
    let total = 0;
    for (const s of strokes) {
      total += strokeLength(s.points);
      cum.push(total);
    }
    return { cum, total };
  }, [strokes]);

  const drawnStrokesCount = useMemo(() => {
    if (mode !== 'preview' || playbackProgress >= 0.999) return strokes.length;
    if (playbackProgress <= 0 || strokes.length === 0) return 0;
    const target = cumulativeStrokeLengths.total * playbackProgress;
    let count = 0;
    for (let i = 0; i < cumulativeStrokeLengths.cum.length; i++) {
      if (cumulativeStrokeLengths.cum[i] <= target + 0.01) {
        count = i + 1;
      } else {
        // Partially drawn current stroke counts as active
        count = i + 1;
        break;
      }
    }
    return count;
  }, [mode, playbackProgress, strokes.length, cumulativeStrokeLengths]);

  const selectedBlock = useMemo(
    () => activeProject.blocks.find((b) => b.id === selectedBlockId) ?? null,
    [activeProject.blocks, selectedBlockId]
  );

  // -------------------------------------------------------------------------
  // Preview playback rAF loop
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (mode !== 'preview') {
      setIsPlaying(false);
      setPlaybackProgress(1);
    }
  }, [mode]);

  useEffect(() => {
    if (mode !== 'preview' || !isPlaying) return;

    let frameId = 0;
    let lastTime = performance.now();
    const totalLength = Math.max(stats.penDownMm, 40);

    const tick = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;

      const deltaProgress = (dt * BASE_WRITE_MM_PER_SEC * playbackSpeed) / totalLength;
      let finished = false;

      setPlaybackProgress((prev) => {
        const next = prev + deltaProgress;
        if (next >= 1) {
          finished = true;
          return 1;
        }
        return next;
      });

      if (finished) {
        setIsPlaying(false);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [mode, isPlaying, playbackSpeed, stats.penDownMm]);

  const handleTogglePlay = useCallback(() => {
    if (strokes.length === 0) {
      pushToast('Add some text to preview writing playback.', 'info');
      return;
    }
    setIsPlaying((prev) => {
      if (!prev && playbackProgress >= 0.995) {
        setPlaybackProgress(0);
      }
      return !prev;
    });
  }, [strokes.length, playbackProgress, pushToast]);

  const handleResetPlayback = useCallback(() => {
    setIsPlaying(false);
    setPlaybackProgress(0);
  }, []);

  // -------------------------------------------------------------------------
  // Actions: Projects
  // -------------------------------------------------------------------------
  const handleSelectProject = useCallback((id: string) => {
    setActiveProjectId(id);
    setActivePage(0);
    setSelectedBlockId(null);
    setIsPlaying(false);
    setPlaybackProgress(1);
  }, []);

  const handleCreateProject = useCallback(() => {
    const nextNum = projects.length + 1;
    const proj = createDefaultProject(`Sheet ${nextNum}`);
    setProjects((prev) => [proj, ...prev]);
    setActiveProjectId(proj.id);
    setActivePage(0);
    setSelectedBlockId(proj.blocks[0]?.id ?? null);
    pushToast(`Created "${proj.name}"`, 'success');
  }, [projects.length, pushToast]);

  const handleRenameProject = useCallback((id: string, name: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === id ? { ...p, name, updatedAt: Date.now() } : p))
    );
  }, []);

  const handleDuplicateProject = useCallback(
    (id: string) => {
      const source = projects.find((p) => p.id === id);
      if (!source) return;
      const copy: SheetProject = {
        ...source,
        id: generateId('proj'),
        name: `${source.name} (Copy)`,
        pagePaperModes: source.pagePaperModes ? { ...source.pagePaperModes } : undefined,
        blocks: source.blocks.map((b) => ({ ...b, id: generateId('blk') })),
        humanizer: { ...source.humanizer },
        updatedAt: Date.now(),
      };
      if (copy.scanImageDataUrl) {
        void saveScanAsset(copy.id, copy.scanImageDataUrl);
      }
      setProjects((prev) => [copy, ...prev]);
      setActiveProjectId(copy.id);
      setActivePage(0);
      setSelectedBlockId(null);
      pushToast(`Duplicated "${source.name}"`, 'success');
    },
    [projects, pushToast]
  );

  const handleDeleteProject = useCallback(
    (id: string) => {
      if (projects.length <= 1) return;
      const target = projects.find((p) => p.id === id);
      const nextList = projects.filter((p) => p.id !== id);
      setProjects(nextList);
      void deleteScanAsset(id);
      if (activeProject.id === id) {
        setActiveProjectId(nextList[0].id);
        setActivePage(0);
        setSelectedBlockId(null);
      }
      if (target) pushToast(`Deleted "${target.name}"`, 'info');
    },
    [projects, activeProject.id, pushToast]
  );

  const handleImportProjectJson = useCallback(
    async (file: File) => {
      try {
        const text = await readJsonFile(file);
        const imported = importProjectFromJson(text);
        const uniqueProject: SheetProject = {
          ...imported,
          id: projects.some((p) => p.id === imported.id)
            ? generateId('proj')
            : imported.id,
        };
        if (uniqueProject.scanImageDataUrl) {
          void saveScanAsset(uniqueProject.id, uniqueProject.scanImageDataUrl);
        }
        setProjects((prev) => [uniqueProject, ...prev]);
        setActiveProjectId(uniqueProject.id);
        setActivePage(0);
        setSelectedBlockId(uniqueProject.blocks[0]?.id ?? null);
        pushToast(`Imported project "${uniqueProject.name}"`, 'success');
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Failed to import project JSON.',
          'error'
        );
      }
    },
    [projects, pushToast]
  );

  const handleExportProjectJson = useCallback(() => {
    const json = exportProjectToJson(activeProject);
    downloadJsonFile(json, `${slugifyFilename(activeProject.name)}.inkplot.json`);
    pushToast(`Exported "${activeProject.name}.json"`, 'success');
  }, [activeProject, pushToast]);

  // -------------------------------------------------------------------------
  // Actions: Handwriting Profiles
  // -------------------------------------------------------------------------
  const handleUpdateProfile = useCallback((updated: HandwritingProfile) => {
    setProfiles((prev) =>
      prev.map((p) => (p.id === updated.id ? { ...updated, updatedAt: Date.now() } : p))
    );
  }, []);

  const handleCreateProfile = useCallback(
    (name: string) => {
      const next = createEmptyProfile(name.trim() || 'New Handwriting');
      setProfiles((prev) => [...prev, next]);
      setActiveProfileId(next.id);
      pushToast(`Created profile "${next.name}"`, 'success');
    },
    [pushToast]
  );

  const handleDeleteProfile = useCallback(
    (id: string) => {
      if (profiles.length <= 1) return;
      const nextList = profiles.filter((p) => p.id !== id);
      setProfiles(nextList);
      if (activeProfileId === id) {
        setActiveProfileId(nextList[0].id);
      }
      pushToast('Deleted handwriting profile', 'info');
    },
    [profiles, activeProfileId, pushToast]
  );

  const handleImportProfileJson = useCallback(
    (jsonText: string) => {
      try {
        const imported = importProfileFromJson(jsonText);
        const uniqueProfile: HandwritingProfile = {
          ...imported,
          id: profiles.some((p) => p.id === imported.id)
            ? generateId('prof')
            : imported.id,
        };
        setProfiles((prev) => [...prev, uniqueProfile]);
        setActiveProfileId(uniqueProfile.id);
        pushToast(`Imported profile "${uniqueProfile.name}"`, 'success');
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : 'Failed to import handwriting profile.',
          'error'
        );
      }
    },
    [profiles, pushToast]
  );

  const handleExportProfileJson = useCallback(
    (profile: HandwritingProfile) => {
      const json = exportProfileToJson(profile);
      downloadJsonFile(json, `${slugifyFilename(profile.name)}.profile.json`);
      pushToast(`Exported profile "${profile.name}"`, 'success');
    },
    [pushToast]
  );

  // -------------------------------------------------------------------------
  // Actions: Blocks & Pages
  // -------------------------------------------------------------------------
  const handleAddBlockAt = useCallback(
    (xMm: number, yMm: number, pageIndex: number): string => {
      const id = generateId('blk');
      const targetPageMode =
        activeProject.pagePaperModes?.[pageIndex] ?? activeProject.paperMode;
      const lineHeightMm =
        targetPageMode === 'kariert'
          ? PAPER_GRID.kariertSpacingMm * 2
          : PAPER_GRID.liniertSpacingMm;
      const fontSizeMm = 6.0;
      const clampedX = Math.max(8, Math.min(xMm, 170));
      const defaultWidth = Math.max(36, Math.min(164, 210 - PAPER_GRID.marginRightMm - clampedX));

      const newBlock: TextBlock = {
        id,
        pageIndex,
        text: 'Neue Notiz...',
        xMm: Number(clampedX.toFixed(1)),
        yMm: Number(Math.max(8, Math.min(yMm, 275)).toFixed(1)),
        widthMm: Number(defaultWidth.toFixed(1)),
        fontSizeMm,
        lineHeightMm,
        kind: 'text',
        align: 'left',
      };

      updateActiveProject((proj) => ({
        ...proj,
        blocks: [...proj.blocks, newBlock],
      }));
      setSelectedBlockId(id);
      return id;
    },
    [activeProject.pagePaperModes, activeProject.paperMode, updateActiveProject]
  );

  const handleQuickAddBlock = useCallback(() => {
    const pageBlocks = activeProject.blocks.filter((b) => b.pageIndex === activePage);
    const lh =
      activePagePaperMode === 'kariert'
        ? PAPER_GRID.kariertSpacingMm * 2
        : PAPER_GRID.liniertSpacingMm;
    const baseLineY =
      PAPER_GRID.marginTopMm + lh * Math.min(26, 2 + pageBlocks.length * 3);
    handleAddBlockAt(
      PAPER_GRID.marginLeftMm + 2,
      yForBaseline(baseLineY, 6.0),
      activePage
    );
  }, [activeProject.blocks, activePagePaperMode, activePage, handleAddBlockAt]);

  const handleUpdateBlock = useCallback(
    (id: string, patch: Partial<TextBlock>) => {
      updateActiveProject((proj) => ({
        ...proj,
        blocks: proj.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
      }));
    },
    [updateActiveProject]
  );

  const handleDuplicateBlock = useCallback(
    (id: string) => {
      const src = activeProject.blocks.find((b) => b.id === id);
      if (!src) return;
      const copy: TextBlock = {
        ...src,
        id: generateId('blk'),
        yMm: Math.min(280, Number((src.yMm + src.lineHeightMm).toFixed(1))),
      };
      updateActiveProject((proj) => ({
        ...proj,
        blocks: [...proj.blocks, copy],
      }));
      setSelectedBlockId(copy.id);
    },
    [activeProject.blocks, updateActiveProject]
  );

  const handleDeleteBlock = useCallback(
    (id: string) => {
      updateActiveProject((proj) => ({
        ...proj,
        blocks: proj.blocks.filter((b) => b.id !== id),
      }));
      setSelectedBlockId((prev) => (prev === id ? null : prev));
    },
    [updateActiveProject]
  );

  const handleAddPage = useCallback(() => {
    const nextIndex = activeProject.pageCount;
    updateActiveProject((proj) => {
      const page0Mode = proj.pagePaperModes?.[0] ?? proj.paperMode;
      if (page0Mode === 'scan') {
        const extMode: ExternalPaperMode = proj.externalPaperMode ?? 'liniert';
        return {
          ...proj,
          pageCount: proj.pageCount + 1,
          pagePaperModes: {
            ...(proj.pagePaperModes ?? {}),
            0: 'scan',
            [nextIndex]: extMode,
          },
        };
      }
      return {
        ...proj,
        pageCount: proj.pageCount + 1,
      };
    });
    setActivePage(nextIndex);
    setSelectedBlockId(null);
  }, [activeProject.pageCount, updateActiveProject]);

  const handleDeletePage = useCallback(
    (pageIndex: number) => {
      if (activeProject.pageCount <= 1) return;
      updateActiveProject((proj) => {
        const nextPageCount = Math.max(1, proj.pageCount - 1);
        let nextPagePaperModes = proj.pagePaperModes;
        if (proj.pagePaperModes) {
          const reindexed: Record<number, PaperMode> = {};
          for (let i = 0; i < proj.pageCount; i++) {
            if (i === pageIndex) continue;
            const targetIdx = i > pageIndex ? i - 1 : i;
            const m = proj.pagePaperModes[i];
            if (m !== undefined && targetIdx < nextPageCount) {
              reindexed[targetIdx] = m;
            }
          }
          nextPagePaperModes =
            Object.keys(reindexed).length > 0 ? reindexed : undefined;
        }
        return {
          ...proj,
          paperMode: nextPagePaperModes?.[0] ?? proj.paperMode,
          pagePaperModes: nextPagePaperModes,
          pageCount: nextPageCount,
          blocks: proj.blocks
            .filter((b) => b.pageIndex !== pageIndex)
            .map((b) =>
              b.pageIndex > pageIndex ? { ...b, pageIndex: b.pageIndex - 1 } : b
            ),
        };
      });
      setActivePage((prev) => Math.max(0, Math.min(prev, activeProject.pageCount - 2)));
      setSelectedBlockId(null);
    },
    [activeProject.pageCount, updateActiveProject]
  );

  const handlePaperModeChange = useCallback(
    (nextMode: PaperMode) => {
      updateActiveProject((proj) => {
        const hasPageModes = Boolean(
          proj.pagePaperModes && Object.keys(proj.pagePaperModes).length > 0
        );
        if (hasPageModes || activePage > 0) {
          return {
            ...proj,
            paperMode: activePage === 0 ? nextMode : proj.paperMode,
            pagePaperModes: {
              ...(proj.pagePaperModes ?? {}),
              [activePage]: nextMode,
            },
          };
        }
        return {
          ...proj,
          paperMode: nextMode,
        };
      });
    },
    [activePage, updateActiveProject]
  );

  const handleChangeExternalPaperMode = useCallback(
    (nextExternalMode: ExternalPaperMode) => {
      updateActiveProject((proj) => ({
        ...proj,
        externalPaperMode: nextExternalMode,
      }));
    },
    [updateActiveProject]
  );

  // -------------------------------------------------------------------------
  // Actions: Humanizer, Pen, Paper, Export
  // -------------------------------------------------------------------------
  const handleChangeHumanizer = useCallback(
    (patch: Partial<HumanizerSettings>) => {
      updateActiveProject((proj) => ({
        ...proj,
        humanizer: { ...proj.humanizer, ...patch },
      }));
    },
    [updateActiveProject]
  );

  const handleResetHumanizer = useCallback(() => {
    updateActiveProject((proj) => ({
      ...proj,
      humanizer: { ...DEFAULT_HUMANIZER_SETTINGS, seed: proj.humanizer.seed },
    }));
    pushToast('Reset humanizer sliders to defaults', 'info');
  }, [updateActiveProject, pushToast]);

  const handleRerollHandwriting = useCallback(() => {
    const nextSeed = Math.floor(Math.random() * 99999) + 1;
    handleChangeHumanizer({ seed: nextSeed });
    pushToast(`Re-rolled handwriting (seed #${nextSeed})`, 'info');
  }, [handleChangeHumanizer, pushToast]);

  const handleExportSvg = useCallback(
    (includePaperGuides = false) => {
      const svg = exportPageToSvg(strokes, {
        paperMode: activePagePaperMode,
        showMargins: activeProject.showMargins,
        penPreset: activeProject.penPreset,
        includePaperGuides,
        scanImageDataUrl:
          activePagePaperMode === 'scan'
            ? activeProject.scanImageDataUrl
            : undefined,
        pageIndex: activePage,
        title: `${activeProject.name} — Page ${activePage + 1}`,
      });
      const filename = `${slugifyFilename(activeProject.name)}-p${activePage + 1}.svg`;
      downloadSvg(svg, filename);
      pushToast(
        `Exported 210×297mm SVG (${strokes.length} strokes${includePaperGuides ? ', with guides' : ', plotter-ready'})`,
        'success'
      );
    },
    [strokes, activeProject, activePage, activePagePaperMode, pushToast]
  );

  // -------------------------------------------------------------------------
  // Actions: Worksheet Scan Upload & 4-Corner Perspective Crop
  // -------------------------------------------------------------------------
  const handleTriggerScanUpload = useCallback(() => {
    scanFileInputRef.current?.click();
  }, []);

  const handleScanFileSelected = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        const rawSrc = reader.result;
        rawScanCacheRef.current[activeProject.id] = { src: rawSrc };
        setCropImageSrc(rawSrc);
        setCropInitialCorners(undefined);
        setCropModalOpen(true);
      };
      reader.onerror = () => {
        pushToast('Could not read the selected image file.', 'error');
      };
      reader.readAsDataURL(file);
    },
    [activeProject.id, pushToast]
  );

  const handleRecropScan = useCallback(() => {
    const cached = rawScanCacheRef.current[activeProject.id];
    const src = cached?.src ?? activeProject.scanImageDataUrl ?? null;
    if (!src) {
      handleTriggerScanUpload();
      return;
    }
    setCropImageSrc(src);
    setCropInitialCorners(cached?.corners);
    setCropModalOpen(true);
  }, [activeProject.id, activeProject.scanImageDataUrl, handleTriggerScanUpload]);

  const handleConfirmCrop = useCallback(
    (flattenedDataUrl: string, corners: Quad) => {
      const existingRaw = rawScanCacheRef.current[activeProject.id]?.src ?? cropImageSrc;
      if (existingRaw) {
        rawScanCacheRef.current[activeProject.id] = { src: existingRaw, corners };
      }
      void saveScanAsset(activeProject.id, flattenedDataUrl);
      updateActiveProject((proj) => {
        const hasPageModes = Boolean(
          proj.pagePaperModes && Object.keys(proj.pagePaperModes).length > 0
        );
        return {
          ...proj,
          paperMode: activePage === 0 ? 'scan' : proj.paperMode,
          pagePaperModes:
            hasPageModes || activePage > 0
              ? { ...(proj.pagePaperModes ?? {}), [activePage]: 'scan' }
              : proj.pagePaperModes,
          scanImageDataUrl: flattenedDataUrl,
        };
      });
      setCropModalOpen(false);
      pushToast('Worksheet flattened to A4 (210×297mm)', 'success');
    },
    [activeProject.id, activePage, cropImageSrc, updateActiveProject, pushToast]
  );

  const handleClearScan = useCallback(() => {
    delete rawScanCacheRef.current[activeProject.id];
    void deleteScanAsset(activeProject.id);
    updateActiveProject((proj) => {
      const fallbackMode: PaperMode = proj.externalPaperMode ?? 'liniert';
      let nextPagePaperModes = proj.pagePaperModes;
      if (proj.pagePaperModes) {
        nextPagePaperModes = Object.fromEntries(
          Object.entries(proj.pagePaperModes).map(([k, v]) => [
            Number(k),
            v === 'scan' ? fallbackMode : v,
          ])
        );
      }
      return {
        ...proj,
        scanImageDataUrl: undefined,
        paperMode: proj.paperMode === 'scan' ? fallbackMode : proj.paperMode,
        pagePaperModes: nextPagePaperModes,
      };
    });
    pushToast('Removed scanned worksheet', 'info');
  }, [activeProject.id, updateActiveProject, pushToast]);

  // -------------------------------------------------------------------------
  // Actions: AI Pipeline Apply
  // -------------------------------------------------------------------------
  const handleApplyAiResult = useCallback(
    (result: AiPipelineApplyResult) => {
      const nextPageCount = Math.max(1, result.pageCount);
      updateActiveProject((proj) => {
        let nextPaperMode: PaperMode =
          result.pagePaperModes?.[0] ?? proj.paperMode;
        if (result.pagePaperModes?.[0] === undefined) {
          if (result.mode === 'standalone' && proj.paperMode === 'scan') {
            nextPaperMode =
              result.externalPaperMode ?? proj.externalPaperMode ?? 'liniert';
          } else if (result.mode === 'gap-fill' && proj.scanImageDataUrl) {
            nextPaperMode = 'scan';
          }
        }
        return {
          ...proj,
          paperMode: nextPaperMode,
          pagePaperModes: result.pagePaperModes,
          externalPaperMode: result.externalPaperMode ?? proj.externalPaperMode,
          pageCount: nextPageCount,
          blocks: result.blocks,
        };
      });

      const baseFallbackMode: PaperMode =
        result.pagePaperModes?.[0] ?? activeProject.paperMode;
      const resolvedPageModes = Array.from(
        { length: nextPageCount },
        (_, idx) => result.pagePaperModes?.[idx] ?? baseFallbackMode
      );
      const isHybrid =
        resolvedPageModes.some((m) => m === 'scan') &&
        resolvedPageModes.some((m) => m !== 'scan');

      setActivePage(0);
      setSelectedBlockId(result.blocks[0]?.id ?? null);
      if (mode === 'studio') {
        setMode('editor');
      }
      setAiDrawerOpen(false);
      pushToast(
        `${result.isDemo ? 'Demo: ' : ''}Applied ${result.blocks.length} ${result.blocks.length === 1 ? 'block' : 'blocks'} across ${nextPageCount} ${nextPageCount === 1 ? 'page' : 'pages'}${isHybrid ? ' (Worksheet + External)' : ''}`,
        'success'
      );
    },
    [activeProject.paperMode, mode, updateActiveProject, pushToast]
  );

  // -------------------------------------------------------------------------
  // Global keyboard shortcuts (E / P / S / R / Space)
  // -------------------------------------------------------------------------
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (cropModalOpen) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'e') {
        e.preventDefault();
        setMode('editor');
      } else if (key === 'p') {
        e.preventDefault();
        setMode('preview');
      } else if (key === 's') {
        e.preventDefault();
        setMode('studio');
      } else if (key === 'r' && mode !== 'studio') {
        e.preventDefault();
        handleRerollHandwriting();
      } else if (e.code === 'Space' && mode === 'preview') {
        e.preventDefault();
        handleTogglePlay();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cropModalOpen, mode, handleRerollHandwriting, handleTogglePlay]);

  const handleToggleTheme = useCallback(() => {
    setTheme(resolvedDark ? 'light' : 'dark');
  }, [resolvedDark]);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Top Studio Header */}
      <Header
        mode={mode}
        onModeChange={setMode}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        onRenameProject={handleRenameProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
        onImportProjectJson={handleImportProjectJson}
        onExportProjectJson={handleExportProjectJson}
        aiStatus={aiStatus}
        onOpenAiPipeline={() => setAiDrawerOpen(true)}
        onRerollHandwriting={handleRerollHandwriting}
        onExportSvg={() => handleExportSvg(false)}
        theme={theme}
        resolvedDark={resolvedDark}
        onToggleTheme={handleToggleTheme}
        leftSidebarOpen={leftSidebarOpen}
        onToggleLeftSidebar={() => setLeftSidebarOpen((v) => !v)}
        rightSidebarOpen={rightSidebarOpen}
        onToggleRightSidebar={() => setRightSidebarOpen((v) => !v)}
      />

      {/* Main Workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {mode === 'studio' ? (
          <div className="h-full w-full overflow-hidden">
            <HandwritingStudio
              profiles={profiles}
              activeProfileId={activeProfile?.id ?? ''}
              onSelectProfile={setActiveProfileId}
              onUpdateProfile={handleUpdateProfile}
              onCreateProfile={handleCreateProfile}
              onDeleteProfile={handleDeleteProfile}
              onImportProfileJson={handleImportProfileJson}
              onExportProfileJson={handleExportProfileJson}
              onClose={() => setMode('editor')}
            />
          </div>
        ) : (
          <>
            <LeftSidebar
              open={leftSidebarOpen}
              project={activeProject}
              currentPageIndex={activePage}
              activePage={activePage}
              pageCount={activeProject.pageCount}
              activePaperMode={activePagePaperMode}
              profiles={profiles}
              activeProfile={activeProfile}
              selectedBlockId={selectedBlockId}
              onPaperModeChange={handlePaperModeChange}
              onToggleMargins={(showMargins) =>
                updateActiveProject((p) => ({ ...p, showMargins }))
              }
              onToggleSnapToLine={(snapToLine) =>
                updateActiveProject((p) => ({ ...p, snapToLine }))
              }
              onUploadScanClick={handleTriggerScanUpload}
              onRecropScanClick={handleRecropScan}
              onClearScan={handleClearScan}
              onSelectProfile={setActiveProfileId}
              onOpenStudio={() => setMode('studio')}
              onSelectBlock={(id) => {
                setSelectedBlockId(id);
                if (mode === 'preview') setMode('editor');
              }}
              onAddTextBlock={() => {
                if (mode === 'preview') setMode('editor');
                handleQuickAddBlock();
              }}
              onDeleteBlock={handleDeleteBlock}
              onOpenPrinterGuide={() =>
                pushToast(
                  'See 3D_PRINTER_GUIDE.md in the repo root for G-code, 2-Pass A4 Split & WebSerial/Moonraker specs.',
                  'info'
                )
              }
            />

            <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
              <A4Canvas
                paperMode={activeProject.paperMode}
                pagePaperModes={activeProject.pagePaperModes}
                showMargins={activeProject.showMargins}
                snapToLine={activeProject.snapToLine}
                penPreset={activeProject.penPreset}
                scanImageDataUrl={activeProject.scanImageDataUrl}
                blocks={activeProject.blocks}
                strokes={strokes}
                pageCount={activeProject.pageCount}
                activePage={activePage}
                onChangeActivePage={(idx) => {
                  setActivePage(idx);
                  setSelectedBlockId(null);
                  setIsPlaying(false);
                  setPlaybackProgress(1);
                }}
                onAddPage={handleAddPage}
                onDeletePage={handleDeletePage}
                selectedBlockId={selectedBlockId}
                onSelectBlock={setSelectedBlockId}
                onAddBlock={handleAddBlockAt}
                onUpdateBlock={handleUpdateBlock}
                onDeleteBlock={handleDeleteBlock}
                previewMode={mode === 'preview'}
                showToolpath={showToolpath}
                playbackProgress={mode === 'preview' ? playbackProgress : 1}
                onRequestScanUpload={handleTriggerScanUpload}
                onRequestReCropScan={handleRecropScan}
                previewControlsSlot={
                  mode === 'preview' ? (
                    <PreviewControls
                      penPreset={activeProject.penPreset}
                      onChangePenPreset={(penPreset: PenPresetId) =>
                        updateActiveProject((p) => ({ ...p, penPreset }))
                      }
                      showToolpath={showToolpath}
                      onToggleToolpath={() => setShowToolpath((v) => !v)}
                      isPlaying={isPlaying}
                      onTogglePlay={handleTogglePlay}
                      onResetPlayback={handleResetPlayback}
                      playbackProgress={playbackProgress}
                      onChangePlaybackProgress={(val) => {
                        setIsPlaying(false);
                        setPlaybackProgress(val);
                      }}
                      playbackSpeed={playbackSpeed}
                      onChangePlaybackSpeed={setPlaybackSpeed}
                      totalStrokes={strokes.length}
                      drawnStrokes={drawnStrokesCount}
                      penDownMm={stats.penDownMm}
                      travelMm={stats.travelMm}
                    />
                  ) : undefined
                }
              />
            </main>

            <InspectorSidebar
              selectedBlock={selectedBlock}
              onUpdateBlock={handleUpdateBlock}
              onDuplicateBlock={handleDuplicateBlock}
              onDeleteBlock={handleDeleteBlock}
              humanizer={activeProject.humanizer}
              onChangeHumanizer={handleChangeHumanizer}
              onResetHumanizer={handleResetHumanizer}
              stats={stats}
              onExportSvg={handleExportSvg}
              collapsed={!rightSidebarOpen}
              onToggleCollapse={() => setRightSidebarOpen((v) => !v)}
            />
          </>
        )}
      </div>

      {/* Hidden worksheet scan file input */}
      <input
        ref={scanFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            handleScanFileSelected(file);
          }
          e.target.value = '';
        }}
      />

      {/* 4-Corner Perspective Crop Modal */}
      <PerspectiveCropModal
        isOpen={cropModalOpen}
        imageSrc={cropImageSrc}
        initialCorners={cropInitialCorners}
        onCancel={() => setCropModalOpen(false)}
        onConfirm={handleConfirmCrop}
      />

      {/* 3-Stage Local AI Worksheet Pipeline Drawer */}
      <AiPipelineDrawer
        isOpen={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
        settings={aiSettings}
        onUpdateSettings={setAiSettings}
        paperMode={activePagePaperMode}
        externalPaperMode={activeProject.externalPaperMode ?? 'liniert'}
        onChangeExternalPaperMode={handleChangeExternalPaperMode}
        scanImageDataUrl={activeProject.scanImageDataUrl}
        onOpenScanner={handleTriggerScanUpload}
        onApplyResult={handleApplyAiResult}
        onStatusChange={setAiStatus}
      />

      {/* Subtle Studio Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-4 bottom-4 z-50 flex max-w-sm flex-col gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              {toast.tone === 'success' && (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
              )}
              {toast.tone === 'error' && (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
              )}
              {toast.tone === 'info' && (
                <Info className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              )}
              <span className="flex-1 leading-snug">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
