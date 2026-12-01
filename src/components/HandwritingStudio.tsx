import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  PenTool,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  GLYPH_METRICS,
  STANDARD_LIGATURES,
  STANDARD_WORDS,
  type GlyphVariant,
  type HandwritingProfile,
  type Point,
} from '../engine/types';
import { getFallbackGlyph } from '../engine/hersheyFont';
import { readJsonFile } from '../engine/storage';
import { GlyphCaptureCanvas } from './GlyphCaptureCanvas';

export interface HandwritingStudioProps {
  profiles: HandwritingProfile[];
  activeProfileId: string;
  onSelectProfile: (id: string) => void;
  onUpdateProfile: (profile: HandwritingProfile) => void;
  onCreateProfile: (name: string) => void;
  onDeleteProfile: (id: string) => void;
  onImportProfileJson: (jsonText: string) => void;
  onExportProfileJson: (profile: HandwritingProfile) => void;
  onClose?: () => void;
}

type CategoryId = 'uppercase' | 'lowercase' | 'digits' | 'punctuation' | 'ligatures';

interface CategoryDefinition {
  id: CategoryId;
  label: string;
  shortHint: string;
  items: readonly string[];
}

const UPPERCASE_CHARS = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜ');
const LOWERCASE_CHARS = Array.from('abcdefghijklmnopqrstuvwxyzäöüß');
const DIGITS_MATH_CHARS = Array.from('0123456789+-=<>/*%°€');
const PUNCTUATION_CHARS = Array.from('.,!?:;-_()[]\'"@#&→');
const DEFAULT_LIGATURE_ITEMS: readonly string[] = [
  ...STANDARD_LIGATURES,
  ...STANDARD_WORDS,
];

const CATEGORIES: readonly CategoryDefinition[] = [
  {
    id: 'uppercase',
    label: 'Uppercase',
    shortHint: 'A-Z, ÄÖÜ',
    items: UPPERCASE_CHARS,
  },
  {
    id: 'lowercase',
    label: 'Lowercase',
    shortHint: 'a-z, äöüß',
    items: LOWERCASE_CHARS,
  },
  {
    id: 'digits',
    label: 'Digits & Math',
    shortHint: '0-9, +-=<>/*%°€',
    items: DIGITS_MATH_CHARS,
  },
  {
    id: 'punctuation',
    label: 'Punctuation',
    shortHint: '.,!?:;-_()[]\'"@#&→',
    items: PUNCTUATION_CHARS,
  },
  {
    id: 'ligatures',
    label: 'Ligatures & Words',
    shortHint: 'ch, sch, der, und…',
    items: DEFAULT_LIGATURE_ITEMS,
  },
];

// Unique standard single-character glyph set for coverage calculation
const ALL_STANDARD_GLYPHS: readonly string[] = Array.from(
  new Set([
    ...UPPERCASE_CHARS,
    ...LOWERCASE_CHARS,
    ...DIGITS_MATH_CHARS,
    ...PUNCTUATION_CHARS,
  ])
);

const MAX_RECOMMENDED_VARIANTS = 5;

function strokesToSvgPath(strokes: readonly (readonly { x: number; y: number }[])[], offsetX = 0): string {
  const parts: string[] = [];
  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    for (let i = 0; i < stroke.length; i++) {
      const x = (stroke[i].x + offsetX).toFixed(3);
      const y = stroke[i].y.toFixed(3);
      parts.push(i === 0 ? `M${x} ${y}` : `L${x} ${y}`);
    }
  }
  return parts.join(' ');
}

interface PreviewToken {
  key: string;
  isCustom: boolean;
  strokes: readonly (readonly Point[])[];
  offsetX: number;
  advanceWidth: number;
}

/**
 * Layouts a test phrase using the user's recorded ligatures/glyphs first
 * and falling back cleanly to the built-in Hershey font for unrecorded symbols.
 */
