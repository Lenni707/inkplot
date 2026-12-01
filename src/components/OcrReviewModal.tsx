import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Box,
  Eye,
  EyeOff,
  FileScan,
  FileText,
  Plus,
  ShieldCheck,
  Sigma,
  SlidersHorizontal,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  type OcrItem,
  type OcrResult,
  type TargetSheet,
} from '../engine/types';

export interface OcrReviewModalProps {
  isOpen: boolean;
  ocrResult: OcrResult | null;
  scanImageDataUrl?: string;
  onCancel: () => void;
  onApprove: (editedOcr: OcrResult) => void;
}

type BoxTuple = [number, number, number, number];

function clampBoxCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, Math.round(value)));
}

function formatBoxMm(box: BoxTuple): string {
  const [ymin, xmin, ymax, xmax] = box;
  const wMm = Math.max(0, Math.round(((xmax - xmin) / 1000) * A4_WIDTH_MM));
  const hMm = Math.max(0, Math.round(((ymax - ymin) / 1000) * A4_HEIGHT_MM));
  return `${wMm}×${hMm} mm`;
}

function nextItemId(items: OcrItem[]): string {
  let maxNum = 0;
  for (const item of items) {
    const match = item.id.match(/^\d+/);
    if (match) {
      const n = Number.parseInt(match[0], 10);
      if (Number.isFinite(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }
  return String(maxNum + 1);
}

function resolveTargetSheet(item: OcrItem): TargetSheet {
  if (item.targetSheet === 'worksheet' || item.targetSheet === 'external') {
    return item.targetSheet;
  }
  return item.box_2d ? 'worksheet' : 'external';
}

export const OcrReviewModal: React.FC<OcrReviewModalProps> = ({
  isOpen,
  ocrResult,
  scanImageDataUrl,
  onCancel,
  onApprove,
}) => {
  const [title, setTitle] = useState('');
  const [items, setItems] = useState<OcrItem[]>([]);
  const [editingBoxKey, setEditingBoxKey] = useState<number | null>(null);
  const [showScanPreview, setShowScanPreview] = useState(Boolean(scanImageDataUrl));
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen || !ocrResult) return;
    setTitle(ocrResult.title ?? '');
    setItems(
      ocrResult.items.map((item) => ({
        id: item.id,
        question: item.question,
        box_2d: item.box_2d ? ([...item.box_2d] as BoxTuple) : null,
        kind: item.kind === 'math' ? 'math' : 'text',
        targetSheet: resolveTargetSheet(item),
        placementReason: item.placementReason?.trim() || undefined,
      })),
    );
    setEditingBoxKey(null);
    setShowScanPreview(Boolean(scanImageDataUrl));
  }, [isOpen, ocrResult, scanImageDataUrl]);

  const validItems = items.filter((item) => item.question.trim().length > 0);
  const canApprove = validItems.length > 0;
  const worksheetCount = validItems.filter(
    (item) => resolveTargetSheet(item) === 'worksheet',
  ).length;
  const externalCount = validItems.filter(
    (item) => resolveTargetSheet(item) === 'external',
  ).length;
  const mathCount = validItems.filter((item) => item.kind === 'math').length;

  const handleApprove = useCallback(() => {
    const nonEmpty = items.filter((item) => item.question.trim().length > 0);
    if (nonEmpty.length === 0) return;
    const cleanedItems: OcrItem[] = nonEmpty.map((item, idx) => {
      let normalizedBox: BoxTuple | null = null;
      if (item.box_2d) {
        const y0 = clampBoxCoord(item.box_2d[0]);
        const x0 = clampBoxCoord(item.box_2d[1]);
        const y1 = clampBoxCoord(item.box_2d[2]);
        const x1 = clampBoxCoord(item.box_2d[3]);
        normalizedBox = [
          Math.min(y0, y1),
          Math.min(x0, x1),
          Math.max(y0, y1),
          Math.max(x0, x1),
        ];
      }
      return {
        id: item.id.trim() || String(idx + 1),
        question: item.question.trim(),
        box_2d: normalizedBox,
        kind: item.kind === 'math' ? 'math' : 'text',
        targetSheet: resolveTargetSheet(item),
        placementReason: item.placementReason?.trim() || undefined,
      };
    });

    onApprove({
      title: title.trim() || 'Worksheet',
      items: cleanedItems,
    });
  }, [items, title, onApprove]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canApprove) {
        e.preventDefault();
        handleApprove();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, canApprove, onCancel, handleApprove]);

  if (!isOpen || !ocrResult) return null;

  const updateItem = (index: number, patch: Partial<OcrItem>) => {
    setItems((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    );
  };

  const updateBoxCoord = (index: number, coordIdx: 0 | 1 | 2 | 3, rawValue: string) => {
    const numeric = Number.parseInt(rawValue, 10);
    const val = Number.isNaN(numeric) ? 0 : clampBoxCoord(numeric);
    setItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const current: BoxTuple = item.box_2d
          ? ([...item.box_2d] as BoxTuple)
          : [200, 120, 260, 880];
        current[coordIdx] = val;
        return { ...item, box_2d: current };
      }),
    );
  };

  const handleDeleteItem = (index: number) => {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
    setEditingBoxKey((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
  };

  const handleAddItem = () => {
    setItems((prev) => [
      ...prev,
      {
        id: nextItemId(prev),
        question: '',
        box_2d: null,
        kind: 'text',
        targetSheet: 'external',
        placementReason: 'added manually',
      },
    ]);
  };

  const handleToggleDefaultBox = (index: number) => {
    const target = items[index];
    if (!target) return;
    if (target.box_2d) {
      updateItem(index, { box_2d: null });
      if (editingBoxKey === index) setEditingBoxKey(null);
    } else {
      const yBase = Math.min(860, 160 + index * 95);
      updateItem(index, { box_2d: [yBase, 110, Math.min(950, yBase + 65), 890] });
      setEditingBoxKey(index);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      style={{ backgroundColor: 'rgba(10, 12, 18, 0.56)', backdropFilter: 'blur(3px)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocr-review-modal-title"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-popover)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-5 py-3.5"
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
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="ocr-review-modal-title"
                className="truncate text-sm font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                Review Stage 1 OCR before Gemini
              </h2>
              <p className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--success)' }} />
                <span>Only the edited text below is sent to Gemini — scan stays local.</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {scanImageDataUrl && (
              <button
                type="button"
                onClick={() => setShowScanPreview((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: showScanPreview
                    ? 'var(--bg-surface-active)'
                    : 'var(--bg-surface-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {showScanPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                <span>{showScanPreview ? 'Hide Scan' : 'Show Scan'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel OCR review"
              className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Optional Scan Overlay Preview */}
          {scanImageDataUrl && showScanPreview && (
            <div
              className="hidden w-64 shrink-0 flex-col border-r p-3.5 md:flex"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-surface-subtle)',
              }}
            >
              <div className="mb-2 flex items-center justify-between">
                <span
                  className="text-[11px] font-medium uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  A4 Scan &amp; Boxes
                </span>
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  0–1000
                </span>
              </div>
              <div
                className="relative w-full overflow-hidden rounded-md border"
                style={{
                  aspectRatio: `${A4_WIDTH_MM} / ${A4_HEIGHT_MM}`,
                  borderColor: 'var(--border-default)',
                  backgroundColor: '#ffffff',
                }}
              >
                <img
                  src={scanImageDataUrl}
                  alt="Flattened A4 worksheet scan"
                  className="h-full w-full object-cover"
                />
                {items.map((item, idx) => {
                  if (!item.box_2d) return null;
                  const [ymin, xmin, ymax, xmax] = item.box_2d;
                  const top = `${(ymin / 1000) * 100}%`;
                  const left = `${(xmin / 1000) * 100}%`;
                  const height = `${Math.max(1.5, ((ymax - ymin) / 1000) * 100)}%`;
                  const width = `${Math.max(2, ((xmax - xmin) / 1000) * 100)}%`;
                  const isHighlighted = hoveredIndex === idx || editingBoxKey === idx;
                  const isExternal = resolveTargetSheet(item) === 'external';
                  return (
                    <div
                      key={`${item.id}-${idx}`}
                      className={`pointer-events-none absolute rounded-[2px] border transition-all ${isExternal ? 'border-dashed' : ''}`}
                      style={{
                        top,
                        left,
                        width,
                        height,
                        borderColor: isExternal
                          ? isHighlighted
                            ? 'var(--success)'
                            : 'rgba(22, 163, 74, 0.7)'
                          : isHighlighted
                            ? 'var(--accent)'
                            : 'rgba(37, 87, 214, 0.7)',
                        backgroundColor: isExternal
                          ? isHighlighted
                            ? 'rgba(22, 163, 74, 0.2)'
                            : 'rgba(22, 163, 74, 0.08)'
                          : isHighlighted
                            ? 'rgba(37, 87, 214, 0.22)'
                            : 'rgba(37, 87, 214, 0.1)',
                      }}
                    >
                      <span
                        className="absolute -top-3.5 left-0 rounded px-1 font-mono text-[9px] font-semibold leading-tight"
                        style={{
                          backgroundColor: isExternal
                            ? 'var(--success)'
                            : 'var(--accent)',
                          color: 'var(--accent-fg)',
                        }}
                      >
                        {item.id || idx + 1}
                        {isExternal ? ' · Ext' : ' · WS'}
                        {item.kind === 'math' ? ' · ∑' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div
                className="mt-2 flex flex-wrap items-center gap-2 text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                <span className="inline-flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: 'var(--accent)' }}
                  />
                  <span>WS ({worksheetCount})</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: 'var(--success)' }}
                  />
                  <span>Ext ({externalCount})</span>
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Hover any question to highlight its box. Flip Worksheet ↔ External to override placement.
              </p>
            </div>
          )}

          {/* Main Editable List */}
          <div className="flex-1 overflow-y-auto px-5 py-4">
            {/* Worksheet Title */}
            <div className="mb-4">
              <label
                htmlFor="ocr-worksheet-title"
                className="mb-1.5 block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Worksheet Title
              </label>
              <input
                id="ocr-worksheet-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Biologie Arbeitsblatt — Zellatmung"
                className="w-full rounded-lg border px-3 py-2 text-sm font-medium outline-none transition-colors focus:ring-2"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {/* Items header */}
            <div className="mb-2.5 flex items-center justify-between">
              <span
                className="text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Extracted Questions ({items.length})
              </span>
              <button
                type="button"
                onClick={handleAddItem}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Question</span>
              </button>
            </div>

            {/* Items list */}
            {items.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center rounded-lg border border-dashed px-4 py-8 text-center"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface-subtle)',
                }}
              >
                <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No questions extracted yet.
                </p>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Add a question manually below or cancel to re-run Stage 1.
                </p>
                <button
                  type="button"
                  onClick={handleAddItem}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Question</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {items.map((item, idx) => {
                  const isEditingBox = editingBoxKey === idx;
                  const itemKind: 'text' | 'math' =
                    item.kind === 'math' ? 'math' : 'text';
                  const itemTarget: TargetSheet = resolveTargetSheet(item);
                  return (
                    <div
                      key={idx}
                      onMouseEnter={() => setHoveredIndex(idx)}
                      onMouseLeave={() => setHoveredIndex((cur) => (cur === idx ? null : cur))}
                      className="rounded-lg border p-3 transition-colors"
                      style={{
                        borderColor:
                          hoveredIndex === idx
                            ? 'var(--border-strong)'
                            : 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-surface-subtle)',
                      }}
                    >
                      {/* Row Top: ID + Kind Toggle + Placement Toggle + Box Badge + Controls */}
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex items-center gap-1">
                            <span
                              className="text-[11px] font-medium"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              ID
                            </span>
                            <input
                              type="text"
                              value={item.id}
                              onChange={(e) => updateItem(idx, { id: e.target.value })}
                              aria-label={`Question ${idx + 1} ID`}
                              className="w-14 rounded border px-1.5 py-0.5 font-mono text-xs font-semibold outline-none"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          </div>

                          {/* Text / Math Toggle Pill */}
                          <div
                            className="inline-flex items-center rounded-md border p-0.5"
                            style={{
                              borderColor: 'var(--border-default)',
                              backgroundColor: 'var(--bg-surface)',
                            }}
                            role="group"
                            aria-label={`Question ${item.id || idx + 1} type`}
                          >
                            <button
                              type="button"
                              onClick={() => updateItem(idx, { kind: 'text' })}
                              aria-pressed={itemKind === 'text'}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              style={{
                                backgroundColor:
                                  itemKind === 'text'
                                    ? 'var(--bg-surface-active)'
                                    : 'transparent',
                                color:
                                  itemKind === 'text'
                                    ? 'var(--text-primary)'
                                    : 'var(--text-muted)',
                              }}
                              title="Standard text question"
                            >
                              <Type className="h-3 w-3 shrink-0" />
                              <span>Text</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => updateItem(idx, { kind: 'math' })}
                              aria-pressed={itemKind === 'math'}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              style={{
                                backgroundColor:
                                  itemKind === 'math'
                                    ? 'var(--warning-soft)'
                                    : 'transparent',
                                color:
                                  itemKind === 'math'
                                    ? 'var(--warning)'
                                    : 'var(--text-muted)',
                              }}
                              title="Math item — solved step-by-step by Gemini & protected in Stage 3"
                            >
                              <Sigma className="h-3 w-3 shrink-0" />
                              <span>Math</span>
                            </button>
                          </div>

                          {/* Worksheet / External Target Sheet Toggle Pill */}
                          <div
                            className="inline-flex items-center rounded-md border p-0.5"
                            style={{
                              borderColor: 'var(--border-default)',
                              backgroundColor: 'var(--bg-surface)',
                            }}
                            role="group"
                            aria-label={`Question ${item.id || idx + 1} target sheet`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                updateItem(idx, { targetSheet: 'worksheet' })
                              }
                              aria-pressed={itemTarget === 'worksheet'}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              style={{
                                backgroundColor:
                                  itemTarget === 'worksheet'
                                    ? 'var(--accent-soft)'
                                    : 'transparent',
                                color:
                                  itemTarget === 'worksheet'
                                    ? 'var(--accent)'
                                    : 'var(--text-muted)',
                              }}
                              title="Place handwritten answer inside the worksheet blank (Page 1)"
                            >
                              <FileScan className="h-3 w-3 shrink-0" />
                              <span>Worksheet</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateItem(idx, { targetSheet: 'external' })
                              }
                              aria-pressed={itemTarget === 'external'}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors"
                              style={{
                                backgroundColor:
                                  itemTarget === 'external'
                                    ? 'var(--success-soft)'
                                    : 'transparent',
                                color:
                                  itemTarget === 'external'
                                    ? 'var(--success)'
                                    : 'var(--text-muted)',
                              }}
                              title="Write answer on synced external Liniert/Kariert sheet"
                            >
                              <FileText className="h-3 w-3 shrink-0" />
                              <span>External</span>
                            </button>
                          </div>

                          {item.placementReason && (
                            <span
                              className="inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-medium"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-muted)',
                              }}
                              title="Stage 1 placement reason"
                            >
                              {item.placementReason}
                            </span>
                          )}

                          {/* box_2d Badge */}
                          {item.box_2d ? (
                            <span
                              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px]"
                              style={{
                                borderColor: 'var(--border-default)',
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                              title="Normalized [ymin, xmin, ymax, xmax] in 0..1000 space"
                            >
                              <Box className="h-3 w-3 shrink-0" />
                              <span>
                                [{item.box_2d.join(', ')}]
                              </span>
                              <span
                                className="opacity-75"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                · {formatBoxMm(item.box_2d)}
                              </span>
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px]"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              <Box className="h-3 w-3 shrink-0" />
                              <span>box_2d: null</span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          {item.box_2d ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingBoxKey((cur) => (cur === idx ? null : idx))
                                }
                                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors"
                                style={{
                                  backgroundColor: isEditingBox
                                    ? 'var(--bg-surface-active)'
                                    : 'transparent',
                                  color: 'var(--text-secondary)',
                                }}
                                title="Adjust normalized box_2d coordinates"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>{isEditingBox ? 'Hide Box' : 'Adjust'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleDefaultBox(idx)}
                                className="rounded px-2 py-1 text-[11px] font-medium transition-colors"
                                style={{ color: 'var(--text-muted)' }}
                                title="Clear box_2d (set to null)"
                              >
                                Clear Box
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleDefaultBox(idx)}
                              className="rounded px-2 py-1 text-[11px] font-medium transition-colors"
                              style={{ color: 'var(--accent)' }}
                            >
                              + Set Box
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleDeleteItem(idx)}
                            aria-label={`Delete question ${item.id || idx + 1}`}
                            className="flex h-6 w-6 items-center justify-center rounded transition-colors"
                            style={{ color: 'var(--danger)' }}
                            title="Delete item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Question Textarea */}
                      <textarea
                        value={item.question}
                        onChange={(e) => updateItem(idx, { question: e.target.value })}
                        rows={2}
                        placeholder="Enter or fix the extracted question text..."
                        className="w-full resize-y rounded-md border px-2.5 py-2 text-xs leading-relaxed outline-none"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                      />

                      {/* Inline Box Coordinate Editor */}
                      {isEditingBox && item.box_2d && (
                        <div
                          className="mt-2.5 grid grid-cols-4 gap-2 rounded-md border p-2.5"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            backgroundColor: 'var(--bg-surface)',
                          }}
                        >
                          {(
                            [
                              { label: 'ymin', idx: 0 },
                              { label: 'xmin', idx: 1 },
                              { label: 'ymax', idx: 2 },
                              { label: 'xmax', idx: 3 },
                            ] as const
                          ).map((field) => (
                            <label key={field.label} className="block">
                              <span
                                className="mb-1 block font-mono text-[10px] uppercase"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {field.label}
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={1000}
                                value={item.box_2d?.[field.idx] ?? 0}
                                onChange={(e) =>
                                  updateBoxCoord(idx, field.idx, e.target.value)
                                }
                                className="w-full rounded border px-2 py-1 font-mono text-xs outline-none"
                                style={{
                                  backgroundColor: 'var(--bg-surface-subtle)',
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--text-primary)',
                                }}
                              />
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-surface-subtle)',
          }}
        >
          <div className="space-y-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            <div>
              {canApprove ? (
                <span>
                  <strong style={{ color: 'var(--accent)' }}>{worksheetCount}</strong>{' '}
                  Worksheet ·{' '}
                  <strong style={{ color: 'var(--success)' }}>{externalCount}</strong>{' '}
                  External ·{' '}
                  <strong
                    style={{
                      color: mathCount > 0 ? 'var(--warning)' : 'var(--text-primary)',
                    }}
                  >
                    {mathCount}
                  </strong>{' '}
                  Math
                </span>
              ) : (
                <span style={{ color: 'var(--danger)' }}>
                  Add at least one non-empty question to continue.
                </span>
              )}
            </div>
            <p className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <Sigma className="h-3 w-3 shrink-0" style={{ color: 'var(--warning)' }} />
              <span>
                <strong style={{ color: 'var(--text-secondary)' }}>Math</strong> items are solved
                step-by-step by Gemini and protected from wording changes in Stage 3.
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--border-default)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApprove}
              disabled={!canApprove}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              <span>Approve &amp; Solve with Gemini</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OcrReviewModal;
