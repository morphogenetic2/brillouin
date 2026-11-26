import type { ColormapName } from './types';

export const COLORMAP_OPTIONS: readonly { value: ColormapName; label: string }[] = [
  { value: 'viridis', label: 'Viridis' },
  { value: 'inferno', label: 'Inferno' },
  { value: 'magma', label: 'Magma' },
  { value: 'plasma', label: 'Plasma' },
  { value: 'cividis', label: 'Cividis (Colorblind-safe)' },
  { value: 'rocket', label: 'Rocket' },
  { value: 'turbo', label: 'Turbo' },
  { value: 'gray', label: 'Grayscale (Perceptual)' },
];

// Key stops for perceptually uniform scientific colormaps (Matplotlib, Seaborn, Google Turbo)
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

const INFERNO_STOPS: readonly [number, number, number][] = [
  [0, 0, 4],
  [27, 12, 65],
  [74, 12, 107],
  [120, 28, 109],
  [165, 44, 96],
  [207, 68, 70],
  [237, 105, 37],
  [251, 155, 6],
  [247, 209, 61],
  [244, 236, 118],
  [252, 255, 164],
];

const MAGMA_STOPS: readonly [number, number, number][] = [
  [0, 0, 4],
  [24, 15, 61],
  [68, 15, 118],
  [114, 31, 129],
  [158, 47, 127],
  [205, 64, 113],
  [241, 96, 93],
  [253, 149, 103],
  [254, 198, 138],
  [252, 234, 179],
  [252, 253, 191],
];

const PLASMA_STOPS: readonly [number, number, number][] = [
  [13, 8, 135],
  [65, 4, 157],
  [106, 0, 168],
  [143, 13, 164],
  [177, 42, 144],
  [204, 71, 120],
  [225, 100, 98],
  [242, 132, 75],
  [252, 166, 54],
  [252, 206, 37],
  [240, 249, 33],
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

const ROCKET_STOPS: readonly [number, number, number][] = [
  [3, 5, 26],
  [34, 19, 49],
  [72, 28, 72],
  [112, 31, 87],
  [154, 28, 91],
  [194, 31, 81],
  [226, 57, 66],
  [242, 103, 73],
  [245, 148, 107],
  [247, 194, 161],
  [250, 235, 221],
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
  inferno: buildLut(INFERNO_STOPS),
  magma: buildLut(MAGMA_STOPS),
  plasma: buildLut(PLASMA_STOPS),
  cividis: buildLut(CIVIDIS_STOPS),
  rocket: buildLut(ROCKET_STOPS),
  turbo: buildLut(TURBO_STOPS),
  gray: buildPerceptualGrayLut(),
};

/**
 * Returns high-contrast overlay colors tailored to the active colormap:
 * - Warm & grayscale maps (no green/cyan): vivid green FG + sky-blue BG
 * - Cool/rainbow maps (Viridis, Turbo, Cividis): vivid magenta FG + white BG grid
 */
export function getColormapOverlayStyle(colormap: ColormapName): {
  useGreenBlue: boolean;
  fgHex: string;
  fgRgb: readonly [number, number, number];
  bgBorderRgba: string;
} {
  if (
    colormap === 'gray' ||
    colormap === 'inferno' ||
    colormap === 'magma' ||
    colormap === 'plasma' ||
    colormap === 'rocket'
  ) {
    return {
      useGreenBlue: true,
      fgHex: '#22c55e',
      fgRgb: [34, 197, 94],
      bgBorderRgba: 'rgba(56, 189, 248, 0.72)',
    };
  }
  return {
    useGreenBlue: false,
    fgHex: '#ff2bd6',
    fgRgb: [255, 43, 214],
    bgBorderRgba: 'rgba(255, 255, 255, 0.5)',
  };
}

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
