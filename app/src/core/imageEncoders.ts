import { generateNiceTicks } from './spectrum';

/**
 * Pure binary image encoders (24-bit BMP, baseline 24-bit RGB TIFF 6.0) and
 * standalone spectrum SVG renderer for PNG / SVG / BMP / TIFF export.
 */

export type SpectrumExportFormat = 'png' | 'svg' | 'bmp' | 'tiff';
export type SpectrumExportTheme = 'light' | 'dark';

/**
 * Encodes top-down RGBA pixels into an uncompressed 24-bit Windows BMP (BGR, bottom-up, 300 DPI).
 */
export function encodeBmp24(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const rowStride = (width * 3 + 3) & ~3;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);

  // BITMAPFILEHEADER (14 bytes)
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true); // positive = bottom-up
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // 24-bit RGB
  view.setUint32(30, 0, true); // BI_RGB (uncompressed)
  view.setUint32(34, pixelBytes, true);
  view.setInt32(38, 11811, true); // ~300 DPI
  view.setInt32(42, 11811, true); // ~300 DPI
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  // Pixel data: bottom-up BGR rows
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < width; x++) {
      const sp = srcRow + x * 4;
      const dp = dstRow + x * 3;
      out[dp] = rgba[sp + 2]!; // B
      out[dp + 1] = rgba[sp + 1]!; // G
      out[dp + 2] = rgba[sp]!; // R
    }
  }

  return out;
}

/**
 * Encodes top-down RGBA pixels into an uncompressed Baseline TIFF 6.0 24-bit RGB image (300 DPI).
 * Compatible with ImageJ/Fiji, Photoshop, Windows Photos, macOS Preview, and Python tifffile/PIL.
 */
export function encodeTiff24(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const numEntries = 12;
  const ifdOffset = 8;
  const ifdSize = 2 + numEntries * 12 + 4; // 150 bytes -> ends at 158
  const bitsPerSampleOffset = ifdOffset + ifdSize; // 158 (6 bytes + 2 pad -> 166)
  const xResOffset = bitsPerSampleOffset + 8; // 166 (8 bytes)
  const yResOffset = xResOffset + 8; // 174 (8 bytes)
  const pixelOffset = yResOffset + 8; // 182
  const pixelBytes = width * height * 3;
  const totalBytes = pixelOffset + pixelBytes;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // TIFF Header (8 bytes, little-endian 'II', magic 42)
  out[0] = 0x49; // 'I'
  out[1] = 0x49; // 'I'
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  // IFD entry writer (tags must be in ascending tag-ID order)
  view.setUint16(ifdOffset, numEntries, true);
  let pos = ifdOffset + 2;
  const writeTag = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      // SHORT inline in first 2 bytes of 4-byte value field
      view.setUint16(pos + 8, valueOrOffset, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, valueOrOffset, true);
    }
    pos += 12;
  };

  const TYPE_SHORT = 3;
  const TYPE_LONG = 4;
  const TYPE_RATIONAL = 5;

  writeTag(256, TYPE_LONG, 1, width); // ImageWidth
  writeTag(257, TYPE_LONG, 1, height); // ImageLength
  writeTag(258, TYPE_SHORT, 3, bitsPerSampleOffset); // BitsPerSample = [8, 8, 8]
  writeTag(259, TYPE_SHORT, 1, 1); // Compression = None
  writeTag(262, TYPE_SHORT, 1, 2); // PhotometricInterpretation = RGB
  writeTag(273, TYPE_LONG, 1, pixelOffset); // StripOffsets
  writeTag(277, TYPE_SHORT, 1, 3); // SamplesPerPixel = 3
  writeTag(278, TYPE_LONG, 1, height); // RowsPerStrip
  writeTag(279, TYPE_LONG, 1, pixelBytes); // StripByteCounts
  writeTag(282, TYPE_RATIONAL, 1, xResOffset); // XResolution = 300/1
  writeTag(283, TYPE_RATIONAL, 1, yResOffset); // YResolution = 300/1
  writeTag(296, TYPE_SHORT, 1, 2); // ResolutionUnit = Inch

  // Next IFD offset = 0 (single-page TIFF)
  view.setUint32(pos, 0, true);

  // BitsPerSample [8, 8, 8]
  view.setUint16(bitsPerSampleOffset, 8, true);
  view.setUint16(bitsPerSampleOffset + 2, 8, true);
  view.setUint16(bitsPerSampleOffset + 4, 8, true);

  // XResolution & YResolution = 300/1 DPI
  view.setUint32(xResOffset, 300, true);
  view.setUint32(xResOffset + 4, 1, true);
  view.setUint32(yResOffset, 300, true);
  view.setUint32(yResOffset + 4, 1, true);

  // Pixel data: top-down RGB
  let dp = pixelOffset;
  const nPixels = width * height;
  for (let i = 0; i < nPixels; i++) {
    const sp = i * 4;
    out[dp++] = rgba[sp]!; // R
    out[dp++] = rgba[sp + 1]!; // G
    out[dp++] = rgba[sp + 2]!; // B
  }

  return out;
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface FwhmLineCoords {
  x1: number;
  x2: number;
  y: number;
}

