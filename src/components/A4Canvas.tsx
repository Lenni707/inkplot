import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Crop,
  Hand,
  Maximize,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  GLYPH_METRICS,
  PAPER_GRID,
  PEN_PRESETS,
  type PaperMode,
  type PenPresetId,
  type RenderedStroke,
  type TextBlock,
} from '../engine/types';
import { strokeLength } from '../engine/geometry';
import { strokeToSvgPathD } from '../engine/svgExport';

export type CanvasTool = 'select' | 'text' | 'pan';

export interface A4CanvasProps {
  paperMode: PaperMode;
  pagePaperModes?: Record<number, PaperMode>;
  showMargins: boolean;
  snapToLine: boolean;
  penPreset: PenPresetId;
  scanImageDataUrl?: string;
  blocks: TextBlock[];
  strokes: RenderedStroke[];
  pageCount: number;
  activePage: number;
  onChangeActivePage: (pageIndex: number) => void;
  onAddPage: () => void;
  onDeletePage?: (pageIndex: number) => void;
  selectedBlockId: string | null;
  onSelectBlock: (id: string | null) => void;
  /** Spawn a new block at exact A4 mm coordinates; may return the new block id */
  onAddBlock: (xMm: number, yMm: number, pageIndex: number) => string | void;
  onUpdateBlock: (id: string, patch: Partial<TextBlock>) => void;
  onDeleteBlock: (id: string) => void;
  /** Preview mode hides editor overlays and renders realistic ink + animated playback */
  previewMode: boolean;
  showToolpath: boolean;
  /** 0..1 cumulative writing progress in preview mode */
  playbackProgress: number;
  onRequestScanUpload?: () => void;
  onRequestReCropScan?: () => void;
  /** Optional floating preview controls bar docked at bottom of canvas */
  previewControlsSlot?: React.ReactNode;
}

const BASE_PX_PER_MM = 3.2;
const SHEET_BASE_W = A4_WIDTH_MM * BASE_PX_PER_MM; // 672px
const SHEET_BASE_H = A4_HEIGHT_MM * BASE_PX_PER_MM; // 950.4px
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3.0;

interface DragBlockState {
  mode: 'move' | 'resize-e' | 'resize-s' | 'resize-se';
  blockId: string;
  startClientX: number;
  startClientY: number;
  origXMm: number;
  origYMm: number;
  origWidthMm: number;
  origHeightMm: number;
  fontSizeMm: number;
}

