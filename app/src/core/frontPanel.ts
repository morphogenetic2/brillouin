import type { DecodedImage, FrameRect } from './types';

/**
 * 9px-tall binary bitmap templates for the LabVIEW Front Panel font (0-9 and '.').
 * Extracted directly from LightMachinery Front Panel screenshots.
 */
const GLYPH_TEMPLATES: Record<string, string[]> = {
  '0': [
    '01110',
    '10010',
    '10011',
    '10001',
    '10001',
    '10001',
    '10011',
    '10010',
    '01110',
  ],
  '1': [
    '001',
    '111',
    '001',
    '001',
    '001',
    '001',
    '001',
    '001',
    '001',
  ],
  '2': [
    '011110',
    '000010',
    '000010',
    '000010',
    '000110',
    '001100',
    '010000',
    '010000',
    '111111',
  ],
  '3': [
    '11110',
    '00010',
    '00010',
    '00010',
    '11100',
    '00010',
    '00011',
    '00010',
    '11110',
  ],
  '4': [
    '000110',
    '000110',
    '001110',
    '001010',
    '010010',
    '110010',
    '111111',
    '000010',
    '000010',
  ],
  '5': [
    '11110',
    '11000',
    '10000',
    '11110',
    '00010',
    '00011',
    '00011',
    '00010',
    '11110',
  ],
  '6': [
    '01110',
    '11000',
    '10000',
    '11110',
    '10011',
    '10001',
    '10001',
    '10011',
    '01110',
  ],
  '7': [
    '111111',
    '000011',
    '000010',
    '000010',
    '000100',
    '000100',
    '001100',
    '001000',
    '001000',
  ],
  '8': [
    '001110',
    '010010',
    '010011',
    '010010',
    '001110',
    '010011',
    '110001',
    '010011',
    '011110',
  ],
  '9': [
    '01110',
    '11001',
    '10001',
    '10001',
    '11001',
    '01111',
    '00001',
    '00011',
    '01110',
  ],
  '.': [
    '0',
    '0',
    '0',
    '0',
    '0',
    '0',
    '0',
    '1',
    '1',
  ],
};

// Fixed ROI in the 1770x767 LightMachinery LabVIEW Front Panel screenshot
const TEXT_BOX = { x0: 302, x1: 347, y0: 503, y1: 519 };
const PREVIEW_CROP = { x0: 280, y0: 478, width: 115, height: 54 };

export interface FrontPanelReadResult {
  pxPerMm: number | null;
  rawText: string;
  cropRgba: Uint8ClampedArray;
  cropWidth: number;
  cropHeight: number;
}

/**
 * Extracts a preview crop around the "XY, px/mm" control and reads the numeric value
 * using deterministic template matching over the fixed LabVIEW Front Panel ROI.
 */
