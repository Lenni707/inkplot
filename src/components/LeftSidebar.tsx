import {
  ArrowRight,
  Calendar,
  Crop,
  Heading,
  List,
  ListOrdered,
  PenTool,
  Plus,
  Printer,
  StickyNote,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import type {
  HandwritingProfile,
  PaperMode,
  SheetProject,
  TextBlock,
  TextBlockKind,
} from '../engine/types';

export interface LeftSidebarProps {
  open: boolean;
  project: SheetProject;
  currentPageIndex: number;
  activePage?: number;
  pageCount?: number;
  activePaperMode?: PaperMode;
  profiles: HandwritingProfile[];
  activeProfile: HandwritingProfile | null;
  selectedBlockId: string | null;
  onPaperModeChange: (mode: PaperMode) => void;
  onToggleMargins: (show: boolean) => void;
  onToggleSnapToLine: (snap: boolean) => void;
  onUploadScanClick: () => void;
  onRecropScanClick?: () => void;
  onClearScan?: () => void;
  onSelectProfile: (profileId: string) => void;
  onOpenStudio: () => void;
  onSelectBlock: (blockId: string) => void;
  onAddTextBlock: () => void;
  onDeleteBlock: (blockId: string) => void;
  onOpenPrinterGuide?: () => void;
}

const PAPER_MODES: {
  id: PaperMode;
  title: string;
  subtitle: string;
}[] = [
  { id: 'liniert', title: 'Liniert', subtitle: '9mm ruled' },
  { id: 'kariert', title: 'Kariert', subtitle: '5mm grid' },
  { id: 'blank', title: 'Blank A4', subtitle: '210×297mm' },
  { id: 'scan', title: 'Worksheet Scan', subtitle: 'Photo A4' },
];

function PaperThumbnail({ mode }: { mode: PaperMode }) {
  if (mode === 'liniert') {
    return (
      <svg viewBox="0 0 36 24" className="h-6 w-9 shrink-0 rounded-[3px] border border-[var(--border-default)] bg-white">
        <line x1="6" y1="0" x2="6" y2="24" stroke="#e5a3a3" strokeWidth="0.8" />
        <line x1="0" y1="6" x2="36" y2="6" stroke="#c3d2e6" strokeWidth="0.8" />
        <line x1="0" y1="12" x2="36" y2="12" stroke="#c3d2e6" strokeWidth="0.8" />
        <line x1="0" y1="18" x2="36" y2="18" stroke="#c3d2e6" strokeWidth="0.8" />
      </svg>
    );
  }
  if (mode === 'kariert') {
    return (
      <svg viewBox="0 0 36 24" className="h-6 w-9 shrink-0 rounded-[3px] border border-[var(--border-default)] bg-white">
        {[6, 12, 18, 24, 30].map((x) => (
          <line key={x} x1={x} y1="0" x2={x} y2="24" stroke="#cbd5e1" strokeWidth="0.7" />
        ))}
        {[6, 12, 18].map((y) => (
          <line key={y} x1="0" y1={y} x2="36" y2={y} stroke="#cbd5e1" strokeWidth="0.7" />
        ))}
        <line x1="6" y1="0" x2="6" y2="24" stroke="#e5a3a3" strokeWidth="0.8" />
      </svg>
    );
  }
  if (mode === 'blank') {
    return (
      <svg viewBox="0 0 36 24" className="h-6 w-9 shrink-0 rounded-[3px] border border-[var(--border-default)] bg-white">
        <rect x="4" y="4" width="28" height="16" fill="none" stroke="#e2e8f0" strokeDasharray="2 2" strokeWidth="0.8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 36 24" className="h-6 w-9 shrink-0 rounded-[3px] border border-[var(--border-default)] bg-slate-50">
      <path d="M5 9V5h4M31 9V5h-4M5 15v4h4M31 15v4h-4" fill="none" stroke="#64748b" strokeWidth="1.2" strokeLinecap="round" />
      <line x1="10" y1="10" x2="26" y2="10" stroke="#94a3b8" strokeWidth="1.1" strokeLinecap="round" />
      <line x1="10" y1="14" x2="22" y2="14" stroke="#cbd5e1" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

function BlockKindIcon({ kind }: { kind?: TextBlockKind }) {
  switch (kind) {
    case 'title':
      return <Heading className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />;
    case 'date':
      return <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
    case 'task':
      return <ListOrdered className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />;
    case 'bullet':
      return <List className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />;
    case 'margin-note':
      return <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />;
    default:
      return <Type className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
  }
}

function getBlockPreviewText(block: TextBlock): string {
  const collapsed = block.text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '(Empty text box)';
  return collapsed.length > 26 ? `${collapsed.slice(0, 26)}…` : collapsed;
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)]"
    >
      <span className="flex items-baseline gap-1.5 text-xs text-[var(--text-primary)]">
        <span>{label}</span>
        {hint && <span className="font-mono text-[10px] text-[var(--text-muted)]">{hint}</span>}
      </span>
      <span
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
            checked ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}

export function LeftSidebar({
  open,
  project,
  currentPageIndex,
  activePage,
  pageCount,
  activePaperMode,
  profiles,
  activeProfile,
  selectedBlockId,
  onPaperModeChange,
  onToggleMargins,
  onToggleSnapToLine,
  onUploadScanClick,
  onRecropScanClick,
  onClearScan,
  onSelectProfile,
  onOpenStudio,
  onSelectBlock,
  onAddTextBlock,
  onDeleteBlock,
  onOpenPrinterGuide,
}: LeftSidebarProps) {
  if (!open) return null;

  const glyphCount = activeProfile
    ? Object.values(activeProfile.glyphs).filter((list) => list.length > 0).length
    : 0;
  const variantCount = activeProfile
    ? Object.values(activeProfile.glyphs).reduce((sum, list) => sum + list.length, 0)
    : 0;
  const ligatureCount = activeProfile
    ? Object.values(activeProfile.ligatures).filter((list) => list.length > 0).length
    : 0;

  const resolvedPageIndex = activePage ?? currentPageIndex;
  const resolvedPageCount = pageCount ?? project.pageCount;
  const effectivePaperMode: PaperMode =
    activePaperMode ??
    project.pagePaperModes?.[resolvedPageIndex] ??
    project.paperMode;

  const pageBlocks = project.blocks.filter(
    (b) => b.pageIndex === resolvedPageIndex
  );
  const snapHint =
    effectivePaperMode === 'kariert'
      ? '5mm'
      : effectivePaperMode === 'liniert'
        ? '9mm'
        : 'grid';

  return (
    <aside className="flex h-full w-[248px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none">
      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {/* Section 1: Paper Mode */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                Paper Mode
              </h2>
              {resolvedPageCount > 1 && (
                <span className="rounded bg-[var(--bg-surface-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  Page {resolvedPageIndex + 1}
                </span>
              )}
            </div>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">A4</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {PAPER_MODES.map((item) => {
              const active = effectivePaperMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onPaperModeChange(item.id)}
                  className={`flex flex-col items-start gap-1.5 rounded-lg border p-2 text-left transition-all ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <PaperThumbnail mode={item.id} />
                  <div className="min-w-0">
                    <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {item.title}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-muted)]">
                      {item.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-2 space-y-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1">
            <ToggleRow
              label="German Margins"
              hint="22/16mm"
              checked={project.showMargins}
              onChange={onToggleMargins}
            />
            <ToggleRow
              label="Snap-to-Line"
              hint={snapHint}
              checked={project.snapToLine}
              onChange={onToggleSnapToLine}
            />
          </div>

          {/* Scan upload & preview */}
          <div className="mt-2">
            {project.scanImageDataUrl ? (
              <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]">
                <div className="relative h-24 w-full overflow-hidden bg-[var(--bg-canvas)]">
                  <img
                    src={project.scanImageDataUrl}
                    alt="Scanned worksheet preview"
                    className="h-full w-full object-contain"
                  />
                  {onClearScan && (
                    <button
                      type="button"
                      onClick={onClearScan}
                      title="Remove scan image"
                      className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded bg-black/60 text-white transition-colors hover:bg-black/80"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 p-1.5">
                  <button
                    type="button"
                    onClick={onUploadScanClick}
                    className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Upload className="h-3 w-3" />
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={onRecropScanClick ?? onUploadScanClick}
                    className="flex items-center justify-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Crop className="h-3 w-3" />
                    Re-crop
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={onUploadScanClick}
                className={`flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed px-2.5 py-2 text-xs font-medium transition-colors ${
                  effectivePaperMode === 'scan'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-soft)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                Upload / Crop Scan
              </button>
            )}
          </div>
        </section>

        <div className="h-px bg-[var(--border-subtle)]" />

        {/* Section 2: Active Handwriting Profile */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
              Handwriting Profile
            </h2>
            <PenTool className="h-3 w-3 text-[var(--text-muted)]" />
          </div>

          <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5">
            {profiles.length > 0 ? (
              <select
                aria-label="Active handwriting profile"
                value={activeProfile?.id ?? ''}
                onChange={(e) => onSelectProfile(e.target.value)}
                className="h-7 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              >
                {profiles.map((prof) => (
                  <option key={prof.id} value={prof.id}>
                    {prof.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="text-xs font-medium text-[var(--text-primary)]">
                Built-in Hershey Font
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                <div className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                  {glyphCount}
                  {variantCount > glyphCount && (
                    <span className="ml-1 text-[10px] font-normal text-[var(--text-muted)]">
                      ({variantCount})
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">Glyphs</div>
              </div>
              <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
                <div className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                  {ligatureCount}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">Ligatures</div>
              </div>
            </div>

            {glyphCount === 0 && (
              <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                Using built-in monoline fallback until custom letters are recorded.
              </p>
            )}

            <button
              type="button"
              onClick={onOpenStudio}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
            >
              <span>Record in Studio</span>
              <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </section>

        <div className="h-px bg-[var(--border-subtle)]" />

        {/* Section 3: Blocks on Page */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                Blocks on Page
              </h2>
              <span className="rounded bg-[var(--bg-surface-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                P{resolvedPageIndex + 1}
              </span>
            </div>
            <button
              type="button"
              onClick={onAddTextBlock}
              title="Add Text Box to current page"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>

          {pageBlocks.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-surface-subtle)] p-3 text-center">
              <p className="text-[11px] text-[var(--text-muted)]">
                No text blocks on Page {resolvedPageIndex + 1}.
              </p>
              <button
                type="button"
                onClick={onAddTextBlock}
                className="mt-2 inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
              >
                <Plus className="h-3 w-3" />
                Add Text Box
              </button>
            </div>
          ) : (
            <div className="space-y-1">
              {pageBlocks.map((block) => {
                const selected = block.id === selectedBlockId;
                return (
                  <div
                    key={block.id}
                    className={`group flex items-center gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-transparent bg-[var(--bg-surface-subtle)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBlock(block.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <BlockKindIcon kind={block.kind} />
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-xs ${
                            selected
                              ? 'font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {getBlockPreviewText(block)}
                        </span>
                        <span className="block font-mono text-[10px] text-[var(--text-muted)]">
                          {Math.round(block.xMm)},{Math.round(block.yMm)}mm · {block.fontSizeMm}mm
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      title="Delete text block"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteBlock(block.id);
                      }}
                      className="rounded p-1 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] focus:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom 3D Printer Guide pill */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5">
        <button
          type="button"
          onClick={onOpenPrinterGuide}
          title="See 3D_PRINTER_GUIDE.md in the repository root for G-code & plotter integration specs"
          className="flex w-full items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-left transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface-hover)]"
        >
          <Printer className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-secondary)]">
            3D Printer Plotter{' '}
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              → 3D_PRINTER_GUIDE.md
            </span>
          </span>
        </button>
      </div>
    </aside>
  );
}