interface PanDragState {
  startClientX: number;
  startClientY: number;
  origPanX: number;
  origPanY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundHalf(v: number): number {
  return Math.round(v * 2) / 2;
}

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export const A4Canvas: React.FC<A4CanvasProps> = ({
  paperMode,
  pagePaperModes,
  showMargins,
  snapToLine,
  penPreset,
  scanImageDataUrl,
  blocks,
  strokes,
  pageCount,
  activePage,
  onChangeActivePage,
  onAddPage,
  onDeletePage,
  selectedBlockId,
  onSelectBlock,
  onAddBlock,
  onUpdateBlock,
  onDeleteBlock,
  previewMode,
  showToolpath,
  playbackProgress,
  onRequestScanUpload,
  onRequestReCropScan,
  previewControlsSlot,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inlineTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [tool, setTool] = useState<CanvasTool>('select');
  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [scanOpacity, setScanOpacity] = useState(1);
  const [hoverMm, setHoverMm] = useState<{ x: number; y: number } | null>(null);

  const hasAutoFittedRef = useRef(false);
  const panDragRef = useRef<PanDragState | null>(null);
  const blockDragRef = useRef<DragBlockState | null>(null);

  const pen = PEN_PRESETS[penPreset] ?? PEN_PRESETS['blue-gel'];
  const effectivePaperMode: PaperMode = pagePaperModes?.[activePage] ?? paperMode;

  // Filter blocks & strokes to active page
  const pageBlocks = useMemo(
    () => blocks.filter((b) => b.pageIndex === activePage),
    [blocks, activePage]
  );

  const pageStrokes = useMemo(
    () => strokes.filter((s) => s.pageIndex === activePage),
    [strokes, activePage]
  );

  // Precompute stroke lengths for playback & per-block bounding boxes for crisp editor frames
  const { strokeLengths, totalStrokeLen, blockStrokeBounds } = useMemo(() => {
    const lengths: number[] = [];
    let total = 0;
    const boundsMap = new Map<
      string,
      { minX: number; minY: number; maxX: number; maxY: number }
    >();

    for (const s of pageStrokes) {
      const len = strokeLength(s.points);
      lengths.push(len);
      total += len;

      if (s.blockId && s.points.length > 0) {
        let entry = boundsMap.get(s.blockId);
        if (!entry) {
          entry = {
            minX: Infinity,
            minY: Infinity,
            maxX: -Infinity,
            maxY: -Infinity,
          };
          boundsMap.set(s.blockId, entry);
        }
        for (const p of s.points) {
          if (p.x < entry.minX) entry.minX = p.x;
          if (p.y < entry.minY) entry.minY = p.y;
          if (p.x > entry.maxX) entry.maxX = p.x;
          if (p.y > entry.maxY) entry.maxY = p.y;
        }
      }
    }

    return {
      strokeLengths: lengths,
      totalStrokeLen: total,
      blockStrokeBounds: boundsMap,
    };
  }, [pageStrokes]);

  // Fit-to-view calculation
  const fitToView = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) return;

    const padX = 72;
    const padY = previewMode ? 148 : 112;
    const availW = Math.max(120, rect.width - padX);
    const availH = Math.max(120, rect.height - padY);
    const nextZoom = clamp(
      Math.min(availW / SHEET_BASE_W, availH / SHEET_BASE_H),
      MIN_ZOOM,
      1.35
    );
    setZoom(Number(nextZoom.toFixed(3)));
    setPan({ x: 0, y: previewMode ? -16 : -6 });
  }, [previewMode]);

  // Auto-fit once on initial mount
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      if (!hasAutoFittedRef.current) {
        const r = vp.getBoundingClientRect();
        if (r.width > 120 && r.height > 120) {
          hasAutoFittedRef.current = true;
          fitToView();
        }
      }
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, [fitToView]);

  // Exit inline editing when switching to preview mode or deselecting
  useEffect(() => {
    if (previewMode) {
      setEditingBlockId(null);
    }
  }, [previewMode]);

  useEffect(() => {
    if (editingBlockId && editingBlockId !== selectedBlockId) {
      setEditingBlockId(null);
    }
  }, [editingBlockId, selectedBlockId]);

  useEffect(() => {
    if (editingBlockId && inlineTextareaRef.current) {
      inlineTextareaRef.current.focus();
      const len = inlineTextareaRef.current.value.length;
      inlineTextareaRef.current.setSelectionRange(len, len);
    }
  }, [editingBlockId]);

  // Snap helper in A4 millimeters (aligns handwritten baseline onto ruled/grid lines)
  const snapCoords = useCallback(
    (
      xMm: number,
      yMm: number,
      bypassSnap = false,
      fontSizeMm?: number
    ): { x: number; y: number } => {
      const clampedX = clamp(xMm, 2, A4_WIDTH_MM - 12);
      const clampedY = clamp(yMm, 2, A4_HEIGHT_MM - 6);

      if (!snapToLine || bypassSnap) {
        return { x: roundHalf(clampedX), y: roundHalf(clampedY) };
      }

      const baselineOffset =
        typeof fontSizeMm === 'number'
          ? fontSizeMm * GLYPH_METRICS.baseline
          : 0;

      if (effectivePaperMode === 'liniert') {
        const sp = PAPER_GRID.liniertSpacingMm;
        const targetBaseline = clampedY + baselineOffset;
        const snappedLineY = clamp(
          PAPER_GRID.marginTopMm +
            Math.round((targetBaseline - PAPER_GRID.marginTopMm) / sp) * sp,
          PAPER_GRID.marginTopMm,
          A4_HEIGHT_MM - PAPER_GRID.marginBottomMm
        );
        const nearLeftMargin =
          showMargins && Math.abs(clampedX - PAPER_GRID.marginLeftMm) <= 3.5;
        return {
          x: nearLeftMargin ? PAPER_GRID.marginLeftMm : roundHalf(clampedX),
          y: Number(clamp(snappedLineY - baselineOffset, 2, A4_HEIGHT_MM - 6).toFixed(2)),
        };
      }

      if (effectivePaperMode === 'kariert') {
        const sp = PAPER_GRID.kariertSpacingMm;
        const targetBaseline = clampedY + baselineOffset;
        const snappedLineY = clamp(
          Math.round(targetBaseline / sp) * sp,
          sp,
          A4_HEIGHT_MM - sp
        );
        return {
          x: clamp(Math.round(clampedX / sp) * sp, sp, A4_WIDTH_MM - 15),
          y: Number(clamp(snappedLineY - baselineOffset, 2, A4_HEIGHT_MM - 6).toFixed(2)),
        };
      }

      return { x: roundHalf(clampedX), y: roundHalf(clampedY) };
    },
    [effectivePaperMode, showMargins, snapToLine]
  );

  // Convert screen client coordinates -> exact A4 mm
  const clientToSheetMm = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const sheet = sheetRef.current;
      if (!sheet) return null;
      const rect = sheet.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: ((clientX - rect.left) / rect.width) * A4_WIDTH_MM,
        y: ((clientY - rect.top) / rect.height) * A4_HEIGHT_MM,
      };
    },
    []
  );

  // Wheel zoom (pinch / Ctrl+wheel) & smooth pan
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = vp.getBoundingClientRect();
        const cursorX = e.clientX - rect.left - rect.width / 2;
        const cursorY = e.clientY - rect.top - rect.height / 2;
        const zoomFactor = Math.exp(-e.deltaY * 0.0025);

        setZoom((prevZoom) => {
          const nextZoom = clamp(prevZoom * zoomFactor, MIN_ZOOM, MAX_ZOOM);
          const ratio = nextZoom / prevZoom;
          setPan((prevPan) => ({
            x: cursorX - (cursorX - prevPan.x) * ratio,
            y: cursorY - (cursorY - prevPan.y) * ratio,
          }));
          return nextZoom;
        });
      } else {
        setPan((prev) => ({
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, []);

  // Keyboard shortcuts: Space pan, arrow nudge (0.5mm / 2mm Shift), Delete/Backspace, V/T/H tools
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingElement(e.target)) {
        if (e.key === 'Escape') {
          setEditingBlockId(null);
          (e.target as HTMLElement).blur();
        }
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      if (previewMode) return;

      if (e.key === 'v' || e.key === 'V') {
        setTool('select');
        return;
      }
      if (e.key === 't' || e.key === 'T') {
        setTool('text');
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setTool('pan');
        return;
      }

      if (!selectedBlockId) return;
      const selected = pageBlocks.find((b) => b.id === selectedBlockId);
      if (!selected) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onDeleteBlock(selected.id);
        return;
      }

      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        let dx = 0;
        let dy = 0;
        if (e.key === 'ArrowLeft') dx = -step;
        if (e.key === 'ArrowRight') dx = step;
        if (e.key === 'ArrowUp') dy = -step;
        if (e.key === 'ArrowDown') dy = step;
        onUpdateBlock(selected.id, {
          xMm: roundHalf(clamp(selected.xMm + dx, 0, A4_WIDTH_MM - 10)),
          yMm: roundHalf(clamp(selected.yMm + dy, 0, A4_HEIGHT_MM - 5)),
        });
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [previewMode, selectedBlockId, pageBlocks, onDeleteBlock, onUpdateBlock]);

  // Global pointer move/up for smooth panning and block dragging/resizing
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (panDragRef.current) {
        const d = panDragRef.current;
        setPan({
          x: d.origPanX + (e.clientX - d.startClientX),
          y: d.origPanY + (e.clientY - d.startClientY),
        });
        return;
      }

      if (blockDragRef.current) {
        const d = blockDragRef.current;
        const sheet = sheetRef.current;
        if (!sheet) return;
        const rect = sheet.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const mmPerPxX = A4_WIDTH_MM / rect.width;
        const mmPerPxY = A4_HEIGHT_MM / rect.height;
        const dxMm = (e.clientX - d.startClientX) * mmPerPxX;
        const dyMm = (e.clientY - d.startClientY) * mmPerPxY;

        if (d.mode === 'move') {
          const snapped = snapCoords(
            d.origXMm + dxMm,
            d.origYMm + dyMm,
            e.altKey,
            d.fontSizeMm
          );
          onUpdateBlock(d.blockId, {
            xMm: snapped.x,
            yMm: snapped.y,
          });
        } else if (d.mode === 'resize-e') {
          const maxW = Math.max(18, A4_WIDTH_MM - d.origXMm - 2);
          const nextW = roundHalf(clamp(d.origWidthMm + dxMm, 18, maxW));
          onUpdateBlock(d.blockId, { widthMm: nextW });
        } else if (d.mode === 'resize-s') {
          const maxH = Math.max(6, A4_HEIGHT_MM - d.origYMm - 2);
          const nextH = roundHalf(clamp(d.origHeightMm + dyMm, 6, maxH));
          onUpdateBlock(d.blockId, { heightMm: nextH });
        } else if (d.mode === 'resize-se') {
          const maxW = Math.max(18, A4_WIDTH_MM - d.origXMm - 2);
          const maxH = Math.max(6, A4_HEIGHT_MM - d.origYMm - 2);
          onUpdateBlock(d.blockId, {
            widthMm: roundHalf(clamp(d.origWidthMm + dxMm, 18, maxW)),
            heightMm: roundHalf(clamp(d.origHeightMm + dyMm, 6, maxH)),
          });
        }
      }
    };

    const handlePointerUp = () => {
      if (panDragRef.current) {
        panDragRef.current = null;
        setIsPanning(false);
      }
      if (blockDragRef.current) {
        blockDragRef.current = null;
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [snapCoords, onUpdateBlock]);

  // High-DPI Realistic Ink + Toolpath + Playback Canvas Rendering in Preview Mode
  useEffect(() => {
    if (!previewMode) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scalePxPerMm = clamp(BASE_PX_PER_MM * Math.max(1, zoom) * dpr, 5.5, 10);
    const targetW = Math.round(A4_WIDTH_MM * scalePxPerMm);
    const targetH = Math.round(A4_HEIGHT_MM * scalePxPerMm);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.clearRect(0, 0, targetW, targetH);
    ctx.save();
    ctx.scale(scalePxPerMm, scalePxPerMm);

    const clampedProgress = clamp(playbackProgress, 0, 1);
    const targetLen = clampedProgress * totalStrokeLen;

    // Collect drawable segments up to targetLen
    interface DrawableStroke {
      points: { x: number; y: number }[];
      widthMm: number;
      complete: boolean;
    }

    const drawables: DrawableStroke[] = [];
    let accumulated = 0;
    let activeTip: { x: number; y: number } | null = null;

    if (clampedProgress > 0 && pageStrokes.length > 0) {
      for (let i = 0; i < pageStrokes.length; i++) {
        const stroke = pageStrokes[i];
        const pts = stroke.points;
        if (pts.length === 0) continue;

        const len = strokeLengths[i] ?? 0;
        const widthMm = stroke.widthMm ?? pen.widthMm;

        if (clampedProgress >= 0.9999 || accumulated + len <= targetLen) {
          drawables.push({ points: pts, widthMm, complete: true });
          accumulated += len;
          activeTip = pts[pts.length - 1];
        } else {
          const remaining = Math.max(0, targetLen - accumulated);
          const partial: { x: number; y: number }[] = [pts[0]];
          let segAcc = 0;

          for (let j = 1; j < pts.length; j++) {
            const p0 = pts[j - 1];
            const p1 = pts[j];
            const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            if (segAcc + segLen <= remaining) {
              partial.push(p1);
              segAcc += segLen;
            } else {
              const t = segLen > 1e-6 ? (remaining - segAcc) / segLen : 0;
              const tip = {
                x: p0.x + (p1.x - p0.x) * t,
                y: p0.y + (p1.y - p0.y) * t,
              };
              partial.push(tip);
              activeTip = tip;
              break;
            }
          }

          if (partial.length > 0) {
            if (!activeTip) activeTip = partial[partial.length - 1];
            drawables.push({ points: partial, widthMm, complete: false });
          }
          break;
        }
      }
    }

    // 1. Optional Toolpath Overlay: pen-up rapid travel vectors between strokes
    if (showToolpath && drawables.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(234, 88, 12, 0.5)';
      ctx.lineWidth = 0.22;
      ctx.setLineDash([1.1, 0.9]);
      ctx.lineCap = 'round';

      ctx.beginPath();
      for (let i = 1; i < drawables.length; i++) {
        const prevPts = drawables[i - 1].points;
        const currPts = drawables[i].points;
        const from = prevPts[prevPts.length - 1];
        const to = currPts[0];
        const travel = Math.hypot(to.x - from.x, to.y - from.y);
        if (travel < 0.08) continue;
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
      }
      ctx.stroke();

      // Subtle touchdown/lift micro-markers along rapid moves
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(234, 88, 12, 0.65)';
      for (let i = 0; i < drawables.length; i++) {
        const first = drawables[i].points[0];
        ctx.beginPath();
        ctx.arc(first.x, first.y, 0.24, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Realistic Ink Strokes + Natural Touchdown/Lift-Off Ink Pooling
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = pen.color;
    ctx.fillStyle = pen.color;

    const poolStrength = pen.poolingStrength;

    for (const item of drawables) {
      const pts = item.points;
      const w = item.widthMm;

      // Primary ink stroke pass
      ctx.globalAlpha = pen.opacity;
      ctx.lineWidth = w;
      ctx.beginPath();
      if (pts.length === 1) {
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[0].x + 0.05, pts[0].y);
      } else {
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
      }
      ctx.stroke();

      // Subtle natural ink pooling at stroke start (pen touchdown)
      if (poolStrength > 0) {
        const startPt = pts[0];
        const startR = w * (0.54 + poolStrength * 0.22);
        ctx.globalAlpha = Math.min(1, pen.opacity * (0.24 + poolStrength * 0.34));
        ctx.beginPath();
        ctx.arc(startPt.x, startPt.y, startR, 0, Math.PI * 2);
        ctx.fill();

        // Subtle ink pooling at stroke end (pen lift-off) once stroke finishes
        if (item.complete && pts.length > 1) {
          const endPt = pts[pts.length - 1];
          const endR = w * (0.5 + poolStrength * 0.18);
          ctx.globalAlpha = Math.min(1, pen.opacity * (0.2 + poolStrength * 0.28));
          ctx.beginPath();
          ctx.arc(endPt.x, endPt.y, endR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 3. Animated Pen-Nib Indicator at active tip during playback
    if (activeTip && clampedProgress > 0 && clampedProgress < 0.999) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = pen.color;
      ctx.beginPath();
      ctx.arc(activeTip.x, activeTip.y, 2.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.95;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(activeTip.x, activeTip.y, 1.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pen.color;
      ctx.beginPath();
      ctx.arc(activeTip.x, activeTip.y, 0.78, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }, [
    previewMode,
    zoom,
    pageStrokes,
    strokeLengths,
    totalStrokeLen,
    playbackProgress,
    pen,
    showToolpath,
  ]);

  // Viewport pointer down (middle-mouse or Space/Hand pan)
  const handleViewportPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const shouldPan = e.button === 1 || spacePressed || tool === 'pan';
      if (shouldPan) {
        e.preventDefault();
        panDragRef.current = {
          startClientX: e.clientX,
          startClientY: e.clientY,
          origPanX: pan.x,
          origPanY: pan.y,
        };
        setIsPanning(true);
        return;
      }

      // Clicking outside the sheet deselects block
      if (e.target === viewportRef.current && !previewMode) {
        onSelectBlock(null);
        setEditingBlockId(null);
      }
    },
    [spacePressed, tool, pan.x, pan.y, previewMode, onSelectBlock]
  );

  // Sheet click/double-click to place TextBlocks or deselect
  const spawnBlockAtEvent = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const mm = clientToSheetMm(e.clientX, e.clientY);
      if (!mm) return;
      const snapped = snapCoords(mm.x, mm.y, e.altKey);
      const createdId = onAddBlock(snapped.x, snapped.y, activePage);
      if (typeof createdId === 'string' && createdId.length > 0) {
        onSelectBlock(createdId);
        setEditingBlockId(createdId);
      }
      if (tool === 'text') {
        setTool('select');
      }
    },
    [clientToSheetMm, snapCoords, onAddBlock, activePage, onSelectBlock, tool]
  );

  const handleSheetClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (previewMode || spacePressed || tool === 'pan') return;
      if (tool === 'text') {
        e.stopPropagation();
        spawnBlockAtEvent(e);
      } else {
        onSelectBlock(null);
        setEditingBlockId(null);
      }
    },
    [previewMode, spacePressed, tool, spawnBlockAtEvent, onSelectBlock]
  );

  const handleSheetDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (previewMode || spacePressed || tool === 'pan') return;
      e.stopPropagation();
      spawnBlockAtEvent(e);
    },
    [previewMode, spacePressed, tool, spawnBlockAtEvent]
  );

  const handleSheetMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const mm = clientToSheetMm(e.clientX, e.clientY);
      setHoverMm(mm);
    },
    [clientToSheetMm]
  );

  // Start block move or resize
  const startBlockDrag = useCallback(
    (
      e: React.PointerEvent,
      block: TextBlock,
      mode: DragBlockState['mode'],
      renderedHeightMm: number
    ) => {
      if (previewMode || spacePressed || tool === 'pan' || e.button !== 0) return;
      e.stopPropagation();
      onSelectBlock(block.id);
      if (editingBlockId && editingBlockId !== block.id) {
        setEditingBlockId(null);
      }
      blockDragRef.current = {
        mode,
        blockId: block.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origXMm: block.xMm,
        origYMm: block.yMm,
        origWidthMm: block.widthMm,
        origHeightMm: block.heightMm ?? renderedHeightMm,
        fontSizeMm: block.fontSizeMm,
      };
    },
    [previewMode, spacePressed, tool, onSelectBlock, editingBlockId]
  );

  // Paper ruled/grid lines in exact mm coordinates
  const paperGuidesSvg = useMemo(() => {
    const elements: React.ReactNode[] = [];

    if (effectivePaperMode === 'liniert') {
      const sp = PAPER_GRID.liniertSpacingMm;
      const startY = PAPER_GRID.marginTopMm;
      const endY = A4_HEIGHT_MM - PAPER_GRID.marginBottomMm;
      const paths: string[] = [];
      for (let y = startY; y <= endY + 0.01; y += sp) {
        paths.push(`M0 ${y} L${A4_WIDTH_MM} ${y}`);
      }
      elements.push(
        <path
          key="liniert-lines"
          d={paths.join(' ')}
          fill="none"
          stroke="#c8d6e6"
          strokeWidth={0.22}
        />
      );
    } else if (effectivePaperMode === 'kariert') {
      const sp = PAPER_GRID.kariertSpacingMm;
      const paths: string[] = [];
      for (let x = sp; x < A4_WIDTH_MM; x += sp) {
        paths.push(`M${x} 0 L${x} ${A4_HEIGHT_MM}`);
      }
      for (let y = sp; y < A4_HEIGHT_MM; y += sp) {
        paths.push(`M0 ${y} L${A4_WIDTH_MM} ${y}`);
      }
      elements.push(
        <path
          key="kariert-grid"
          d={paths.join(' ')}
          fill="none"
          stroke="#ced9e6"
          strokeWidth={0.18}
        />
      );
    }

    if (
      showMargins &&
      (effectivePaperMode === 'liniert' ||
        effectivePaperMode === 'kariert' ||
        effectivePaperMode === 'blank')
    ) {
      const leftX = PAPER_GRID.marginLeftMm;
      const rightX = A4_WIDTH_MM - PAPER_GRID.marginRightMm;
      elements.push(
        <line
          key="margin-left"
          x1={leftX}
          y1={0}
          x2={leftX}
          y2={A4_HEIGHT_MM}
          stroke={effectivePaperMode === 'blank' ? '#e5e7eb' : '#e4a3a8'}
          strokeWidth={0.26}
          strokeDasharray={effectivePaperMode === 'blank' ? '1.5 1.5' : undefined}
        />,
        <line
          key="margin-right"
          x1={rightX}
          y1={0}
          x2={rightX}
          y2={A4_HEIGHT_MM}
          stroke={effectivePaperMode === 'blank' ? '#e5e7eb' : '#e4a3a8'}
          strokeWidth={0.26}
          strokeDasharray={effectivePaperMode === 'blank' ? '1.5 1.5' : undefined}
        />
      );
    }

    return elements;
  }, [effectivePaperMode, showMargins]);

  const effectivePanCursor =
    isPanning
      ? 'cursor-grabbing'
      : spacePressed || tool === 'pan'
        ? 'cursor-grab'
        : !previewMode && tool === 'text'
          ? 'cursor-crosshair'
          : 'cursor-default';

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      ref={viewportRef}
      onPointerDown={handleViewportPointerDown}
      className={`studio-canvas-bg relative flex h-full w-full flex-1 items-center justify-center overflow-hidden select-none ${effectivePanCursor}`}
    >
      {/* Top-Left Floating Canvas Tool & Scan Controls HUD */}
      <div className="pointer-events-auto absolute top-3.5 left-3.5 z-20 flex flex-wrap items-center gap-2">
        {!previewMode && (
          <div className="flex items-center gap-0.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 p-1 shadow-[var(--shadow-popover)] backdrop-blur-md">
            <button
              type="button"
              onClick={() => setTool('select')}
              title="Select & Drag (V)"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                tool === 'select'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <MousePointer2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Select</span>
            </button>
            <button
              type="button"
              onClick={() => setTool('text')}
              title="Click A4 paper to place text (T)"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                tool === 'text'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Type className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Place Text</span>
            </button>
            <button
              type="button"
              onClick={() => setTool('pan')}
              title="Pan Canvas (H or hold Space)"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                tool === 'pan'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Hand className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Pan</span>
            </button>
          </div>
        )}

        {/* Worksheet Scan quick opacity & re-crop chip */}
        {effectivePaperMode === 'scan' && scanImageDataUrl && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2.5 py-1.5 shadow-[var(--shadow-popover)] backdrop-blur-md">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              Scan
            </span>
            <input
              type="range"
              min={30}
              max={100}
              value={Math.round(scanOpacity * 100)}
              onChange={(e) => setScanOpacity(Number(e.target.value) / 100)}
              aria-label="Scan image opacity"
              className="studio-slider w-16 cursor-pointer"
            />
            <span className="w-7 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
              {Math.round(scanOpacity * 100)}%
            </span>
            {onRequestReCropScan && (
              <button
                type="button"
                onClick={onRequestReCropScan}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Crop className="h-3 w-3" />
                Re-crop
              </button>
            )}
          </div>
        )}
      </div>

      {/* Top-Right Floating Zoom & Millimeter Coordinate HUD */}
      <div className="pointer-events-auto absolute top-3.5 right-3.5 z-20 flex items-center gap-2">
        {hoverMm && !previewMode && (
          <div className="hidden items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-2.5 py-1.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)] backdrop-blur-md md:flex">
            <span>X {clamp(hoverMm.x, 0, A4_WIDTH_MM).toFixed(1)}mm</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span>Y {clamp(hoverMm.y, 0, A4_HEIGHT_MM).toFixed(1)}mm</span>
          </div>
        )}

        <div className="flex items-center gap-0.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 p-1 shadow-[var(--shadow-popover)] backdrop-blur-md">
          <button
            type="button"
            onClick={() => setZoom((z) => clamp(Number((z - 0.15).toFixed(2)), MIN_ZOOM, MAX_ZOOM))}
            title="Zoom out"
            aria-label="Zoom out"
            className="flex h-6 w-6 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title="Reset zoom to 100%"
            className="min-w-[44px] rounded-lg px-1.5 py-0.5 text-center font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => clamp(Number((z + 0.15).toFixed(2)), MIN_ZOOM, MAX_ZOOM))}
            title="Zoom in"
            aria-label="Zoom in"
            className="flex h-6 w-6 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <div className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={fitToView}
            title="Fit A4 page to view"
            aria-label="Fit to view"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <Maximize className="h-3 w-3" />
            <span className="hidden sm:inline">Fit</span>
          </button>
        </div>
      </div>

      {/* Transformed A4 Paper Stage */}
      <div
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: 'center center',
        }}
        className="will-change-transform"
      >
        <div
          ref={sheetRef}
          onClick={handleSheetClick}
          onDoubleClick={handleSheetDoubleClick}
          onMouseMove={handleSheetMouseMove}
          onMouseLeave={() => setHoverMm(null)}
          style={{
            width: `${SHEET_BASE_W}px`,
            height: `${SHEET_BASE_H}px`,
            boxShadow: 'var(--shadow-sheet)',
          }}
          className="relative overflow-hidden rounded-[2px] border border-black/10 bg-[#fcfcfd] dark:border-white/10"
        >
          {/* Paper Background Layer (exact 210x297mm coordinate space) */}
          <svg
            viewBox={`0 0 ${A4_WIDTH_MM} ${A4_HEIGHT_MM}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <rect
              x={0}
              y={0}
              width={A4_WIDTH_MM}
              height={A4_HEIGHT_MM}
              fill={effectivePaperMode === 'blank' ? '#fdfdfc' : '#fcfcfd'}
            />
            {effectivePaperMode === 'scan' && scanImageDataUrl && (
              <image
                href={scanImageDataUrl}
                x={0}
                y={0}
                width={A4_WIDTH_MM}
                height={A4_HEIGHT_MM}
                preserveAspectRatio="xMidYMid meet"
                opacity={scanOpacity}
              />
            )}
            {paperGuidesSvg}
          </svg>

          {/* Empty State when in Worksheet Scan mode without an uploaded scan */}
          {effectivePaperMode === 'scan' && !scanImageDataUrl && !previewMode && (
            <div className="absolute inset-0 z-10 flex items-center justify-center p-10">
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-w-xs flex-col items-center rounded-2xl border border-dashed border-slate-300 bg-white/90 p-6 text-center shadow-sm backdrop-blur-xs"
              >
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                  <Upload className="h-5 w-5" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  No Worksheet Scan Loaded
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Upload a phone photo or PDF scan and align the 4 corners to flatten it onto this A4 sheet.
                </p>
                {onRequestScanUpload && (
                  <button
                    type="button"
                    onClick={onRequestScanUpload}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-[var(--accent-hover)]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Upload Worksheet Scan
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Strokes Layer: Editor Mode uses crisp live SVG; Preview Mode uses high-DPI realistic ink <canvas> */}
          {previewMode ? (
            <canvas
              ref={previewCanvasRef}
              className="pointer-events-none absolute inset-0 h-full w-full"
            />
          ) : (
            <svg
              viewBox={`0 0 ${A4_WIDTH_MM} ${A4_HEIGHT_MM}`}
              className="pointer-events-none absolute inset-0 h-full w-full"
              aria-label="Live humanized handwriting strokes"
            >
              <g
                fill="none"
                stroke={pen.color}
                strokeWidth={pen.widthMm}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity={pen.opacity}
              >
                {pageStrokes.map((stroke, idx) => {
                  const d = strokeToSvgPathD(stroke.points, 2);
                  if (!d) return null;
                  return (
                    <path
                      key={`${stroke.blockId ?? 's'}-${idx}`}
                      d={d}
                      strokeWidth={stroke.widthMm ?? pen.widthMm}
                    />
                  );
                })}
              </g>
            </svg>
          )}

          {/* Editor Interactive TextBlocks Overlay (completely hidden in previewMode) */}
          {!previewMode &&
            pageBlocks.map((block) => {
              const isSelected = block.id === selectedBlockId;
              const isEditing = block.id === editingBlockId;
              const lineCount = Math.max(1, block.text.split('\n').length);
              const fallbackHeightMm =
                block.heightMm ??
                Math.max(block.lineHeightMm * lineCount, block.fontSizeMm * 1.45, 8);

              const sBounds = blockStrokeBounds.get(block.id);
              const topMm = sBounds
                ? Math.max(0, Math.min(block.yMm, sBounds.minY - 1.5))
                : block.yMm;
              const bottomMm = sBounds
                ? Math.min(
                    A4_HEIGHT_MM,
                    Math.max(block.yMm + fallbackHeightMm, sBounds.maxY + 1.5)
                  )
                : Math.min(A4_HEIGHT_MM, block.yMm + fallbackHeightMm);
              const boxHeightMm = Math.max(6, bottomMm - topMm);

              const leftPct = (block.xMm / A4_WIDTH_MM) * 100;
              const topPct = (topMm / A4_HEIGHT_MM) * 100;
              const widthPct = (block.widthMm / A4_WIDTH_MM) * 100;
              const heightPct = (boxHeightMm / A4_HEIGHT_MM) * 100;

              return (
                <div
                  key={block.id}
                  style={{
                    left: `${leftPct}%`,
                    top: `${topPct}%`,
                    width: `${widthPct}%`,
                    height: `${heightPct}%`,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectBlock(block.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onSelectBlock(block.id);
                    setEditingBlockId(block.id);
                  }}
                  onPointerDown={(e) =>
                    !isEditing && startBlockDrag(e, block, 'move', boxHeightMm)
                  }
                  className={`group absolute rounded-[3px] transition-colors ${
                    isSelected
                      ? 'z-20 border border-blue-500 bg-blue-500/[0.04] ring-1 ring-blue-500/25'
                      : 'z-10 border border-dashed border-transparent hover:border-blue-400/60 hover:bg-blue-500/[0.025]'
                  } ${!isEditing && tool === 'select' && !spacePressed ? 'cursor-move' : ''}`}
                >
                  {/* Empty text placeholder cue */}
                  {block.text.trim().length === 0 && !isEditing && (
                    <div className="pointer-events-none flex h-full items-center px-1.5 text-[10px] italic text-slate-400">
                      Double-click to type…
                    </div>
                  )}

                  {/* Selected Block Top Micro-Bar */}
                  {isSelected && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute -top-6 left-0 flex items-center gap-1 rounded-md border border-blue-500/40 bg-slate-900/92 px-1.5 py-0.5 text-[9.5px] font-medium text-white shadow-sm"
                    >
                      <span className="font-mono text-blue-300">
                        {block.kind ?? 'text'}
                      </span>
                      <span className="text-slate-500">·</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {block.xMm.toFixed(1)},{block.yMm.toFixed(1)}mm
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingBlockId((curr) =>
                            curr === block.id ? null : block.id
                          )
                        }
                        title={isEditing ? 'Finish editing' : 'Edit text inline'}
                        className={`ml-0.5 rounded p-0.5 transition-colors ${
                          isEditing
                            ? 'bg-blue-500 text-white'
                            : 'text-slate-300 hover:bg-white/15 hover:text-white'
                        }`}
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteBlock(block.id)}
                        title="Delete block (Del)"
                        className="rounded p-0.5 text-slate-300 transition-colors hover:bg-red-500/80 hover:text-white"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )}

                  {/* Inline Live Text Editor Popover anchored cleanly below the block */}
                  {isEditing && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="absolute top-full left-0 z-30 mt-1.5 min-w-[200px] w-full max-w-[420px] rounded-lg border border-blue-500/60 bg-white/96 p-1.5 shadow-lg backdrop-blur-sm dark:bg-slate-900/96"
                    >
                      <textarea
                        ref={inlineTextareaRef}
                        value={block.text}
                        onChange={(e) =>
                          onUpdateBlock(block.id, { text: e.target.value })
                        }
                        rows={Math.min(6, Math.max(2, lineCount + 1))}
                        placeholder="Type handwriting text…"
                        className="w-full resize-y rounded bg-transparent px-1.5 py-1 text-xs leading-relaxed text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
                      />
                      <div className="mt-1 flex items-center justify-between border-t border-slate-200/70 pt-1 text-[9.5px] text-slate-500 dark:border-slate-700/70">
                        <span>Live handwriting · Esc to close</span>
                        <button
                          type="button"
                          onClick={() => setEditingBlockId(null)}
                          className="rounded bg-blue-500/15 px-1.5 py-0.5 font-medium text-blue-600 hover:bg-blue-500/25 dark:text-blue-400"
                        >
                          Done
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Resize Handles (Right, Bottom, Bottom-Right Corner) */}
                  {isSelected && !isEditing && (
                    <>
                      <div
                        role="separator"
                        aria-label="Resize width"
                        onPointerDown={(e) =>
                          startBlockDrag(e, block, 'resize-e', boxHeightMm)
                        }
                        className="absolute top-1/2 -right-1.5 z-30 h-5 w-2.5 -translate-y-1/2 cursor-ew-resize rounded-full border border-blue-500 bg-white shadow-xs transition-transform hover:scale-110"
                      />
                      <div
                        role="separator"
                        aria-label="Resize height"
                        onPointerDown={(e) =>
                          startBlockDrag(e, block, 'resize-s', boxHeightMm)
                        }
                        className="absolute -bottom-1.5 left-1/2 z-30 h-2.5 w-5 -translate-x-1/2 cursor-ns-resize rounded-full border border-blue-500 bg-white shadow-xs transition-transform hover:scale-110"
                      />
                      <div
                        role="separator"
                        aria-label="Resize width and height"
                        onPointerDown={(e) =>
                          startBlockDrag(e, block, 'resize-se', boxHeightMm)
                        }
                        className="absolute -right-1.5 -bottom-1.5 z-30 h-3 w-3 cursor-nwse-resize rounded-sm border border-blue-500 bg-white shadow-xs transition-transform hover:scale-115"
                      />
                    </>
                  )}
                </div>
              );
            })}
        </div>
      </div>

      {/* Bottom Floating Dock: Optional PreviewControls + Multi-Page Strip */}
      <div className="pointer-events-none absolute right-4 bottom-3.5 left-4 z-20 flex flex-col items-center gap-2">
        {previewMode && previewControlsSlot && (
          <div className="pointer-events-auto max-w-full">{previewControlsSlot}</div>
        )}

        {/* Multi-Page Pill Switcher */}
        {(() => {
          const totalPages = Math.max(1, pageCount);
          const pageModes: PaperMode[] = Array.from(
            { length: totalPages },
            (_, idx) => pagePaperModes?.[idx] ?? paperMode
          );
          const hasScanPage = pageModes.some((m) => m === 'scan');
          const hasMultipleModes = new Set(pageModes).size > 1;

          const getPagePillLabel = (idx: number, mode: PaperMode): string => {
            const base = `Page ${idx + 1}`;
            if (mode === 'scan') {
              return `${base} · Worksheet`;
            }
            const surfaceName =
              mode === 'liniert'
                ? 'Liniert'
                : mode === 'kariert'
                  ? 'Kariert'
                  : 'Blank';
            if (hasScanPage) {
              return `${base} · External (${surfaceName})`;
            }
            if (hasMultipleModes) {
              return `${base} · ${surfaceName}`;
            }
            return base;
          };

          return (
            <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2 py-1 shadow-[var(--shadow-popover)] backdrop-blur-md">
              {pageModes.map((mode, idx) => {
                const active = idx === activePage;
                const pillLabel = getPagePillLabel(idx, mode);
                return (
                  <div key={idx} className="flex shrink-0 items-center">
                    <button
                      type="button"
                      onClick={() => onChangeActivePage(idx)}
                      className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {pillLabel}
                    </button>
                    {totalPages > 1 && onDeletePage && active && (
                      <button
                        type="button"
                        onClick={() => onDeletePage(idx)}
                        title={`Delete Page ${idx + 1}`}
                        aria-label={`Delete Page ${idx + 1}`}
                        className="-ml-1 mr-0.5 flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}

              <div className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" />

              <button
                type="button"
                onClick={onAddPage}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3 w-3" />
                Add Page
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
