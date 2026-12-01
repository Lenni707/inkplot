import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  FileScan,
  FileText,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  PauseCircle,
  Play,
  PlugZap,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {
  AI_ENDPOINT_PRESETS,
  type AiEndpointPreset,
  type AiOutputMode,
  type AiPipelineSettings,
  type AiStageStatus,
  type ExternalPaperMode,
  type GeminiAnswerItem,
  type OcrResult,
  type PaperMode,
  type TextBlock,
} from '../engine/types';
import {
  checkServerEnvStatus,
  parseDirectQuestionsToOcr,
  runDemoPipeline,
  runStage1Ocr,
  runStage2GeminiDesigner,
  runStage3MistralPolish,
  testLocalEndpointConnection,
} from '../engine/aiPipeline';
import { OcrReviewModal } from './OcrReviewModal';

export interface AiPipelineApplyResult {
  blocks: TextBlock[];
  pageCount: number;
  mode: AiOutputMode;
  pagePaperModes?: Record<number, PaperMode>;
  externalPaperMode?: ExternalPaperMode;
  ocr?: OcrResult;
  answers?: GeminiAnswerItem[];
  isDemo?: boolean;
}

export interface AiPipelineDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AiPipelineSettings;
  onUpdateSettings: (next: AiPipelineSettings) => void;
  paperMode: PaperMode;
  externalPaperMode?: ExternalPaperMode;
  onChangeExternalPaperMode?: (mode: ExternalPaperMode) => void;
  scanImageDataUrl?: string;
  onOpenScanner?: () => void;
  onApplyResult: (result: AiPipelineApplyResult) => void;
  onStatusChange?: (status: AiStageStatus) => void;
}

type DrawerTab = 'run' | 'settings';
type InputSource = 'scan' | 'direct';

interface ConnectionTestState {
  testing: boolean;
  ok?: boolean;
  models: string[];
  error?: string;
}

interface StylePreset {
  id: string;
  label: string;
  prompt: string;
}

const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'german-gymnasium',
    label: 'German Gymnasium (bzw., z.B., ->)',
    prompt:
      'Schreibe wie ein Schüler der Oberstufe am Gymnasium auf Deutsch. Kurze, klare Sätze, natürliche Abkürzungen (z.B., bzw., d.h., ca., -> für Folgerungen). Kein Markdown, keine Sternchen, keine steifen KI-Floskeln.',
  },
  {
    id: 'concise-english',
    label: 'Concise English Student',
    prompt:
      'Write in natural, concise high-school/university student handwriting in English. Plain everyday vocabulary, crisp sentences, occasional arrows (->) and abbreviations (e.g., w/, approx.). Never use Markdown formatting or robotic phrasing.',
  },
  {
    id: 'detailed-study-notes',
    label: 'Detailed Study Notes',
    prompt:
      'Write structured, thorough handwritten study notes with clear numbered tasks, short indented key points, concrete examples, and brief side margin cues. Keep language natural and human, zero Markdown symbols.',
  },
];

const ENDPOINT_PRESET_OPTIONS: readonly {
  value: AiEndpointPreset;
  label: string;
}[] = [
  { value: 'llama.cpp', label: 'llama.cpp :8080' },
  { value: 'ollama', label: 'Ollama :11434' },
  { value: 'lmstudio', label: 'LM Studio :1234' },
  { value: 'proxy-llama', label: 'Docker Proxy → llama.cpp' },
  { value: 'proxy-ollama', label: 'Docker Proxy → Ollama' },
  { value: 'custom', label: 'Custom' },
];

const GEMINI_PRESET_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro'] as const;

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    style={{
      backgroundColor: checked ? 'var(--accent)' : 'var(--bg-surface-active)',
      borderColor: checked ? 'var(--accent)' : 'var(--border-strong)',
    }}
  >
    <span
      className="pointer-events-none inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform"
      style={{
        backgroundColor: '#ffffff',
        transform: checked ? 'translateX(17px)' : 'translateX(2px)',
      }}
    />
  </button>
);

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

function getErrorHints(
  message: string,
  failedStage: 'stage1' | 'stage2' | 'stage3' | null,
): string[] {
  const lower = message.toLowerCase();
  const hints: string[] = [];

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('cors') ||
    lower.includes('load failed') ||
    lower.includes('connection refused')
  ) {
    if (failedStage === 'stage1' || failedStage === 'stage3') {
      hints.push(
        'CORS / Localhost tip: Launch Ollama with OLLAMA_ORIGINS="*" ollama serve or switch to the "Docker Proxy → Ollama / llama.cpp" preset.',
      );
      hints.push(
        'For llama.cpp on Apple Silicon M1, verify llama-server is running on port 8080 (or use Docker Proxy → llama.cpp).',
      );
    } else {
      hints.push('Check your internet connection and verify the Gemini API endpoint is reachable.');
    }
  }

  if (
    lower.includes('api key') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('permission')
  ) {
    hints.push(
      'Verify GEMINI_API_KEY in .env.local (recommended, proxied server-side) or check the manual key in AI Settings.',
    );
  }

  if (
    lower.includes('404') ||
    lower.includes('model') ||
    lower.includes('not found')
  ) {
    hints.push(
      'Model name may not match what is loaded locally — use "Test Connection" in AI Settings to pick from detected models.',
    );
  }

  if (
    lower.includes('memory') ||
    lower.includes('oom') ||
    lower.includes('500') ||
    lower.includes('timeout')
  ) {
    hints.push(
      'On 16GB M1 Macs, enable "M1 16GB Memory Saver" in AI Settings and use quantized models like qwen2.5vl:3b/7b + ministral:8b.',
    );
  }

  if (hints.length === 0) {
    hints.push(
      'You can verify local servers with "Test Connection" in AI Settings, or click "Try Demo Run" to preview output immediately.',
    );
  }

  return hints;
}