export interface SpectrumExportSvgParams {
  width: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  xMin: number;
  xMax: number;
  yLo: number;
  yHi: number;
  xAnchor?: number;
  xAxisMode: 'ghz' | 'nm';
  showRaw: boolean;
  showFit: boolean;
  showFwhm?: boolean;
  rawPath: string;
  antiStokesPath: string;
  stokesPath: string;
  antiFwhmLine?: FwhmLineCoords | null;
  stokesFwhmLine?: FwhmLineCoords | null;
  rayleighX: number;
  antiCenterX: number | null;
  stokesCenterX: number | null;
  theme: SpectrumExportTheme;
  title?: string;
}

/**
 * Generates a standalone, self-contained SVG string of the current spectrum view
 * (matching active visibility toggles, current zoomed range, and selected light/dark theme).
 */
export function buildSpectrumExportSvg(p: SpectrumExportSvgParams): string {
  const { width: w, height: h, padL, padR, padT, padB } = p;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const isLight = p.theme === 'light';

  const palette = isLight
    ? {
        bg: '#ffffff',
        border: '#cbd5e1',
        grid: '#e2e8f0',
        axis: '#334155',
        tick: '#334155',
        title: '#0f172a',
        subtitle: '#475569',
        rayleigh: '#64748b',
        raw: '#0284c7',
        antiStokes: '#16a34a',
        antiCenter: 'rgba(22, 163, 74, 0.7)',
        stokes: '#d97706',
        stokesCenter: 'rgba(217, 119, 6, 0.7)',
        legendBg: 'rgba(255, 255, 255, 0.92)',
        legendBorder: '#cbd5e1',
      }
    : {
        bg: '#080d17',
        border: '#25334d',
        grid: '#1a2438',
        axis: '#475569',
        tick: '#94a3b8',
        title: '#cbd5e1',
        subtitle: '#94a3b8',
        rayleigh: 'rgba(148, 163, 184, 0.55)',
        raw: '#38bdf8',
        antiStokes: '#22c55e',
        antiCenter: 'rgba(74, 222, 128, 0.65)',
        stokes: '#f59e0b',
        stokesCenter: 'rgba(251, 191, 36, 0.65)',
        legendBg: 'rgba(15, 23, 42, 0.88)',
        legendBorder: '#334155',
      };

  const monoFont = '"JetBrains Mono", Consolas, Menlo, monospace';
  const sansFont = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  const yTickInfo = generateNiceTicks(p.yLo, p.yHi, 5, 0);
  const ySpan = Math.max(1e-9, p.yHi - p.yLo);
  const yTicks = yTickInfo.values
    .map((val) => {
      const y = padT + ((p.yHi - val) / ySpan) * ph;
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>` +
        `<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${palette.tick}" font-family='${monoFont}' font-size="11">${val.toFixed(yTickInfo.decimals)}</text>`;
    })
    .join('');

  const xTickInfo = generateNiceTicks(p.xMin, p.xMax, 6, p.xAnchor ?? 0);
  const xSpan = Math.max(1e-9, p.xMax - p.xMin);
  const xTicks = xTickInfo.values
    .map((val) => {
      const x = padL + ((val - p.xMin) / xSpan) * pw;
      return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${h - padB}" stroke="${palette.grid}" stroke-width="1"/>` +
        `<text x="${x.toFixed(1)}" y="${h - padB + 16}" text-anchor="middle" fill="${palette.tick}" font-family='${monoFont}' font-size="11">${val.toFixed(xTickInfo.decimals)}</text>`;
    })
    .join('');

  const xLabel = p.xAxisMode === 'ghz' ? 'Brillouin Frequency Shift (GHz)' : 'Wavelength (nm)';

  const legendItems: Array<{ label: string; color: string }> = [];
  if (p.showRaw) legendItems.push({ label: 'Raw spectrum', color: palette.raw });
  if (p.showFit && p.antiStokesPath) {
    legendItems.push({ label: 'Anti-Stokes fit', color: palette.antiStokes });
  }
  if (p.showFit && p.stokesPath) {
    legendItems.push({ label: 'Stokes fit', color: palette.stokes });
  }

  let legendSvg = '';
  if (legendItems.length > 0) {
    const legW = 128;
    const legH = 12 + legendItems.length * 17;
    const legX = w - padR - legW - 10;
    const legY = padT + 10;
    const rows = legendItems
      .map((item, idx) => {
        const ry = legY + 14 + idx * 17;
        return (
          `<line x1="${legX + 10}" y1="${ry - 3}" x2="${legX + 24}" y2="${ry - 3}" stroke="${item.color}" stroke-width="2.2"/>` +
          `<text x="${legX + 31}" y="${ry + 1}" fill="${palette.title}" font-family='${sansFont}' font-size="11">${escapeXml(item.label)}</text>`
        );
      })
      .join('');
    legendSvg =
      `<rect x="${legX}" y="${legY}" width="${legW}" height="${legH}" rx="4" fill="${palette.legendBg}" stroke="${palette.legendBorder}" stroke-width="1"/>` +
      rows;
  }

  const headerSvg = p.title
    ? `<text x="${padL + 4}" y="${Math.max(13, padT - 6)}" fill="${palette.subtitle}" font-family='${monoFont}' font-size="10.5">${escapeXml(p.title)}</text>`
    : '';

  const clipParts: string[] = [];
  clipParts.push(
    `<line x1="${p.rayleighX.toFixed(1)}" y1="${padT}" x2="${p.rayleighX.toFixed(1)}" y2="${h - padB}" stroke="${palette.rayleigh}" stroke-width="1" stroke-dasharray="4 4"/>`,
  );
  if (p.showFit && p.antiCenterX !== null) {
    clipParts.push(
      `<line x1="${p.antiCenterX.toFixed(1)}" y1="${padT}" x2="${p.antiCenterX.toFixed(1)}" y2="${h - padB}" stroke="${palette.antiCenter}" stroke-width="1" stroke-dasharray="3 3"/>`,
    );
  }
  if (p.showFit && p.stokesCenterX !== null) {
    clipParts.push(
      `<line x1="${p.stokesCenterX.toFixed(1)}" y1="${padT}" x2="${p.stokesCenterX.toFixed(1)}" y2="${h - padB}" stroke="${palette.stokesCenter}" stroke-width="1" stroke-dasharray="3 3"/>`,
    );
  }
  if (p.showRaw && p.rawPath) {
    clipParts.push(
      `<path d="${p.rawPath}" fill="none" stroke="${palette.raw}" stroke-width="1.6"/>`,
    );
  }
  if (p.showFit && p.antiStokesPath) {
    clipParts.push(
      `<path d="${p.antiStokesPath}" fill="none" stroke="${palette.antiStokes}" stroke-width="2.2"/>`,
    );
  }
  if (p.showFit && p.stokesPath) {
    clipParts.push(
      `<path d="${p.stokesPath}" fill="none" stroke="${palette.stokes}" stroke-width="2.2"/>`,
    );
  }
  if (p.showFwhm && p.antiFwhmLine) {
    const l = p.antiFwhmLine;
    clipParts.push(
      `<line x1="${l.x1.toFixed(1)}" y1="${l.y.toFixed(1)}" x2="${l.x2.toFixed(1)}" y2="${l.y.toFixed(1)}" stroke="${palette.antiStokes}" stroke-width="2" stroke-dasharray="2 3" stroke-linecap="round"/>`,
    );
  }
  if (p.showFwhm && p.stokesFwhmLine) {
    const l = p.stokesFwhmLine;
    clipParts.push(
      `<line x1="${l.x1.toFixed(1)}" y1="${l.y.toFixed(1)}" x2="${l.x2.toFixed(1)}" y2="${l.y.toFixed(1)}" stroke="${palette.stokes}" stroke-width="2" stroke-dasharray="2 3" stroke-linecap="round"/>`,
    );
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<defs><clipPath id="exp-plot-clip"><rect x="${padL}" y="${padT}" width="${pw}" height="${ph}"/></clipPath></defs>` +
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${palette.bg}"/>` +
    `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="none" stroke="${palette.border}" stroke-width="1"/>` +
    headerSvg +
    yTicks +
    xTicks +
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="${palette.axis}" stroke-width="1.2"/>` +
    `<line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="${palette.axis}" stroke-width="1.2"/>` +
    `<text x="${padL + pw / 2}" y="${h - 10}" text-anchor="middle" fill="${palette.title}" font-family='${sansFont}' font-size="12" font-weight="600">${escapeXml(xLabel)}</text>` +
    `<text x="18" y="${padT + ph / 2}" text-anchor="middle" fill="${palette.title}" font-family='${sansFont}' font-size="12" font-weight="600" transform="rotate(-90 18 ${padT + ph / 2})">Intensity (a.u.)</text>` +
    `<g clip-path="url(#exp-plot-clip)">${clipParts.join('')}</g>` +
    legendSvg +
    `</svg>`
  );
}
