/**
 * Pure TypeScript 4-corner perspective homography solver and A4 document warp.
 * Uses 8x8 Gaussian elimination with partial pivoting and bilinear resampling.
 */

export interface Pt {
  x: number;
  y: number;
}

export type Quad = [Pt, Pt, Pt, Pt];

/**
 * Default inset document corners (top-left, top-right, bottom-right, bottom-left)
 * normalized in [0, 1] space.
 */
export function autoDetectDefaultCorners(): Quad {
  return [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
  ];
}

/**
 * Solves an 8x8 linear system `A * x = b` via Gaussian elimination with partial pivoting.
 */
function solve8x8(matrix: number[][], rhs: number[]): number[] {
  const n = 8;
  const a: number[][] = matrix.map((row, i) => [...row, rhs[i]]);

  for (let col = 0; col < n; col++) {
    // Partial pivoting for numerical stability
    let pivotRow = col;
    let maxVal = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(a[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }

    if (maxVal < 1e-12) {
      throw new Error('Degenerate quad: corners are collinear or duplicated.');
    }

    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }

    const pivot = a[col][col];
    for (let j = col; j <= n; j++) {
      a[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        a[row][j] -= factor * a[col][j];
      }
    }
  }

  const solution: number[] = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    solution[i] = a[i][n];
  }
  return solution;
}

/**
 * Computes the 3x3 projective homography matrix `H` (row-major 9-element array)
 * mapping each point in `src` to the corresponding point in `dst`.
 */
export function computeHomography(src: Quad, dst: Quad): number[] {
  const a: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = src[i].x;
    const y = src[i].y;
    const u = dst[i].x;
    const v = dst[i].y;

    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);

    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solve8x8(a, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Analytically inverts a row-major 3x3 matrix.
 */
export function invert3x3(m: readonly number[]): number[] {
  if (m.length !== 9) {
    throw new Error('invert3x3 expects a 9-element row-major matrix.');
  }

  const [a, b, c, d, e, f, g, h, i] = m;

  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;

  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);

  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;

  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < 1e-12) {
    throw new Error('Matrix is singular and cannot be inverted.');
  }

  const invDet = 1 / det;
  return [
    c00 * invDet,
    c10 * invDet,
    c20 * invDet,
    c01 * invDet,
    c11 * invDet,
    c21 * invDet,
    c02 * invDet,
    c12 * invDet,
    c22 * invDet,
  ];
}

/**
 * Applies a 3x3 row-major homography matrix to a 2D point.
 */
export function applyHomography(h: readonly number[], p: Pt): Pt {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) * invW,
    y: (h[3] * p.x + h[4] * p.y + h[5]) * invW,
  };
}

/**
 * Warps the quadrilateral defined by `cornersNormalized` ([TL, TR, BR, BL] in 0..1)
 * from a phone photo or canvas onto a flat A4 canvas (`1240 x 1754` @ ~150 DPI by default),
 * using bilinear interpolation, and returns a JPEG data URL (quality 0.86).
 */
export function warpImageToA4(
  image: HTMLImageElement | HTMLCanvasElement,
  cornersNormalized: Quad,
  outputWidth = 1240,
  outputHeight = 1754
): string {
  const srcWidth =
    image instanceof HTMLImageElement ? image.naturalWidth || image.width : image.width;
  const srcHeight =
    image instanceof HTMLImageElement ? image.naturalHeight || image.height : image.height;

  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error('Source image has invalid dimensions.');
  }

  // Draw source image onto an offscreen canvas to read RGBA pixels
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcWidth;
  srcCanvas.height = srcHeight;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    throw new Error('Could not obtain 2D canvas context for source image.');
  }
  srcCtx.drawImage(image, 0, 0, srcWidth, srcHeight);
  const srcData = srcCtx.getImageData(0, 0, srcWidth, srcHeight).data;

  const srcQuad: Quad = [
    { x: cornersNormalized[0].x * srcWidth, y: cornersNormalized[0].y * srcHeight },
    { x: cornersNormalized[1].x * srcWidth, y: cornersNormalized[1].y * srcHeight },
    { x: cornersNormalized[2].x * srcWidth, y: cornersNormalized[2].y * srcHeight },
    { x: cornersNormalized[3].x * srcWidth, y: cornersNormalized[3].y * srcHeight },
  ];

  const dstQuad: Quad = [
    { x: 0, y: 0 },
    { x: outputWidth, y: 0 },
    { x: outputWidth, y: outputHeight },
    { x: 0, y: outputHeight },
  ];

  // Forward homography src -> dst, then invert for dst -> src backward mapping
  const forwardH = computeHomography(srcQuad, dstQuad);
  const invH = invert3x3(forwardH);

  const h0 = invH[0];
  const h1 = invH[1];
  const h2 = invH[2];
  const h3 = invH[3];
  const h4 = invH[4];
  const h5 = invH[5];
  const h6 = invH[6];
  const h7 = invH[7];
  const h8 = invH[8];

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outputWidth;
  outCanvas.height = outputHeight;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Could not obtain 2D canvas context for output A4 image.');
  }

  const outImageData = outCtx.createImageData(outputWidth, outputHeight);
  const dstData = outImageData.data;

  const maxSrcX = srcWidth - 1;
  const maxSrcY = srcHeight - 1;

  for (let dy = 0; dy < outputHeight; dy++) {
    const py = dy + 0.5;
    const rowX = h1 * py + h2;
    const rowY = h4 * py + h5;
    const rowW = h7 * py + h8;
    const rowOffset = dy * outputWidth * 4;

    for (let dx = 0; dx < outputWidth; dx++) {
      const px = dx + 0.5;
      const w = h6 * px + rowW;
      const sx = (h0 * px + rowX) / w - 0.5;
      const sy = (h3 * px + rowY) / w - 0.5;

      const dstIdx = rowOffset + dx * 4;

      if (sx < 0 || sy < 0 || sx > maxSrcX || sy > maxSrcY) {
        // Fill out-of-frame pixels with clean paper white
        dstData[dstIdx] = 255;
        dstData[dstIdx + 1] = 255;
        dstData[dstIdx + 2] = 255;
        dstData[dstIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxSrcX ? x0 + 1 : maxSrcX;
      const y1 = y0 < maxSrcY ? y0 + 1 : maxSrcY;

      const fx = sx - x0;
      const fy = sy - y0;
      const omfx = 1 - fx;
      const omfy = 1 - fy;

      const w00 = omfx * omfy;
      const w10 = fx * omfy;
      const w01 = omfx * fy;
      const w11 = fx * fy;

      const idx00 = (y0 * srcWidth + x0) * 4;
      const idx10 = (y0 * srcWidth + x1) * 4;
      const idx01 = (y1 * srcWidth + x0) * 4;
      const idx11 = (y1 * srcWidth + x1) * 4;

      dstData[dstIdx] =
        srcData[idx00] * w00 +
        srcData[idx10] * w10 +
        srcData[idx01] * w01 +
        srcData[idx11] * w11;
      dstData[dstIdx + 1] =
        srcData[idx00 + 1] * w00 +
        srcData[idx10 + 1] * w10 +
        srcData[idx01 + 1] * w01 +
        srcData[idx11 + 1] * w11;
      dstData[dstIdx + 2] =
        srcData[idx00 + 2] * w00 +
        srcData[idx10 + 2] * w10 +
        srcData[idx01 + 2] * w01 +
        srcData[idx11 + 2] * w11;
      dstData[dstIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImageData, 0, 0);
  return outCanvas.toDataURL('image/jpeg', 0.86);
}