export const AiPipelineDrawer: React.FC<AiPipelineDrawerProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  paperMode,
  externalPaperMode,
  onChangeExternalPaperMode,
  scanImageDataUrl,
  onOpenScanner,
  onApplyResult,
  onStatusChange,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('run');
  const [inputSource, setInputSource] = useState<InputSource>(
    scanImageDataUrl ? 'scan' : 'direct',
  );
  const [outputMode, setOutputMode] = useState<AiOutputMode>('auto');
  const [internalExternalPaperMode, setInternalExternalPaperMode] =
    useState<ExternalPaperMode>(externalPaperMode ?? 'liniert');
  const activeExternalPaperMode: ExternalPaperMode =
    externalPaperMode ?? internalExternalPaperMode;
  const handleChangeExternalPaperMode = (nextMode: ExternalPaperMode) => {
    setInternalExternalPaperMode(nextMode);
    onChangeExternalPaperMode?.(nextMode);
  };
  const [pauseForReview, setPauseForReview] = useState<boolean>(true);
  const [directTitle, setDirectTitle] = useState<string>('');
  const [directText, setDirectText] = useState<string>('');

  // Pipeline execution state
  const [status, setStatus] = useState<AiStageStatus>('idle');
  const [statusNote, setStatusNote] = useState<string>('');
  const [skippedStage1, setSkippedStage1] = useState<boolean>(false);
  const [skippedStage3, setSkippedStage3] = useState<boolean>(
    !settings.stage3.enabled,
  );
  const [isDemoRun, setIsDemoRun] = useState<boolean>(false);
  const [failedStage, setFailedStage] = useState<'stage1' | 'stage2' | 'stage3' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [pendingOcr, setPendingOcr] = useState<OcrResult | null>(null);
  const [lastSummary, setLastSummary] = useState<string | null>(null);
  const [hasServerGeminiKey, setHasServerGeminiKey] = useState<boolean>(false);

  // Settings tab local UI state
  const [showGeminiKey, setShowGeminiKey] = useState<boolean>(false);
  const [stage1Test, setStage1Test] = useState<ConnectionTestState>({
    testing: false,
    models: [],
  });
  const [stage3Test, setStage3Test] = useState<ConnectionTestState>({
    testing: false,
    models: [],
  });

  const abortControllerRef = useRef<AbortController | null>(null);
  const runStartTimeRef = useRef<number | null>(null);
  const prevHasScanRef = useRef<boolean>(Boolean(scanImageDataUrl));

  // Notify parent when status changes
  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  // Detect whether GEMINI_API_KEY is securely configured on the dev/container server (.env.local)
  useEffect(() => {
    let cancelled = false;
    checkServerEnvStatus()
      .then((res) => {
        if (!cancelled) {
          setHasServerGeminiKey(Boolean(res?.hasServerGeminiKey));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasServerGeminiKey(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // Auto-switch to Scan + Auto (Worksheet + External) when a new scan image arrives
  useEffect(() => {
    const hasScan = Boolean(scanImageDataUrl);
    if (hasScan && !prevHasScanRef.current) {
      setInputSource('scan');
      setOutputMode('auto');
    }
    prevHasScanRef.current = hasScan;
  }, [scanImageDataUrl]);

  // Live timer while actively running
  const isRunning =
    status === 'stage1' || status === 'stage2' || status === 'stage3';

  useEffect(() => {
    if (!isRunning) return;
    if (runStartTimeRef.current === null) {
      runStartTimeRef.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (runStartTimeRef.current !== null) {
        setElapsedMs(Date.now() - runStartTimeRef.current);
      }
    }, 150);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // Close drawer on Escape when OCR review modal isn't open
  useEffect(() => {
    if (!isOpen || status === 'review') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, status, onClose]);

  // Abort in-flight requests on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const parsedDirectPreviewCount = useMemo(() => {
    if (!directText.trim()) return 0;
    try {
      return parseDirectQuestionsToOcr(directText, directTitle).items.length;
    } catch {
      return 0;
    }
  }, [directText, directTitle]);

  const effectiveStage3BaseUrl = settings.stage3.reuseStage1Url
    ? settings.stage1.baseUrl
    : settings.stage3.baseUrl;

  const effectiveStage3ApiKey = settings.stage3.reuseStage1Url
    ? settings.stage1.apiKey
    : settings.stage3.apiKey;

  const stage3Enabled = Boolean(settings.stage3.enabled);
  const hasManualGeminiKey = settings.stage2.apiKey.trim().length > 0;
  const hasGeminiCredentials = hasManualGeminiKey || hasServerGeminiKey;

  const handleToggleStage3 = (enabled: boolean) => {
    onUpdateSettings({
      ...settings,
      stage3: {
        ...settings.stage3,
        enabled,
      },
    });
  };

  const isCustomGeminiModel = !GEMINI_PRESET_MODELS.includes(
    settings.stage2.model as (typeof GEMINI_PRESET_MODELS)[number],
  );

  const resetProgress = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    runStartTimeRef.current = null;
    setStatus('idle');
    setStatusNote('');
    setErrorMessage(null);
    setFailedStage(null);
    setPendingOcr(null);
    setElapsedMs(0);
    setIsDemoRun(false);
    setLastSummary(null);
  };

  const handleCancelRun = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStatus('idle');
    setStatusNote('Pipeline cancelled.');
    setPendingOcr(null);
    setErrorMessage(null);
    setFailedStage(null);
  };

  const executeStage2And3 = async (
    ocr: OcrResult,
    controller: AbortController,
  ) => {
    const useStage3 = Boolean(settings.stage3.enabled);
    setSkippedStage3(!useStage3);

    // Stage 2: Google Gemini (Solver, Humanizer & Designer)
    setStatus('stage2');
    setFailedStage(null);
    setErrorMessage(null);
    setStatusNote(
      `Solving, humanizing & laying out ${ocr.items.length} ${ocr.items.length === 1 ? 'item' : 'items'} via ${settings.stage2.model}...`,
    );

    let draft;
    try {
      draft = await runStage2GeminiDesigner({
        ocr,
        mode: outputMode,
        paperMode,
        externalPaperMode: activeExternalPaperMode,
        settings,
        signal: controller.signal,
      });
    } catch (err) {
      if (isAbortError(err, controller.signal)) {
        setStatus('idle');
        setStatusNote('Cancelled during Stage 2.');
        return;
      }
      setStatus('error');
      setFailedStage('stage2');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Stage 2 (Gemini Solver & Designer) failed.',
      );
      return;
    }

    if (!useStage3) {
      const totalSec =
        runStartTimeRef.current !== null
          ? ((Date.now() - runStartTimeRef.current) / 1000).toFixed(1)
          : '0.0';
      setElapsedMs(
        runStartTimeRef.current !== null ? Date.now() - runStartTimeRef.current : 0,
      );
      setStatus('done');
      const summary = `Placed ${draft.blocks.length} ${draft.blocks.length === 1 ? 'block' : 'blocks'} across ${draft.pageCount} A4 ${draft.pageCount === 1 ? 'page' : 'pages'} in ${totalSec}s (2-stage mode).`;
      setLastSummary(summary);
      setStatusNote(summary);
      onApplyResult({
        blocks: draft.blocks,
        pageCount: draft.pageCount,
        mode: outputMode,
        pagePaperModes: draft.pagePaperModes,
        externalPaperMode: activeExternalPaperMode,
        ocr,
        answers: draft.answers,
        isDemo: false,
      });
      return;
    }

    // Stage 3: Optional Local Mistral Light Polish
    setStatus('stage3');
    setStatusNote(
      `Applying light personal-voice polish via ${settings.stage3.model}...`,
    );

    try {
      const result = await runStage3MistralPolish({
        draft,
        mode: outputMode,
        paperMode,
        settings,
        signal: controller.signal,
      });

      const totalSec =
        runStartTimeRef.current !== null
          ? ((Date.now() - runStartTimeRef.current) / 1000).toFixed(1)
          : '0.0';
      setElapsedMs(
        runStartTimeRef.current !== null ? Date.now() - runStartTimeRef.current : 0,
      );
      setStatus('done');
      const summary = `Placed ${result.blocks.length} ${result.blocks.length === 1 ? 'block' : 'blocks'} across ${result.pageCount} A4 ${result.pageCount === 1 ? 'page' : 'pages'} in ${totalSec}s (with Mistral polish).`;
      setLastSummary(summary);
      setStatusNote(summary);
      onApplyResult({
        blocks: result.blocks,
        pageCount: result.pageCount,
        mode: outputMode,
        pagePaperModes: result.pagePaperModes,
        externalPaperMode: activeExternalPaperMode,
        ocr,
        answers: draft.answers,
        isDemo: false,
      });
    } catch (err) {
      if (isAbortError(err, controller.signal)) {
        setStatus('idle');
        setStatusNote('Cancelled during Stage 3.');
        return;
      }
      setStatus('error');
      setFailedStage('stage3');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Stage 3 (Local Mistral Light Polish) failed.',
      );
    }
  };

  const handleRunPipeline = async () => {
    if (isRunning) return;

    // Validate inputs up front
    if (inputSource === 'scan' && !scanImageDataUrl) {
      setStatus('error');
      setFailedStage('stage1');
      setErrorMessage(
        'No flattened A4 worksheet scan is loaded yet. Upload/scan a worksheet or switch to "Direct Questions".',
      );
      return;
    }

    if (inputSource === 'direct' && !directText.trim()) {
      setStatus('error');
      setFailedStage('stage1');
      setErrorMessage('Paste or type at least one worksheet question before running.');
      return;
    }

    if (!hasGeminiCredentials) {
      setStatus('error');
      setFailedStage('stage2');
      setErrorMessage(
        'Google Gemini API key is required for Stage 2. Put GEMINI_API_KEY=... in .env.local (recommended) or enter a key in AI Settings, or run "Try Demo Run".',
      );
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    runStartTimeRef.current = Date.now();
    setElapsedMs(0);
    setErrorMessage(null);
    setFailedStage(null);
    setSkippedStage3(!stage3Enabled);
    setIsDemoRun(false);
    setLastSummary(null);

    if (inputSource === 'direct') {
      setSkippedStage1(true);
      const parsed = parseDirectQuestionsToOcr(
        directText,
        directTitle.trim() || undefined,
      );
      if (parsed.items.length === 0) {
        setStatus('error');
        setFailedStage('stage1');
        setErrorMessage('Could not parse any questions from your input text.');
        return;
      }
      await executeStage2And3(parsed, controller);
      return;
    }

    // Stage 1: Local Vision OCR
    setSkippedStage1(false);
    setStatus('stage1');
    setStatusNote(
      `Extracting questions locally via ${settings.stage1.model} (${settings.stage1.baseUrl})...`,
    );

    let ocr: OcrResult;
    try {
      ocr = await runStage1Ocr(scanImageDataUrl!, settings, controller.signal);
    } catch (err) {
      if (isAbortError(err, controller.signal)) {
        setStatus('idle');
        setStatusNote('Cancelled during Stage 1.');
        return;
      }
      setStatus('error');
      setFailedStage('stage1');
      setErrorMessage(
        err instanceof Error ? err.message : 'Stage 1 (Local Vision OCR) failed.',
      );
      return;
    }

    if (pauseForReview) {
      setPendingOcr(ocr);
      setStatus('review');
      setStatusNote(
        `Extracted ${ocr.items.length} ${ocr.items.length === 1 ? 'question' : 'questions'}. Review & approve before sending text to Gemini.`,
      );
      return;
    }

    await executeStage2And3(ocr, controller);
  };

  const handleApproveOcr = async (editedOcr: OcrResult) => {
    setPendingOcr(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    if (runStartTimeRef.current === null) {
      runStartTimeRef.current = Date.now();
    }
    await executeStage2And3(editedOcr, controller);
  };

  const handleCancelOcrReview = () => {
    setPendingOcr(null);
    setStatus('idle');
    setStatusNote('OCR review cancelled — nothing was sent to Gemini.');
  };

  const handleDemoRun = async () => {
    if (isRunning) return;
    const useStage3 = stage3Enabled;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    runStartTimeRef.current = Date.now();
    setElapsedMs(0);
    setErrorMessage(null);
    setFailedStage(null);
    setSkippedStage1(false);
    setSkippedStage3(!useStage3);
    setIsDemoRun(true);
    setLastSummary(null);
    setStatus('stage1');
    setStatusNote('Demo: simulating Stage 1 local vision extraction...');

    try {
      const demoPaper: PaperMode =
        outputMode === 'standalone' && paperMode === 'scan'
          ? activeExternalPaperMode
          : paperMode;

      const result = await runDemoPipeline(
        outputMode,
        demoPaper,
        settings.styleProfile,
        (stage) => {
          setStatus(stage);
          if (stage === 'stage1') {
            setStatusNote('Demo: simulating Stage 1 local vision OCR...');
          } else if (stage === 'stage2') {
            setStatusNote(
              'Demo: simulating Stage 2 Gemini solver, humanizer & layout designer...',
            );
          } else if (stage === 'stage3') {
            setStatusNote('Demo: simulating Stage 3 Mistral light voice polish...');
          }
        },
        {
          enableStage3: useStage3,
          externalPaperMode: activeExternalPaperMode,
        },
      );

      const totalSec =
        runStartTimeRef.current !== null
          ? ((Date.now() - runStartTimeRef.current) / 1000).toFixed(1)
          : '1.2';
      setElapsedMs(
        runStartTimeRef.current !== null ? Date.now() - runStartTimeRef.current : 0,
      );
      setStatus('done');
      const summary = `Demo complete — generated ${result.blocks.length} blocks across ${result.pageCount} A4 ${result.pageCount === 1 ? 'page' : 'pages'} in ${totalSec}s${useStage3 ? ' (with Stage 3 polish)' : ' (2-stage mode)'}.`;
      setLastSummary(summary);
      setStatusNote(summary);
      onApplyResult({
        blocks: result.blocks,
        pageCount: result.pageCount,
        mode: outputMode,
        pagePaperModes: result.pagePaperModes,
        externalPaperMode: activeExternalPaperMode,
        ocr: result.ocr,
        answers: result.answers,
        isDemo: true,
      });
    } catch (err) {
      setStatus('error');
      setFailedStage(null);
      setErrorMessage(err instanceof Error ? err.message : 'Demo pipeline failed.');
    }
  };

  // Settings helpers
  const knownStage1Defaults = useMemo(
    () =>
      new Set(
        Object.values(AI_ENDPOINT_PRESETS).map((p) => p.defaultStage1Model),
      ),
    [],
  );

  const knownStage3Defaults = useMemo(
    () =>
      new Set(
        Object.values(AI_ENDPOINT_PRESETS).map((p) => p.defaultStage3Model),
      ),
    [],
  );

  const handleStage1PresetChange = (preset: AiEndpointPreset) => {
    if (preset === 'custom') {
      onUpdateSettings({
        ...settings,
        stage1: { ...settings.stage1, preset: 'custom' },
      });
      return;
    }
    const presetConfig = AI_ENDPOINT_PRESETS[preset];
    const shouldReplaceStage1Model =
      !settings.stage1.model.trim() ||
      knownStage1Defaults.has(settings.stage1.model.trim());
    onUpdateSettings({
      ...settings,
      stage1: {
        ...settings.stage1,
        preset,
        baseUrl: presetConfig.baseUrl,
        model: shouldReplaceStage1Model
          ? presetConfig.defaultStage1Model
          : settings.stage1.model,
      },
      stage3: settings.stage3.reuseStage1Url
        ? {
            ...settings.stage3,
            baseUrl: presetConfig.baseUrl,
            preset,
          }
        : settings.stage3,
    });
  };

  const handleStage3PresetChange = (preset: AiEndpointPreset) => {
    if (preset === 'custom') {
      onUpdateSettings({
        ...settings,
        stage3: { ...settings.stage3, preset: 'custom' },
      });
      return;
    }
    const presetConfig = AI_ENDPOINT_PRESETS[preset];
    const shouldReplaceStage3Model =
      !settings.stage3.model.trim() ||
      knownStage3Defaults.has(settings.stage3.model.trim());
    onUpdateSettings({
      ...settings,
      stage3: {
        ...settings.stage3,
        preset,
        baseUrl: presetConfig.baseUrl,
        model: shouldReplaceStage3Model
          ? presetConfig.defaultStage3Model
          : settings.stage3.model,
      },
    });
  };

  const handleTestStage1 = async () => {
    setStage1Test({ testing: true, models: [] });
    const res = await testLocalEndpointConnection(
      settings.stage1.baseUrl,
      settings.stage1.apiKey,
    );
    setStage1Test({
      testing: false,
      ok: res.ok,
      models: res.models,
      error: res.error,
    });
  };

  const handleTestStage3 = async () => {
    setStage3Test({ testing: true, models: [] });
    const res = await testLocalEndpointConnection(
      effectiveStage3BaseUrl,
      effectiveStage3ApiKey,
    );
    setStage3Test({
      testing: false,
      ok: res.ok,
      models: res.models,
      error: res.error,
    });
  };

  const handleApplyM1Preset = () => {
    onUpdateSettings({
      ...settings,
      stage1: {
        ...settings.stage1,
        model:
          settings.stage1.preset === 'ollama' ||
          settings.stage1.preset === 'proxy-ollama'
            ? 'qwen2.5vl:7b'
            : 'qwen2.5-vl',
      },
      stage3: {
        ...settings.stage3,
        reuseStage1Url: true,
        model: 'ministral-8b',
      },
      m1MemorySaver: true,
    });
  };

  if (!isOpen) {
    return (
      <OcrReviewModal
        isOpen={status === 'review' && pendingOcr !== null}
        ocrResult={pendingOcr}
        scanImageDataUrl={scanImageDataUrl}
        onCancel={handleCancelOcrReview}
        onApprove={handleApproveOcr}
      />
    );
  }

  // Determine step states for progress bar
  const isStage3Skipped = status === 'idle' ? !stage3Enabled : skippedStage3;

  const getStepState = (
    step: 1 | 2 | 3,
  ): 'idle' | 'active' | 'done' | 'review' | 'skipped' | 'error' => {
    if (step === 1 && skippedStage1 && status !== 'idle') {
      return 'skipped';
    }
    if (step === 3 && isStage3Skipped) {
      return 'skipped';
    }
    if (status === 'done') return 'done';
    if (status === 'error') {
      if (failedStage === 'stage1') return step === 1 ? 'error' : 'idle';
      if (failedStage === 'stage2') {
        if (step === 1) return skippedStage1 ? 'skipped' : 'done';
        return step === 2 ? 'error' : 'idle';
      }
      if (failedStage === 'stage3') {
        if (step === 1) return skippedStage1 ? 'skipped' : 'done';
        if (step === 2) return 'done';
        return 'error';
      }
      return 'error';
    }
    if (status === 'stage1') return step === 1 ? 'active' : 'idle';
    if (status === 'review') {
      if (step === 1) return 'review';
      return 'idle';
    }
    if (status === 'stage2') {
      if (step === 1) return skippedStage1 ? 'skipped' : 'done';
      if (step === 2) return 'active';
      return 'idle';
    }
    if (status === 'stage3') {
      if (step === 1) return skippedStage1 ? 'skipped' : 'done';
      if (step === 2) return 'done';
      return 'active';
    }
    return 'idle';
  };

  const showProgressBar = status !== 'idle' || Boolean(errorMessage) || Boolean(lastSummary);

  const steps: {
    num: 1 | 2 | 3;
    label: string;
    doneLabel: string;
    skippedLabel?: string;
  }[] = [
    {
      num: 1,
      label: '1. Extracting locally (Vision OCR)...',
      doneLabel: '1. Extracted locally (Vision OCR)',
      skippedLabel: '1. Direct input (OCR skipped)',
    },
    {
      num: 2,
      label: '2. Solving, humanizing & laying out via Gemini...',
      doneLabel: '2. Solved, humanized & laid out via Gemini',
    },
    {
      num: 3,
      label: '3. Light voice polish via Mistral...',
      doneLabel: '3. Light voice polish via Mistral',
      skippedLabel: '3. Mistral polish (Skipped)',
    },
  ];

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 transition-opacity"
        style={{ backgroundColor: 'rgba(10, 12, 18, 0.28)' }}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over Studio Drawer */}
      <aside
        className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[468px] flex-col border-l"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-popover)',
        }}
        role="dialog"
        aria-label="3-Stage AI Pipeline"
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-4 py-3.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  className="truncate text-sm font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  3-Stage AI Pipeline
                </h2>
                {isDemoRun && status !== 'idle' && (
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase"
                    style={{
                      backgroundColor: 'var(--warning-soft)',
                      color: 'var(--warning)',
                    }}
                  >
                    Demo
                  </span>
                )}
              </div>
              <p className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {stage3Enabled
                  ? 'Local OCR → Gemini Designer → Mistral Polish'
                  : 'Local OCR → Gemini Designer (2-Stage Fast Mode)'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI pipeline drawer"
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:opacity-80"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-Tabs */}
        <div
          className="border-b px-4 py-2.5"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-surface-subtle)',
          }}
        >
          <div
            className="grid grid-cols-2 rounded-lg border p-0.5"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <button
              type="button"
              onClick={() => setActiveTab('run')}
              className="inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  activeTab === 'run' ? 'var(--bg-surface-active)' : 'transparent',
                color:
                  activeTab === 'run' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <Play className="h-3.5 w-3.5" />
              <span>Run Pipeline</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  activeTab === 'settings' ? 'var(--bg-surface-active)' : 'transparent',
                color:
                  activeTab === 'settings'
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              }}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>AI Settings</span>
              {!hasGeminiCredentials && (
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: 'var(--warning)' }}
                  title="Gemini API key not configured (.env.local or AI Settings)"
                />
              )}
            </button>
          </div>
        </div>

        {/* Live Step-by-Step Progress Bar (Always visible when running or after a run) */}
        {showProgressBar && (
          <div
            className="border-b px-4 py-3"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface-subtle)',
            }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                Pipeline Status
              </span>
              <div className="flex items-center gap-2">
                {elapsedMs > 0 && (
                  <span
                    className="font-mono text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {(elapsedMs / 1000).toFixed(1)}s
                  </span>
                )}
                {isRunning ? (
                  <button
                    type="button"
                    onClick={handleCancelRun}
                    className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors"
                    style={{
                      borderColor: 'var(--border-default)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--danger)',
                    }}
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>Cancel</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={resetProgress}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors"
                    style={{ color: 'var(--text-muted)' }}
                    title="Clear status"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Clear</span>
                  </button>
                )}
              </div>
            </div>

            {/* 3 Steps */}
            <div className="space-y-1.5">
              {steps.map((step) => {
                const state = getStepState(step.num);
                const isActive = state === 'active';
                const isDone = state === 'done';
                const isSkipped = state === 'skipped';
                const isReview = state === 'review';
                const isError = state === 'error';

                return (
                  <div
                    key={step.num}
                    className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${isSkipped ? 'opacity-70' : ''}`}
                    style={{
                      borderColor: isActive
                        ? 'var(--accent)'
                        : isError
                          ? 'var(--danger)'
                          : 'var(--border-subtle)',
                      backgroundColor: isActive
                        ? 'var(--accent-soft)'
                        : isError
                          ? 'var(--danger-soft)'
                          : isDone
                            ? 'var(--success-soft)'
                            : isSkipped
                              ? 'var(--bg-surface-subtle)'
                              : 'var(--bg-surface)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isActive && (
                        <Loader2
                          className="h-3.5 w-3.5 shrink-0 animate-spin"
                          style={{ color: 'var(--accent)' }}
                        />
                      )}
                      {isDone && (
                        <Check
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--success)' }}
                        />
                      )}
                      {isReview && (
                        <PauseCircle
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--warning)' }}
                        />
                      )}
                      {isError && (
                        <AlertTriangle
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--danger)' }}
                        />
                      )}
                      {isSkipped && (
                        <ArrowRight
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: 'var(--text-muted)' }}
                        />
                      )}
                      {state === 'idle' && (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: 'var(--border-strong)' }}
                        />
                      )}

                      <span
                        className="truncate font-medium"
                        style={{
                          color: isActive
                            ? 'var(--accent)'
                            : isError
                              ? 'var(--danger)'
                              : isDone
                                ? 'var(--text-primary)'
                                : isSkipped
                                  ? 'var(--text-muted)'
                                  : 'var(--text-secondary)',
                        }}
                      >
                        {isSkipped
                          ? (step.skippedLabel ?? step.doneLabel)
                          : isDone
                            ? step.doneLabel
                            : step.label}
                      </span>
                    </div>

                    {isSkipped && step.num === 3 && (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        OFF
                      </span>
                    )}

                    {isReview && (
                      <button
                        type="button"
                        onClick={() => {
                          if (pendingOcr) setStatus('review');
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--warning-soft)',
                          color: 'var(--warning)',
                        }}
                      >
                        Review open
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Status Note */}
            {statusNote && !errorMessage && (
              <p
                className="mt-2 flex items-center gap-1.5 text-[11px] leading-relaxed"
                style={{
                  color:
                    status === 'done' ? 'var(--success)' : 'var(--text-secondary)',
                }}
              >
                {status === 'done' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                <span>{statusNote}</span>
              </p>
            )}

            {/* Error Banner with Troubleshooting Hints */}
            {errorMessage && (
              <div
                className="mt-2.5 rounded-lg border p-2.5 text-xs"
                style={{
                  borderColor: 'var(--danger)',
                  backgroundColor: 'var(--danger-soft)',
                }}
              >
                <div
                  className="flex items-start gap-2 font-medium"
                  style={{ color: 'var(--danger)' }}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{errorMessage}</span>
                </div>

                <ul
                  className="mt-2 space-y-1 pl-5 text-[11px] leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {getErrorHints(errorMessage, failedStage).map((hint, i) => (
                    <li key={i} className="list-disc">
                      {hint}
                    </li>
                  ))}
                </ul>

                {failedStage === 'stage2' && !hasGeminiCredentials && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('settings')}
                    className="mt-2 inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium"
                    style={{
                      borderColor: 'var(--border-default)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>Open AI Settings</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Scrollable Tab Content */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {activeTab === 'run' ? (
            <div className="space-y-5">
              {/* 1. Input Source Toggle */}
              <section>
                <label
                  className="mb-2 block text-xs font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Input Source
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setInputSource('scan')}
                    className="flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-colors"
                    style={{
                      borderColor:
                        inputSource === 'scan'
                          ? 'var(--accent)'
                          : 'var(--border-default)',
                      backgroundColor:
                        inputSource === 'scan'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <FileScan
                        className="h-3.5 w-3.5"
                        style={{
                          color:
                            inputSource === 'scan'
                              ? 'var(--accent)'
                              : 'var(--text-secondary)',
                        }}
                      />
                      <span
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        From Worksheet Scan
                      </span>
                    </div>
                    <span
                      className="text-[11px] leading-snug"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Local Stage 1 OCR on flattened A4 scan
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setInputSource('direct')}
                    className="flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-colors"
                    style={{
                      borderColor:
                        inputSource === 'direct'
                          ? 'var(--accent)'
                          : 'var(--border-default)',
                      backgroundColor:
                        inputSource === 'direct'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-1.5">
                      <FileText
                        className="h-3.5 w-3.5"
                        style={{
                          color:
                            inputSource === 'direct'
                              ? 'var(--accent)'
                              : 'var(--text-secondary)',
                        }}
                      />
                      <span
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Direct Questions
                      </span>
                    </div>
                    <span
                      className="text-[11px] leading-snug"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Paste/type tasks · Skip Stage 1 OCR
                    </span>
                  </button>
                </div>

                {/* Source-specific content */}
                {inputSource === 'scan' ? (
                  <div className="mt-3 space-y-2.5">
                    {scanImageDataUrl ? (
                      <div
                        className="flex items-center gap-3 rounded-lg border p-2.5"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-surface-subtle)',
                        }}
                      >
                        <img
                          src={scanImageDataUrl}
                          alt="Current flattened A4 worksheet scan"
                          className="h-16 w-12 shrink-0 rounded border object-cover"
                          style={{ borderColor: 'var(--border-default)' }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: 'var(--success)' }}
                            />
                            <span
                              className="text-xs font-medium"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              Flattened A4 scan ready
                            </span>
                          </div>
                          <p
                            className="mt-0.5 text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Processed strictly on your local Vision server.
                          </p>
                          {onOpenScanner && (
                            <button
                              type="button"
                              onClick={onOpenScanner}
                              className="mt-1.5 text-[11px] font-medium underline-offset-2 hover:underline"
                              style={{ color: 'var(--accent)' }}
                            >
                              Replace / re-crop scan
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div
                        className="flex flex-col items-center justify-center rounded-lg border border-dashed px-4 py-5 text-center"
                        style={{
                          borderColor: 'var(--border-default)',
                          backgroundColor: 'var(--bg-surface-subtle)',
                        }}
                      >
                        <Upload
                          className="mb-1.5 h-5 w-5"
                          style={{ color: 'var(--text-muted)' }}
                        />
                        <p
                          className="text-xs font-medium"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          No worksheet scan loaded
                        </p>
                        <p
                          className="mt-0.5 text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Scan &amp; perspective-flatten a worksheet first, or switch to Direct Questions.
                        </p>
                        {onOpenScanner && (
                          <button
                            type="button"
                            onClick={onOpenScanner}
                            className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
                            style={{
                              borderColor: 'var(--border-default)',
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            <FileScan className="h-3.5 w-3.5" />
                            <span>Open Worksheet Scanner</span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Pause to review OCR toggle (default ON) */}
                    <label
                      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-surface-subtle)',
                      }}
                    >
                      <div className="min-w-0">
                        <div
                          className="text-xs font-medium"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          Pause to review OCR before Gemini
                        </div>
                        <div
                          className="text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Inspect &amp; edit extracted questions and box coordinates first
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={pauseForReview}
                        onChange={(e) => setPauseForReview(e.target.checked)}
                        className="h-4 w-4 shrink-0 accent-[var(--accent)]"
                      />
                    </label>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    <input
                      type="text"
                      value={directTitle}
                      onChange={(e) => setDirectTitle(e.target.value)}
                      placeholder="Optional sheet title (e.g. Geschichte — Industrialisierung)"
                      className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <textarea
                      value={directText}
                      onChange={(e) => setDirectText(e.target.value)}
                      rows={5}
                      placeholder={
                        '1. Erkläre die Ursachen der Industriellen Revolution in England.\n2. Nenne drei Folgen für die Arbeitsbedingungen in Fabriken.\n3. Vergleiche Handarbeit und Maschinenarbeit.'
                      }
                      className="w-full resize-y rounded-lg border px-2.5 py-2 text-xs leading-relaxed outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <div
                      className="flex items-center justify-between text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>Stage 1 Vision OCR will be skipped.</span>
                      <span className="font-mono">
                        {parsedDirectPreviewCount}{' '}
                        {parsedDirectPreviewCount === 1 ? 'question' : 'questions'} detected
                      </span>
                    </div>
                  </div>
                )}
              </section>

              {/* 2. Output Mode Selector */}
              <section>
                <label
                  className="mb-2 block text-xs font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Output Mode
                </label>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setOutputMode('auto')}
                    className="flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors"
                    style={{
                      borderColor:
                        outputMode === 'auto'
                          ? 'var(--accent)'
                          : 'var(--border-default)',
                      backgroundColor:
                        outputMode === 'auto'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface-subtle)',
                    }}
                  >
                    <Sparkles
                      className="mt-0.5 h-4 w-4 shrink-0"
                      style={{
                        color:
                          outputMode === 'auto'
                            ? 'var(--accent)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          Auto (Worksheet + External)
                        </span>
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                          style={{
                            backgroundColor: 'var(--success-soft)',
                            color: 'var(--success)',
                          }}
                        >
                          Recommended
                        </span>
                      </div>
                      <p
                        className="mt-0.5 text-[11px] leading-snug"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Routes each task automatically — short answers fill worksheet blanks (Page 1), while long derivations &amp; unboxed tasks flow onto synced external pages (Page 2+).
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOutputMode('gap-fill')}
                    className="flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors"
                    style={{
                      borderColor:
                        outputMode === 'gap-fill'
                          ? 'var(--accent)'
                          : 'var(--border-default)',
                      backgroundColor:
                        outputMode === 'gap-fill'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface-subtle)',
                    }}
                  >
                    <LayoutGrid
                      className="mt-0.5 h-4 w-4 shrink-0"
                      style={{
                        color:
                          outputMode === 'gap-fill'
                            ? 'var(--accent)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Worksheet Only
                      </div>
                      <p
                        className="mt-0.5 text-[11px] leading-snug"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Spawns editable handwritten text boxes at exact A4 mm coordinates directly inside worksheet blanks.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOutputMode('standalone')}
                    className="flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors"
                    style={{
                      borderColor:
                        outputMode === 'standalone'
                          ? 'var(--accent)'
                          : 'var(--border-default)',
                      backgroundColor:
                        outputMode === 'standalone'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface-subtle)',
                    }}
                  >
                    <Layers
                      className="mt-0.5 h-4 w-4 shrink-0"
                      style={{
                        color:
                          outputMode === 'standalone'
                            ? 'var(--accent)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          External Sheet
                        </span>
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {activeExternalPaperMode === 'kariert'
                            ? 'Kariert 5mm'
                            : 'Liniert 9mm'}
                        </span>
                      </div>
                      <p
                        className="mt-0.5 text-[11px] leading-snug"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Designs a full multi-page authentic Liniert/Kariert handwritten sheet with date, underlined title, tasks, bullets &amp; margin notes.
                      </p>
                    </div>
                  </button>
                </div>

                {/* External Sheet Paper selector when Auto or External Sheet is selected */}
                {(outputMode === 'auto' || outputMode === 'standalone') && (
                  <div
                    className="mt-2.5 flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-surface-subtle)',
                    }}
                  >
                    <span
                      className="text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      External Sheet Paper
                    </span>
                    <div
                      className="inline-flex items-center rounded-md border p-0.5"
                      style={{
                        borderColor: 'var(--border-default)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                      role="group"
                      aria-label="External sheet paper style"
                    >
                      <button
                        type="button"
                        onClick={() => handleChangeExternalPaperMode('liniert')}
                        aria-pressed={activeExternalPaperMode === 'liniert'}
                        className="rounded px-2 py-1 text-[11px] font-medium transition-colors"
                        style={{
                          backgroundColor:
                            activeExternalPaperMode === 'liniert'
                              ? 'var(--accent-soft)'
                              : 'transparent',
                          color:
                            activeExternalPaperMode === 'liniert'
                              ? 'var(--accent)'
                              : 'var(--text-muted)',
                        }}
                      >
                        Liniert 9mm
                      </button>
                      <button
                        type="button"
                        onClick={() => handleChangeExternalPaperMode('kariert')}
                        aria-pressed={activeExternalPaperMode === 'kariert'}
                        className="rounded px-2 py-1 text-[11px] font-medium transition-colors"
                        style={{
                          backgroundColor:
                            activeExternalPaperMode === 'kariert'
                              ? 'var(--accent-soft)'
                              : 'transparent',
                          color:
                            activeExternalPaperMode === 'kariert'
                              ? 'var(--accent)'
                              : 'var(--text-muted)',
                        }}
                      >
                        Kariert 5mm
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {/* 3. Optional Stage 3 Local Mistral Polish Toggle */}
              <section
                className="rounded-xl border p-3"
                style={{
                  borderColor: stage3Enabled
                    ? 'var(--accent)'
                    : 'var(--border-default)',
                  backgroundColor: stage3Enabled
                    ? 'var(--accent-soft)'
                    : 'var(--bg-surface-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Enable Stage 3 Local Mistral Polish
                      </span>
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium"
                        style={{
                          backgroundColor: stage3Enabled
                            ? 'var(--bg-surface)'
                            : 'var(--success-soft)',
                          color: stage3Enabled
                            ? 'var(--accent)'
                            : 'var(--success)',
                        }}
                      >
                        {stage3Enabled ? '3-Stage' : '2-Stage Fast'}
                      </span>
                    </div>
                    <p
                      className="mt-1 text-[11px] leading-relaxed"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Off = instant 2-stage mode (Local OCR → Gemini solves, humanizes &amp; fits layout; saves RAM on M1 16GB). On = adds a fast local Mistral personal-voice tweak without changing layout, math, or box limits.
                    </p>
                  </div>
                  <div className="pt-0.5">
                    <ToggleSwitch
                      checked={stage3Enabled}
                      onChange={handleToggleStage3}
                      ariaLabel="Enable Stage 3 Local Mistral Polish"
                      disabled={isRunning}
                    />
                  </div>
                </div>
              </section>

              {/* 4. "My Writing Style" Profile */}
              <section>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="style-profile-textarea"
                    className="text-xs font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    &ldquo;My Writing Style&rdquo; Profile
                  </label>
                  <span
                    className="text-[10px] font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {stage3Enabled
                      ? 'Applied in Stage 2 & Stage 3'
                      : 'Applied in Gemini Stage 2'}
                  </span>
                </div>

                {/* 3 Quick Preset Chips */}
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {STYLE_PRESETS.map((preset) => {
                    const isSelected =
                      settings.styleProfile.trim() === preset.prompt.trim();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          onUpdateSettings({
                            ...settings,
                            styleProfile: preset.prompt,
                          })
                        }
                        className="rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors"
                        style={{
                          borderColor: isSelected
                            ? 'var(--accent)'
                            : 'var(--border-default)',
                          backgroundColor: isSelected
                            ? 'var(--accent-soft)'
                            : 'var(--bg-surface-subtle)',
                          color: isSelected
                            ? 'var(--accent)'
                            : 'var(--text-secondary)',
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <textarea
                  id="style-profile-textarea"
                  value={settings.styleProfile}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      styleProfile: e.target.value,
                    })
                  }
                  rows={4}
                  placeholder="Describe your personal phrasing, tone, language, and abbreviations..."
                  className="w-full resize-y rounded-lg border px-2.5 py-2 text-xs leading-relaxed outline-none"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </section>
            </div>
          ) : (
            /* AI SETTINGS TAB */
            <div className="space-y-4">
              {/* Stage 1 — Local Vision OCR */}
              <section
                className="rounded-xl border p-3.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h3
                      className="text-xs font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Stage 1 — Local Vision OCR
                    </h3>
                    <p
                      className="text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      OpenAI-compatible local vision server (scan never leaves Mac)
                    </p>
                  </div>
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: 'var(--success-soft)',
                      color: 'var(--success)',
                    }}
                  >
                    LOCAL
                  </span>
                </div>

                <div className="space-y-2.5">
                  <div>
                    <label
                      htmlFor="stage1-preset"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Endpoint Preset
                    </label>
                    <select
                      id="stage1-preset"
                      value={settings.stage1.preset}
                      onChange={(e) =>
                        handleStage1PresetChange(e.target.value as AiEndpointPreset)
                      }
                      className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {ENDPOINT_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="stage1-baseurl"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Base URL
                    </label>
                    <input
                      id="stage1-baseurl"
                      type="text"
                      value={settings.stage1.baseUrl}
                      onChange={(e) => {
                        const baseUrl = e.target.value;
                        onUpdateSettings({
                          ...settings,
                          stage1: {
                            ...settings.stage1,
                            baseUrl,
                            preset: 'custom',
                          },
                          stage3: settings.stage3.reuseStage1Url
                            ? { ...settings.stage3, baseUrl }
                            : settings.stage3,
                        });
                      }}
                      placeholder="http://localhost:8080/v1"
                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="stage1-model"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Vision Model Name
                    </label>
                    <input
                      id="stage1-model"
                      type="text"
                      value={settings.stage1.model}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          stage1: { ...settings.stage1, model: e.target.value },
                        })
                      }
                      placeholder="qwen2.5-vl, qwen2.5vl:7b, pixtral..."
                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleTestStage1}
                      disabled={stage1Test.testing}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
                      style={{
                        borderColor: 'var(--border-default)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {stage1Test.testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" />
                      )}
                      <span>Test Connection</span>
                    </button>

                    {stage1Test.ok === true && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-medium"
                        style={{ color: 'var(--success)' }}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          Connected ({stage1Test.models.length} model
                          {stage1Test.models.length === 1 ? '' : 's'})
                        </span>
                      </span>
                    )}
                    {stage1Test.ok === false && (
                      <span
                        className="truncate text-[11px] font-medium"
                        style={{ color: 'var(--danger)' }}
                        title={stage1Test.error}
                      >
                        Failed
                      </span>
                    )}
                  </div>

                  {stage1Test.ok === false && stage1Test.error && (
                    <p
                      className="rounded-md border px-2 py-1.5 text-[11px]"
                      style={{
                        borderColor: 'var(--danger)',
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                      }}
                    >
                      {stage1Test.error}
                    </p>
                  )}

                  {stage1Test.models.length > 0 && (
                    <div>
                      <span
                        className="mb-1 block text-[10px] font-medium uppercase tracking-wider"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Detected Models (click to select)
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {stage1Test.models.map((modelId) => (
                          <button
                            key={modelId}
                            type="button"
                            onClick={() =>
                              onUpdateSettings({
                                ...settings,
                                stage1: { ...settings.stage1, model: modelId },
                              })
                            }
                            className="rounded border px-2 py-0.5 font-mono text-[10px] transition-colors"
                            style={{
                              borderColor:
                                settings.stage1.model === modelId
                                  ? 'var(--accent)'
                                  : 'var(--border-default)',
                              backgroundColor:
                                settings.stage1.model === modelId
                                  ? 'var(--accent-soft)'
                                  : 'var(--bg-surface)',
                              color:
                                settings.stage1.model === modelId
                                  ? 'var(--accent)'
                                  : 'var(--text-secondary)',
                            }}
                          >
                            {modelId}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Stage 2 — Google Gemini (Solver, Humanizer & Designer) */}
              <section
                className="rounded-xl border p-3.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h3
                      className="text-xs font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Stage 2 — Google Gemini (Solver, Humanizer &amp; Designer)
                    </h3>
                    <p
                      className="flex items-center gap-1 text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <ShieldCheck
                        className="h-3 w-3 shrink-0"
                        style={{ color: 'var(--success)' }}
                      />
                      <span>Text-only — solves, humanizes &amp; lays out A4 (images stay local)</span>
                    </p>
                  </div>
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--accent)',
                    }}
                  >
                    TEXT API
                  </span>
                </div>

                <div className="space-y-2.5">
                  {hasServerGeminiKey && !hasManualGeminiKey && (
                    <div
                      className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug"
                      style={{
                        borderColor: 'var(--success)',
                        backgroundColor: 'var(--success-soft)',
                        color: 'var(--success)',
                      }}
                    >
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="font-medium">
                        Using <code className="font-mono">GEMINI_API_KEY</code> from{' '}
                        <code className="font-mono">.env.local</code> (proxied server-side — never stored in browser)
                      </span>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="stage2-apikey"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {hasServerGeminiKey
                        ? 'Gemini API Key (Optional override)'
                        : 'Gemini API Key'}
                    </label>
                    <div className="relative">
                      <input
                        id="stage2-apikey"
                        type={showGeminiKey ? 'text' : 'password'}
                        value={settings.stage2.apiKey}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            stage2: { ...settings.stage2, apiKey: e.target.value },
                          })
                        }
                        placeholder={
                          hasServerGeminiKey
                            ? 'Optional override — leave blank to use .env.local'
                            : 'AIza...'
                        }
                        autoComplete="off"
                        className="w-full rounded-lg border py-1.5 pl-2.5 pr-9 font-mono text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowGeminiKey((v) => !v)}
                        aria-label={showGeminiKey ? 'Hide API key' : 'Show API key'}
                        className="absolute inset-y-0 right-0 flex items-center px-2.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {showGeminiKey ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    {hasServerGeminiKey ? (
                      <p
                        className="mt-1 text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {hasManualGeminiKey
                          ? 'Manual browser key is active and overrides .env.local. Clear this field to switch back to the server-side .env.local proxy.'
                          : 'Optional override only — leave blank to keep using your server-side .env.local key.'}
                      </p>
                    ) : (
                      <p
                        className="mt-1 text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Tip: Put <code className="font-mono">GEMINI_API_KEY=...</code> in{' '}
                        <code className="font-mono">.env.local</code> so your key never lives in localStorage.
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="stage2-model-select"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Gemini Model
                    </label>
                    <select
                      id="stage2-model-select"
                      value={
                        isCustomGeminiModel ? '__custom__' : settings.stage2.model
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          if (!isCustomGeminiModel) {
                            onUpdateSettings({
                              ...settings,
                              stage2: { ...settings.stage2, model: '' },
                            });
                          }
                        } else {
                          onUpdateSettings({
                            ...settings,
                            stage2: { ...settings.stage2, model: val },
                          });
                        }
                      }}
                      className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="gemini-2.5-flash">
                        gemini-2.5-flash (Fast &amp; accurate)
                      </option>
                      <option value="gemini-2.5-pro">
                        gemini-2.5-pro (Deep reasoning)
                      </option>
                      <option value="__custom__">Custom model ID...</option>
                    </select>

                    {isCustomGeminiModel && (
                      <input
                        type="text"
                        value={settings.stage2.model}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            stage2: { ...settings.stage2, model: e.target.value },
                          })
                        }
                        placeholder="e.g. gemini-2.5-flash-lite"
                        className="mt-2 w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    )}
                  </div>
                </div>
              </section>

              {/* Stage 3 — Local Mistral Light Polish (Optional) */}
              <section
                className="rounded-xl border p-3.5 transition-colors"
                style={{
                  borderColor: stage3Enabled
                    ? 'var(--border-default)'
                    : 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h3
                      className="text-xs font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Stage 3 — Local Mistral Light Polish (Optional)
                    </h3>
                    <p
                      className="text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Fast personal-voice tweak — preserves layout, math &amp; box limits
                    </p>
                  </div>
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: stage3Enabled
                        ? 'var(--success-soft)'
                        : 'var(--bg-surface)',
                      color: stage3Enabled
                        ? 'var(--success)'
                        : 'var(--text-muted)',
                    }}
                  >
                    {stage3Enabled ? 'LOCAL · ON' : 'OPTIONAL · OFF'}
                  </span>
                </div>

                {/* Mirrored Enable Stage 3 Toggle */}
                <div
                  className="mb-2.5 flex items-start justify-between gap-3 rounded-lg border px-2.5 py-2"
                  style={{
                    borderColor: stage3Enabled
                      ? 'var(--accent)'
                      : 'var(--border-subtle)',
                    backgroundColor: stage3Enabled
                      ? 'var(--accent-soft)'
                      : 'var(--bg-surface)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <span
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Enable Stage 3 Local Mistral Polish
                    </span>
                    <span
                      className="mt-0.5 block text-[10px] leading-snug"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Off = instant 2-stage mode (saves RAM on M1 16GB). On = fast local Mistral voice tweak after Gemini.
                    </span>
                  </div>
                  <div className="pt-0.5">
                    <ToggleSwitch
                      checked={stage3Enabled}
                      onChange={handleToggleStage3}
                      ariaLabel="Enable Stage 3 Local Mistral Polish"
                    />
                  </div>
                </div>

                {!stage3Enabled ? (
                  <p
                    className="rounded-lg border border-dashed px-2.5 py-2 text-[11px] opacity-75"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Stage 3 is disabled — local Mistral endpoint fields are hidden in 2-stage fast mode.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                  <label
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor: 'var(--bg-surface)',
                    }}
                  >
                    <div>
                      <span
                        className="block text-xs font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Reuse Stage 1 Server URL
                      </span>
                      <span
                        className="font-mono text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {settings.stage3.reuseStage1Url
                          ? settings.stage1.baseUrl
                          : 'Using independent Stage 3 server'}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.stage3.reuseStage1Url}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          stage3: {
                            ...settings.stage3,
                            reuseStage1Url: e.target.checked,
                          },
                        })
                      }
                      className="h-4 w-4 shrink-0 accent-[var(--accent)]"
                    />
                  </label>

                  {!settings.stage3.reuseStage1Url && (
                    <>
                      <div>
                        <label
                          htmlFor="stage3-preset"
                          className="mb-1 block text-[11px] font-medium"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          Endpoint Preset
                        </label>
                        <select
                          id="stage3-preset"
                          value={settings.stage3.preset}
                          onChange={(e) =>
                            handleStage3PresetChange(
                              e.target.value as AiEndpointPreset,
                            )
                          }
                          className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {ENDPOINT_PRESET_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="stage3-baseurl"
                          className="mb-1 block text-[11px] font-medium"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          Base URL
                        </label>
                        <input
                          id="stage3-baseurl"
                          type="text"
                          value={settings.stage3.baseUrl}
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              stage3: {
                                ...settings.stage3,
                                baseUrl: e.target.value,
                                preset: 'custom',
                              },
                            })
                          }
                          placeholder="http://localhost:8080/v1"
                          className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      </div>
                    </>
                  )}

                  <div>
                    <label
                      htmlFor="stage3-model"
                      className="mb-1 block text-[11px] font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Light Polish Model Name
                    </label>
                    <input
                      id="stage3-model"
                      type="text"
                      value={settings.stage3.model}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          stage3: { ...settings.stage3, model: e.target.value },
                        })
                      }
                      placeholder="ministral-8b, mistral-small..."
                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleTestStage3}
                      disabled={stage3Test.testing}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
                      style={{
                        borderColor: 'var(--border-default)',
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {stage3Test.testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="h-3.5 w-3.5" />
                      )}
                      <span>Test Connection</span>
                    </button>

                    {stage3Test.ok === true && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-medium"
                        style={{ color: 'var(--success)' }}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          Connected ({stage3Test.models.length} model
                          {stage3Test.models.length === 1 ? '' : 's'})
                        </span>
                      </span>
                    )}
                    {stage3Test.ok === false && (
                      <span
                        className="truncate text-[11px] font-medium"
                        style={{ color: 'var(--danger)' }}
                        title={stage3Test.error}
                      >
                        Failed
                      </span>
                    )}
                  </div>

                  {stage3Test.ok === false && stage3Test.error && (
                    <p
                      className="rounded-md border px-2 py-1.5 text-[11px]"
                      style={{
                        borderColor: 'var(--danger)',
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                      }}
                    >
                      {stage3Test.error}
                    </p>
                  )}

                  {stage3Test.models.length > 0 && (
                    <div>
                      <span
                        className="mb-1 block text-[10px] font-medium uppercase tracking-wider"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Detected Models (click to select)
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {stage3Test.models.map((modelId) => (
                          <button
                            key={modelId}
                            type="button"
                            onClick={() =>
                              onUpdateSettings({
                                ...settings,
                                stage3: { ...settings.stage3, model: modelId },
                              })
                            }
                            className="rounded border px-2 py-0.5 font-mono text-[10px] transition-colors"
                            style={{
                              borderColor:
                                settings.stage3.model === modelId
                                  ? 'var(--accent)'
                                  : 'var(--border-default)',
                              backgroundColor:
                                settings.stage3.model === modelId
                                  ? 'var(--accent-soft)'
                                  : 'var(--bg-surface)',
                              color:
                                settings.stage3.model === modelId
                                  ? 'var(--accent)'
                                  : 'var(--text-secondary)',
                            }}
                          >
                            {modelId}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  </div>
                )}
              </section>

              {/* Apple Silicon M1 16GB Optimization Card */}
              <section
                className="rounded-xl border p-3.5"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                }}
              >
                <div className="mb-2.5 flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      <Cpu className="h-3.5 w-3.5" />
                    </div>
                    <div>
                      <h3
                        className="text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Apple Silicon M1 16GB Optimization
                      </h3>
                      <p
                        className="text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Sequential Stage 1 &amp; Stage 3 model swapping
                      </p>
                    </div>
                  </div>
                </div>

                <label
                  className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-2.5 py-2"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-surface)',
                  }}
                >
                  <span
                    className="text-xs leading-snug"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Unload Vision model before Stage 3 to stay inside 16GB unified RAM
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.m1MemorySaver}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        m1MemorySaver: e.target.checked,
                      })
                    }
                    className="h-4 w-4 shrink-0 accent-[var(--accent)]"
                  />
                </label>

                <div
                  className="mt-2.5 rounded-lg border p-2.5 text-[11px] leading-relaxed"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    Recommended M1 16GB pair:
                  </div>
                  <div className="mt-0.5 font-mono text-[11px]">
                    Stage 1: qwen2.5vl:3b / 7b · Stage 3: ministral:8b
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Ollama CORS: <code className="font-mono">OLLAMA_ORIGINS=*</code>
                    </span>
                    <button
                      type="button"
                      onClick={handleApplyM1Preset}
                      className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      Apply M1 Defaults
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>

        {/* Sticky Primary Actions Footer */}
        <div
          className="border-t px-4 py-3"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-surface-subtle)',
          }}
        >
          {activeTab === 'run' ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handleRunPipeline}
                disabled={isRunning}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                {isRunning ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>
                      {stage3Enabled
                        ? 'Running 3-Stage Pipeline...'
                        : 'Running 2-Stage Pipeline...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {stage3Enabled
                        ? 'Run 3-Stage Pipeline'
                        : 'Run 2-Stage Pipeline'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDemoRun}
                disabled={isRunning}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                }}
              >
                <Wand2 className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                <span>
                  {outputMode === 'auto'
                    ? 'Try Demo Run (Hybrid Page 1 Worksheet + Page 2 External)'
                    : 'Try Demo Run (No API Key / Local Server Needed)'}
                </span>
              </button>
              {outputMode === 'auto' && (
                <p
                  className="text-center text-[10px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  1-click hybrid preview — Page 1 Worksheet blanks + Page 2 External sheet (no API key needed)
                </p>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Settings save automatically to localStorage.
              </span>
              <button
                type="button"
                onClick={() => setActiveTab('run')}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <span>Back to Run</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Stage 1 -> Stage 2 OCR Review Modal */}
      <OcrReviewModal
        isOpen={status === 'review' && pendingOcr !== null}
        ocrResult={pendingOcr}
        scanImageDataUrl={scanImageDataUrl}
        onCancel={handleCancelOcrReview}
        onApprove={handleApproveOcr}
      />
    </>
  );
};

export default AiPipelineDrawer;
