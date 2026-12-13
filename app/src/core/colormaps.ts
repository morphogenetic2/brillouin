import type { ColormapName } from './types';

export const COLORMAP_OPTIONS: readonly { value: ColormapName; label: string }[] = [
  { value: 'viridis', label: 'Viridis' },
  { value: 'cividis', label: 'Cividis (Colorblind-safe)' },
  { value: 'turbo', label: 'Turbo' },
  { value: 'gray', label: 'Grayscale (Perceptual)' },
];

// Key stops for perceptually uniform scientific colormaps (Matplotlib, Google Turbo)
const VIRIDIS_STOPS: readonly [number, number, number][] = [
  [68, 1, 84],
  [72, 40, 120],
  [62, 74, 137],
  [49, 104, 142],
  [38, 130, 142],
  [31, 158, 137],
  [53, 183, 121],
  [109, 205, 89],
  [180, 222, 44],
  [253, 231, 37],
];

const CIVIDIS_STOPS: readonly [number, number, number][] = [
  [0, 32, 81],
  [10, 50, 106],
  [44, 68, 110],
  [74, 86, 108],
  [100, 104, 113],
  [124, 123, 120],
  [149, 143, 120],
  [176, 165, 114],
  [204, 187, 105],
  [233, 210, 87],
  [253, 234, 69],
];

const TURBO_STOPS: readonly [number, number, number][] = [
  [48, 18, 59],
  [65, 69, 171],
  [44, 123, 240],
  [27, 174, 217],
  [47, 216, 148],
  [129, 240, 74],
  [207, 232, 42],
  [251, 185, 56],
  [244, 108, 25],
  [196, 37, 6],
  [122, 4, 3],
];

function buildLut(stops: readonly [number, number, number][]): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  const maxIdx = stops.length - 1;
  for (let i = 0; i < 256; i++) {
    const pos = (i / 255) * maxIdx;
    const lo = Math.floor(pos);
    const hi = Math.min(maxIdx, lo + 1);
    const t = pos - lo;
    const c0 = stops[lo]!;
    const c1 = stops[hi]!;
    lut[i * 3] = Math.round(c0[0] + t * (c1[0] - c0[0]));
    lut[i * 3 + 1] = Math.round(c0[1] + t * (c1[1] - c0[1]));
    lut[i * 3 + 2] = Math.round(c0[2] + t * (c1[2] - c0[2]));
  }
  return lut;
}

/**
 * Builds a perceptually uniform grayscale LUT using linear CIE L* (5..98)
 * converted to sRGB, so perceived brightness steps are uniform across the range.
 */
function buildPerceptualGrayLut(): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const L = 5 + (i / 255) * 93; // CIE L* in [5, 98]
    const fy = (L + 16) / 116;
    const Y = fy > 6 / 29 ? fy * fy * fy : (108 / 841) * (fy - 4 / 29);
    const srgb = Y <= 0.0031308 ? 12.92 * Y : 1.055 * Math.pow(Y, 1 / 2.4) - 0.055;
    const v = Math.max(0, Math.min(255, Math.round(srgb * 255)));
    lut[i * 3] = v;
    lut[i * 3 + 1] = v;
    lut[i * 3 + 2] = v;
  }
  return lut;
}

const LUTS: Record<ColormapName, Uint8Array> = {
  viridis: buildLut(VIRIDIS_STOPS),
  cividis: buildLut(CIVIDIS_STOPS),
  turbo: buildLut(TURBO_STOPS),
  gray: buildPerceptualGrayLut(),
};

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
const PACKED_RGBA_LUTS: Partial<Record<ColormapName, Uint32Array>> = {};

/**
 * Returns a cached 256-entry packed RGBA Uint32 LUT (alpha = 255) for zero-allocation
 * pixel writes into ImageData Uint32Array views.
 */
export function getColormapPackedLut(name: ColormapName): Uint32Array {
  const key: ColormapName = name in LUTS ? name : 'viridis';
  const existing = PACKED_RGBA_LUTS[key];
  if (existing) return existing;
  const rgb = LUTS[key];
  const packed = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const r = rgb[i * 3]!;
    const g = rgb[i * 3 + 1]!;
    const b = rgb[i * 3 + 2]!;
    packed[i] = (
      IS_LITTLE_ENDIAN
        ? (0xff << 24) | (b << 16) | (g << 8) | r
        : (r << 24) | (g << 16) | (b << 8) | 0xff
    ) >>> 0;
  }
  PACKED_RGBA_LUTS[key] = packed;
  return packed;
}

/**
 * Returns out-of-gamut, high-contrast overlay colors tailored to the active colormap:
 * - Grayscale: emerald green FG + royal blue BG
 * - Viridis / Cividis (cool blue-green-yellow): hot magenta FG + warm amber-orange BG
 * - Turbo (full rainbow): hot magenta FG + crisp white BG
 */
export function getColormapOverlayStyle(colormap: ColormapName): {
  useGreenBlue: boolean;
  fgHex: string;
  fgRgb: readonly [number, number, number];
  bgHex: string;
  bgRgb: readonly [number, number, number];
  bgBorderRgba: string;
} {
  if (colormap === 'gray') {
    return {
      useGreenBlue: true,
      fgHex: '#22c55e',
      fgRgb: [34, 197, 94],
      bgHex: '#3b82f6',
      bgRgb: [59, 130, 246],
      bgBorderRgba: 'rgba(59, 130, 246, 0.85)',
    };
  }
  if (colormap === 'turbo') {
    return {
      useGreenBlue: false,
      fgHex: '#ff2bd6',
      fgRgb: [255, 43, 214],
      bgHex: '#f8fafc',
      bgRgb: [248, 250, 252],
      bgBorderRgba: 'rgba(248, 250, 252, 0.94)',
    };
  }
  // Viridis & Cividis: neither magenta nor warm amber-orange appears in the LUT
  return {
    useGreenBlue: false,
    fgHex: '#ff2bd6',
    fgRgb: [255, 43, 214],
    bgHex: '#ff9f1c',
    bgRgb: [255, 159, 28],
    bgBorderRgba: 'rgba(255, 159, 28, 0.94)',
  };
}

export function sampleColormap(name: ColormapName, t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const idx = Math.round(clamped * 255) * 3;
  const lut = LUTS[name] ?? LUTS.viridis;
  return [lut[idx]!, lut[idx + 1]!, lut[idx + 2]!];
}

export function colormapCssGradient(name: ColormapName): string {
  const stops: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const [r, g, b] = sampleColormap(name, t);
    stops.push(`rgb(${r}, ${g}, ${b}) ${Math.round(t * 100)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
