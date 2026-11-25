import type { ColormapName } from './types';

// Key stops for perceptually uniform Viridis and Google Turbo colormaps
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
  turbo: buildLut(TURBO_STOPS),
  gray: buildPerceptualGrayLut(),
};

export function sampleColormap(name: ColormapName, t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const idx = Math.round(clamped * 255) * 3;
  const lut = LUTS[name];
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
