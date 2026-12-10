export const C_NM_GHZ = 299792458; // speed of light in nm * GHz

export interface RawSpectrum {
  wavelengthNm: Float64Array;
  amplitude: Float64Array;
}

export interface LorentzianPeakFit {
  centerGHz: number;
  centerNm: number;
  fwhmGHz: number;
  amplitude: number;
  baseline: number;
  r2: number;
  valid: boolean;
}

export interface BrillouinFitResult {
  rayleighNm: number;
  shiftGHz: Float64Array;
  antiStokes: LorentzianPeakFit; // negative shift (lambda < lambda0)
  stokes: LorentzianPeakFit; // positive shift (lambda > lambda0)
  meanShiftGHz: number;
  meanFwhmGHz: number;
  meanAmplitude: number;
  antiStokesCurve: Float64Array;
  stokesCurve: Float64Array;
}

/**
 * Parses a LightMachinery Spectrum_NNNNN.csv (wavelength_nm, amplitude_au per line).
 */
export function parseSpectrumCsv(text: string): RawSpectrum {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const wls: number[] = [];
  const amps: number[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const wlStr = parts[0]!.trim();
    const ampStr = parts[1]!.trim();
    if (!wlStr || !ampStr) continue;
    const wl = Number(wlStr);
    const amp = Number(ampStr);
    if (Number.isFinite(wl) && Number.isFinite(amp)) {
      wls.push(wl);
      amps.push(amp);
    }
  }

  return {
    wavelengthNm: new Float64Array(wls),
    amplitude: new Float64Array(amps),
  };
}

export function wavelengthToShiftGHz(wavelengthNm: number, laserNm: number): number {
  if (wavelengthNm <= 0 || laserNm <= 0) return 0;
  // Positive for Stokes (lambda > lambda0), negative for Anti-Stokes (lambda < lambda0)
  return C_NM_GHZ * (1 / laserNm - 1 / wavelengthNm);
}

export function shiftGHzToWavelength(shiftGHz: number, laserNm: number): number {
  return 1 / (1 / laserNm - shiftGHz / C_NM_GHZ);
}

export function evalLorentzian(
  x: number,
  baseline: number,
  amp: number,
  center: number,
  fwhm: number,
): number {
  const half = Math.max(1e-4, fwhm / 2);
  const u = (x - center) / half;
  return baseline + amp / (1 + u * u);
}

/**
 * Analytically resamples a fitted Lorentzian curve at `numSamples` finely spaced points
 * strictly across the visible interval `[xStart, xEnd]` (clamped to the peak's valid domain:
 * Anti-Stokes <= -1.6 GHz, Stokes >= +1.6 GHz), so zoomed-in peaks always render smoothly.
 */
export function sampleLorentzianPoints(
  peak: LorentzianPeakFit,
  side: 'antiStokes' | 'stokes',
  xAxisMode: 'ghz' | 'nm',
  rayleighNm: number,
  viewXMin: number,
  viewXMax: number,
  dataXMin: number,
  dataXMax: number,
  numSamples = 480,
): { xs: Float64Array; ys: Float64Array } {
  if (!peak.valid || !(peak.fwhmGHz > 0) || viewXMax <= viewXMin) {
    return { xs: new Float64Array(0), ys: new Float64Array(0) };
  }

  // Domain bounds for this peak side (matches Anti-Stokes <= -1.6 GHz, Stokes >= +1.6 GHz)
  const cutoffGHz = side === 'antiStokes' ? -1.6 : 1.6;
  const cutoffX =
    xAxisMode === 'ghz' ? cutoffGHz : shiftGHzToWavelength(cutoffGHz, rayleighNm);

  const domLo = side === 'antiStokes' ? dataXMin : Math.max(dataXMin, cutoffX);
  const domHi = side === 'antiStokes' ? Math.min(dataXMax, cutoffX) : dataXMax;

  // Include generous margin beyond view edges so middle-button panning stays continuous mid-drag
  const pad = (viewXMax - viewXMin) * 0.25;
  const lo = Math.max(domLo, viewXMin - pad);
  const hi = Math.min(domHi, viewXMax + pad);
  if (!(hi > lo)) {
    return { xs: new Float64Array(0), ys: new Float64Array(0) };
  }

  const count = Math.max(2, numSamples);
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const step = (hi - lo) / (count - 1);

  for (let i = 0; i < count; i++) {
    const xv = lo + i * step;
    const shiftGHz = xAxisMode === 'ghz' ? xv : wavelengthToShiftGHz(xv, rayleighNm);
    xs[i] = xv;
    ys[i] = evalLorentzian(shiftGHz, peak.baseline, peak.amplitude, peak.centerGHz, peak.fwhmGHz);
  }
  return { xs, ys };
}

