import React, { useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ChevronDown,
  ChevronRight,
  Copy,
  Dices,
  Download,
  PanelRightClose,
  PanelRightOpen,
  Printer,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Type,
  Underline,
} from 'lucide-react';
import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  DEFAULT_HUMANIZER_SETTINGS,
  PAPER_GRID,
  type HumanizerSettings,
  type TextBlock,
  type TextBlockAlign,
  type TextBlockKind,
} from '../engine/types';
import type { HumanizeStats } from '../engine/humanizer';

export interface InspectorSidebarProps {
  selectedBlock: TextBlock | null;
  onUpdateBlock: (id: string, patch: Partial<TextBlock>) => void;
  onDuplicateBlock: (id: string) => void;
  onDeleteBlock: (id: string) => void;
  humanizer: HumanizerSettings;
  onChangeHumanizer: (patch: Partial<HumanizerSettings>) => void;
  onResetHumanizer?: () => void;
  stats: HumanizeStats;
  /** Called when user clicks Export .svg; receives whether paper guides/scan should be included */
  onExportSvg: (includePaperGuides: boolean) => void;
  /** Optional controlled collapsed state */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

const KIND_META: Record<
  TextBlockKind,
  { label: string; className: string }
> = {
  text: {
    label: 'Text',
    className:
      'bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
  },
  title: {
    label: 'Title',
    className:
      'bg-[var(--accent-soft)] text-[var(--accent)] border-blue-500/25',
  },
  date: {
    label: 'Date',
    className:
      'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
  },
  task: {
    label: 'Task',
    className:
      'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25',
  },
  bullet: {
    label: 'Bullet',
    className:
      'bg-violet-500/12 text-violet-600 dark:text-violet-400 border-violet-500/25',
  },
  'margin-note': {
    label: 'Margin Note',
    className:
      'bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25',
  },
};

const BLOCK_KINDS: TextBlockKind[] = [
  'text',
  'title',
  'date',
  'task',
  'bullet',
  'margin-note',
];

function formatMm(mm: number): string {
  if (mm >= 1000) {
    return `${(mm / 1000).toFixed(2)} m`;
  }
  return `${Math.round(mm)} mm`;
}

interface SliderRowProps {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  onChange: (value: number) => void;
}

const SliderRow: React.FC<SliderRowProps> = ({
  label,
  hint,
  value,
  min,
  max,
  step,
  displayValue,
  onChange,
}) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-baseline gap-1.5 min-w-0">
        <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
          {label}
        </span>
        {hint && (
          <span className="truncate text-[10px] text-[var(--text-muted)]">
            {hint}
          </span>
        )}
      </div>
      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-primary)]">
        {displayValue}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="studio-slider w-full cursor-pointer"
    />
  </div>
);

interface SectionHeaderProps {
  icon: React.ReactNode;
  title: string;
  open: boolean;
  onToggle: () => void;
  rightSlot?: React.ReactNode;
}

const SectionHeader: React.FC<SectionHeaderProps> = ({
  icon,
  title,
  open,
  onToggle,
  rightSlot,
}) => (
  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
    <button
      type="button"
      onClick={onToggle}
      className="flex flex-1 items-center gap-1.5 text-left text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    >
      {open ? (
        <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
      ) : (
        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
      )}
      <span className="text-[var(--text-muted)]">{icon}</span>
      <span>{title}</span>
    </button>
    {rightSlot}
  </div>
);

