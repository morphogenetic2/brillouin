import {
  RegionCode,
  type BoxPlotStats,
  type ParameterKey,
  type RegionStats,
  type SliceBoxPlots,
  type SliceFlag,
  type SliceStats,
} from './types';

/**
 * Computes N, mean, and two-pass sample SD (ddof = 1; NaN for N <= 1) over finite values.
 */
export function computeRegionParamStats(
  values: Float64Array,
  regions: Uint8Array,
  targetRegion: number,
): { stats: RegionStats; finiteValues: number[] } {
  const finiteValues: number[] = [];
  let nExcluded = 0;

  const len = Math.min(values.length, regions.length);
  for (let i = 0; i < len; i++) {
    if (regions[i] !== targetRegion) continue;
    const v = values[i]!;
    if (Number.isFinite(v)) {
      finiteValues.push(v);
    } else {
      nExcluded++;
    }
  }

  const n = finiteValues.length;
  if (n === 0) {
    return {
      stats: { n: 0, nExcluded, mean: Number.NaN, sd: Number.NaN },
      finiteValues,
    };
  }

  // Pass 1: mean
  let sum = 0;
  for (let i = 0; i < n; i++) sum += finiteValues[i]!;
  const mean = sum / n;

  // Pass 2: sample SD (ddof = 1)
  let sd = Number.NaN;
  if (n > 1) {
    let sqSum = 0;
    for (let i = 0; i < n; i++) {
      const d = finiteValues[i]! - mean;
      sqSum += d * d;
    }
    sd = Math.sqrt(sqSum / (n - 1));
  }

  return {
    stats: { n, nExcluded, mean, sd },
    finiteValues,
  };
}

function linearQuantile(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0]!;
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

/**
 * Computes box plot statistics (Q1, median, Q3 with linear interpolation,
 * whiskers = most extreme values within 1.5 * IQR, outliers).
 */
export function computeBoxPlotStats(values: readonly number[]): BoxPlotStats {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      min: Number.NaN,
      q1: Number.NaN,
      median: Number.NaN,
      q3: Number.NaN,
      max: Number.NaN,
      whiskerLow: Number.NaN,
      whiskerHigh: Number.NaN,
      outliers: [],
    };
  }

  const sorted = values.slice().sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted[n - 1]!;
  const q1 = linearQuantile(sorted, 0.25);
  const median = linearQuantile(sorted, 0.5);
  const q3 = linearQuantile(sorted, 0.75);
  const iqr = q3 - q1;
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;

  let whiskerLow = max;
  let whiskerHigh = min;
  const outliers: number[] = [];

  for (let i = 0; i < n; i++) {
    const v = sorted[i]!;
    if (v < lowFence || v > highFence) {
      outliers.push(v);
    } else {
      if (v < whiskerLow) whiskerLow = v;
      if (v > whiskerHigh) whiskerHigh = v;
    }
  }

  if (whiskerLow > whiskerHigh) {
    whiskerLow = q1;
    whiskerHigh = q3;
  }

  return { n, min, q1, median, q3, max, whiskerLow, whiskerHigh, outliers };
}

export function computeSliceStatsAndBoxPlots(
  maps: Record<ParameterKey, Float64Array>,
  regions: Uint8Array,
): { stats: SliceStats; boxPlots: SliceBoxPlots } {
  let fgCount = 0;
  let bgCount = 0;
  let exCount = 0;
  let ndCount = 0;

  for (let i = 0; i < regions.length; i++) {
    switch (regions[i]) {
      case RegionCode.Foreground:
        fgCount++;
        break;
      case RegionCode.Background:
        bgCount++;
        break;
      case RegionCode.Excluded:
        exCount++;
        break;
      default:
        ndCount++;
        break;
    }
  }

  const fgShift = computeRegionParamStats(maps.shift, regions, RegionCode.Foreground);
  const fgFwhm = computeRegionParamStats(maps.fwhm, regions, RegionCode.Foreground);
  const fgAmp = computeRegionParamStats(maps.amplitude, regions, RegionCode.Foreground);

  const bgShift = computeRegionParamStats(maps.shift, regions, RegionCode.Background);
  const bgFwhm = computeRegionParamStats(maps.fwhm, regions, RegionCode.Background);
  const bgAmp = computeRegionParamStats(maps.amplitude, regions, RegionCode.Background);

  const exShift = computeRegionParamStats(maps.shift, regions, RegionCode.Excluded);
  const exFwhm = computeRegionParamStats(maps.fwhm, regions, RegionCode.Excluded);
  const exAmp = computeRegionParamStats(maps.amplitude, regions, RegionCode.Excluded);

  return {
    stats: {
      foreground: {
        shift: fgShift.stats,
        fwhm: fgFwhm.stats,
        amplitude: fgAmp.stats,
      },
      background: {
        shift: bgShift.stats,
        fwhm: bgFwhm.stats,
        amplitude: bgAmp.stats,
      },
      excluded: {
        shift: exShift.stats,
        fwhm: exFwhm.stats,
        amplitude: exAmp.stats,
      },
      counts: {
        foreground: fgCount,
        background: bgCount,
        excluded: exCount,
        nodata: ndCount,
      },
    },
    boxPlots: {
      shift: {
        foreground: computeBoxPlotStats(fgShift.finiteValues),
        background: computeBoxPlotStats(bgShift.finiteValues),
        excluded: computeBoxPlotStats(exShift.finiteValues),
      },
      fwhm: {
        foreground: computeBoxPlotStats(fgFwhm.finiteValues),
        background: computeBoxPlotStats(bgFwhm.finiteValues),
        excluded: computeBoxPlotStats(exFwhm.finiteValues),
      },
      amplitude: {
        foreground: computeBoxPlotStats(fgAmp.finiteValues),
        background: computeBoxPlotStats(bgAmp.finiteValues),
        excluded: computeBoxPlotStats(exAmp.finiteValues),
      },
    },
  };
}

export interface FlagInputs {
  hasFrame: boolean;
  centreOk: boolean;
  hasFrontPanel: boolean;
  scaleSource: 'panel' | 'manual' | 'fallback' | 'missing';
  scaleMismatch: boolean;
  isAllBackgroundMode: boolean; // true when no segmentation ops exist
  stats: SliceStats | null;
  hasError: boolean;
}

/**
 * Computes the deterministic set of review flags for a slice per Section 8.1.
 */
export function computeSliceFlags(input: FlagInputs): SliceFlag[] {
  const flags: SliceFlag[] = [];

  if (input.hasError) flags.push('error');
  if (!input.hasFrame) flags.push('no-frame');
  if (input.hasFrame && !input.centreOk) flags.push('centre-mismatch');
  if (!input.hasFrontPanel) flags.push('no-front-panel');

  if (input.scaleSource === 'missing') {
    flags.push('scale-missing');
  } else if (input.scaleSource === 'fallback') {
    flags.push('scale-fallback');
  }
  if (input.scaleMismatch) {
    flags.push('scale-mismatch');
  }

  if (input.stats) {
    const fgN = input.stats.foreground.shift.n;
    const bgN = input.stats.background.shift.n;

    const fgEmpty = !input.isAllBackgroundMode && fgN === 0;
    const bgEmpty = bgN === 0;
    if (fgEmpty || bgEmpty) {
      flags.push('empty-region');
    }

    const fgLow = !input.isAllBackgroundMode && fgN >= 1 && fgN <= 4;
    const bgLow = bgN >= 1 && bgN <= 4;
    if (fgLow || bgLow) {
      flags.push('low-n');
    }
  }

  return flags;
}