/**
 * Solves a 4x4 linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solve4x4(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < 4; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > maxAbs) {
        maxAbs = v;
        pivot = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col]!;
      M[col] = M[pivot]!;
      M[pivot] = tmp;
    }
    const diag = M[col]![col]!;
    for (let j = col; j < 5; j++) M[col]![j]! /= diag;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const factor = M[r]![col]!;
      for (let j = col; j < 5; j++) {
        M[r]![j]! -= factor * M[col]![j]!;
      }
    }
  }
  return [M[0]![4]!, M[1]![4]!, M[2]![4]!, M[3]![4]!];
}

/**
 * Fits a single Lorentzian peak y0 + A / (1 + ((x - x0) / (w/2))^2)
 * using damped Levenberg-Marquardt nonlinear least squares.
 */
function fitSingleLorentzian(
  xs: readonly number[],
  ys: readonly number[],
  laserNm: number,
): LorentzianPeakFit {
  const n = xs.length;
  if (n < 5) {
    return {
      centerGHz: Number.NaN,
      centerNm: Number.NaN,
      fwhmGHz: Number.NaN,
      amplitude: Number.NaN,
      baseline: Number.NaN,
      r2: Number.NaN,
      valid: false,
    };
  }

  // Initial parameter guesses from data
  let maxIdx = 0;
  let maxY = ys[0]!;
  let minY = ys[0]!;
  for (let i = 1; i < n; i++) {
    if (ys[i]! > maxY) {
      maxY = ys[i]!;
      maxIdx = i;
    }
    if (ys[i]! < minY) minY = ys[i]!;
  }

  let baseline = minY;
  let amp = Math.max(1e-3, maxY - baseline);
  let center = xs[maxIdx]!;

  // Estimate FWHM from half-max crossings
  const halfLevel = baseline + amp * 0.5;
  let leftX = xs[0]!;
  for (let i = maxIdx; i >= 0; i--) {
    if (ys[i]! <= halfLevel) {
      leftX = xs[i]!;
      break;
    }
  }
  let rightX = xs[n - 1]!;
  for (let i = maxIdx; i < n; i++) {
    if (ys[i]! <= halfLevel) {
      rightX = xs[i]!;
      break;
    }
  }
  let fwhm = Math.max(0.15, Math.min(5.0, Math.abs(rightX - leftX) || 0.8));

  const computeCost = (b0: number, a0: number, c0: number, w0: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const r = ys[i]! - evalLorentzian(xs[i]!, b0, a0, c0, w0);
      s += r * r;
    }
    return s;
  };

  let lambda = 1e-2;
  let cost = computeCost(baseline, amp, center, fwhm);

  for (let iter = 0; iter < 40; iter++) {
    const H = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const g = [0, 0, 0, 0];
    const half = Math.max(1e-4, fwhm / 2);

    for (let i = 0; i < n; i++) {
      const dx = xs[i]! - center;
      const u = dx / half;
      const denom = 1 + u * u;
      const invD = 1 / denom;
      const invD2 = invD * invD;
      const pred = baseline + amp * invD;
      const res = ys[i]! - pred;

      const j0 = 1; // d/d(baseline)
      const j1 = invD; // d/d(amp)
      const j2 = amp * 2 * (dx / (half * half)) * invD2; // d/d(center)
      const j3 = amp * (dx * dx / (half * half * half)) * invD2; // d/d(fwhm)
      const J = [j0, j1, j2, j3];

      for (let r = 0; r < 4; r++) {
        g[r]! += J[r]! * res;
        for (let c = 0; c < 4; c++) {
          H[r]![c]! += J[r]! * J[c]!;
        }
      }
    }

    for (let d = 0; d < 4; d++) {
      H[d]![d]! += lambda * Math.max(1, H[d]![d]!);
    }

    const step = solve4x4(H, g);
    if (!step) {
      lambda *= 10;
      continue;
    }

    const nb = baseline + step[0]!;
    const na = Math.max(1e-6, amp + step[1]!);
    const nc = center + step[2]!;
    const nw = Math.max(0.05, Math.min(10.0, fwhm + step[3]!));
    const newCost = computeCost(nb, na, nc, nw);

    if (newCost < cost) {
      const relImprove = (cost - newCost) / Math.max(1e-12, cost);
      baseline = nb;
      amp = na;
      center = nc;
      fwhm = nw;
      cost = newCost;
      lambda = Math.max(1e-6, lambda * 0.3);
      if (relImprove < 1e-7) break;
    } else {
      lambda = Math.min(1e6, lambda * 5);
    }
  }

  let meanY = 0;
  for (let i = 0; i < n; i++) meanY += ys[i]!;
  meanY /= n;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    const d = ys[i]! - meanY;
    ssTot += d * d;
  }
  const r2 = ssTot > 1e-12 ? 1 - cost / ssTot : Number.NaN;

  return {
    centerGHz: center,
    centerNm: shiftGHzToWavelength(center, laserNm),
    fwhmGHz: fwhm,
    amplitude: amp,
    baseline,
    r2,
    valid: Number.isFinite(center) && Number.isFinite(fwhm) && Number.isFinite(amp),
  };
}

