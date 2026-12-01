import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FileDown,
  FileText,
  FileUp,
  Moon,
  PanelLeft,
  PanelRight,
  Pencil,
  PenTool,
  Play,
  Plus,
  Shuffle,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import type { AiStageStatus, SheetProject, ThemeMode } from '../engine/types';

export type AppMode = 'editor' | 'preview' | 'studio';

export interface HeaderProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  projects: SheetProject[];
  activeProject: SheetProject;
  onSelectProject: (id: string) => void;
  onCreateProject: () => void;
  onRenameProject: (id: string, name: string) => void;
  onDuplicateProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onImportProjectJson: (file: File) => void;
  onExportProjectJson: () => void;
  aiStatus: AiStageStatus;
  onOpenAiPipeline: () => void;
  onRerollHandwriting: () => void;
  onExportSvg: () => void;
  theme: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
  leftSidebarOpen: boolean;
  onToggleLeftSidebar: () => void;
  rightSidebarOpen: boolean;
  onToggleRightSidebar: () => void;
}

const AI_STATUS_META: Record<
  AiStageStatus,
  { label?: string; dotClass?: string; pulse?: boolean }
> = {
  idle: {},
  stage1: { label: 'OCR', dotClass: 'bg-[var(--accent)]', pulse: true },
  review: { label: 'Review', dotClass: 'bg-[var(--warning)]', pulse: true },
  stage2: { label: 'Solving', dotClass: 'bg-[var(--accent)]', pulse: true },
  stage3: { label: 'Styling', dotClass: 'bg-[var(--accent)]', pulse: true },
  done: { label: 'Ready', dotClass: 'bg-[var(--success)]', pulse: false },
  error: { label: 'Error', dotClass: 'bg-[var(--danger)]', pulse: false },
};

const MODE_TABS: {
  id: AppMode;
  label: string;
  shortLabel: string;
  shortcut: string;
  icon: typeof FileText;
}[] = [
  { id: 'editor', label: 'Sheet Editor', shortLabel: 'Editor', shortcut: 'E', icon: FileText },
  {
    id: 'preview',
    label: 'Preview & Playback',
    shortLabel: 'Preview',
    shortcut: 'P',
    icon: Play,
  },
  {
    id: 'studio',
    label: 'Handwriting Studio',
    shortLabel: 'Studio',
    shortcut: 'S',
    icon: PenTool,
  },
];

