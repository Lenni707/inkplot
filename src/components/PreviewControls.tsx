import React from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  Route,
  PenTool,
} from 'lucide-react';
import { PEN_PRESETS, type PenPresetId } from '../engine/types';

export const PLAYBACK_SPEEDS = [1, 2, 4, 8, 10] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export interface PreviewControlsProps {
  penPreset: PenPresetId;
  onChangePenPreset: (preset: PenPresetId) => void;
  showToolpath: boolean;
  onToggleToolpath: () => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onResetPlayback: () => void;
  /** 0..1 normalized playback progress along cumulative pen-down stroke length */
  playbackProgress: number;
  onChangePlaybackProgress: (progress: number) => void;
  playbackSpeed: number;
  onChangePlaybackSpeed: (speed: number) => void;
  /** Total strokes on the active page */
  totalStrokes: number;
  /** Optional count of strokes drawn so far at playbackProgress */
  drawnStrokes?: number;
  /** Pen-down writing distance in mm */
  penDownMm?: number;
  /** Pen-up rapid travel distance in mm */
  travelMm?: number;
  className?: string;
}

const PEN_ORDER: PenPresetId[] = ['blue-gel', 'black-fineliner', 'royal-fountain'];

function formatDistanceMm(mm: number): string {
  if (mm >= 1000) {
    return `${(mm / 1000).toFixed(2)}m`;
  }
  return `${Math.round(mm)}mm`;
}

export const PreviewControls: React.FC<PreviewControlsProps> = ({
  penPreset,
  onChangePenPreset,
  showToolpath,
  onToggleToolpath,
  isPlaying,
  onTogglePlay,
  onResetPlayback,
  playbackProgress,
  onChangePlaybackProgress,
  playbackSpeed,
  onChangePlaybackSpeed,
  totalStrokes,
  drawnStrokes,
  penDownMm,
  travelMm,
  className = '',
}) => {
  const clampedProgress = Math.max(0, Math.min(1, playbackProgress));
  const percent = Math.round(clampedProgress * 100);
  const visibleStrokes =
    typeof drawnStrokes === 'number'
      ? drawnStrokes
      : Math.round(totalStrokes * clampedProgress);

  return (
    <div
      className={`pointer-events-auto flex flex-wrap items-center gap-2.5 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md ${className}`}
      role="region"
      aria-label="Preview and playback controls"
    >
      {/* Pen Preset Selector */}
      <div className="flex items-center gap-1 rounded-xl bg-[var(--bg-surface-subtle)] p-1 border border-[var(--border-subtle)]">
        <span className="hidden items-center px-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)] xl:inline-flex">
          <PenTool className="mr-1 h-3 w-3" />
          Pen
        </span>
        {PEN_ORDER.map((id) => {
          const preset = PEN_PRESETS[id];
          const selected = penPreset === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChangePenPreset(id)}
              title={`${preset.name} (${preset.widthMm} mm)`}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-all ${
                selected
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-default)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                style={{ backgroundColor: preset.color }}
              />
              <span className="hidden sm:inline">{preset.name}</span>
            </button>
          );
        })}
      </div>

      {/* Divider */}
      <div className="hidden h-5 w-px bg-[var(--border-subtle)] md:block" />

      {/* Animated Writing Playback */}
      <div className="flex flex-1 min-w-[230px] items-center gap-2">
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={totalStrokes === 0}
          title={isPlaying ? 'Pause writing playback' : 'Play animated writing'}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
          aria-label={isPlaying ? 'Pause playback' : 'Play playback'}
        >
          {isPlaying ? (
            <Pause className="h-3.5 w-3.5 fill-current" />
          ) : (
            <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
          )}
        </button>

        <button
          type="button"
          onClick={onResetPlayback}
          disabled={totalStrokes === 0}
          title="Reset playback to start"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          aria-label="Reset playback"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>

        {/* Timeline Scrubber */}
        <div className="flex flex-1 items-center gap-2">
          <input
            type="range"
            min={0}
            max={1000}
            step={1}
            value={Math.round(clampedProgress * 1000)}
            disabled={totalStrokes === 0}
            onChange={(e) =>
              onChangePlaybackProgress(Number(e.target.value) / 1000)
            }
            aria-label="Writing playback timeline"
            className="studio-slider w-full min-w-[90px] cursor-pointer disabled:opacity-40"
          />
          <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            {percent}%
          </span>
        </div>

        {/* Speed Multiplier Selector */}
        <div
          className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5"
          role="group"
          aria-label="Playback speed"
        >
          {PLAYBACK_SPEEDS.map((speed) => {
            const active = playbackSpeed === speed;
            return (
              <button
                key={speed}
                type="button"
                onClick={() => onChangePlaybackSpeed(speed)}
                className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {speed}x
              </button>
            );
          })}
        </div>
      </div>

      {/* Divider */}
      <div className="hidden h-5 w-px bg-[var(--border-subtle)] md:block" />

      {/* Toolpath Overlay Toggle & Telemetry */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleToolpath}
          aria-pressed={showToolpath}
          title="Toggle plotter pen-up rapid travel paths"
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
            showToolpath
              ? 'border-amber-500/40 bg-[var(--warning-soft)] text-[var(--warning)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Route className="h-3.5 w-3.5" />
          <span>Toolpath</span>
        </button>

        <div className="hidden items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] lg:flex">
          <span title="Drawn strokes / total strokes on page">
            <strong className="font-semibold text-[var(--text-primary)]">
              {visibleStrokes}
            </strong>
            /{totalStrokes} str
          </span>
          {typeof penDownMm === 'number' && (
            <>
              <span className="text-[var(--border-strong)]">·</span>
              <span title="Pen-down writing distance">
                {formatDistanceMm(penDownMm)} ink
              </span>
            </>
          )}
          {typeof travelMm === 'number' && (
            <>
              <span className="text-[var(--border-strong)]">·</span>
              <span title="Pen-up rapid travel distance" className="text-[var(--text-muted)]">
                {formatDistanceMm(travelMm)} move
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