/**
 * Locates the central Rayleigh peak near laserNmHint (default 660 nm),
 * converts to frequency shift (GHz), and fits both Anti-Stokes and Stokes
 * Brillouin peaks with Lorentzians.
 */
export function fitBrillouinDoublet(
  spectrum: RawSpectrum,
  laserNmHint?: number | null,
): BrillouinFitResult {
  const { wavelengthNm, amplitude } = spectrum;
  const n = wavelengthNm.length;

  // Locate Rayleigh peak strictly within ±0.003 nm (~±2 GHz) of laserNmHint so
  // Pump-Killer-suppressed Rayleigh peaks are never confused with taller Brillouin peaks
  const hint = laserNmHint && Number.isFinite(laserNmHint) ? laserNmHint : 660.0;
  let rayIdx = -1;
  let maxRay = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    if (Math.abs(wavelengthNm[i]! - hint) <= 0.003 && amplitude[i]! > maxRay) {
      maxRay = amplitude[i]!;
      rayIdx = i;
    }
  }
  if (rayIdx === -1) {
    rayIdx = 0;
    for (let i = 0; i < n; i++) {
      if (amplitude[i]! > maxRay) {
        maxRay = amplitude[i]!;
        rayIdx = i;
      }
    }
  }

  // Parabolic refinement of Rayleigh center if not saturated/flat
  let rayleighNm = n > 0 ? wavelengthNm[rayIdx]! : hint;
  if (rayIdx > 0 && rayIdx < n - 1) {
    const yL = amplitude[rayIdx - 1]!;
    const yC = amplitude[rayIdx]!;
    const yR = amplitude[rayIdx + 1]!;
    const denom = yL - 2 * yC + yR;
    if (Math.abs(denom) > 1e-6 && yC > yL && yC > yR) {
      const delta = 0.5 * ((yL - yR) / denom);
      if (Math.abs(delta) <= 1) {
        const stepNm = (wavelengthNm[rayIdx + 1]! - wavelengthNm[rayIdx - 1]!) / 2;
        rayleighNm = wavelengthNm[rayIdx]! + delta * stepNm;
      }
    }
  }

  const shiftGHz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    shiftGHz[i] = wavelengthToShiftGHz(wavelengthNm[i]!, rayleighNm);
  }

  const fitSide = (sign: -1 | 1): LorentzianPeakFit => {
    // Search for the tallest true local maximum in [2.5, 22] GHz (avoids latching onto Rayleigh skirt)
    let peakIdx = -1;
    let peakVal = Number.NEGATIVE_INFINITY;
    for (let i = 1; i < n - 1; i++) {
      const s = shiftGHz[i]! * sign;
      if (s < 2.5 || s > 22.0) continue;
      const y = amplitude[i]!;
      if (y >= amplitude[i - 1]! && y >= amplitude[i + 1]! && y > peakVal) {
        peakVal = y;
        peakIdx = i;
      }
    }
    if (peakIdx === -1) {
      for (let i = 0; i < n; i++) {
        const s = shiftGHz[i]! * sign;
        if (s >= 3.5 && s <= 22.0 && amplitude[i]! > peakVal) {
          peakVal = amplitude[i]!;
          peakIdx = i;
        }
      }
    }
    if (peakIdx === -1) {
      return {
        centerGHz: Number.NaN,
        centerNm: Number.NaN,
        fwhmGHz: Number.NaN,
        amplitude: Number.NaN,
        baseline: Number.NaN,
        r2: Number.NaN,
        valid: false,
      };
    }

    const approxCenter = shiftGHz[peakIdx]!;
    const absCenter = Math.abs(approxCenter);

    // Find the valley between Rayleigh (0 GHz) and the Brillouin peak so we exclude the Rayleigh skirt
    let valleyAbsShift = Math.min(absCenter * 0.5, 2.5);
    let minValleyY = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      const s = shiftGHz[i]! * sign;
      if (s >= 1.2 && s <= absCenter - 0.5) {
        if (amplitude[i]! < minValleyY) {
          minValleyY = amplitude[i]!;
          valleyAbsShift = s;
        }
      }
    }

    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < n; i++) {
      const s = shiftGHz[i]!;
      if (s * sign >= valleyAbsShift && Math.abs(s - approxCenter) <= 3.0) {
        xs.push(s);
        ys.push(amplitude[i]!);
      }
    }
    return fitSingleLorentzian(xs, ys, rayleighNm);
  };

  const antiStokes = fitSide(-1);
  const stokes = fitSide(1);

  const antiStokesCurve = new Float64Array(n);
  const stokesCurve = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = shiftGHz[i]!;
    antiStokesCurve[i] = antiStokes.valid
      ? evalLorentzian(
          s,
          antiStokes.baseline,
          antiStokes.amplitude,
          antiStokes.centerGHz,
          antiStokes.fwhmGHz,
        )
      : Number.NaN;
    stokesCurve[i] = stokes.valid
      ? evalLorentzian(s, stokes.baseline, stokes.amplitude, stokes.centerGHz, stokes.fwhmGHz)
      : Number.NaN;
  }

  const shifts: number[] = [];
  const fwhms: number[] = [];
  const amps: number[] = [];
  if (antiStokes.valid) {
    shifts.push(Math.abs(antiStokes.centerGHz));
    fwhms.push(antiStokes.fwhmGHz);
    amps.push(antiStokes.amplitude);
  }
  if (stokes.valid) {
    shifts.push(Math.abs(stokes.centerGHz));
    fwhms.push(stokes.fwhmGHz);
    amps.push(stokes.amplitude);
  }

  const avg = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : Number.NaN;

  return {
    rayleighNm,
    shiftGHz,
    antiStokes,
    stokes,
    meanShiftGHz: avg(shifts),
    meanFwhmGHz: avg(fwhms),
    meanAmplitude: avg(amps),
    antiStokesCurve,
    stokesCurve,
  };
}