export const InspectorSidebar: React.FC<InspectorSidebarProps> = ({
  selectedBlock,
  onUpdateBlock,
  onDuplicateBlock,
  onDeleteBlock,
  humanizer,
  onChangeHumanizer,
  onResetHumanizer,
  stats,
  onExportSvg,
  collapsed: controlledCollapsed,
  onToggleCollapse,
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const [blockOpen, setBlockOpen] = useState(true);
  const [humanizerOpen, setHumanizerOpen] = useState(true);
  const [outputOpen, setOutputOpen] = useState(true);
  const [includePaperGuides, setIncludePaperGuides] = useState(false);

  const isCollapsed = controlledCollapsed ?? internalCollapsed;
  const handleToggleCollapse = () => {
    if (onToggleCollapse) {
      onToggleCollapse();
    } else {
      setInternalCollapsed((prev) => !prev);
    }
  };

  const handleRerollSeed = () => {
    const nextSeed = Math.floor(1 + Math.random() * 99999);
    onChangeHumanizer({ seed: nextSeed });
  };

  const handleResetHumanizer = () => {
    if (onResetHumanizer) {
      onResetHumanizer();
    } else {
      onChangeHumanizer({ ...DEFAULT_HUMANIZER_SETTINGS });
    }
  };

  if (isCollapsed) {
    return (
      <aside
        aria-label="Inspector collapsed"
        className="flex h-full w-10 shrink-0 flex-col items-center border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2.5"
      >
        <button
          type="button"
          onClick={handleToggleCollapse}
          title="Expand Inspector"
          aria-label="Expand Inspector"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
        >
          <PanelRightOpen className="h-4 w-4" />
        </button>
        <div className="mt-4 flex flex-col items-center gap-3 text-[var(--text-muted)]">
          <span
            title="Selected Block"
            className={`h-1.5 w-1.5 rounded-full ${
              selectedBlock ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
            }`}
          />
        </div>
      </aside>
    );
  }

  const blockKind: TextBlockKind = selectedBlock?.kind ?? 'text';
  const kindStyle = KIND_META[blockKind];
  const blockAlign: TextBlockAlign = selectedBlock?.align ?? 'left';

  return (
    <aside
      aria-label="Inspector Sidebar"
      className="flex h-full w-[296px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      {/* Inspector Top Header */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <span className="text-xs font-semibold tracking-tight text-[var(--text-primary)]">
          Inspector
        </span>
        <button
          type="button"
          onClick={handleToggleCollapse}
          title="Collapse Inspector"
          aria-label="Collapse Inspector"
          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
        {/* 1. Selected Text Block Section */}
        <section>
          <SectionHeader
            icon={<Type className="h-3.5 w-3.5" />}
            title="Selected Block"
            open={blockOpen}
            onToggle={() => setBlockOpen((v) => !v)}
            rightSlot={
              selectedBlock ? (
                <div className="flex items-center gap-1">
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${kindStyle.className}`}
                  >
                    {kindStyle.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDuplicateBlock(selectedBlock.id)}
                    title="Duplicate block"
                    aria-label="Duplicate block"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteBlock(selectedBlock.id)}
                    title="Delete block"
                    aria-label="Delete block"
                    className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ) : null
            }
          />

          {blockOpen && (
            <div className="px-3.5 pb-3.5">
              {!selectedBlock ? (
                <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-3 py-4 text-center">
                  <p className="text-[11px] font-medium text-[var(--text-secondary)]">
                    No text block selected
                  </p>
                  <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                    Click a block on the A4 sheet to edit, or double-click the paper to place new text.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Text Content */}
                  <div className="space-y-1">
                    <label
                      htmlFor="inspector-block-text"
                      className="text-[10.5px] font-medium text-[var(--text-muted)]"
                    >
                      Text Content
                    </label>
                    <textarea
                      id="inspector-block-text"
                      rows={3}
                      value={selectedBlock.text}
                      onChange={(e) =>
                        onUpdateBlock(selectedBlock.id, { text: e.target.value })
                      }
                      placeholder="Write handwritten text…"
                      className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
                    />
                  </div>

                  {/* X / Y / Width mm numeric inputs */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <label className="space-y-1">
                      <span className="block text-[10px] font-medium text-[var(--text-muted)]">
                        X (mm)
                      </span>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        max={A4_WIDTH_MM - 5}
                        value={Number(selectedBlock.xMm.toFixed(1))}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            onUpdateBlock(selectedBlock.id, {
                              xMm: Math.max(0, Math.min(A4_WIDTH_MM - 5, val)),
                            });
                          }
                        }}
                        className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2 py-1 font-mono text-[11px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="block text-[10px] font-medium text-[var(--text-muted)]">
                        Y (mm)
                      </span>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        max={A4_HEIGHT_MM - 5}
                        value={Number(selectedBlock.yMm.toFixed(1))}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            onUpdateBlock(selectedBlock.id, {
                              yMm: Math.max(0, Math.min(A4_HEIGHT_MM - 5, val)),
                            });
                          }
                        }}
                        className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2 py-1 font-mono text-[11px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="block text-[10px] font-medium text-[var(--text-muted)]">
                        Width
                      </span>
                      <input
                        type="number"
                        step={1}
                        min={18}
                        max={A4_WIDTH_MM}
                        value={Number(selectedBlock.widthMm.toFixed(1))}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            onUpdateBlock(selectedBlock.id, {
                              widthMm: Math.max(18, Math.min(A4_WIDTH_MM, val)),
                            });
                          }
                        }}
                        className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2 py-1 font-mono text-[11px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                    </label>
                  </div>

                  {/* Font Size & Line Height sliders */}
                  <SliderRow
                    label="Font Size"
                    value={selectedBlock.fontSizeMm}
                    min={3}
                    max={14}
                    step={0.2}
                    displayValue={`${selectedBlock.fontSizeMm.toFixed(1)} mm`}
                    onChange={(v) =>
                      onUpdateBlock(selectedBlock.id, { fontSizeMm: v })
                    }
                  />

                  <div className="space-y-1.5">
                    <SliderRow
                      label="Line Height"
                      value={selectedBlock.lineHeightMm}
                      min={4}
                      max={18}
                      step={0.5}
                      displayValue={`${selectedBlock.lineHeightMm.toFixed(1)} mm`}
                      onChange={(v) =>
                        onUpdateBlock(selectedBlock.id, { lineHeightMm: v })
                      }
                    />
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBlock(selectedBlock.id, {
                            lineHeightMm: PAPER_GRID.liniertSpacingMm,
                          })
                        }
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                          Math.abs(
                            selectedBlock.lineHeightMm - PAPER_GRID.liniertSpacingMm
                          ) < 0.05
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        9mm Liniert
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBlock(selectedBlock.id, {
                            lineHeightMm: PAPER_GRID.kariertSpacingMm,
                          })
                        }
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                          Math.abs(
                            selectedBlock.lineHeightMm - PAPER_GRID.kariertSpacingMm
                          ) < 0.05
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        5mm Kariert
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBlock(selectedBlock.id, { lineHeightMm: 10 })
                        }
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                          Math.abs(selectedBlock.lineHeightMm - 10) < 0.05
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        10mm (2×)
                      </button>
                    </div>
                  </div>

                  {/* Alignment & Hand-Drawn Underline */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div
                      className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5"
                      role="group"
                      aria-label="Text alignment"
                    >
                      {(
                        [
                          { id: 'left', icon: AlignLeft, label: 'Align left' },
                          { id: 'center', icon: AlignCenter, label: 'Align center' },
                          { id: 'right', icon: AlignRight, label: 'Align right' },
                        ] as const
                      ).map(({ id, icon: Icon, label }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() =>
                            onUpdateBlock(selectedBlock.id, { align: id })
                          }
                          title={label}
                          aria-label={label}
                          className={`flex h-6 w-7 items-center justify-center rounded-md transition-colors ${
                            blockAlign === id
                              ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-default)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBlock(selectedBlock.id, {
                          underline: !selectedBlock.underline,
                        })
                      }
                      aria-pressed={Boolean(selectedBlock.underline)}
                      className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        selectedBlock.underline
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Underline className="h-3.5 w-3.5" />
                      Hand Underline
                    </button>
                  </div>

                  {/* Block Kind Selector */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                      Block Kind
                    </span>
                    <select
                      value={blockKind}
                      onChange={(e) =>
                        onUpdateBlock(selectedBlock.id, {
                          kind: e.target.value as TextBlockKind,
                        })
                      }
                      className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      {BLOCK_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {KIND_META[k].label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* 2. Handwriting Humanizer Section */}
        <section>
          <SectionHeader
            icon={<Sliders className="h-3.5 w-3.5" />}
            title="Humanizer"
            open={humanizerOpen}
            onToggle={() => setHumanizerOpen((v) => !v)}
            rightSlot={
              <button
                type="button"
                onClick={handleResetHumanizer}
                title="Reset humanizer to defaults"
                className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            }
          />

          {humanizerOpen && (
            <div className="space-y-3 px-3.5 pb-4">
              {/* Re-roll Handwriting & Seed */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleRerollSeed}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:bg-[var(--bg-surface-hover)]"
                >
                  <Dices className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Re-roll Handwriting
                </button>
                <div
                  title="Deterministic variation seed"
                  className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2 py-1.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]"
                >
                  #{humanizer.seed}
                </div>
              </div>

              {/* Human Writing Habit Sliders */}
              <div className="space-y-2.5 pt-0.5">
                <SliderRow
                  label="Baseline Wave"
                  value={humanizer.baselineWave}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.baselineWave * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ baselineWave: v })}
                />

                <SliderRow
                  label="Line Slope"
                  value={humanizer.lineSlope}
                  min={-1}
                  max={1}
                  step={0.05}
                  displayValue={`${humanizer.lineSlope >= 0 ? '+' : ''}${Math.round(
                    humanizer.lineSlope * 100
                  )}%`}
                  onChange={(v) => onChangeHumanizer({ lineSlope: v })}
                />

                <SliderRow
                  label="Slant Variance"
                  value={humanizer.slantVariance}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.slantVariance * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ slantVariance: v })}
                />

                <SliderRow
                  label="Scale Variance"
                  value={humanizer.scaleVariance}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.scaleVariance * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ scaleVariance: v })}
                />

                <SliderRow
                  label="Kerning Variance"
                  value={humanizer.kerningVariance}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.kerningVariance * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ kerningVariance: v })}
                />

                <SliderRow
                  label="Stroke Morph"
                  hint="Simplex 2D"
                  value={humanizer.strokeMorph}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.strokeMorph * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ strokeMorph: v })}
                />

                <SliderRow
                  label="End-of-Line Squeeze"
                  hint="up to 12%"
                  value={humanizer.endOfLineSqueeze}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${(humanizer.endOfLineSqueeze * 12).toFixed(1)}%`}
                  onChange={(v) => onChangeHumanizer({ endOfLineSqueeze: v })}
                />

                <SliderRow
                  label="Margin Wander"
                  value={humanizer.marginWander}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={`${Math.round(humanizer.marginWander * 100)}%`}
                  onChange={(v) => onChangeHumanizer({ marginWander: v })}
                />

                <div className="my-1 border-t border-[var(--border-subtle)] pt-2.5 space-y-2.5">
                  <SliderRow
                    label="Letter Spacing"
                    value={humanizer.letterSpacing}
                    min={-0.15}
                    max={0.35}
                    step={0.01}
                    displayValue={`${humanizer.letterSpacing >= 0 ? '+' : ''}${humanizer.letterSpacing.toFixed(
                      2
                    )} em`}
                    onChange={(v) => onChangeHumanizer({ letterSpacing: v })}
                  />

                  <SliderRow
                    label="Word Spacing"
                    value={humanizer.wordSpacing}
                    min={0.5}
                    max={1.8}
                    step={0.05}
                    displayValue={`${humanizer.wordSpacing.toFixed(2)}×`}
                    onChange={(v) => onChangeHumanizer({ wordSpacing: v })}
                  />
                </div>
              </div>

              {/* Cursive Connector Bridges */}
              <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium text-[var(--text-primary)]">
                      Cursive Connector Bridges
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      Cubic Bézier ligature joins
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={humanizer.cursiveConnectors}
                    onClick={() =>
                      onChangeHumanizer({
                        cursiveConnectors: !humanizer.cursiveConnectors,
                      })
                    }
                    className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors ${
                      humanizer.cursiveConnectors
                        ? 'bg-[var(--accent)]'
                        : 'bg-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        humanizer.cursiveConnectors
                          ? 'translate-x-4'
                          : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </label>

                {humanizer.cursiveConnectors && (
                  <SliderRow
                    label="Max Bridge Dist"
                    value={humanizer.connectorMaxDist}
                    min={0.1}
                    max={1.2}
                    step={0.05}
                    displayValue={`${humanizer.connectorMaxDist.toFixed(2)} em`}
                    onChange={(v) =>
                      onChangeHumanizer({ connectorMaxDist: v })
                    }
                  />
                )}
              </div>
            </div>
          )}
        </section>

        {/* 3. Vector Output & Plotter Stats */}
        <section>
          <SectionHeader
            icon={<Sparkles className="h-3.5 w-3.5" />}
            title="Vector Output"
            open={outputOpen}
            onToggle={() => setOutputOpen((v) => !v)}
          />

          {outputOpen && (
            <div className="space-y-3 px-3.5 pb-4">
              {/* Telemetry Grid */}
              <div className="grid grid-cols-2 gap-1.5">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Strokes
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                    {stats.strokeCount.toLocaleString()}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Ligature Hits
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-1 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                    <span>{stats.ligatureHits.toLocaleString()}</span>
                    <span className="text-[9.5px] font-normal text-[var(--text-muted)]">
                      / {stats.glyphCount}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Pen-Down Ink
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatMm(stats.penDownMm)}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Pen-Up Travel
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--text-secondary)]">
                    {formatMm(stats.travelMm)}
                  </div>
                </div>
              </div>

              {/* Include Paper Guides Toggle */}
              <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                <span>Include paper lines / scan in SVG</span>
                <input
                  type="checkbox"
                  checked={includePaperGuides}
                  onChange={(e) => setIncludePaperGuides(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                />
              </label>

              {/* Export .svg CTA */}
              <button
                type="button"
                onClick={() => onExportSvg(includePaperGuides)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                Export .svg (A4 210×297 mm)
              </button>

              {/* 3D Printer Plotter Info Card */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Printer className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                    <div className="font-medium text-[var(--text-primary)]">
                      Ready for 3D Printer Plotter?
                    </div>
                    <p className="mt-0.5 text-[var(--text-muted)]">
                      See{' '}
                      <code className="rounded bg-[var(--bg-surface-hover)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-primary)]">
                        3D_PRINTER_GUIDE.md
                      </code>{' '}
                      for pen-mount calibration &amp; SVG → Marlin G-code setup.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
