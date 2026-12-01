import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Loader2,
  Maximize2,
  RotateCcw,
  X,
  AlertCircle,
} from 'lucide-react';
import {
  autoDetectDefaultCorners,
  warpImageToA4,
  type Pt,
  type Quad,
} from '../engine/perspective';

export interface PerspectiveCropModalProps {
  isOpen: boolean;
  /** Raw uploaded or previously captured scan image (data URL or object URL) */
  imageSrc: string | null;
  /** Optional initial normalized corners [TL, TR, BR, BL] in 0..1 space */
  initialCorners?: Quad;
  onCancel: () => void;
  /** Called with the flattened 210x297mm A4 JPEG data URL and the normalized corners used */
  onConfirm: (flattenedDataUrl: string, corners: Quad) => void;
}

const CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const;
const CORNER_TITLES = [
  'Top-Left',
  'Top-Right',
  'Bottom-Right',
  'Bottom-Left',
] as const;

const FULL_FRAME_CORNERS: Quad = [
  { x: 0.01, y: 0.01 },
  { x: 0.99, y: 0.01 },
  { x: 0.99, y: 0.99 },
  { x: 0.01, y: 0.99 },
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function bilerp(quad: Quad, u: number, v: number): Pt {
  const topX = quad[0].x + (quad[1].x - quad[0].x) * u;
  const topY = quad[0].y + (quad[1].y - quad[0].y) * u;
  const botX = quad[3].x + (quad[2].x - quad[3].x) * u;
  const botY = quad[3].y + (quad[2].y - quad[3].y) * u;
  return {
    x: topX + (botX - topX) * v,
    y: topY + (botY - topY) * v,
  };
}

export const PerspectiveCropModal: React.FC<PerspectiveCropModalProps> = ({
  isOpen,
  imageSrc,
  initialCorners,
  onCancel,
  onConfirm,
}) => {
  const [corners, setCorners] = useState<Quad>(() =>
    initialCorners
      ? ([
          { ...initialCorners[0] },
          { ...initialCorners[1] },
          { ...initialCorners[2] },
          { ...initialCorners[3] },
        ] as Quad)
      : autoDetectDefaultCorners()
  );
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [isWarping, setIsWarping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Reset corners & state whenever modal opens with a new image
  useEffect(() => {
    if (!isOpen) return;
    setCorners(
      initialCorners
        ? ([
            { ...initialCorners[0] },
            { ...initialCorners[1] },
            { ...initialCorners[2] },
            { ...initialCorners[3] },
          ] as Quad)
        : autoDetectDefaultCorners()
    );
    setActiveIndex(null);
    setHoveredIndex(null);
    setError(null);
    setIsWarping(false);
  }, [isOpen, imageSrc, initialCorners]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isWarping) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isWarping, onCancel]);

  // Draw magnifier loupe when dragging or inspecting a corner
  const focusCornerIdx = activeIndex ?? hoveredIndex;
  useEffect(() => {
    if (!isOpen || focusCornerIdx === null) return;
    const canvas = loupeCanvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = 128;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0b0d11';
    ctx.fillRect(0, 0, size, size);

    const pt = corners[focusCornerIdx];
    const srcX = pt.x * img.naturalWidth;
    const srcY = pt.y * img.naturalHeight;
    const sampleRadius = Math.max(24, Math.min(img.naturalWidth, img.naturalHeight) * 0.055);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      img,
      srcX - sampleRadius,
      srcY - sampleRadius,
      sampleRadius * 2,
      sampleRadius * 2,
      0,
      0,
      size,
      size
    );

    // Subtle pixel crosshair
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size / 2 - 6);
    ctx.moveTo(size / 2, size / 2 + 6);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size / 2 - 6, size / 2);
    ctx.moveTo(size / 2 + 6, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }, [isOpen, focusCornerIdx, corners, naturalSize]);

  const updateCornerFromClientPos = useCallback(
    (index: number, clientX: number, clientY: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const nx = clamp01((clientX - rect.left) / rect.width);
      const ny = clamp01((clientY - rect.top) / rect.height);

      setCorners((prev) => {
        const next: Quad = [
          { ...prev[0] },
          { ...prev[1] },
          { ...prev[2] },
          { ...prev[3] },
        ];
        next[index] = { x: nx, y: ny };
        return next;
      });
      setError(null);
    },
    []
  );

  const handleCornerPointerDown = useCallback(
    (index: number, e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveIndex(index);
      updateCornerFromClientPos(index, e.clientX, e.clientY);
    },
    [updateCornerFromClientPos]
  );

  const handleCornerPointerMove = useCallback(
    (index: number, e: React.PointerEvent<HTMLButtonElement>) => {
      if (activeIndex !== index) return;
      e.preventDefault();
      updateCornerFromClientPos(index, e.clientX, e.clientY);
    },
    [activeIndex, updateCornerFromClientPos]
  );

  const handleCornerPointerUp = useCallback(
    (index: number, e: React.PointerEvent<HTMLButtonElement>) => {
      if (activeIndex !== index) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setActiveIndex(null);
    },
    [activeIndex]
  );

  const handleCornerKeyDown = useCallback(
    (index: number, e: React.KeyboardEvent<HTMLButtonElement>) => {
      const step = e.shiftKey ? 0.02 : 0.004;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;

      e.preventDefault();
      setCorners((prev) => {
        const next: Quad = [
          { ...prev[0] },
          { ...prev[1] },
          { ...prev[2] },
          { ...prev[3] },
        ];
        next[index] = {
          x: clamp01(prev[index].x + dx),
          y: clamp01(prev[index].y + dy),
        };
        return next;
      });
      setError(null);
    },
    []
  );

  const handleResetCorners = useCallback(() => {
    setCorners(autoDetectDefaultCorners());
    setError(null);
  }, []);

  const handleFullFrame = useCallback(() => {
    setCorners([
      { ...FULL_FRAME_CORNERS[0] },
      { ...FULL_FRAME_CORNERS[1] },
      { ...FULL_FRAME_CORNERS[2] },
      { ...FULL_FRAME_CORNERS[3] },
    ]);
    setError(null);
  }, []);

  const handleConfirm = useCallback(() => {
    const img = imgRef.current;
    if (!img || !img.complete || img.naturalWidth === 0) {
      setError('Image is still loading. Please wait a moment and try again.');
      return;
    }

    setIsWarping(true);
    setError(null);

    // Yield one frame so the loading spinner paints cleanly on large phone photos
    requestAnimationFrame(() => {
      try {
        const flattened = warpImageToA4(img, corners, 1240, 1754);
        setIsWarping(false);
        onConfirm(flattened, corners);
      } catch (err) {
        setIsWarping(false);
        setError(
          err instanceof Error
            ? err.message
            : 'Could not warp quad. Make sure the 4 corners form a valid convex A4 sheet.'
        );
      }
    });
  }, [corners, onConfirm]);

  if (!isOpen || !imageSrc) return null;

  // Build SVG coordinates in 0..1000 normalized space
  const pts1000 = corners.map((c) => ({ x: c.x * 1000, y: c.y * 1000 }));
  const polygonPoints = pts1000.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const outerMaskPath = `M0 0 H1000 V1000 H0 Z M${pts1000[0].x.toFixed(1)} ${pts1000[0].y.toFixed(1)} L${pts1000[1].x.toFixed(1)} ${pts1000[1].y.toFixed(1)} L${pts1000[2].x.toFixed(1)} ${pts1000[2].y.toFixed(1)} L${pts1000[3].x.toFixed(1)} ${pts1000[3].y.toFixed(1)} Z`;

  // Subtle internal perspective alignment grid (thirds horizontally, quarters vertically)
  const gridLines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (const u of [0.3333, 0.6667]) {
    const a = bilerp(corners, u, 0);
    const b = bilerp(corners, u, 1);
    gridLines.push({ x1: a.x * 1000, y1: a.y * 1000, x2: b.x * 1000, y2: b.y * 1000 });
  }
  for (const v of [0.25, 0.5, 0.75]) {
    const a = bilerp(corners, 0, v);
    const b = bilerp(corners, 1, v);
    gridLines.push({ x1: a.x * 1000, y1: a.y * 1000, x2: b.x * 1000, y2: b.y * 1000 });
  }

  // Place magnifier loupe on the side opposite to the active corner
  const loupeOnRight =
    focusCornerIdx !== null ? corners[focusCornerIdx].x < 0.5 : true;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-label="4-Corner Perspective Crop to A4"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-popover)]">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
              <Crop className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                4-Corner Perspective Crop
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Drag the 4 numbered corners onto the worksheet edges to flatten into exact 210 × 297 mm A4.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isWarping}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            aria-label="Close crop modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Interactive Image + Quad Stage */}
        <div className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden bg-[#0c0e13] p-6 select-none">
          <div
            ref={stageRef}
            className="relative inline-block max-h-[60vh] max-w-full leading-none shadow-2xl"
          >
            <img
              ref={imgRef}
              src={imageSrc}
              alt="Uploaded worksheet scan"
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
              }}
              className="block max-h-[60vh] max-w-full rounded-[2px] object-contain"
            />

            {/* Cyan/Blue Quad Overlay & Dimmed Exterior */}
            <svg
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
            >
              <path
                d={outerMaskPath}
                fill="rgba(7, 10, 16, 0.56)"
                fillRule="evenodd"
              />
              <polygon
                points={polygonPoints}
                fill="rgba(56, 189, 248, 0.13)"
                stroke="#38bdf8"
                strokeWidth="3"
                vectorEffect="non-scaling-stroke"
              />
              {gridLines.map((line, i) => (
                <line
                  key={i}
                  x1={line.x1}
                  y1={line.y1}
                  x2={line.x2}
                  y2={line.y2}
                  stroke="rgba(56, 189, 248, 0.35)"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>

            {/* 4 Draggable Numbered Corner Handles */}
            {corners.map((corner, idx) => {
              const isActive = activeIndex === idx;
              return (
                <button
                  key={CORNER_LABELS[idx]}
                  type="button"
                  title={`${idx + 1} · ${CORNER_TITLES[idx]} (drag or use arrow keys)`}
                  aria-label={`Corner ${idx + 1} ${CORNER_TITLES[idx]}`}
                  onPointerDown={(e) => handleCornerPointerDown(idx, e)}
                  onPointerMove={(e) => handleCornerPointerMove(idx, e)}
                  onPointerUp={(e) => handleCornerPointerUp(idx, e)}
                  onPointerCancel={(e) => handleCornerPointerUp(idx, e)}
                  onPointerEnter={() => setHoveredIndex(idx)}
                  onPointerLeave={() =>
                    setHoveredIndex((curr) => (curr === idx ? null : curr))
                  }
                  onKeyDown={(e) => handleCornerKeyDown(idx, e)}
                  style={{
                    left: `${corner.x * 100}%`,
                    top: `${corner.y * 100}%`,
                  }}
                  className={`group absolute z-10 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full focus:outline-none ${
                    isActive ? 'z-20 cursor-grabbing' : 'cursor-grab'
                  }`}
                >
                  {/* Generous invisible hit area */}
                  <span className="flex h-10 w-10 items-center justify-center rounded-full">
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full border-2 border-white text-[10px] font-bold tracking-tight shadow-md transition-transform ${
                        isActive
                          ? 'scale-115 bg-sky-400 text-slate-950 ring-4 ring-sky-400/35'
                          : 'bg-sky-500 text-white group-hover:scale-110 group-focus-visible:ring-4 group-focus-visible:ring-sky-400/50'
                      }`}
                    >
                      {idx + 1}
                    </span>
                  </span>
                  <span
                    className={`pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-medium shadow-sm ${
                      idx < 2 ? '-top-5' : '-bottom-5'
                    } ${
                      isActive
                        ? 'bg-sky-400 text-slate-950'
                        : 'bg-slate-900/85 text-sky-200'
                    }`}
                  >
                    {CORNER_LABELS[idx]}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Magnifier Loupe */}
          {focusCornerIdx !== null && (
            <div
              className={`pointer-events-none absolute top-4 z-30 flex flex-col items-center gap-1 rounded-xl border border-sky-400/50 bg-[#0b0d11]/90 p-1.5 shadow-xl backdrop-blur-sm ${
                loupeOnRight ? 'right-4' : 'left-4'
              }`}
            >
              <canvas
                ref={loupeCanvasRef}
                className="h-28 w-28 rounded-lg border border-white/10"
              />
              <div className="flex w-full items-center justify-between px-1 font-mono text-[10px] text-sky-300">
                <span>
                  #{focusCornerIdx + 1} {CORNER_LABELS[focusCornerIdx]}
                </span>
                <span>
                  {(corners[focusCornerIdx].x * 100).toFixed(1)}%,{' '}
                  {(corners[focusCornerIdx].y * 100).toFixed(1)}%
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Coordinate Readout & Error Strip */}
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-5 py-2.5">
          {error ? (
            <div className="flex items-center gap-2 rounded-lg bg-[var(--danger-soft)] px-3 py-1.5 text-xs text-[var(--danger)]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <div className="flex flex-wrap items-center gap-2 font-mono">
                {corners.map((c, idx) => (
                  <span
                    key={CORNER_LABELS[idx]}
                    className={`rounded border px-1.5 py-0.5 transition-colors ${
                      activeIndex === idx || hoveredIndex === idx
                        ? 'border-sky-500/50 bg-sky-500/10 text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="font-semibold text-sky-500">
                      {CORNER_LABELS[idx]}
                    </span>{' '}
                    {(c.x * 100).toFixed(0)}%,{(c.y * 100).toFixed(0)}%
                  </span>
                ))}
              </div>
              <div className="font-mono text-[11px] text-[var(--text-muted)]">
                {naturalSize ? `${naturalSize.w}×${naturalSize.h}px → ` : ''}
                A4 210×297 mm (1240×1754px)
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetCorners}
              disabled={isWarping}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Corners
            </button>
            <button
              type="button"
              onClick={handleFullFrame}
              disabled={isWarping}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Full Frame
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isWarping}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={isWarping || !naturalSize}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-fg)] shadow-sm transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {isWarping ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Flattening to A4…
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Flatten to A4
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