export interface SpectrumZoomRange {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface AxisDragOptions {
  pan?: boolean;
  axisLengthPx: number;
  minSpan: number;
  maxSpan: number;
}

/**
 * Computes the updated X/Y spectrum range when dragging along the X or Y axis.
 * - Zoom mode: X drag right zooms in, left zooms out; Y drag up zooms in, down zooms out,
 *   keeping the data value at `anchorFrac` pinned under the initial grab position.
 * - Pan mode (Shift+drag): smoothly shifts the axis range proportionally to drag delta.
 */
export function computeAxisDragZoomRange(
  start: SpectrumZoomRange,
  axis: 'x' | 'y',
  deltaPx: number,
  anchorFrac: number,
  opts: AxisDragOptions,
): SpectrumZoomRange {
  const frac = Math.max(0, Math.min(1, anchorFrac));
  const len = Math.max(1, opts.axisLengthPx);

  if (axis === 'x') {
    const span0 = Math.max(1e-9, start.x1 - start.x0);
    if (opts.pan) {
      const shift = -(deltaPx / len) * span0;
      return { ...start, x0: start.x0 + shift, x1: start.x1 + shift };
    }
    const factor = Math.exp(-deltaPx / 150);
    const newSpan = Math.max(opts.minSpan, Math.min(opts.maxSpan, span0 * factor));
    const anchor = start.x0 + frac * span0;
    return {
      ...start,
      x0: anchor - frac * newSpan,
      x1: anchor + (1 - frac) * newSpan,
    };
  }

  const span0 = Math.max(1e-9, start.y1 - start.y0);
  if (opts.pan) {
    const shift = (deltaPx / len) * span0;
    return { ...start, y0: start.y0 + shift, y1: start.y1 + shift };
  }
  // SVG Y grows downward, so dragging UP (deltaPx < 0) shrinks span -> zooms IN
  const factor = Math.exp(deltaPx / 140);
  const newSpan = Math.max(opts.minSpan, Math.min(opts.maxSpan, span0 * factor));
  // anchorFrac is 0 at top (y1) and 1 at bottom (y0)
  const anchor = start.y1 - frac * span0;
  return {
    ...start,
    y1: anchor + frac * newSpan,
    y0: anchor - (1 - frac) * newSpan,
  };
}

export interface NiceTicksResult {
  values: number[];
  step: number;
  decimals: number;
}

/**
 * Generates clean, data-anchored tick values (steps of 1, 2, 2.5, 5 × 10^k)
 * aligned to `anchor` (e.g. 0 GHz or 660 nm) so grid lines and tick labels move
 * naturally with the spectrum during pan and zoom.
 */
export function generateNiceTicks(
  min: number,
  max: number,
  targetCount = 6,
  anchor = 0,
): NiceTicksResult {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) {
    return { values: [], step: 1, decimals: 0 };
  }
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceMult = 1;
  if (norm <= 1.2) niceMult = 1;
  else if (norm <= 2.2) niceMult = 2;
  else if (norm <= 3.5) niceMult = 2.5;
  else if (norm <= 7.5) niceMult = 5;
  else niceMult = 10;