function layoutTestPhrase(
  phrase: string,
  profile: HandwritingProfile | undefined
): {
  tokens: PreviewToken[];
  totalWidth: number;
  customCount: number;
  fallbackCount: number;
} {
  const tokens: PreviewToken[] = [];
  let cursorX = 0.08;
  let customCount = 0;
  let fallbackCount = 0;

  // Build sorted list of recorded ligatures (longest match first)
  const recordedLigatures = profile
    ? Object.entries(profile.ligatures)
        .filter(([, variants]) => Array.isArray(variants) && variants.length > 0)
        .map(([k]) => k)
        .sort((a, b) => b.length - a.length)
    : [];

  let i = 0;
  let tokenIdx = 0;

  while (i < phrase.length) {
    const ch = phrase[i];
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      cursorX += 0.34;
      i += 1;
      continue;
    }

    // 1. Greedy longest-match ligature/word check (respecting word boundaries for longer words)
    let matchedLigature: string | null = null;
    for (const lig of recordedLigatures) {
      if (phrase.startsWith(lig, i)) {
        matchedLigature = lig;
        break;
      }
    }

    if (matchedLigature && profile) {
      const variants = profile.ligatures[matchedLigature];
      const variant = variants[tokenIdx % variants.length];
      tokens.push({
        key: `${tokenIdx}-${matchedLigature}`,
        isCustom: true,
        strokes: variant.strokes,
        offsetX: cursorX,
        advanceWidth: variant.advanceWidth,
      });
      cursorX += variant.advanceWidth;
      customCount += 1;
      tokenIdx += 1;
      i += matchedLigature.length;
      continue;
    }

    // 2. Single-character custom glyph
    const glyphVariants = profile?.glyphs[ch];
    if (glyphVariants && glyphVariants.length > 0) {
      const variant = glyphVariants[tokenIdx % glyphVariants.length];
      tokens.push({
        key: `${tokenIdx}-${ch}`,
        isCustom: true,
        strokes: variant.strokes,
        offsetX: cursorX,
        advanceWidth: variant.advanceWidth,
      });
      cursorX += variant.advanceWidth;
      customCount += 1;
      tokenIdx += 1;
      i += 1;
      continue;
    }

    // 3. Built-in Hershey fallback
    const fallback = getFallbackGlyph(ch);
    tokens.push({
      key: `${tokenIdx}-fb-${ch}`,
      isCustom: false,
      strokes: fallback.strokes,
      offsetX: cursorX,
      advanceWidth: fallback.advanceWidth,
    });
    cursorX += fallback.advanceWidth;
    fallbackCount += 1;
    tokenIdx += 1;
    i += 1;
  }

  return {
    tokens,
    totalWidth: Math.max(2.5, cursorX + 0.14),
    customCount,
    fallbackCount,
  };
}

