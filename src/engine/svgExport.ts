import {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  PAPER_GRID,
  PEN_PRESETS,
  type PaperMode,
  type PenPreset,
  type PenPresetId,
  type RenderedStroke,
} from './types';

export interface SvgExportOptions {
  paperMode: PaperMode;
  showMargins: boolean;
  penPreset: PenPresetId | PenPreset;
  includePaperGuides: boolean;
  scanImageDataUrl?: string;
  /** Optional page index filter; if omitted, all supplied strokes are included */
  pageIndex?: number;
  /** Coordinate decimal precision in millimeters (default: 2) */
  precision?: number;
  /** Optional SVG document title */
  title?: string;
}

function fmt(value: number, precision: number): string {
  const rounded = Number(value.toFixed(precision));
  // Avoid "-0" in SVG path coordinates
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function resolvePenPreset(preset: PenPresetId | PenPreset): PenPreset {
  if (typeof preset === 'string') {
    return PEN_PRESETS[preset] ?? PEN_PRESETS['blue-gel'];
  }
  return preset;
}

/**
 * Converts a monoline stroke point array into a clean SVG path `d` attribute.
 * Single-point strokes (e.g. periods, i-dots) are emitted as a 0.06mm micro-segment
 * so plotters and SVG renderers with round linecaps always render them reliably.
 */
export function strokeToSvgPathD(
  points: { x: number; y: number }[],
  precision = 2
): string {
  if (points.length === 0) return '';
  const first = points[0];
  if (points.length === 1) {
    return `M${fmt(first.x, precision)} ${fmt(first.y, precision)} L${fmt(first.x + 0.06, precision)} ${fmt(first.y, precision)}`;
  }

  const parts: string[] = [`M${fmt(first.x, precision)} ${fmt(first.y, precision)}`];
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    parts.push(`L${fmt(pt.x, precision)} ${fmt(pt.y, precision)}`);
  }
  return parts.join(' ');
}

function buildPaperGuidesSvg(
  paperMode: PaperMode,
  showMargins: boolean,
  precision: number
): string {
  const elements: string[] = [];

  if (paperMode === 'liniert') {
    const spacing = PAPER_GRID.liniertSpacingMm;
    const startY = PAPER_GRID.marginTopMm;
    const endY = A4_HEIGHT_MM - PAPER_GRID.marginBottomMm;
    const linePaths: string[] = [];
    for (let y = startY; y <= endY + 0.01; y += spacing) {
      linePaths.push(`M0 ${fmt(y, precision)} L${A4_WIDTH_MM} ${fmt(y, precision)}`);
    }
    if (linePaths.length > 0) {
      elements.push(
        `    <path d="${linePaths.join(' ')}" fill="none" stroke="#c8d4e3" stroke-width="0.22" />`
      );
    }
  } else if (paperMode === 'kariert') {
    const spacing = PAPER_GRID.kariertSpacingMm;
    const gridPaths: string[] = [];
    for (let x = spacing; x < A4_WIDTH_MM; x += spacing) {
      gridPaths.push(`M${fmt(x, precision)} 0 L${fmt(x, precision)} ${A4_HEIGHT_MM}`);
    }
    for (let y = spacing; y < A4_HEIGHT_MM; y += spacing) {
      gridPaths.push(`M0 ${fmt(y, precision)} L${A4_WIDTH_MM} ${fmt(y, precision)}`);
    }
    if (gridPaths.length > 0) {
      elements.push(
        `    <path d="${gridPaths.join(' ')}" fill="none" stroke="#cfd8e3" stroke-width="0.18" />`
      );
    }
  }

  if (showMargins && (paperMode === 'liniert' || paperMode === 'kariert' || paperMode === 'blank')) {
    const leftX = fmt(PAPER_GRID.marginLeftMm, precision);
    const rightX = fmt(A4_WIDTH_MM - PAPER_GRID.marginRightMm, precision);
    elements.push(
      `    <line x1="${leftX}" y1="0" x2="${leftX}" y2="${A4_HEIGHT_MM}" stroke="#e2a3a3" stroke-width="0.25" />`,
      `    <line x1="${rightX}" y1="0" x2="${rightX}" y2="${A4_HEIGHT_MM}" stroke="#e2a3a3" stroke-width="0.25" />`
    );
  }

  if (elements.length === 0) return '';
  return `  <g id="paper-guides">\n${elements.join('\n')}\n  </g>`;
}