  const step = niceMult * mag;
  const exp = Math.floor(Math.log10(step));
  const decimals = Math.min(6, Math.max(0, -exp + (niceMult === 2.5 ? 1 : 0)));

  const kStart = Math.ceil((min - anchor) / step - 1e-9);
  const kEnd = Math.floor((max - anchor) / step + 1e-9);
  const count = Math.min(32, Math.max(0, kEnd - kStart + 1));
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const raw = anchor + (kStart + i) * step;
    const cleaned = Math.abs(raw) < step * 1e-6 ? 0 : raw;
    if (cleaned >= min - step * 1e-6 && cleaned <= max + step * 1e-6) {
      values.push(cleaned);
    }
  }
  return { values, step, decimals };
}

/**
 * Computes the exact affine SVG transform `translate(tx, ty) scale(sx, sy)` that maps
 * paths rendered in `base` coordinates into `live` coordinates without rebuilding path strings.
 */
export function computePlotSvgTransform(
  base: SpectrumZoomRange,
  live: SpectrumZoomRange,
  padL: number,
  padT: number,
  pw: number,
  ph: number,
): { sx: number; sy: number; tx: number; ty: number } {
  const baseSpanX = Math.max(1e-9, base.x1 - base.x0);
  const liveSpanX = Math.max(1e-9, live.x1 - live.x0);
  const baseSpanY = Math.max(1e-9, base.y1 - base.y0);
  const liveSpanY = Math.max(1e-9, live.y1 - live.y0);

  const sx = baseSpanX / liveSpanX;
  const sy = baseSpanY / liveSpanY;
  const tx = padL * (1 - sx) + ((base.x0 - live.x0) / liveSpanX) * pw;
  const ty = padT * (1 - sy) + ((live.y1 - base.y1) / liveSpanY) * ph;
  return { sx, sy, tx, ty };
}
