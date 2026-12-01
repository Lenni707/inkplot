import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Ghost,
  Hand,
  ImagePlus,
  PenTool,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  GLYPH_METRICS,
  type GlyphVariant,
  type Point,
  type Stroke,
} from '../engine/types';
import {
  catmullRomSmooth,
  normalizeGlyphStrokes,
  rdpSimplify,
} from '../engine/geometry';
import { getFallbackGlyph, type HersheyGlyph } from '../engine/hersheyFont';
import { generateId } from '../engine/storage';

export interface GlyphCaptureCanvasProps {
  /** Currently selected character or ligature/word being captured */
  target: string;
  /** Whether target is a multi-character ligature or word */
  isLigature?: boolean;
  /** Number of variants already recorded for this target */
  variantCount: number;
  /** Recommended maximum variants per glyph (default 5) */
  maxVariants?: number;
  /** Invoked when the user saves the captured glyph variant */
  onSaveVariant: (variant: GlyphVariant) => void;
  /** Optional navigation handlers for rapid multi-character recording */
  onNextTarget?: () => void;
  onPrevTarget?: () => void;
}

interface TraceConfig {
  imageUrl: string | null;
  fileName: string;
  visible: boolean;
  opacity: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface CanvasThemeColors {
  surface: string;
  ink: string;
  inkActive: string;
  guideCap: string;
  guideX: string;
  guideBaseline: string;
  guideDescender: string;
  guideLabel: string;
  ghost: string;
  bounds: string;
  advance: string;
  entry: string;
  exit: string;
}

const DEFAULT_TRACE: TraceConfig = {
  imageUrl: null,
  fileName: '',
  visible: true,
  opacity: 0.3,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

/**
 * Builds a composite Hershey glyph for single characters or multi-character ligatures/words.
 */
function buildCompositeGhost(target: string): HersheyGlyph {
  const chars = Array.from(target);
  if (chars.length === 0) {
    return { strokes: [], advanceWidth: 0.4 };
  }
  if (chars.length === 1) {
    return getFallbackGlyph(chars[0]);
  }
  const strokes: { x: number; y: number }[][] = [];
  let cursorX = 0;
  for (const ch of chars) {
    const g = getFallbackGlyph(ch);
    for (const s of g.strokes) {
      strokes.push(s.map((p) => ({ x: p.x + cursorX, y: p.y })));
    }
    cursorX += g.advanceWidth;
  }
  return {
    strokes,
    advanceWidth: Math.max(0.4, cursorX),
  };
}

function readCanvasTheme(el: HTMLElement | null): CanvasThemeColors {
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark');
  const styles = el ? getComputedStyle(el) : null;
  const getVar = (name: string, fallback: string): string => {
    const v = styles?.getPropertyValue(name).trim();
    return v || fallback;
  };

  return {
    surface: getVar('--bg-surface', isDark ? '#161920' : '#ffffff'),
    ink: isDark ? '#e6ecff' : '#16357a',
    inkActive: getVar('--accent', isDark ? '#4c82fb' : '#2557d6'),
    guideCap: isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.22)',
    guideX: isDark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(100, 116, 139, 0.26)',
    guideBaseline: isDark ? 'rgba(76, 130, 251, 0.45)' : 'rgba(37, 87, 214, 0.42)',
    guideDescender: isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(100, 116, 139, 0.2)',
    guideLabel: getVar('--text-muted', isDark ? '#6f7788' : '#7b8394'),
    ghost: isDark ? 'rgba(148, 163, 184, 0.24)' : 'rgba(100, 116, 139, 0.22)',
    bounds: isDark ? 'rgba(99, 102, 241, 0.45)' : 'rgba(37, 87, 214, 0.35)',
    advance: isDark ? 'rgba(245, 158, 11, 0.65)' : 'rgba(217, 119, 6, 0.65)',
    entry: getVar('--success', isDark ? '#4ade80' : '#16a34a'),
    exit: isDark ? '#f59e0b' : '#d97706',
  };
}

function processSingleStroke(
  raw: readonly Point[],
  smoothLevel: number,
  rdpEpsilon: number
): Stroke {
  if (raw.length === 0) return [];
  if (raw.length === 1) {
    // Convert single tap into a tiny vertical/diagonal dot stroke so plotters & SVGs render ink
    const p = raw[0];
    return [
      { x: p.x - 0.005, y: p.y - 0.006, t: p.t },
      { x: p.x + 0.005, y: p.y + 0.006, t: (p.t ?? 0) + 8 },
    ];
  }

  let pts: Point[] = raw.map((p) =>
    p.t !== undefined ? { x: p.x, y: p.y, t: p.t } : { x: p.x, y: p.y }
  );

  // Light pre-simplification removes raw high-frequency sensor jitter before Catmull-Rom
  if (pts.length > 3 && rdpEpsilon > 0) {
    pts = rdpSimplify(pts, Math.max(0.0012, rdpEpsilon * 0.65));
  }
  if (smoothLevel > 1 && pts.length > 2) {
    pts = catmullRomSmooth(pts, smoothLevel);
  }
  if (rdpEpsilon > 0 && pts.length > 2) {
    pts = rdpSimplify(pts, rdpEpsilon);
  }
  return pts;
}

export const GlyphCaptureCanvas: React.FC<GlyphCaptureCanvasProps> = ({
  target,
  isLigature = false,
  variantCount,
  maxVariants = 5,
  onSaveVariant,
  onNextTarget,
  onPrevTarget,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const traceImageRef = useRef<HTMLImageElement | null>(null);

  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 560,
    height: 300,
  });
  const [themeRevision, setThemeRevision] = useState(0);