/**
 * Exports a single A4 page of monoline strokes to an exact 210mm x 297mm SVG string.
 * Designed for 1:1 pen plotters, AxiDraw, and 3D-printer G-code conversion.
 */
export function exportPageToSvg(
  strokes: RenderedStroke[],
  options: SvgExportOptions
): string {
  const precision = options.precision ?? 2;
  const pen = resolvePenPreset(options.penPreset);
  const pageStrokes =
    typeof options.pageIndex === 'number'
      ? strokes.filter((s) => s.pageIndex === options.pageIndex)
      : strokes;

  const layers: string[] = [];

  if (options.includePaperGuides) {
    layers.push(
      `  <g id="paper-background">\n    <rect x="0" y="0" width="${A4_WIDTH_MM}" height="${A4_HEIGHT_MM}" fill="#ffffff" />\n  </g>`
    );

    if (options.paperMode === 'scan' && options.scanImageDataUrl) {
      layers.push(
        `  <g id="scan-layer">\n    <image href="${escapeXml(options.scanImageDataUrl)}" x="0" y="0" width="${A4_WIDTH_MM}" height="${A4_HEIGHT_MM}" preserveAspectRatio="xMidYMid meet" />\n  </g>`
      );
    }

    const guides = buildPaperGuidesSvg(options.paperMode, options.showMargins, precision);
    if (guides) {
      layers.push(guides);
    }
  }

  const strokePaths: string[] = [];
  for (const stroke of pageStrokes) {
    const d = strokeToSvgPathD(stroke.points, precision);
    if (!d) continue;
    const widthAttr =
      typeof stroke.widthMm === 'number' &&
      Math.abs(stroke.widthMm - pen.widthMm) > 0.005
        ? ` stroke-width="${fmt(stroke.widthMm, precision)}"`
        : '';
    strokePaths.push(`    <path d="${d}"${widthAttr} />`);
  }

  layers.push(
    `  <g id="handwriting-strokes" fill="none" stroke="${escapeXml(pen.color)}" stroke-width="${fmt(pen.widthMm, precision)}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${fmt(pen.opacity, 2)}">\n${strokePaths.join('\n')}\n  </g>`
  );

  const titleEl = options.title
    ? `  <title>${escapeXml(options.title)}</title>\n`
    : '';

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${A4_WIDTH_MM}mm" height="${A4_HEIGHT_MM}mm" viewBox="0 0 ${A4_WIDTH_MM} ${A4_HEIGHT_MM}">`,
    `${titleEl}${layers.join('\n')}`,
    `</svg>`,
  ].join('\n');
}

/**
 * Exports all pages (0 .. pageCount - 1) to individual 210mm x 297mm SVG strings.
 */
export function exportAllPagesToSvgs(
  strokes: RenderedStroke[],
  pageCount: number,
  options: Omit<SvgExportOptions, 'pageIndex'>
): string[] {
  const count = Math.max(1, Math.floor(pageCount));
  const result: string[] = [];
  for (let i = 0; i < count; i++) {
    result.push(
      exportPageToSvg(strokes, {
        ...options,
        pageIndex: i,
        title: options.title ? `${options.title} — Page ${i + 1}` : undefined,
      })
    );
  }
  return result;
}

/**
 * Triggers a browser download of an SVG string.
 */
export function downloadSvg(svgContent: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.svg') ? filename : `${filename}.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