export const HandwritingStudio: React.FC<HandwritingStudioProps> = ({
  profiles,
  activeProfileId,
  onSelectProfile,
  onUpdateProfile,
  onCreateProfile,
  onDeleteProfile,
  onImportProfileJson,
  onExportProfileJson,
  onClose,
}) => {
  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId]
  );

  const [activeCategory, setActiveCategory] = useState<CategoryId>('lowercase');
  const [selectedTarget, setSelectedTarget] = useState<string>('a');
  const [customLigatureInput, setCustomLigatureInput] = useState('');
  const [customLigatureList, setCustomLigatureList] = useState<string[]>([]);

  // Profile bar inline state
  const [isCreatingProfile, setIsCreatingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [isRenamingProfile, setIsRenamingProfile] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Live test phrase
  const [testPhrase, setTestPhrase] = useState(
    'Der schnelle Fuchs & die 12 Übungen → schön!'
  );

  // Reset inline profile states when switching profile
  useEffect(() => {
    setIsRenamingProfile(false);
    setConfirmDeleteProfile(false);
  }, [activeProfile?.id]);

  // Combined ligatures list: standard + any stored in activeProfile.ligatures + newly added session items
  const ligatureItems = useMemo(() => {
    const ordered: string[] = [...DEFAULT_LIGATURE_ITEMS];
    const seen = new Set(ordered);
    if (activeProfile) {
      for (const key of Object.keys(activeProfile.ligatures)) {
        if (!seen.has(key)) {
          ordered.push(key);
          seen.add(key);
        }
      }
    }
    for (const key of customLigatureList) {
      if (!seen.has(key)) {
        ordered.push(key);
        seen.add(key);
      }
    }
    return ordered;
  }, [activeProfile, customLigatureList]);

  const currentCategoryItems = useMemo<readonly string[]>(() => {
    if (activeCategory === 'ligatures') return ligatureItems;
    const found = CATEGORIES.find((c) => c.id === activeCategory);
    return found ? found.items : LOWERCASE_CHARS;
  }, [activeCategory, ligatureItems]);

  // Ensure selectedTarget stays valid when changing categories
  useEffect(() => {
    if (!currentCategoryItems.includes(selectedTarget) && currentCategoryItems.length > 0) {
      setSelectedTarget(currentCategoryItems[0]);
    }
  }, [currentCategoryItems, selectedTarget]);

  const isLigatureCategory = activeCategory === 'ligatures';

  const getVariantsFor = useCallback(
    (key: string, asLigature: boolean): GlyphVariant[] => {
      if (!activeProfile) return [];
      const bucket = asLigature ? activeProfile.ligatures : activeProfile.glyphs;
      return bucket[key] ?? [];
    },
    [activeProfile]
  );

  const selectedVariants = useMemo(
    () => getVariantsFor(selectedTarget, isLigatureCategory),
    [getVariantsFor, selectedTarget, isLigatureCategory]
  );

  // Coverage stats across the standard single-char glyph set + recorded ligatures
  const coverageStats = useMemo(() => {
    if (!activeProfile) {
      return {
        recordedGlyphs: 0,
        totalGlyphs: ALL_STANDARD_GLYPHS.length,
        recordedLigatures: 0,
        percent: 0,
      };
    }
    let recordedGlyphs = 0;
    for (const ch of ALL_STANDARD_GLYPHS) {
      if ((activeProfile.glyphs[ch]?.length ?? 0) > 0) {
        recordedGlyphs += 1;
      }
    }
    let recordedLigatures = 0;
    for (const variants of Object.values(activeProfile.ligatures)) {
      if (variants && variants.length > 0) {
        recordedLigatures += 1;
      }
    }
    return {
      recordedGlyphs,
      totalGlyphs: ALL_STANDARD_GLYPHS.length,
      recordedLigatures,
      percent: Math.round((recordedGlyphs / ALL_STANDARD_GLYPHS.length) * 100),
    };
  }, [activeProfile]);

  const categoryCounts = useMemo(() => {
    const map: Record<CategoryId, { recorded: number; total: number }> = {
      uppercase: { recorded: 0, total: UPPERCASE_CHARS.length },
      lowercase: { recorded: 0, total: LOWERCASE_CHARS.length },
      digits: { recorded: 0, total: DIGITS_MATH_CHARS.length },
      punctuation: { recorded: 0, total: PUNCTUATION_CHARS.length },
      ligatures: { recorded: 0, total: ligatureItems.length },
    };
    if (!activeProfile) return map;

    for (const cat of CATEGORIES) {
      const items = cat.id === 'ligatures' ? ligatureItems : cat.items;
      const bucket = cat.id === 'ligatures' ? activeProfile.ligatures : activeProfile.glyphs;
      let count = 0;
      for (const item of items) {
        if ((bucket[item]?.length ?? 0) > 0) count += 1;
      }
      map[cat.id] = { recorded: count, total: items.length };
    }
    return map;
  }, [activeProfile, ligatureItems]);

  // Save a newly captured variant to the active profile
  const handleSaveVariant = useCallback(
    (variant: GlyphVariant) => {
      if (!activeProfile) return;
      if (isLigatureCategory) {
        const existing = activeProfile.ligatures[selectedTarget] ?? [];
        onUpdateProfile({
          ...activeProfile,
          ligatures: {
            ...activeProfile.ligatures,
            [selectedTarget]: [...existing, variant],
          },
          updatedAt: Date.now(),
        });
      } else {
        const existing = activeProfile.glyphs[selectedTarget] ?? [];
        onUpdateProfile({
          ...activeProfile,
          glyphs: {
            ...activeProfile.glyphs,
            [selectedTarget]: [...existing, variant],
          },
          updatedAt: Date.now(),
        });
      }
    },
    [activeProfile, isLigatureCategory, selectedTarget, onUpdateProfile]
  );

  // Delete a specific recorded variant
  const handleDeleteVariant = useCallback(
    (variantId: string) => {
      if (!activeProfile) return;
      if (isLigatureCategory) {
        const nextList = (activeProfile.ligatures[selectedTarget] ?? []).filter(
          (v) => v.id !== variantId
        );
        const nextLigatures = { ...activeProfile.ligatures };
        if (nextList.length > 0) {
          nextLigatures[selectedTarget] = nextList;
        } else {
          delete nextLigatures[selectedTarget];
        }
        onUpdateProfile({
          ...activeProfile,
          ligatures: nextLigatures,
          updatedAt: Date.now(),
        });
      } else {
        const nextList = (activeProfile.glyphs[selectedTarget] ?? []).filter(
          (v) => v.id !== variantId
        );
        const nextGlyphs = { ...activeProfile.glyphs };
        if (nextList.length > 0) {
          nextGlyphs[selectedTarget] = nextList;
        } else {
          delete nextGlyphs[selectedTarget];
        }
        onUpdateProfile({
          ...activeProfile,
          glyphs: nextGlyphs,
          updatedAt: Date.now(),
        });
      }
    },
    [activeProfile, isLigatureCategory, selectedTarget, onUpdateProfile]
  );

  // Next / Prev character navigation
  const navigateTarget = useCallback(
    (delta: number) => {
      if (currentCategoryItems.length === 0) return;
      const idx = currentCategoryItems.indexOf(selectedTarget);
      const nextIdx =
        idx === -1
          ? 0
          : (idx + delta + currentCategoryItems.length) % currentCategoryItems.length;
      setSelectedTarget(currentCategoryItems[nextIdx]);
    },
    [currentCategoryItems, selectedTarget]
  );

  const handleNextTarget = useCallback(() => navigateTarget(1), [navigateTarget]);
  const handlePrevTarget = useCallback(() => navigateTarget(-1), [navigateTarget]);

  // Fast keyboard navigation: ArrowLeft / ArrowRight and Tab / Shift+Tab when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isEditingField =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable);

      if (isEditingField) return;

      if (e.key === 'ArrowRight' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        navigateTarget(1);
        return;
      }
      if (e.key === 'ArrowLeft' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        navigateTarget(-1);
        return;
      }
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        navigateTarget(e.shiftKey ? -1 : 1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigateTarget]);

  // Add custom ligature / word
  const handleAddCustomLigature = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customLigatureInput.trim();
    if (cleaned.length < 2) return;
    if (!ligatureItems.includes(cleaned)) {
      setCustomLigatureList((prev) => [...prev, cleaned]);
    }
    setActiveCategory('ligatures');
    setSelectedTarget(cleaned);
    setCustomLigatureInput('');
  };

  // Profile actions
  const handleCommitCreateProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProfileName.trim();
    if (!trimmed) return;
    onCreateProfile(trimmed);
    setNewProfileName('');
    setIsCreatingProfile(false);
  };

  const handleStartRename = () => {
    if (!activeProfile) return;
    setRenameValue(activeProfile.name);
    setIsRenamingProfile(true);
    setIsCreatingProfile(false);
  };

  const handleCommitRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProfile) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;
    onUpdateProfile({
      ...activeProfile,
      name: trimmed,
      updatedAt: Date.now(),
    });
    setIsRenamingProfile(false);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    try {
      const text = await readJsonFile(file);
      onImportProfileJson(text);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import profile JSON.');
    }
  };

  // Live Test Phrase layout
  const previewLayout = useMemo(
    () => layoutTestPhrase(testPhrase, activeProfile),
    [testPhrase, activeProfile]
  );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Top Profile & Coverage Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
              <PenTool className="h-4 w-4" />
            </div>
            <div className="flex flex-col">
              <h2 className="text-sm leading-tight font-semibold tracking-tight text-[var(--text-primary)]">
                Handwriting Studio
              </h2>
              <span className="text-[11px] leading-tight text-[var(--text-muted)]">
                Single-line stroke recorder
              </span>
            </div>
          </div>

          <div className="mx-1 hidden h-5 w-px bg-[var(--border-subtle)] sm:block" />

          {/* Profile Switcher / Inline Rename / Inline Create */}
          {isCreatingProfile ? (
            <form onSubmit={handleCommitCreateProfile} className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={newProfileName}
                onChange={(e) => setNewProfileName(e.target.value)}
                placeholder="New profile name…"
                className="h-7 w-40 rounded-md border border-[var(--accent)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none"
              />
              <button
                type="submit"
                className="inline-flex h-7 items-center rounded-md bg-[var(--accent)] px-2 text-xs font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsCreatingProfile(false);
                  setNewProfileName('');
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : isRenamingProfile ? (
            <form onSubmit={handleCommitRename} className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                className="h-7 w-40 rounded-md border border-[var(--accent)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none"
              />
              <button
                type="submit"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                title="Save name"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsRenamingProfile(false)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-1">
              <select
                value={activeProfile?.id ?? ''}
                onChange={(e) => onSelectProfile(e.target.value)}
                aria-label="Active handwriting profile"
                className="h-7 max-w-[180px] rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => {
                  setIsCreatingProfile(true);
                  setIsRenamingProfile(false);
                }}
                title="Create new handwriting profile"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={handleStartRename}
                disabled={!activeProfile}
                title="Rename active profile"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>

              {confirmDeleteProfile ? (
                <div className="flex items-center gap-1 rounded-md border border-[var(--danger)] bg-[var(--danger-soft)] px-1.5 py-0.5 text-[11px]">
                  <span className="font-medium text-[var(--danger)]">Delete?</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (activeProfile) onDeleteProfile(activeProfile.id);
                      setConfirmDeleteProfile(false);
                    }}
                    className="rounded bg-[var(--danger)] px-1.5 py-0.5 font-medium text-white hover:opacity-90"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteProfile(false)}
                    className="rounded px-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    No
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteProfile(true)}
                  disabled={profiles.length <= 1 || !activeProfile}
                  title={
                    profiles.length <= 1
                      ? 'Cannot delete the only profile'
                      : 'Delete active profile'
                  }
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Coverage Badge + Import/Export + Close */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-1 text-[11px]">
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-[var(--border-default)]">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: `${coverageStats.percent}%` }}
              />
            </div>
            <span className="font-mono font-medium text-[var(--text-primary)]">
              {coverageStats.recordedGlyphs}/{coverageStats.totalGlyphs}
            </span>
            <span className="hidden text-[var(--text-muted)] md:inline">
              glyphs recorded · Fallback Hershey active for unrecorded
            </span>
            {coverageStats.recordedLigatures > 0 && (
              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)]">
                +{coverageStats.recordedLigatures} lig
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="Import handwriting profile (.json)"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Import</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFile}
              className="hidden"
            />

            <button
              type="button"
              onClick={() => activeProfile && onExportProfileJson(activeProfile)}
              disabled={!activeProfile}
              title="Export handwriting profile (.json)"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export</span>
            </button>

            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="Close Handwriting Studio"
                className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Done</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {importError && (
        <div className="flex items-center justify-between border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-4 py-1.5 text-xs text-[var(--danger)]">
          <span>{importError}</span>
          <button
            type="button"
            onClick={() => setImportError(null)}
            className="rounded p-0.5 hover:bg-black/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Two-Column Studio Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[340px_1fr] lg:overflow-hidden">
        {/* Left Sidebar: Category Tabs & Character Picker Grid */}
        <aside className="flex flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:min-h-0 lg:border-r lg:border-b-0">
          {/* Category Tabs */}
          <div className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)] p-2.5">
            {CATEGORIES.map((cat) => {
              const isActive = cat.id === activeCategory;
              const stats = categoryCounts[cat.id];
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  title={cat.shortHint}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/30'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{cat.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {stats.recorded}/{stats.total}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Add Custom Ligature / Word Bar (shown in Ligatures & Words tab) */}
          {isLigatureCategory && (
            <form
              onSubmit={handleAddCustomLigature}
              className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-2"
            >
              <input
                type="text"
                value={customLigatureInput}
                onChange={(e) => setCustomLigatureInput(e.target.value)}
                maxLength={16}
                placeholder="Add custom ligature or word…"
                className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={customLigatureInput.trim().length < 2}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </form>
          )}

          {/* Character Picker Grid */}
          <div className="flex-1 overflow-y-auto p-2.5">
            <div
              className={`grid gap-1.5 ${
                isLigatureCategory
                  ? 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-3'
                  : 'grid-cols-6 sm:grid-cols-8 lg:grid-cols-5'
              }`}
            >
              {currentCategoryItems.map((item) => {
                const count = getVariantsFor(item, isLigatureCategory).length;
                const isSelected = item === selectedTarget;
                const isReady = count >= 3;

                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setSelectedTarget(item)}
                    className={`group relative flex flex-col items-center justify-center rounded-lg border px-1.5 py-2 transition-all ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs'
                        : count > 0
                          ? 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    <span
                      className={`max-w-full truncate font-medium ${
                        isLigatureCategory ? 'text-xs' : 'text-base'
                      } ${
                        isSelected
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {item}
                    </span>
                    <span
                      className={`mt-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[9px] leading-none ${
                        isReady
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : count > 0
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
                      }`}
                    >
                      {isReady && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                      )}
                      {count}/{MAX_RECOMMENDED_VARIANTS}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Navigation Footer */}
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            <span className="font-mono">
              {currentCategoryItems.indexOf(selectedTarget) + 1} /{' '}
              {currentCategoryItems.length}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handlePrevTarget}
                className="inline-flex h-6 items-center gap-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <ChevronLeft className="h-3 w-3" />
                Prev
              </button>
              <button
                type="button"
                onClick={handleNextTarget}
                className="inline-flex h-6 items-center gap-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                Next
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        </aside>

        {/* Right Main Studio Area: Capture Pad + Variants Strip + Live Test Phrase */}
        <main className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 sm:p-5">
          {/* 1. Glyph Capture Pad */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-xs">
            <GlyphCaptureCanvas
              target={selectedTarget}
              isLigature={isLigatureCategory}
              variantCount={selectedVariants.length}
              maxVariants={MAX_RECOMMENDED_VARIANTS}
              onSaveVariant={handleSaveVariant}
              onNextTarget={handleNextTarget}
              onPrevTarget={handlePrevTarget}
            />
          </section>

          {/* 2. Recorded Variants Strip */}
          <section className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold tracking-tight text-[var(--text-primary)]">
                  Recorded Variants for{' '}
                  <span className="rounded bg-[var(--bg-surface-hover)] px-1.5 py-0.5 font-mono text-[var(--accent)]">
                    {selectedTarget}
                  </span>
                </h3>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  ({selectedVariants.length}/{MAX_RECOMMENDED_VARIANTS})
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                Record 3–5 variations for organic handwriting diversity
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5">
              {selectedVariants.map((variant, idx) => {
                const vw = Math.max(0.75, variant.advanceWidth + 0.18);
                const padX = Math.max(0.06, (vw - variant.advanceWidth) / 2);
                const pathD = strokesToSvgPath(variant.strokes, padX);

                return (
                  <div
                    key={variant.id}
                    className="group relative flex flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] transition-colors hover:border-[var(--border-strong)]"
                  >
                    <div className="relative h-24 w-full bg-[var(--bg-surface)]">
                      <svg
                        viewBox={`0 0 ${vw.toFixed(3)} 1`}
                        preserveAspectRatio="xMidYMid meet"
                        className="h-full w-full"
                      >
                        {/* Miniature guides */}
                        <line
                          x1={0}
                          y1={GLYPH_METRICS.capHeight}
                          x2={vw}
                          y2={GLYPH_METRICS.capHeight}
                          stroke="currentColor"
                          strokeOpacity={0.14}
                          strokeWidth={0.008}
                          strokeDasharray="0.025 0.025"
                        />
                        <line
                          x1={0}
                          y1={GLYPH_METRICS.xHeight}
                          x2={vw}
                          y2={GLYPH_METRICS.xHeight}
                          stroke="currentColor"
                          strokeOpacity={0.16}
                          strokeWidth={0.008}
                          strokeDasharray="0.025 0.025"
                        />
                        <line
                          x1={0}
                          y1={GLYPH_METRICS.baseline}
                          x2={vw}
                          y2={GLYPH_METRICS.baseline}
                          stroke="var(--accent)"
                          strokeOpacity={0.35}
                          strokeWidth={0.01}
                        />
                        <line
                          x1={0}
                          y1={GLYPH_METRICS.descender}
                          x2={vw}
                          y2={GLYPH_METRICS.descender}
                          stroke="currentColor"
                          strokeOpacity={0.12}
                          strokeWidth={0.008}
                          strokeDasharray="0.025 0.025"
                        />

                        {/* Recorded monoline strokes */}
                        <path
                          d={pathD}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={0.03}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="text-[#1b3f8b] dark:text-[#93c5fd]"
                        />
                      </svg>

                      <button
                        type="button"
                        onClick={() => handleDeleteVariant(variant.id)}
                        title={`Delete variant #${idx + 1}`}
                        className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)]/95 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[var(--danger)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] focus:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-2 py-1 font-mono text-[10px]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        #{idx + 1}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        {variant.advanceWidth.toFixed(2)}em
                      </span>
                    </div>
                  </div>
                );
              })}

              {/* Empty recommended slots up to 5 */}
              {Array.from({
                length: Math.max(0, MAX_RECOMMENDED_VARIANTS - selectedVariants.length),
              }).map((_, slotIdx) => (
                <div
                  key={`empty-${slotIdx}`}
                  className="flex h-[120px] flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-surface-subtle)]/60 text-center text-[11px] text-[var(--text-muted)]"
                >
                  <span className="font-mono text-[10px]">
                    #{selectedVariants.length + slotIdx + 1}
                  </span>
                  <span className="mt-0.5 text-[10px] opacity-75">Draw above</span>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Live Test Phrase Preview Strip */}
          <section className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                <h3 className="text-xs font-semibold tracking-tight text-[var(--text-primary)]">
                  Live Test Phrase
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#1b3f8b] dark:bg-[#93c5fd]" />
                  Custom ({previewLayout.customCount})
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[var(--text-muted)] opacity-50" />
                  Hershey fallback ({previewLayout.fallbackCount})
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                value={testPhrase}
                onChange={(e) => setTestPhrase(e.target.value)}
                placeholder="Type any sentence to preview your recorded strokes…"
                className="h-8 min-w-[200px] flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: 'DE Sample', text: 'Der schnelle Fuchs & die 12 Übungen → schön!' },
                  { label: 'EN Sample', text: 'The quick brown fox and the lazy dog.' },
                  { label: `Test "${selectedTarget}"`, text: `${selectedTarget} ${selectedTarget} ${selectedTarget} — der ${selectedTarget} und ${selectedTarget}` },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setTestPhrase(preset.text)}
                    className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-subtle)] p-2">
              <svg
                viewBox={`0 0 ${previewLayout.totalWidth.toFixed(3)} 1.05`}
                className="h-20 min-w-full"
                style={{ width: `${Math.max(520, Math.round(previewLayout.totalWidth * 64))}px` }}
                preserveAspectRatio="xMinYMid meet"
              >
                {/* Faint notebook baseline & x-height guide */}
                <line
                  x1={0}
                  y1={GLYPH_METRICS.xHeight}
                  x2={previewLayout.totalWidth}
                  y2={GLYPH_METRICS.xHeight}
                  stroke="currentColor"
                  strokeOpacity={0.1}
                  strokeWidth={0.008}
                  strokeDasharray="0.04 0.04"
                />
                <line
                  x1={0}
                  y1={GLYPH_METRICS.baseline}
                  x2={previewLayout.totalWidth}
                  y2={GLYPH_METRICS.baseline}
                  stroke="var(--accent)"
                  strokeOpacity={0.28}
                  strokeWidth={0.01}
                />

                {previewLayout.tokens.map((tok) => (
                  <path
                    key={tok.key}
                    d={strokesToSvgPath(tok.strokes, tok.offsetX)}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={tok.isCustom ? 0.028 : 0.022}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={
                      tok.isCustom
                        ? 'text-[#1b3f8b] dark:text-[#93c5fd]'
                        : 'text-[var(--text-muted)] opacity-50'
                    }
                  />
                ))}
              </svg>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
};

export default HandwritingStudio;