  // Raw captured strokes in normalized isotropic coordinates (y in 0..1, x in 0..width/height)
  const [rawStrokes, setRawStrokes] = useState<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const strokeStartTimeRef = useRef<number>(0);
  const [liveTick, setLiveTick] = useState(0);

  // Studio controls
  const [showGhost, setShowGhost] = useState(true);
  const [showMetrics, setShowMetrics] = useState(true);
  const [showSmoothingPanel, setShowSmoothingPanel] = useState(false);
  const [smoothLevel, setSmoothLevel] = useState(4);
  const [rdpEpsilon, setRdpEpsilon] = useState(0.0028);

  // Trace photo state (persisted across glyph changes so users can trace an alphabet photo)
  const [trace, setTrace] = useState<TraceConfig>(DEFAULT_TRACE);
  const [showTraceControls, setShowTraceControls] = useState(false);
  const [tracePanMode, setTracePanMode] = useState(false);
  const panDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);

  // Brief saved flash indicator
  const [justSaved, setJustSaved] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  // Clear strokes when switching target glyph
  useEffect(() => {
    setRawStrokes([]);
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
  }, [target]);

  // Cleanup object URL & timers on unmount
  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const url = trace.imageUrl;
    return () => {
      if (url && url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    };
  }, [trace.imageUrl]);

  // Observe dark/light mode toggles on <html> so canvas repaints immediately
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setThemeRevision((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  // Responsive canvas sizing via ResizeObserver
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(280, Math.round(rect.width));
      const height = isLigature
        ? Math.max(240, Math.min(310, Math.round(width * 0.46)))
        : Math.max(260, Math.min(330, Math.round(width * 0.56)));
      setCanvasSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [isLigature]);

  // Process completed raw strokes with Catmull-Rom + RDP
  const processedStrokes = useMemo<Stroke[]>(
    () => rawStrokes.map((s) => processSingleStroke(s, smoothLevel, rdpEpsilon)),
    [rawStrokes, smoothLevel, rdpEpsilon]
  );

  // Normalized glyph metrics for live bounding box, advance width, and entry/exit preview
  const liveAnalysis = useMemo(() => {
    if (processedStrokes.length === 0) return null;
    let rawMinX = Infinity;
    let totalPoints = 0;
    for (const s of processedStrokes) {
      totalPoints += s.length;
      for (const p of s) {
        if (p.x < rawMinX) rawMinX = p.x;
      }
    }
    const normalized = normalizeGlyphStrokes(processedStrokes, GLYPH_METRICS);
    return {
      rawMinX,
      totalPoints,
      normalized,
    };
  }, [processedStrokes]);

  const ghostGlyph = useMemo(() => buildCompositeGhost(target), [target]);

  const handleUndo = useCallback(() => {
    setRawStrokes((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
  }, []);

  const handleClear = useCallback(() => {
    setRawStrokes([]);
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
  }, []);

  const handleSave = useCallback(() => {
    if (!liveAnalysis || liveAnalysis.normalized.strokes.length === 0) return;
    const { normalized } = liveAnalysis;
    const variant: GlyphVariant = {
      id: generateId('var'),
      strokes: normalized.strokes,
      bounds: normalized.bounds,
      advanceWidth: normalized.advanceWidth,
      ...(normalized.entryPoint ? { entryPoint: normalized.entryPoint } : {}),
      ...(normalized.exitPoint ? { exitPoint: normalized.exitPoint } : {}),
      createdAt: Date.now(),
    };
    onSaveVariant(variant);
    setRawStrokes([]);
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;

    setJustSaved(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setJustSaved(false);
    }, 900);
  }, [liveAnalysis, onSaveVariant]);

  // Keyboard shortcuts: Cmd/Ctrl+Z (undo), Enter (save & clear), Escape (clear)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isEditingField =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable);

      if (isEditingField) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (rawStrokes.length > 0) {
          e.preventDefault();
          handleUndo();
        }
        return;
      }

      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (rawStrokes.length > 0) {
          e.preventDefault();
          handleSave();
        }
        return;
      }

      if (e.key === 'Escape' && rawStrokes.length > 0) {
        e.preventDefault();
        handleClear();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rawStrokes.length, handleUndo, handleSave, handleClear]);

  // Trace image upload handler
  const handleTraceFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      traceImageRef.current = img;
      setTrace({
        imageUrl: url,
        fileName: file.name,
        visible: true,
        opacity: 0.3,
        scale: 1,
        offsetX: 0,
        offsetY: 0,
      });
      setShowTraceControls(true);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
    };
    img.src = url;
    e.target.value = '';
  };

  const handleRemoveTrace = () => {
    traceImageRef.current = null;
    setTrace(DEFAULT_TRACE);
    setTracePanMode(false);
    setShowTraceControls(false);
  };

  // Convert client pointer event to isotropic normalized coordinates (y in 0..1)
  const clientToNormalized = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const h = rect.height || canvasSize.height || 1;
      return {
        x: px / h,
        y: py / h,
      };
    },
    [canvasSize.height]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);

    // Pan trace background if Pan Mode is active (or holding Space / Alt with a trace image)
    if ((tracePanMode || e.altKey) && trace.imageUrl && trace.visible) {
      panDragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origOffsetX: trace.offsetX,
        origOffsetY: trace.offsetY,
      };
      return;
    }

    // Ignore secondary touches while already drawing a stroke
    if (activePointerIdRef.current !== null) return;

    activePointerIdRef.current = e.pointerId;
    strokeStartTimeRef.current = performance.now();
    const pt = clientToNormalized(e.clientX, e.clientY);
    activeStrokeRef.current = [{ x: pt.x, y: pt.y, t: 0 }];
    setLiveTick((n) => n + 1);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - panDragRef.current.startClientX;
      const dy = e.clientY - panDragRef.current.startClientY;
      const nextOffsetX = Math.round(panDragRef.current.origOffsetX + dx);
      const nextOffsetY = Math.round(panDragRef.current.origOffsetY + dy);
      setTrace((prev) => ({
        ...prev,
        offsetX: nextOffsetX,
        offsetY: nextOffsetY,
      }));
      return;
    }

    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();

    const nativeEvent = e.nativeEvent;
    const coalesced =
      typeof nativeEvent.getCoalescedEvents === 'function'
        ? nativeEvent.getCoalescedEvents()
        : [nativeEvent];
    const eventsToRead = coalesced.length > 0 ? coalesced : [nativeEvent];

    const stroke = activeStrokeRef.current;
    let added = false;
    for (const ev of eventsToRead) {
      const pt = clientToNormalized(ev.clientX, ev.clientY);
      const prev = stroke[stroke.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.0022) {
        stroke.push({
          x: pt.x,
          y: pt.y,
          t: Math.round(performance.now() - strokeStartTimeRef.current),
        });
        added = true;
      }
    }

    if (added) {
      setLiveTick((n) => n + 1);
    }
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      panDragRef.current = null;
      return;
    }

    if (activePointerIdRef.current !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;

    if (finished && finished.length > 0) {
      setRawStrokes((prev) => [...prev, finished]);
    } else {
      setLiveTick((n) => n + 1);
    }
  };

  // High-DPI Canvas Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const { width, height } = canvasSize;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    const colors = readCanvasTheme(canvas);
    ctx.fillStyle = colors.surface;
    ctx.fillRect(0, 0, width, height);

    // 1. Optional Trace Photo Underlay
    const traceImg = traceImageRef.current;
    if (trace.imageUrl && trace.visible && traceImg && traceImg.naturalWidth > 0) {
      ctx.save();
      ctx.globalAlpha = trace.opacity;
      const baseScale = Math.min(
        (width * 0.9) / traceImg.naturalWidth,
        (height * 0.9) / traceImg.naturalHeight
      );
      const drawW = traceImg.naturalWidth * baseScale * trace.scale;
      const drawH = traceImg.naturalHeight * baseScale * trace.scale;
      const dx = (width - drawW) / 2 + trace.offsetX;
      const dy = (height - drawH) / 2 + trace.offsetY;
      ctx.drawImage(traceImg, dx, dy, drawW, drawH);
      ctx.restore();
    }

    // 2. Typographic Guide Lines (Cap, x-height, Baseline, Descender)
    const guides: Array<{
      y: number;
      label: string;
      color: string;
      dashed: boolean;
      lineWidth: number;
    }> = [
      {
        y: GLYPH_METRICS.capHeight * height,
        label: 'Cap',
        color: colors.guideCap,
        dashed: true,
        lineWidth: 1,
      },
      {
        y: GLYPH_METRICS.xHeight * height,
        label: 'x-height',
        color: colors.guideX,
        dashed: true,
        lineWidth: 1,
      },
      {
        y: GLYPH_METRICS.baseline * height,
        label: 'Baseline',
        color: colors.guideBaseline,
        dashed: false,
        lineWidth: 1.25,
      },
      {
        y: GLYPH_METRICS.descender * height,
        label: 'Descender',
        color: colors.guideDescender,
        dashed: true,
        lineWidth: 1,
      },
    ];

    ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = 'bottom';
    for (const g of guides) {
      const yCrisp = Math.round(g.y) + 0.5;
      ctx.save();
      ctx.beginPath();
      if (g.dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = g.color;
      ctx.lineWidth = g.lineWidth;
      ctx.moveTo(0, yCrisp);
      ctx.lineTo(width, yCrisp);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = colors.guideLabel;
      ctx.fillText(g.label, 8, yCrisp - 3);
    }

    // Subtle vertical center anchor tick
    const centerX = Math.round(width / 2) + 0.5;
    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = colors.guideDescender;
    ctx.setLineDash([2, 6]);
    ctx.lineWidth = 1;
    ctx.moveTo(centerX, GLYPH_METRICS.capHeight * height - 10);
    ctx.lineTo(centerX, GLYPH_METRICS.descender * height + 10);
    ctx.stroke();
    ctx.restore();

    // 3. Faint Fallback Hershey Ghost
    if (showGhost && ghostGlyph.strokes.length > 0) {
      const ghostWidthPx = ghostGlyph.advanceWidth * height;
      // Fit very long custom words inside canvas width gracefully
      const ghostScale =
        ghostWidthPx > width * 0.8 ? (width * 0.8) / ghostWidthPx : 1;
      const offsetX = (width - ghostWidthPx * ghostScale) / 2;
      const baselineShiftY = GLYPH_METRICS.baseline * height * (1 - ghostScale);

      ctx.save();
      ctx.strokeStyle = colors.ghost;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const stroke of ghostGlyph.strokes) {
        if (stroke.length === 0) continue;
        ctx.beginPath();
        for (let i = 0; i < stroke.length; i++) {
          const sx = offsetX + stroke[i].x * height * ghostScale;
          const sy = baselineShiftY + stroke[i].y * height * ghostScale;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Live Metrics Overlay (Auto-measured bounding box, advance width, entry/exit dots)
    if (showMetrics && liveAnalysis) {
      const { rawMinX, normalized } = liveAnalysis;
      const bx = rawMinX * height;
      const by = normalized.bounds.minY * height;
      const bw = Math.max(2, (normalized.bounds.maxX - normalized.bounds.minX) * height);
      const bh = Math.max(2, (normalized.bounds.maxY - normalized.bounds.minY) * height);

      // Bounding box
      ctx.save();
      ctx.strokeStyle = colors.bounds;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.restore();

      // Natural advance width guide line
      const advX = Math.round((rawMinX + normalized.advanceWidth) * height) + 0.5;
      ctx.save();
      ctx.strokeStyle = colors.advance;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(advX, GLYPH_METRICS.capHeight * height - 14);
      ctx.lineTo(advX, GLYPH_METRICS.descender * height + 10);
      ctx.stroke();

      ctx.fillStyle = colors.advance;
      ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'top';
      ctx.fillText(
        `adv ${normalized.advanceWidth.toFixed(2)}em`,
        Math.min(advX + 4, width - 78),
        GLYPH_METRICS.capHeight * height - 14
      );
      ctx.restore();
    }

    // 5. Render Completed Processed Monoline Strokes
    const drawStrokePath = (stroke: readonly Point[], color: string, lineWidth: number) => {
      if (stroke.length === 0) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < stroke.length; i++) {
        const sx = stroke[i].x * height;
        const sy = stroke[i].y * height;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.restore();
    };

    for (const s of processedStrokes) {
      drawStrokePath(s, colors.ink, 2.75);
    }

    // 6. Render Active In-Progress Stroke
    if (activeStrokeRef.current && activeStrokeRef.current.length > 0) {
      drawStrokePath(activeStrokeRef.current, colors.inkActive, 2.75);
    }

    // 7. Entry & Exit Point Dots
    if (showMetrics && liveAnalysis) {
      const { rawMinX, normalized } = liveAnalysis;
      const drawAnchorDot = (pt: { x: number; y: number }, fill: string) => {
        const px = (rawMinX + pt.x) * height;
        const py = pt.y * height;
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = colors.surface;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = fill;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, 2, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.restore();
      };

      if (normalized.entryPoint) {
        drawAnchorDot(normalized.entryPoint, colors.entry);
      }
      if (normalized.exitPoint) {
        drawAnchorDot(normalized.exitPoint, colors.exit);
      }
    }

    ctx.restore();
  }, [
    canvasSize,
    processedStrokes,
    liveAnalysis,
    showGhost,
    showMetrics,
    ghostGlyph,
    trace,
    themeRevision,
    liveTick,
  ]);

  const hasStrokes = rawStrokes.length > 0;

  return (
    <div className="flex flex-col gap-3">
      {/* Capture Header & Quick Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1">
            {onPrevTarget && (
              <button
                type="button"
                onClick={onPrevTarget}
                title="Previous glyph (←)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            <div className="flex min-w-[44px] items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2.5 py-1 font-mono text-base font-semibold text-[var(--text-primary)]">
              {target}
            </div>
            {onNextTarget && (
              <button
                type="button"
                onClick={onNextTarget}
                title="Next glyph (→)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {isLigature ? 'Ligature / Word Pad' : 'Glyph Capture Pad'}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium ${
                  variantCount >= 3
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : variantCount > 0
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
                }`}
              >
                {variantCount >= 3 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                )}
                {variantCount}/{maxVariants} saved
              </span>
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">
              Draw with stylus, trackpad, or mouse · Press{' '}
              <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-1 font-mono text-[10px]">
                Enter
              </kbd>{' '}
              to save &amp; clear
            </span>
          </div>
        </div>

        {/* Pad View Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGhost((v) => !v)}
            title="Toggle Hershey proportion ghost"
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              showGhost
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            <Ghost className="h-3.5 w-3.5" />
            <span>Ghost</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMetrics((v) => !v)}
            title="Toggle bounding box, advance width, and entry/exit indicators"
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              showMetrics
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            {showMetrics ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>Metrics</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!trace.imageUrl) {
                fileInputRef.current?.click();
              } else {
                setShowTraceControls((v) => !v);
              }
            }}
            title="Upload a photo of real handwriting to trace directly"
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              trace.imageUrl && trace.visible
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span>{trace.imageUrl ? 'Trace Photo' : 'Trace Mode'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSmoothingPanel((v) => !v)}
            title="Adjust Catmull-Rom smoothing and RDP simplification"
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              showSmoothingPanel
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Smooth</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleTraceFileChange}
            className="hidden"
          />
        </div>
      </div>

      {/* Collapsible Trace Mode Control Bar */}
      {showTraceControls && trace.imageUrl && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-medium text-[var(--text-primary)]">Trace Underlay</span>
              <span className="max-w-[160px] truncate font-mono text-[11px] text-[var(--text-muted)]">
                {trace.fileName}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTrace((prev) => ({ ...prev, visible: !prev.visible }))}
                className={`inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors ${
                  trace.visible
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                {trace.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                <span>{trace.visible ? 'Visible' : 'Hidden'}</span>
              </button>

              <button
                type="button"
                onClick={() => setTracePanMode((v) => !v)}
                title="Drag on the canvas to reposition the trace photo (or hold Alt while dragging)"
                className={`inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors ${
                  tracePanMode
                    ? 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                {tracePanMode ? <Hand className="h-3 w-3" /> : <PenTool className="h-3 w-3" />}
                <span>{tracePanMode ? 'Panning Photo' : 'Drag to Pan'}</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                Replace
              </button>

              <button
                type="button"
                onClick={() =>
                  setTrace((prev) => ({
                    ...prev,
                    opacity: 0.3,
                    scale: 1,
                    offsetX: 0,
                    offsetY: 0,
                  }))
                }
                title="Reset photo transform"
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>

              <button
                type="button"
                onClick={handleRemoveTrace}
                title="Remove trace photo"
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--danger)] hover:bg-[var(--danger-soft)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>Opacity</span>
                <span className="font-mono text-[var(--text-muted)]">
                  {Math.round(trace.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.85}
                step={0.01}
                value={trace.opacity}
                onChange={(e) =>
                  setTrace((prev) => ({ ...prev, opacity: parseFloat(e.target.value) }))
                }
                className="studio-slider w-full"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>Scale</span>
                <span className="font-mono text-[var(--text-muted)]">
                  {trace.scale.toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={0.25}
                max={4}
                step={0.05}
                value={trace.scale}
                onChange={(e) =>
                  setTrace((prev) => ({ ...prev, scale: parseFloat(e.target.value) }))
                }
                className="studio-slider w-full"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>Offset X</span>
                <span className="font-mono text-[var(--text-muted)]">{trace.offsetX}px</span>
              </div>
              <input
                type="range"
                min={-400}
                max={400}
                step={1}
                value={trace.offsetX}
                onChange={(e) =>
                  setTrace((prev) => ({ ...prev, offsetX: parseInt(e.target.value, 10) }))
                }
                className="studio-slider w-full"
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>Offset Y</span>
                <span className="font-mono text-[var(--text-muted)]">{trace.offsetY}px</span>
              </div>
              <input
                type="range"
                min={-400}
                max={400}
                step={1}
                value={trace.offsetY}
                onChange={(e) =>
                  setTrace((prev) => ({ ...prev, offsetY: parseInt(e.target.value, 10) }))
                }
                className="studio-slider w-full"
              />
            </label>
          </div>
        </div>
      )}

      {/* Collapsible Smoothing / Simplification Panel */}
      {showSmoothingPanel && (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-3 py-2.5 text-xs sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>Catmull-Rom Smoothing</span>
              <span className="font-mono text-[var(--text-muted)]">
                {smoothLevel <= 1 ? 'Off' : `${smoothLevel}×`}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={6}
              step={1}
              value={smoothLevel}
              onChange={(e) => setSmoothLevel(parseInt(e.target.value, 10))}
              className="studio-slider w-full"
            />
          </label>

          <label className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>RDP Simplification (ε)</span>
              <span className="font-mono text-[var(--text-muted)]">
                {rdpEpsilon.toFixed(4)}
              </span>
            </div>
            <input
              type="range"
              min={0.0005}
              max={0.009}
              step={0.0003}
              value={rdpEpsilon}
              onChange={(e) => setRdpEpsilon(parseFloat(e.target.value))}
              className="studio-slider w-full"
            />
          </label>
        </div>
      )}

      {/* High-DPI Drawing Pad */}
      <div
        ref={containerRef}
        className="relative w-full overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xs"
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          style={{
            width: `${canvasSize.width}px`,
            height: `${canvasSize.height}px`,
            touchAction: 'none',
          }}
          className={`block select-none ${
            tracePanMode && trace.imageUrl && trace.visible
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-crosshair'
          }`}
        />

        {/* Subtle status pills inside top-right corner of pad */}
        <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1.5">
          {tracePanMode && trace.imageUrl && trace.visible && (
            <span className="rounded-md bg-[var(--warning-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--warning)]">
              Pan Mode — drag photo
            </span>
          )}
          {liveAnalysis && (
            <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] backdrop-blur-xs">
              {processedStrokes.length}{' '}
              {processedStrokes.length === 1 ? 'stroke' : 'strokes'} ·{' '}
              {liveAnalysis.totalPoints} pts
            </span>
          )}
          {justSaved && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--success-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--success)]">
              <Check className="h-3 w-3" />
              Saved
            </span>
          )}
        </div>

        {/* Entry / Exit Legend when strokes are drawn */}
        {showMetrics && liveAnalysis && (
          <div className="pointer-events-none absolute right-2 bottom-2 flex items-center gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)] backdrop-blur-xs">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
              Entry
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--warning)]" />
              Exit
            </span>
          </div>
        )}
      </div>

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!hasStrokes}
            title="Undo last stroke (Cmd/Ctrl+Z)"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>Undo Stroke</span>
          </button>

          <button
            type="button"
            onClick={handleClear}
            disabled={!hasStrokes}
            title="Clear pad (Esc)"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={!hasStrokes}
          title="Save recorded variant and clear pad (Enter)"
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Check className="h-3.5 w-3.5" />
          <span>Save Variant</span>
          <kbd className="ml-1 hidden rounded bg-white/15 px-1 font-mono text-[10px] sm:inline">
            ↵
          </kbd>
        </button>
      </div>
    </div>
  );
};

export default GlyphCaptureCanvas;