export function readFrontPanelScale(image: DecodedImage): FrontPanelReadResult {
  const { width, height, rgba } = image;

  const cx0 = Math.max(0, Math.min(width - 1, PREVIEW_CROP.x0));
  const cy0 = Math.max(0, Math.min(height - 1, PREVIEW_CROP.y0));
  const cw = Math.max(1, Math.min(PREVIEW_CROP.width, width - cx0));
  const ch = Math.max(1, Math.min(PREVIEW_CROP.height, height - cy0));

  const cropRgba = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((cy0 + y) * width + cx0) * 4;
    const dstStart = y * cw * 4;
    cropRgba.set(rgba.subarray(srcStart, srcStart + cw * 4), dstStart);
  }

  if (width < TEXT_BOX.x1 + 1 || height < TEXT_BOX.y1 + 1) {
    return { pxPerMm: null, rawText: '', cropRgba, cropWidth: cw, cropHeight: ch };
  }

  // Convert text box interior to grayscale
  const bw = TEXT_BOX.x1 - TEXT_BOX.x0 + 1;
  const bh = TEXT_BOX.y1 - TEXT_BOX.y0 + 1;
  const gray = new Uint8Array(bw * bh);
  let maxGray = 0;
  let minGray = 255;

  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const p = ((TEXT_BOX.y0 + y) * width + (TEXT_BOX.x0 + x)) * 4;
      const g = Math.round(0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!);
      gray[y * bw + x] = g;
      if (g > maxGray) maxGray = g;
      if (g < minGray) minGray = g;
    }
  }

  // No contrast -> unreadable
  if (maxGray - minGray < 25) {
    return { pxPerMm: null, rawText: '', cropRgba, cropWidth: cw, cropHeight: ch };
  }

  // Adaptive threshold between background (white ~245) and dimmed LabVIEW text (~110..175)
  const thresh = Math.round(minGray + (maxGray - minGray) * 0.65);

  // Locate the 9-row vertical band containing ink
  let firstInkRow = -1;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      if (gray[y * bw + x]! < thresh) {
        firstInkRow = y;
        break;
      }
    }
    if (firstInkRow !== -1) break;
  }

  if (firstInkRow === -1 || firstInkRow + 9 > bh) {
    return { pxPerMm: null, rawText: '', cropRgba, cropWidth: cw, cropHeight: ch };
  }

  const stripH = 9;
  const bin: number[][] = [];
  for (let r = 0; r < stripH; r++) {
    const row: number[] = [];
    for (let x = 0; x < bw; x++) {
      row.push(gray[(firstInkRow + r) * bw + x]! < thresh ? 1 : 0);
    }
    bin.push(row);
  }

  // Precompute ink count per column
  const colInk = new Int32Array(bw);
  for (let x = 0; x < bw; x++) {
    let c = 0;
    for (let r = 0; r < stripH; r++) c += bin[r]![x]!;
    colInk[x] = c;
  }

  // Dynamic programming alignment of templates + 1px blank columns across x = 0..bw
  const templates = Object.entries(GLYPH_TEMPLATES).map(([chKey, rows]) => {
    const tw = rows[0]!.length;
    const mat = rows.map((r) => Array.from(r).map((c) => (c === '1' ? 1 : 0)));
    return { ch: chKey, tw, mat };
  });

  const INF = 1e9;
  const dp = new Float64Array(bw + 1).fill(INF);
  const prev = new Int32Array(bw + 1).fill(-1);
  const choice: string[] = new Array(bw + 1).fill('');
  dp[0] = 0;

  for (let x = 0; x < bw; x++) {
    if (dp[x]! >= INF) continue;

    // Option 1: advance 1 blank column (penalize skipping ink pixels)
    const blankCost = colInk[x]! * 2.5 + 0.05;
    if (dp[x]! + blankCost < dp[x + 1]!) {
      dp[x + 1] = dp[x]! + blankCost;
      prev[x + 1] = x;
      choice[x + 1] = '';
    }

    // Option 2: place a glyph template at x
    for (const tpl of templates) {
      const endX = x + tpl.tw;
      if (endX > bw) continue;

      let mismatch = 0;
      let total = stripH * tpl.tw;
      for (let r = 0; r < stripH; r++) {
        const bRow = bin[r]!;
        const tRow = tpl.mat[r]!;
        for (let c = 0; c < tpl.tw; c++) {
          if (bRow[x + c] !== tRow[c]) mismatch++;
        }
      }

      // Reject poor template matches
      const maxAllowedRatio = tpl.ch === '.' ? 0.12 : 0.25;
      if (mismatch / total > maxAllowedRatio) continue;

      const cost = mismatch + 0.2;
      if (dp[x]! + cost < dp[endX]!) {
        dp[endX] = dp[x]! + cost;
        prev[endX] = x;
        choice[endX] = tpl.ch;
      }
    }
  }

  // Reconstruct recognized string
  const chars: string[] = [];
  let cur = bw;
  while (cur > 0 && prev[cur] !== -1) {
    const ch = choice[cur];
    if (ch) chars.push(ch);
    cur = prev[cur]!;
  }
  chars.reverse();
  const rawText = chars.join('');

  // Validate numeric format (single optional decimal point, positive value)
  if (!/^\d+(?:\.\d+)?$/.test(rawText)) {
    return { pxPerMm: null, rawText, cropRgba, cropWidth: cw, cropHeight: ch };
  }

  const parsed = Number(rawText);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { pxPerMm: null, rawText, cropRgba, cropWidth: cw, cropHeight: ch };
  }

  return { pxPerMm: parsed, rawText, cropRgba, cropWidth: cw, cropHeight: ch };
}

/**
 * Cross-checks the Front Panel px/mm scale against the scan extent (stepMm * (N - 1))
 * and the detected yellow frame width.
 * Returns true if they agree within ~10% (or ±1 scan step), false for scale-mismatch.
 */
export function checkScaleAgreement(
  pxPerMm: number | null,
  frame: FrameRect | null,
  stepMm: number,
  N: number,
  relativeTolerance = 0.1,
): boolean {
  if (pxPerMm === null || !Number.isFinite(pxPerMm) || pxPerMm <= 0) return true;
  if (!frame || stepMm <= 0 || N <= 1) return true;

  const scanExtentMm = stepMm * (N - 1);
  const expectedFramePx = scanExtentMm * pxPerMm;
  const actualFramePx = frame.right - frame.left;

  if (expectedFramePx <= 0 || actualFramePx <= 0) return true;

  const oneStepPx = stepMm * pxPerMm;
  const diffPx = Math.abs(actualFramePx - expectedFramePx);
  const allowedPx = Math.max(expectedFramePx * relativeTolerance, oneStepPx * 1.15);

  return diffPx <= allowedPx;
}