export function Header({
  mode,
  onModeChange,
  projects,
  activeProject,
  onSelectProject,
  onCreateProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onImportProjectJson,
  onExportProjectJson,
  aiStatus,
  onOpenAiPipeline,
  onRerollHandwriting,
  onExportSvg,
  resolvedDark,
  onToggleTheme,
  leftSidebarOpen,
  onToggleLeftSidebar,
  rightSidebarOpen,
  onToggleRightSidebar,
}: HeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function handlePointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setRenamingId(null);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (renamingId) {
          setRenamingId(null);
        } else {
          setMenuOpen(false);
        }
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen, renamingId]);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  function startRename(proj: SheetProject) {
    setRenamingId(proj.id);
    setRenameDraft(proj.name);
  }

  function commitRename() {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    if (trimmed) {
      onRenameProject(renamingId, trimmed);
    }
    setRenamingId(null);
  }

  const aiMeta = AI_STATUS_META[aiStatus];
  const isAiBusy =
    aiStatus === 'stage1' || aiStatus === 'stage2' || aiStatus === 'stage3';

  return (
    <header className="relative z-30 grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 select-none">
      {/* Left: Sidebar toggle + Logo + Project Switcher */}
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleLeftSidebar}
          title={leftSidebarOpen ? 'Hide Left Sidebar' : 'Show Left Sidebar'}
          aria-pressed={leftSidebarOpen}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            leftSidebarOpen
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => onModeChange('editor')}
          className="flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-[var(--bg-surface-hover)]"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--text-primary)] text-[var(--bg-surface)]">
            <svg
              viewBox="0 0 24 24"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 18.5c2-4.6 4.8-9.4 8.3-11.6 1-.6 2.1-.2 2.2.9.2 1.9-2.2 4.5-3.6 5.9-.8.8-.1 1.9 1 1.4 1.5-.6 3-1.5 4.6-2.9" />
            </svg>
          </span>
          <span className="hidden text-[13px] font-semibold tracking-tight text-[var(--text-primary)] sm:inline">
            InkPlot
          </span>
        </button>

        <span className="text-xs text-[var(--border-strong)]">/</span>

        {/* Project Switcher Dropdown */}
        <div ref={menuRef} className="relative min-w-0">
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            className={`flex h-7 max-w-[190px] items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
              menuOpen
                ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                : 'border-transparent text-[var(--text-primary)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            <span className="truncate">{activeProject.name}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          </button>

          {menuOpen && (
            <div
              className="absolute top-full left-0 mt-1.5 w-72 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]"
              style={{ boxShadow: 'var(--shadow-popover)' }}
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-2.5 py-2">
                <span className="text-[11px] font-medium tracking-wide text-[var(--text-muted)] uppercase">
                  Projects ({projects.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onCreateProject();
                    setMenuOpen(false);
                  }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
                >
                  <Plus className="h-3 w-3" />
                  New Sheet
                </button>
              </div>

              <div className="max-h-60 overflow-y-auto p-1">
                {projects.map((proj) => {
                  const isActive = proj.id === activeProject.id;
                  const isRenaming = renamingId === proj.id;

                  return (
                    <div
                      key={proj.id}
                      className={`group flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors ${
                        isActive
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {isRenaming ? (
                        <form
                          className="flex flex-1 items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitRename();
                          }}
                        >
                          <input
                            ref={renameInputRef}
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={commitRename}
                            className="h-6 min-w-0 flex-1 rounded border border-[var(--accent)] bg-[var(--bg-surface)] px-1.5 text-xs text-[var(--text-primary)] outline-none"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProject(proj.id);
                            setMenuOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                            {isActive && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{proj.name}</span>
                            <span className="block text-[10px] text-[var(--text-muted)]">
                              {proj.pageCount} {proj.pageCount === 1 ? 'page' : 'pages'} ·{' '}
                              {proj.blocks.length}{' '}
                              {proj.blocks.length === 1 ? 'block' : 'blocks'}
                            </span>
                          </span>
                        </button>
                      )}

                      {!isRenaming && (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            title="Rename project"
                            onClick={(e) => {
                              e.stopPropagation();
                              startRename(proj);
                            }}
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            title="Duplicate project"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDuplicateProject(proj.id);
                              setMenuOpen(false);
                            }}
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)]"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                          {projects.length > 1 && (
                            <button
                              type="button"
                              title="Delete project"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteProject(proj.id);
                              }}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  Import .json
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onExportProjectJson();
                    setMenuOpen(false);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
                >
                  <FileDown className="h-3.5 w-3.5" />
                  Export .json
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onImportProjectJson(file);
                    setMenuOpen(false);
                  }
                  e.target.value = '';
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Center: Segmented Mode Switcher */}
      <nav
        aria-label="Workspace mode"
        className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5"
      >
        {MODE_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onModeChange(tab.id)}
              title={`${tab.label} (${tab.shortcut})`}
              aria-current={active ? 'page' : undefined}
              className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-all ${
                active
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden lg:inline">{tab.label}</span>
              <span className="lg:hidden">{tab.shortLabel}</span>
              <kbd
                className={`hidden rounded px-1 py-0.5 font-mono text-[10px] leading-none xl:inline ${
                  active
                    ? 'bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                    : 'bg-transparent text-[var(--text-muted)]'
                }`}
              >
                {tab.shortcut}
              </kbd>
            </button>
          );
        })}
      </nav>

      {/* Right: AI Pipeline + Re-roll + Export SVG + Theme + Right Sidebar */}
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onOpenAiPipeline}
          title="Open 3-Stage Local AI Worksheet Pipeline"
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
            isAiBusy
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
          }`}
        >
          <Sparkles className={`h-3.5 w-3.5 ${isAiBusy ? 'animate-pulse text-[var(--accent)]' : 'text-[var(--accent)]'}`} />
          <span className="hidden md:inline">AI Pipeline</span>
          {aiMeta.dotClass && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              <span className="relative flex h-1.5 w-1.5">
                {aiMeta.pulse && (
                  <span
                    className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${aiMeta.dotClass}`}
                  />
                )}
                <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${aiMeta.dotClass}`} />
              </span>
              <span className="hidden sm:inline">{aiMeta.label}</span>
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onRerollHandwriting}
          title="Re-roll Handwriting Seed"
          className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
        >
          <Shuffle className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Re-roll</span>
        </button>

        <button
          type="button"
          onClick={onExportSvg}
          title="Export exact 210×297mm A4 SVG"
          className="flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)]"
        >
          <Download className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Export .svg</span>
        </button>

        <span className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]" />

        <button
          type="button"
          onClick={onToggleTheme}
          title={resolvedDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
        >
          {resolvedDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={onToggleRightSidebar}
          title={rightSidebarOpen ? 'Hide Inspector' : 'Show Inspector'}
          aria-pressed={rightSidebarOpen}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            rightSidebarOpen
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
