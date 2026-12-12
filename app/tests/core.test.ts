import { describe, expect, it } from 'vitest';
import { buildBatchPlan } from '../src/core/batch';
import { decodeBmp } from '../src/core/bmp';
import {
  buildSpectrumExportSvg,
  encodeBmp24,
  encodeTiff24,
} from '../src/core/imageEncoders';
import {
  COLORMAP_OPTIONS,
  colormapCssGradient,
  getColormapOverlayStyle,
  sampleColormap,
} from '../src/core/colormaps';
import {
  classifyCells,
  classifyCellsBilinear,
  computeBilinearDownsampledMask,
  computeCellCoverage,
} from '../src/core/coverage';
import { buildCellsCsv, buildResultsCsv } from '../src/core/exports';
import { checkScaleAgreement } from '../src/core/frontPanel';
import {
  buildGridGeometry,
  buildInpaintedGrayscale,
  buildMapOnlySpace,
  computeAutoFitCentreFrame,
  detectYellowFrame,
  isDarkBrightfieldImage,
  validateFrameCentre,
} from '../src/core/geometry';
import {
  computeHistogramAndOtsu,
  computeMapHistogramAndOtsu,
  getLastThreshold,
  getLastThresholdForSource,
  gridSpaceFromGeom,
  remapMaskOpsToSpace,
  replayMaskOps,
  updateLastThresholdPolarity,
  upsertMapThresholdOp,
  upsertThresholdOp,
} from '../src/core/maskOps';
import {
  discoverAcquisitions,
  parseBfFilenameCoords,
  parseFitParamsCsv,
  parseFolderTimestamp,
  parseScanTableCsv,
} from '../src/core/parsers';
import {
  computeAxisDragZoomRange,
  computePlotSvgTransform,
  generateNiceTicks,
  parseSpectrumCsv,
  sampleLorentzianPoints,
} from '../src/core/spectrum';
import { parseSession, serializeSession } from '../src/core/session';
import {
  computeBoxPlotStats,
  computeRegionParamStats,
  computeSliceFlags,
  computeTwoSampleTTest,
  formatPValue,
  studentTTwoTailedPValue,
} from '../src/core/statistics';
import { DEFAULT_SLICE_SETTINGS, RegionCode, type MaskOp } from '../src/core/types';
import {
  buildOpsFromMapCutoff,
  buildVoxelVolume,
  computeCameraBasis,
  createVoxelSortScratch,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  projectWorldToScreen,
  sortVoxelsBackToFront,
} from '../src/core/voxel3d';
import { computeSteppedNumber, computeSteppedSelectIndex } from '../src/utils/wheelControls';

describe('parsers', () => {
  it('parses acquisition folder timestamps and numeric suffixes', () => {
    const a = parseFolderTimestamp('30-10-2025_15-29-43');
    const b = parseFolderTimestamp('30-10-2025_15-29-43_2');
    expect(a.valid).toBe(true);
    expect(b.valid).toBe(true);
    expect(a.timestampMs).toBe(b.timestampMs);
    expect(a.suffix).toBe(0);
    expect(b.suffix).toBe(2);
  });

  it('extracts Xabs, Yabs, Zabs from BF filename', () => {
    const coords = parseBfFilenameCoords(
      'Full_View_Camera_Image_with_Scan_Region__Xabs_-5171.40 __Yabs_812.60 __Zabs_2957.21__30-10-2025_15-29-43.bmp',
    );
    expect(coords.xAbs).toBeCloseTo(-5171.4, 5);
    expect(coords.yAbs).toBeCloseTo(812.6, 5);
    expect(coords.zAbs).toBeCloseTo(2957.21, 5);
  });
});

describe('geometry', () => {
  it('detects a 1px yellow frame, validates centre, and inpaints frame pixels', () => {
    const w = 20;
    const h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 100;
      rgba[i * 4 + 1] = 100;
      rgba[i * 4 + 2] = 100;
      rgba[i * 4 + 3] = 255;
    }
    // Draw 1px yellow frame at [4..13] x [5..14]
    for (let x = 4; x <= 13; x++) {
      for (const y of [5, 14]) {
        const p = (y * w + x) * 4;
        rgba[p] = 255;
        rgba[p + 1] = 255;
        rgba[p + 2] = 0;
      }
    }
    for (let y = 5; y <= 14; y++) {
      for (const x of [4, 13]) {
        const p = (y * w + x) * 4;
        rgba[p] = 255;
        rgba[p + 1] = 255;
        rgba[p + 2] = 0;
      }
    }

    const frame = detectYellowFrame(rgba, w, h);
    expect(frame).toEqual({ left: 4, top: 5, right: 13, bottom: 14 });
    expect(validateFrameCentre(frame!, 8.5, 9.5, 2)).toBe(true);
    expect(validateFrameCentre(frame!, 12, 9.5, 2)).toBe(false);

    // Interior is [5, 13) x [6, 14) => 8x8 pixels
    const geom = buildGridGeometry(frame!, 4, 4, 2, w, h);
    expect(geom.interiorLeft).toBe(5);
    expect(geom.interiorTop).toBe(6);
    expect(geom.interiorSize).toBe(8);
    expect(geom.cellStep).toBe(2);
    // Interrupted scan: 4x2 rows => height = 4 px
    expect(geom.cropRect).toEqual({ x: 5, y: 6, width: 8, height: 4 });

    // Inpainting removes yellow pixels cleanly
    const gray = buildInpaintedGrayscale(rgba, w, h);
    expect(gray[5 * w + 4]).toBe(100);
  });

  it('detects fully black or very dark brightfield images while keeping real images intact', () => {
    // Fully black image
    expect(isDarkBrightfieldImage(new Uint8Array(10000))).toBe(true);

    // Very dark noisy camera frame (values 0..24)
    const darkNoise = new Uint8Array(10000);
    for (let i = 0; i < darkNoise.length; i++) {
      darkNoise[i] = i % 25;
    }
    expect(isDarkBrightfieldImage(darkNoise)).toBe(true);

    // Dark uncaptured camera background around intensity 26 (mean ~26, p99 ~30)
    const darkAmbient = new Uint8Array(10000);
    for (let i = 0; i < darkAmbient.length; i++) {
      darkAmbient[i] = 22 + (i % 9);
    }
    expect(isDarkBrightfieldImage(darkAmbient)).toBe(true);

    // Black frame with a tiny bright laser spot (< 0.5% of pixels)
    const laserSpot = new Uint8Array(10000).fill(5);
    for (let i = 0; i < 40; i++) laserSpot[i] = 255;
    expect(isDarkBrightfieldImage(laserSpot)).toBe(true);

    // Genuine dim brightfield image (background 55, sample 20)
    const dimBf = new Uint8Array(10000).fill(55);
    for (let i = 0; i < 2000; i++) dimBf[i] = 20;
    expect(isDarkBrightfieldImage(dimBf)).toBe(false);

    // Sparse bright features on a dark background (10% bright pixels)
    const sparseBright = new Uint8Array(10000).fill(5);
    for (let i = 0; i < 1000; i++) sparseBright[i] = 120;
    expect(isDarkBrightfieldImage(sparseBright)).toBe(false);
  });
});

describe('maskOps', () => {
  it('replays threshold, stroke, polygon, invert, fillHoles, removeSmall deterministically', () => {
    const w = 10;
    const h = 10;
    const gray = new Uint8Array(w * h).fill(200);
    // Dark 4x4 ring with 2x2 bright hole inside
    for (let y = 2; y <= 5; y++) {
      for (let x = 2; x <= 5; x++) {
        gray[y * w + x] = 40;
      }
    }
    gray[3 * w + 3] = 200;
    gray[3 * w + 4] = 200;
    gray[4 * w + 3] = 200;
    gray[4 * w + 4] = 200;
    // Tiny 1px speck at (8, 8)
    gray[8 * w + 8] = 30;

    const hist = computeHistogramAndOtsu(gray, w, h);
    expect(hist.otsuThreshold).toBeGreaterThanOrEqual(40);
    expect(hist.otsuThreshold).toBeLessThan(200);

    const ops: MaskOp[] = [
      { type: 'threshold', threshold: 100, object: 'dark' },
      { type: 'fillHoles' },
      { type: 'removeSmall', minAreaUm2: 2 }, // at 1000 px/mm => 1 px/um => minPixels = 2
    ];

    const r1 = replayMaskOps(gray, w, h, ops, 1000);
    const r2 = replayMaskOps(gray, w, h, ops, 1000);
    expect(Array.from(r1.foregroundMask)).toEqual(Array.from(r2.foregroundMask));
    // Hole filled
    expect(r1.foregroundMask[3 * w + 3]).toBe(1);
    // 1px speck removed
    expect(r1.foregroundMask[8 * w + 8]).toBe(0);
  });

  it('coalesces consecutive threshold ops and supports manual exclude strokes', () => {
    const ops1 = upsertThresholdOp([], 100, 'dark');
    const ops2 = upsertThresholdOp(ops1, 120, 'dark');
    expect(ops2).toHaveLength(1);
    expect(ops2[0]).toEqual({ type: 'threshold', threshold: 120, object: 'dark' });

    const gray = new Uint8Array(100).fill(200);
    const res = replayMaskOps(
      gray,
      10,
      10,
      [{ type: 'stroke', points: [{ x: 5, y: 5 }], radius: 2, value: 1, target: 'excluded' }],
      null,
    );
    expect(res.hasManualExclude).toBe(true);
    expect(res.excludeMask[5 * 10 + 5]).toBe(1);
    expect(res.foregroundMask[5 * 10 + 5]).toBe(0);

    // Overwriting an excluded area with a foreground brush clears the exclude mask there
    const resOverwrite = replayMaskOps(
      gray,
      10,
      10,
      [
        { type: 'stroke', points: [{ x: 5, y: 5 }], radius: 2, value: 1, target: 'excluded' },
        { type: 'stroke', points: [{ x: 5, y: 5 }], radius: 2, value: 1, target: 'foreground' },
      ],
      null,
    );
    expect(resOverwrite.foregroundMask[5 * 10 + 5]).toBe(1);
    expect(resOverwrite.excludeMask[5 * 10 + 5]).toBe(0);
    expect(resOverwrite.hasManualExclude).toBe(false);
  });

  it('computes parameter-map Otsu threshold and replays mapThreshold ops accurately', () => {
    // 10x10 image, frame [0..9] => interior [1..9) = 8x8, N=4 => cellStep = 2
    const frame = { left: 0, top: 0, right: 9, bottom: 9 };
    const geom = buildGridGeometry(frame, 4, 4, 4, 10, 10);

    // Bimodal Shift map: background cells ~6.10 GHz, central 2x2 cells ~6.40 GHz, one NaN cell
    const shift = new Float64Array(16).fill(6.1);
    shift[1 * 4 + 1] = 6.4;
    shift[1 * 4 + 2] = 6.42;
    shift[2 * 4 + 1] = 6.38;
    shift[2 * 4 + 2] = 6.4;
    shift[0 * 4 + 0] = Number.NaN;

    const hist = computeMapHistogramAndOtsu(shift, 4, 4, 4);
    expect(hist.total).toBe(15);
    expect(hist.minVal).toBeCloseTo(6.1, 6);
    expect(hist.maxVal).toBeCloseTo(6.42, 6);
    expect(hist.otsuThreshold).toBeGreaterThan(6.12);
    expect(hist.otsuThreshold).toBeLessThan(6.38);

    // Coalescing mapThreshold ops for same param and source-aware lookup
    const ops1 = upsertMapThresholdOp([], 'shift', 6.2, 'bright');
    const ops2 = upsertMapThresholdOp(ops1, 'shift', hist.otsuThreshold, 'bright');
    expect(ops2).toHaveLength(1);
    expect(getLastThreshold(ops2)).toBeCloseTo(hist.otsuThreshold, 6);
    expect(getLastThresholdForSource(ops2, 'shift')).toBeCloseTo(hist.otsuThreshold, 6);
    expect(getLastThresholdForSource(ops2, 'brightfield')).toBeNull();
    expect(getLastThresholdForSource(ops2, 'fwhm')).toBeNull();

    // Replay mapThreshold with 'bright' (high values >= threshold)
    const gray = new Uint8Array(100).fill(128);
    const maps = {
      shift,
      fwhm: new Float64Array(16).fill(0.8),
      amplitude: new Float64Array(16).fill(1000),
    };
    const replayedHigh = replayMaskOps(gray, 10, 10, ops2, null, { geom, maps });
    const covHigh = computeCellCoverage(replayedHigh.foregroundMask, 10, 10, geom);
    const regHigh = classifyCells(covHigh, geom, DEFAULT_SLICE_SETTINGS);
    expect(regHigh[1 * 4 + 1]).toBe(RegionCode.Foreground);
    expect(regHigh[2 * 4 + 2]).toBe(RegionCode.Foreground);
    expect(regHigh[0 * 4 + 1]).toBe(RegionCode.Background);
    // NaN cell is never selected as foreground
    expect(regHigh[0 * 4 + 0]).toBe(RegionCode.Background);

    // Session round-trip preserves mapThreshold ops
    const sessionJson = serializeSession({
      s1: { ops: ops2, settings: DEFAULT_SLICE_SETTINGS },
    });
    const parsed = parseSession(sessionJson);
    expect(parsed.slices.s1?.ops).toEqual(ops2);
  });
});

describe('coverage and classification', () => {
  it('computes exact fractional coverage, non-cascading erosion bands, and outer ring', () => {
    // 10x10 image, frame [0..9] => interior [1..9) = 8x8, N=4 => cellStep = 2
    const frame = { left: 0, top: 0, right: 9, bottom: 9 };
    const geom = buildGridGeometry(frame, 4, 4, 4, 10, 10);
    const mask = new Uint8Array(100);
    // Fill central 2x2 cells (i=1..2, j=1..2 => pixels x=3..6, y=3..6)
    for (let y = 3; y <= 6; y++) {
      for (let x = 3; x <= 6; x++) {
        mask[y * 10 + x] = 1;
      }
    }
    const cov = computeCellCoverage(mask, 10, 10, geom);
    expect(cov[1 * 4 + 1]).toBeCloseTo(1, 5);
    expect(cov[0 * 4 + 0]).toBeCloseTo(0, 5);

    // With cutoff 0.5 and no bands: 4 FG cells, 12 BG cells
    const reg0 = classifyCells(cov, geom, DEFAULT_SLICE_SETTINGS);
    expect(reg0[1 * 4 + 1]).toBe(RegionCode.Foreground);
    expect(reg0[0 * 4 + 0]).toBe(RegionCode.Background);

    // With bandFgCells = 1: all 4 central FG cells touch BG -> Excluded
    const regBand = classifyCells(cov, geom, { ...DEFAULT_SLICE_SETTINGS, bandFgCells: 1 });
    expect(regBand[1 * 4 + 1]).toBe(RegionCode.Excluded);
    // Non-cascading: BG cells stay BG because bandBgCells = 0
    expect(regBand[0 * 4 + 0]).toBe(RegionCode.Background);

    // With excludeOuterRing = true: border cells become Excluded, central FG stays FG
    const regRing = classifyCells(cov, geom, { ...DEFAULT_SLICE_SETTINGS, excludeOuterRing: true });
    expect(regRing[0 * 4 + 0]).toBe(RegionCode.Excluded);
    expect(regRing[1 * 4 + 1]).toBe(RegionCode.Foreground);
  });

  it('downsamples binary mask with Fiji bilinear averaging and marks 1..254 edges as Excluded', () => {
    // 102x102 image, frame [0..101] => interior [1..101) = 100x100, N=10 => cellStep = 10
    const frame = { left: 0, top: 0, right: 101, bottom: 101 };
    const geom = buildGridGeometry(frame, 10, 10, 8, 102, 102);

    // All-zero mask => all 0 => Background (and rows 8..9 NoData)
    const emptyMask = new Uint8Array(102 * 102);
    const downEmpty = computeBilinearDownsampledMask(emptyMask, 102, 102, geom);
    expect(downEmpty.every((v) => v === 0)).toBe(true);
    const regEmpty = classifyCellsBilinear(downEmpty, geom, {
      ...DEFAULT_SLICE_SETTINGS,
      maskDownsampleMode: 'fiji-bilinear',
    });
    expect(regEmpty[0]).toBe(RegionCode.Background);
    expect(regEmpty[8 * 10 + 0]).toBe(RegionCode.NoData);

    // All-one mask inside interior => all 255 => Foreground
    const fullMask = new Uint8Array(102 * 102).fill(1);
    const downFull = computeBilinearDownsampledMask(fullMask, 102, 102, geom);
    expect(downFull.every((v) => v === 255)).toBe(true);
    const regFull = classifyCellsBilinear(downFull, geom, {
      ...DEFAULT_SLICE_SETTINGS,
      maskDownsampleMode: 'fiji-bilinear',
    });
    expect(regFull[0]).toBe(RegionCode.Foreground);
    expect(regFull[9 * 10 + 9]).toBe(RegionCode.NoData);

    // Central 4x4 cell block (cells i=3..6, j=3..6 => interior pixels 30..69 => image pixels 31..70)
    const blockMask = new Uint8Array(102 * 102);
    for (let y = 31; y <= 70; y++) {
      for (let x = 31; x <= 70; x++) {
        blockMask[y * 102 + x] = 1;
      }
    }
    const downBlock = computeBilinearDownsampledMask(blockMask, 102, 102, geom);
    // Deep interior cells (4,4), (5,4), (4,5), (5,5) are completely inside bilinear tent -> 255
    expect(downBlock[4 * 10 + 4]).toBe(255);
    expect(downBlock[5 * 10 + 5]).toBe(255);
    // Edge cells flanking the boundary (3,4) and (2,4) have aliased values strictly in 1..254
    expect(downBlock[4 * 10 + 3]).toBeGreaterThan(0);
    expect(downBlock[4 * 10 + 3]).toBeLessThan(255);
    expect(downBlock[4 * 10 + 2]).toBeGreaterThan(0);
    expect(downBlock[4 * 10 + 2]).toBeLessThan(255);
    // Far exterior cells (0,0) and (0,4) are completely outside bilinear tent -> 0
    expect(downBlock[0 * 10 + 0]).toBe(0);
    expect(downBlock[4 * 10 + 0]).toBe(0);

    const regBlock = classifyCellsBilinear(downBlock, geom, {
      ...DEFAULT_SLICE_SETTINGS,
      maskDownsampleMode: 'fiji-bilinear',
    });
    expect(regBlock[4 * 10 + 4]).toBe(RegionCode.Foreground);
    expect(regBlock[5 * 10 + 5]).toBe(RegionCode.Foreground);
    expect(regBlock[4 * 10 + 3]).toBe(RegionCode.Excluded);
    expect(regBlock[4 * 10 + 2]).toBe(RegionCode.Excluded);
    expect(regBlock[4 * 10 + 0]).toBe(RegionCode.Background);
    expect(regBlock[0 * 10 + 0]).toBe(RegionCode.Background);
    // Interrupted scan rows >= ny remain NoData
    expect(regBlock[8 * 10 + 4]).toBe(RegionCode.NoData);

    // Manual exclude mask overrides foreground cells
    const exMask = new Uint8Array(102 * 102);
    for (let y = 41; y <= 50; y++) {
      for (let x = 41; x <= 50; x++) {
        exMask[y * 102 + x] = 1;
      }
    }
    const downEx = computeBilinearDownsampledMask(exMask, 102, 102, geom);
    const regWithEx = classifyCellsBilinear(
      downBlock,
      geom,
      { ...DEFAULT_SLICE_SETTINGS, maskDownsampleMode: 'fiji-bilinear' },
      downEx,
    );
    expect(regWithEx[4 * 10 + 4]).toBe(RegionCode.Excluded);
  });
});

describe('statistics and flags', () => {
  it('computes two-pass mean, ddof=1 sample SD, box plot quartiles, and flags', () => {
    const values = new Float64Array([10, 12, 14, 16, Number.NaN, 100]);
    const regions = new Uint8Array([
      RegionCode.Foreground,
      RegionCode.Foreground,
      RegionCode.Foreground,
      RegionCode.Foreground,
      RegionCode.Foreground,
      RegionCode.Background,
    ]);

    const fg = computeRegionParamStats(values, regions, RegionCode.Foreground);
    expect(fg.stats.n).toBe(4);
    expect(fg.stats.nExcluded).toBe(1);
    expect(fg.stats.mean).toBeCloseTo(13, 10);
    // Sample SD of [10, 12, 14, 16] = sqrt(20 / 3)
    expect(fg.stats.sd).toBeCloseTo(Math.sqrt(20 / 3), 10);

    const bg = computeRegionParamStats(values, regions, RegionCode.Background);
    expect(bg.stats.n).toBe(1);
    expect(Number.isNaN(bg.stats.sd)).toBe(true);

    const bp = computeBoxPlotStats([1, 2, 3, 4, 5, 6, 7, 8, 50]);
    expect(bp.median).toBe(5);
    expect(bp.q1).toBe(3);
    expect(bp.q3).toBe(7);
    expect(bp.outliers).toEqual([50]);

    // All-background slice does NOT raise empty-region or low-n for foreground N=0
    const flagsAllBg = computeSliceFlags({
      hasFrame: true,
      centreOk: true,
      hasFrontPanel: true,
      scaleSource: 'panel',
      scaleMismatch: false,
      isAllBackgroundMode: true,
      stats: {
        foreground: {
          shift: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          fwhm: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          amplitude: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
        },
        background: {
          shift: { n: 50, nExcluded: 0, mean: 6.2, sd: 0.01 },
          fwhm: { n: 50, nExcluded: 0, mean: 0.8, sd: 0.02 },
          amplitude: { n: 50, nExcluded: 0, mean: 1000, sd: 10 },
        },
        excluded: {
          shift: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          fwhm: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          amplitude: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
        },
        counts: { foreground: 0, background: 50, excluded: 0, nodata: 0 },
      },
      hasError: false,
    });
    expect(flagsAllBg).toEqual([]);
  });

  it('computes accurate Student and Welch two-sample t-tests and two-tailed p-values', () => {
    // Exact Student's t critical points (two-tailed alpha = 0.05 / 0.01 / 0.5)
    expect(studentTTwoTailedPValue(0, 10)).toBe(1);
    expect(studentTTwoTailedPValue(1, 1)).toBeCloseTo(0.5, 10);
    expect(studentTTwoTailedPValue(12.7062047364, 1)).toBeCloseTo(0.05, 8);
    expect(studentTTwoTailedPValue(4.3026527299, 2)).toBeCloseTo(0.05, 8);
    expect(studentTTwoTailedPValue(2.22813885196, 10)).toBeCloseTo(0.05, 8);
    expect(studentTTwoTailedPValue(3.169272667, 10)).toBeCloseTo(0.01, 8);
    expect(studentTTwoTailedPValue(1.983971518, 100)).toBeCloseTo(0.05, 8);

    // Classic equal-variance two-sample test: [10,12,14,16] vs [20,22,24,26]
    const sd = Math.sqrt(20 / 3);
    const fg = { n: 4, nExcluded: 0, mean: 13, sd };
    const bg = { n: 4, nExcluded: 0, mean: 23, sd };
    const resStudent = computeTwoSampleTTest(fg, bg, 'student');
    expect(resStudent).not.toBeNull();
    expect(resStudent!.df).toBe(6);
    expect(resStudent!.diffMean).toBeCloseTo(-10, 10);
    expect(resStudent!.t).toBeCloseTo(-Math.sqrt(30), 10);
    expect(resStudent!.pValue).toBeCloseTo(0.0015482, 5);
    expect(resStudent!.significance).toBe('**');

    // Unequal variances: Welch df < Student df
    const fgUnequal = { n: 10, nExcluded: 0, mean: 6.35, sd: 0.12 };
    const bgUnequal = { n: 30, nExcluded: 0, mean: 6.15, sd: 0.02 };
    const resWelch = computeTwoSampleTTest(fgUnequal, bgUnequal, 'welch');
    expect(resWelch).not.toBeNull();
    expect(resWelch!.df).toBeLessThan(12);
    expect(resWelch!.df).toBeGreaterThan(9);
    expect(resWelch!.t).toBeCloseTo(5.246, 2);
    expect(resWelch!.pValue).toBeLessThan(0.001);
    expect(resWelch!.significance).toBe('***');

    // Insufficient N returns null
    expect(
      computeTwoSampleTTest(
        { n: 1, nExcluded: 0, mean: 6.2, sd: Number.NaN },
        bg,
        'student',
      ),
    ).toBeNull();

    // Formatting helper
    expect(formatPValue(0.4123)).toBe('0.412');
    expect(formatPValue(0.02346)).toBe('0.0235');
    expect(formatPValue(3.4e-6)).toBe('3.40e-6');
    expect(formatPValue(0)).toBe('< 1e-16');
  });
});

describe('exports, batch plan, and session', () => {
  it('formats results.csv and cells.csv with RFC 4180 quoting and empty NaN fields', () => {
    const csv = buildResultsCsv([
      {
        acquisition: 'dir,1/slice',
        zAbs: 2957.21,
        stats: {
          foreground: {
            shift: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
            fwhm: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
            amplitude: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          },
          background: {
            shift: { n: 2, nExcluded: 1, mean: 6.2, sd: 0.01 },
            fwhm: { n: 2, nExcluded: 1, mean: 0.8, sd: 0.02 },
            amplitude: { n: 2, nExcluded: 1, mean: 1000, sd: 5 },
          },
          excluded: {
            shift: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
            fwhm: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
            amplitude: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
          },
          counts: { foreground: 0, background: 2, excluded: 0, nodata: 0 },
        },
        settings: DEFAULT_SLICE_SETTINGS,
        threshold: null,
        imageScalePxPerMm: 3134.2,
        flags: ['low-n', 'scale-fallback'],
        reviewed: false,
      },
    ]);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(7); // header + 6 rows
    expect(lines[1]).toContain('"dir,1/slice"');
    expect(lines[1]).toContain('low-n;scale-fallback');

    const geom = buildGridGeometry({ left: 0, top: 0, right: 5, bottom: 5 }, 2, 2, 2, 10, 10);
    const cellsCsv = buildCellsCsv({
      acquisition: 's1',
      geom,
      stepMm: 0.006,
      xValuesMm: [0, 0.006],
      yValuesMm: [0, 0.006],
      regions: new Uint8Array([1, 0, 2, 3]),
      shift: new Float64Array([6.1, 6.2, Number.NaN, Number.NaN]),
      fwhm: new Float64Array([0.8, 0.9, Number.NaN, Number.NaN]),
      amplitude: new Float64Array([1000, 900, Number.NaN, Number.NaN]),
    });
    expect(cellsCsv.trim().split('\r\n')).toHaveLength(5);
  });

  it('plans batch without overwriting existing ops and validates sessions', () => {
    const plan = buildBatchPlan(
      [
        { id: 'a', ops: [{ type: 'invert' }], touched: true, settings: DEFAULT_SLICE_SETTINGS },
        { id: 'b', ops: [], touched: false, settings: DEFAULT_SLICE_SETTINGS },
      ],
      {
        segmentUntouchedWithOtsu: true,
        templateSettings: {
          ...DEFAULT_SLICE_SETTINGS,
          cutoff: 0.7,
          maskDownsampleMode: 'fiji-bilinear',
        },
      },
    );
    expect(plan[0]!.runOtsu).toBe(false);
    expect(plan[0]!.settings.cutoff).toBe(0.5);
    expect(plan[0]!.settings.maskDownsampleMode).toBe('coverage');
    expect(plan[1]!.runOtsu).toBe(true);
    expect(plan[1]!.settings.cutoff).toBe(0.7);
    expect(plan[1]!.settings.maskDownsampleMode).toBe('fiji-bilinear');

    const json = serializeSession({
      s1: {
        ops: [{ type: 'threshold', threshold: 110, object: 'dark' }],
        settings: { ...DEFAULT_SLICE_SETTINGS, maskDownsampleMode: 'fiji-bilinear' },
        frame: { left: 10, top: 20, right: 110, bottom: 120 },
      },
    });
    const parsed = parseSession(json);
    expect(parsed.version).toBe(1);
    expect(parsed.slices.s1?.ops).toHaveLength(1);
    expect(parsed.slices.s1?.settings.maskDownsampleMode).toBe('fiji-bilinear');

    // Legacy sessions without maskDownsampleMode default cleanly to 'coverage'
    const legacyParsed = parseSession(
      JSON.stringify({
        version: 1,
        slices: {
          s1: {
            ops: [],
            settings: {
              cutoff: 0.5,
              bandFgCells: 0,
              bandBgCells: 0,
              excludeOuterRing: false,
              objectPolarity: 'dark',
            },
          },
        },
      }),
    );
    expect(legacyParsed.slices.s1?.settings.maskDownsampleMode).toBe('coverage');
    expect(legacyParsed.slices.s1?.settings.mapPolarity).toBe('bright');
    expect(DEFAULT_SLICE_SETTINGS.objectPolarity).toBe('dark');
    expect(DEFAULT_SLICE_SETTINGS.mapPolarity).toBe('bright');
    expect(() => parseSession('{"version": 2, "slices": {}}')).toThrow(/Unsupported session version/);
    expect(() => parseSession('not json')).toThrow(/invalid JSON/);
  });

  it('checks scale agreement with ~10% or 1-step tolerance', () => {
    const frame = { left: 736, top: 697, right: 1225, bottom: 1186 };
    expect(checkScaleAgreement(3134.2, frame, 0.006, 27)).toBe(true);
    expect(checkScaleAgreement(1500, frame, 0.006, 27)).toBe(false);
  });

  it('builds a centered 3D voxel volume omitting NoData and NaN cells', () => {
    const geom = buildGridGeometry({ left: 0, top: 0, right: 5, bottom: 5 }, 2, 2, 2, 10, 10);
    const makeSlice = (id: string, zAbs: number, v0: number) => ({
      id,
      xAbs: 0,
      yAbs: 0,
      zAbs,
      stepMm: 0.006,
      xValuesMm: [0, 0.006],
      yValuesMm: [0, 0.006],
      geom,
      regions: new Uint8Array([
        RegionCode.Foreground,
        RegionCode.Background,
        RegionCode.Excluded,
        RegionCode.NoData,
      ]),
      maps: {
        shift: new Float64Array([v0, v0 + 0.1, Number.NaN, 6.0]),
        fwhm: new Float64Array([0.8, 0.8, 0.8, 0.8]),
        amplitude: new Float64Array([1000, 1000, 1000, 1000]),
      },
    });
    const vol = buildVoxelVolume([makeSlice('s1', 100, 6.1), makeSlice('s2', 120, 6.2)], 'shift', false);
    // 2 finite non-NoData cells per slice x 2 slices = 4 voxels
    expect(vol.count).toBe(4);
    expect(vol.dxUm).toBeCloseTo(6, 5);
    expect(vol.dzUm).toBeCloseTo(20, 5);
    expect(vol.minVal).toBeCloseTo(6.1, 5);
    expect(vol.maxVal).toBeCloseTo(6.3, 5);

    // Converting a 3D map cutoff to 2D ops yields exact cell selection for both high and low modes
    const mapData = new Float64Array([6.1, 6.3, 6.2, 6.4]);
    const highOps = buildOpsFromMapCutoff(geom, mapData, 6.25, true);
    const lowOps = buildOpsFromMapCutoff(geom, mapData, 6.25, false);
    const gray = new Uint8Array(100);
    const highCov = computeCellCoverage(
      replayMaskOps(gray, 10, 10, highOps, null).foregroundMask,
      10,
      10,
      geom,
    );
    const lowCov = computeCellCoverage(
      replayMaskOps(gray, 10, 10, lowOps, null).foregroundMask,
      10,
      10,
      geom,
    );
    expect(Array.from(highCov).map((v) => Math.round(v))).toEqual([0, 1, 0, 1]);
    expect(Array.from(lowCov).map((v) => Math.round(v))).toEqual([1, 0, 1, 0]);
  });

  it('samples all perceptual colormaps cleanly and picks contrast-aware overlays', () => {
    expect(COLORMAP_OPTIONS.map((o) => o.value)).toEqual([
      'viridis',
      'cividis',
      'turbo',
      'gray',
    ]);

    for (const opt of COLORMAP_OPTIONS) {
      const c0 = sampleColormap(opt.value, 0);
      const cMid = sampleColormap(opt.value, 0.5);
      const c1 = sampleColormap(opt.value, 1);
      for (const rgb of [c0, cMid, c1]) {
        expect(rgb).toHaveLength(3);
        for (const ch of rgb) {
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(255);
        }
      }
      expect(colormapCssGradient(opt.value)).toContain('linear-gradient(90deg,');
    }

    expect(getColormapOverlayStyle('gray').useGreenBlue).toBe(true);
    expect(getColormapOverlayStyle('viridis').useGreenBlue).toBe(false);
    expect(getColormapOverlayStyle('cividis').useGreenBlue).toBe(false);
    expect(getColormapOverlayStyle('turbo').useGreenBlue).toBe(false);
  });
});

describe('bugfix regressions', () => {
  it('does not parse empty CSV cells as 0 in scan table, fit params, or spectrum parsers', () => {
    const scanCsv = [
      'ID,Time,X (mm),Y (mm),Shift,FWHM,Ampl',
      '0,12:00:00,0.010,0.020,6.2,0.8,1000',
      '1,12:00:01,,,6.3,0.9,900',
      '2,12:00:02,0.016,0.020,,,',
    ].join('\n');
    const scan = parseScanTableCsv(scanCsv);
    expect(scan.rows).toHaveLength(2);
    expect(scan.xValuesMm).toEqual([0.01, 0.016]);
    expect(scan.yValuesMm).toEqual([0.02]);
    expect(Number.isNaN(scan.rows[1]!.shift)).toBe(true);
    expect(Number.isNaN(scan.rows[1]!.fwhm)).toBe(true);
    expect(Number.isNaN(scan.rows[1]!.amplitude)).toBe(true);

    const fit = parseFitParamsCsv('X Center, px = \nY Center, px = 512.5\nLaser Wavelength, nm = ');
    expect(fit.fitCenterX).toBeNull();
    expect(fit.fitCenterY).toBe(512.5);
    expect(fit.laserWavelengthNm).toBeNull();

    const spec = parseSpectrumCsv('660.0,100\n,\n660.1,\n,50\n660.2,120');
    expect(Array.from(spec.wavelengthNm)).toEqual([660.0, 660.2]);
    expect(Array.from(spec.amplitude)).toEqual([100, 120]);
  });

  it('updates threshold polarity in-place without wiping subsequent strokes', () => {
    const stroke: MaskOp = { type: 'stroke', points: [{ x: 2, y: 2 }], radius: 2, value: 1 };
    const ops: MaskOp[] = [{ type: 'threshold', threshold: 100, object: 'dark' }, stroke];
    const flipped = updateLastThresholdPolarity(ops, 'brightfield', 'bright');
    expect(flipped).toEqual([{ type: 'threshold', threshold: 100, object: 'bright' }, stroke]);
    // Different source returns null
    expect(updateLastThresholdPolarity(ops, 'shift', 'dark')).toBeNull();
  });

  it('keeps foregroundMask disjoint from excludeMask across threshold, invert, and fillHoles', () => {
    const w = 10;
    const h = 10;
    const gray = new Uint8Array(w * h).fill(50);
    const exStroke: MaskOp = {
      type: 'stroke',
      points: [{ x: 5, y: 5 }],
      radius: 2,
      value: 1,
      target: 'excluded',
    };

    const afterThresh = replayMaskOps(
      gray,
      w,
      h,
      [exStroke, { type: 'threshold', threshold: 100, object: 'dark' }],
      null,
    );
    expect(afterThresh.excludeMask[5 * w + 5]).toBe(1);
    expect(afterThresh.foregroundMask[5 * w + 5]).toBe(0);

    const afterInvert = replayMaskOps(gray, w, h, [exStroke, { type: 'invert' }], null);
    expect(afterInvert.excludeMask[5 * w + 5]).toBe(1);
    expect(afterInvert.foregroundMask[5 * w + 5]).toBe(0);
    expect(afterInvert.foregroundMask[0]).toBe(1);
  });

  it('returns the constant intensity for uniform images in computeHistogramAndOtsu', () => {
    const gray = new Uint8Array(16).fill(180);
    const hist = computeHistogramAndOtsu(gray, 4, 4);
    expect(hist.otsuThreshold).toBe(180);
  });

  it('decodes 32-bit BI_BITFIELDS BMP respecting custom RGB channel masks', () => {
    // 1x1 32-bit BI_BITFIELDS (compression=3) BMP with RGBA masks (R=0xFF, G=0xFF00, B=0xFF0000)
    const buf = new ArrayBuffer(70);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    bytes[0] = 0x42; // 'B'
    bytes[1] = 0x4d; // 'M'
    view.setUint32(2, 70, true);
    view.setUint32(10, 66, true); // dataOffset (14 + 40 + 12 bitfields)
    view.setUint32(14, 40, true); // BITMAPINFOHEADER
    view.setInt32(18, 1, true); // width
    view.setInt32(22, -1, true); // top-down height=1
    view.setUint16(26, 1, true); // planes
    view.setUint16(28, 32, true); // bpp
    view.setUint32(30, 3, true); // BI_BITFIELDS
    // Bitfield masks at offset 54: R=0x000000FF, G=0x0000FF00, B=0x00FF0000
    view.setUint32(54, 0x000000ff, true);
    view.setUint32(58, 0x0000ff00, true);
    view.setUint32(62, 0x00ff0000, true);
    // Pixel at offset 66: R=10, G=20, B=30, A=255
    view.setUint32(66, 0xff1e140a, true);

    const img = decodeBmp(buf);
    expect(img.width).toBe(1);
    expect(img.height).toBe(1);
    expect(Array.from(img.rgba)).toEqual([10, 20, 30, 255]);
  });

  it('auto-places a valid fit-centre frame when no yellow frame or BF image is present', () => {
    // With fit centre and px/mm scale (matches LightMachinery geometry)
    const frameWithScale = computeAutoFitCentreFrame({
      fitCenterX: 980.5,
      fitCenterY: 941.5,
      effectivePxPerMm: 3134.2,
      stepMm: 0.006,
      N: 27,
      imgWidth: 2048,
      imgHeight: 2048,
    });
    expect(frameWithScale).toEqual({ left: 736, top: 697, right: 1225, bottom: 1186 });
    expect(validateFrameCentre(frameWithScale!, 980.5, 941.5, 2)).toBe(true);
    expect(checkScaleAgreement(3134.2, frameWithScale, 0.006, 27)).toBe(true);

    // Without px/mm scale: falls back to sensible default side centred on fit centre
    const frameNoScale = computeAutoFitCentreFrame({
      fitCenterX: 1000,
      fitCenterY: 900,
      effectivePxPerMm: null,
      stepMm: 0.006,
      N: 27,
      imgWidth: 2048,
      imgHeight: 2048,
    });
    expect(frameNoScale).not.toBeNull();
    expect(validateFrameCentre(frameNoScale!, 1000, 900, 2)).toBe(true);
    expect(frameNoScale!.right - frameNoScale!.left).toBe(400);

    // Without fit centre: centres on the image
    const frameNoFit = computeAutoFitCentreFrame({
      fitCenterX: null,
      fitCenterY: null,
      effectivePxPerMm: null,
      stepMm: 0.006,
      N: 20,
      imgWidth: 512,
      imgHeight: 512,
    });
    expect(frameNoFit).not.toBeNull();
    expect((frameNoFit!.left + frameNoFit!.right) / 2).toBeCloseTo(256, 1);
    expect((frameNoFit!.top + frameNoFit!.bottom) / 2).toBeCloseTo(256, 1);
  });

  it('discovers acquisitions without a brightfield BMP and recovers Zabs from Front Panel filename', () => {
    const mkFile = (name: string) => new File([''], name);
    const items = [
      { file: mkFile('Shift_Map.csv'), relativePath: '30-10-2025_15-29-43/Shift_Map.csv' },
      { file: mkFile('FWHM_Map.csv'), relativePath: '30-10-2025_15-29-43/FWHM_Map.csv' },
      { file: mkFile('Amplitude_Map.csv'), relativePath: '30-10-2025_15-29-43/Amplitude_Map.csv' },
      {
        file: mkFile('Scan_Parameters_and_Analysis.csv'),
        relativePath: '30-10-2025_15-29-43/Scan_Parameters_and_Analysis.csv',
      },
      {
        file: mkFile('Scan Fitting Parameters.csv'),
        relativePath: '30-10-2025_15-29-43/Scan Fitting Parameters.csv',
      },
      {
        file: mkFile(
          'Front_Panel_Image__Xabs_-5171.40 __Yabs_812.60 __Zabs_2917.21__30-10-2025_15-29-43.bmp',
        ),
        relativePath:
          '30-10-2025_15-29-43/Front_Panel_Image__Xabs_-5171.40 __Yabs_812.60 __Zabs_2917.21__30-10-2025_15-29-43.bmp',
      },
    ];
    const { acquisitions, skipped } = discoverAcquisitions(items);
    expect(skipped).toHaveLength(0);
    expect(acquisitions).toHaveLength(1);
    expect(acquisitions[0]!.files.bfImage).toBeUndefined();
    expect(acquisitions[0]!.xAbs).toBeCloseTo(-5171.4, 5);
    expect(acquisitions[0]!.yAbs).toBeCloseTo(812.6, 5);
    expect(acquisitions[0]!.zAbs).toBeCloseTo(2917.21, 5);
  });

  it('builds an uncropped full-resolution coordinate space for map-only mode', () => {
    const space = buildMapOnlySpace(27);
    const geom = buildGridGeometry(space.frame, 27, 27, 14, space.width, space.height);
    expect(geom.cellStep).toBe(space.cellPx);
    expect(geom.interiorLeft).toBe(1);
    expect(geom.interiorTop).toBe(1);
    expect(geom.cropRect).toEqual({
      x: 1,
      y: 1,
      width: 27 * space.cellPx,
      height: 14 * space.cellPx,
    });
    // Full-map mask yields 100% coverage on every measured cell with zero edge clipping
    const fullMask = new Uint8Array(space.width * space.height).fill(1);
    const cov = computeCellCoverage(fullMask, space.width, space.height, geom);
    for (let j = 0; j < 14; j++) {
      for (let i = 0; i < 27; i++) {
        expect(cov[j * 27 + i]).toBeCloseTo(1, 5);
      }
    }
  });

  it('computes exact non-cascading Chebyshev erosion bands quickly on a 200x200 map', () => {
    const N = 200;
    const space = buildMapOnlySpace(N);
    const geom = buildGridGeometry(space.frame, N, N, N, space.width, space.height);
    const cov = new Float32Array(N * N);
    // Central 40x40 square [80..119] x [80..119] as foreground
    for (let j = 80; j < 120; j++) {
      for (let i = 80; i < 120; i++) {
        cov[j * N + i] = 1;
      }
    }
    const regions = classifyCells(cov, geom, {
      ...DEFAULT_SLICE_SETTINGS,
      bandFgCells: 5,
      bandBgCells: 3,
    });
    // Deep interior [85..114] x [85..114] stays Foreground (30x30 = 900 cells)
    expect(regions[85 * N + 85]).toBe(RegionCode.Foreground);
    expect(regions[114 * N + 114]).toBe(RegionCode.Foreground);
    // FG band [80..84] becomes Excluded
    expect(regions[84 * N + 100]).toBe(RegionCode.Excluded);
    expect(regions[80 * N + 100]).toBe(RegionCode.Excluded);
    // BG band [77..79] becomes Excluded, [76] stays Background
    expect(regions[77 * N + 100]).toBe(RegionCode.Excluded);
    expect(regions[76 * N + 100]).toBe(RegionCode.Background);
  });
});

describe('hover wheel controls', () => {
  it('steps numeric textbox values cleanly with step, min, max, decimals, and Shift multiplier', () => {
    expect(computeSteppedNumber('10', 1, { min: '0', max: '50' })).toBe('11');
    expect(computeSteppedNumber('0', -1, { min: '0', max: '50' })).toBeNull();
    expect(computeSteppedNumber('50', 1, { min: '0', max: '50' })).toBeNull();
    expect(computeSteppedNumber('3134.2', 1, { min: '0', step: '0.1' })).toBe('3134.3');
    expect(computeSteppedNumber('3134.2', 1, { min: '0', step: '0.1', shiftKey: true })).toBe(
      '3135.2',
    );
    expect(computeSteppedNumber('25', 1, { min: '1', step: '5' })).toBe('30');
    expect(computeSteppedNumber('', 1, { min: '0', step: '0.1' })).toBe('0.1');
  });

  it('steps dropdown select indices skipping disabled options and clamping at ends', () => {
    const opts = [
      { disabled: false },
      { disabled: true },
      { disabled: false },
      { disabled: false },
    ];
    expect(computeSteppedSelectIndex(opts, 0, 1)).toBe(2);
    expect(computeSteppedSelectIndex(opts, 2, -1)).toBe(0);
    expect(computeSteppedSelectIndex(opts, 0, -1)).toBe(0);
    expect(computeSteppedSelectIndex(opts, 3, 1)).toBe(3);
  });
});

describe('3D voxel O(N) depth sorting', () => {
  it('orders 50,000 voxels back-to-front with zScale folded into view direction and reuses scratch buffers', () => {
    const n = 50_000;
    const offsets = new Float32Array(n * 3);
    const colors = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      offsets[i * 3] = ((i * 73) % 200) - 100;
      offsets[i * 3 + 1] = ((i * 137) % 200) - 100;
      offsets[i * 3 + 2] = (i % 20) - 10;
      colors[i * 4] = (i % 255) / 255;
      colors[i * 4 + 1] = 0.5;
      colors[i * 4 + 2] = 0.25;
      colors[i * 4 + 3] = 0.8;
    }

    const scratch = createVoxelSortScratch();
    const dirX = 0.6;
    const dirY = 0.4;
    const dirZ = Math.sqrt(1 - dirX * dirX - dirY * dirY);
    const zScale = 2.5;

    const first = sortVoxelsBackToFront(offsets, colors, n, dirX, dirY, dirZ, zScale, scratch);
    expect(first.sortedOffsets.length).toBe(n * 3);
    expect(first.sortedColors.length).toBe(n * 4);

    // Verify monotonic non-decreasing depth across buckets (tolerance = 1 bucket width)
    let minD = Number.POSITIVE_INFINITY;
    let maxD = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      const d =
        offsets[i * 3]! * dirX + offsets[i * 3 + 1]! * dirY + offsets[i * 3 + 2]! * dirZ * zScale;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    const bucketTol = (maxD - minD) / 2047 + 1e-4;
    let prevD = Number.NEGATIVE_INFINITY;
    let violations = 0;
    for (let i = 0; i < n; i++) {
      const d =
        first.sortedOffsets[i * 3]! * dirX +
        first.sortedOffsets[i * 3 + 1]! * dirY +
        first.sortedOffsets[i * 3 + 2]! * dirZ * zScale;
      if (d < prevD - bucketTol) violations++;
      if (d > prevD) prevD = d;
    }
    expect(violations).toBe(0);

    // Second call reuses the exact same scratch buffers (zero reallocation)
    const bufBefore = scratch.sortedOffsets.buffer;
    const second = sortVoxelsBackToFront(offsets, colors, n, -dirX, dirY, dirZ, zScale, scratch);
    expect(second.sortedOffsets.buffer).toBe(bufBefore);
  });
});

describe('spectrum axis-drag zoom & SVG transform', () => {
  it('zooms X right=in / left=out, zooms Y up=in / down=out while pinning anchor, and pans with Shift', () => {
    const start = { x0: -10, x1: 10, y0: 0, y1: 1000 };

    // Drag X right (+150 px) anchored at frac=0.75 (data X = +5) -> zooms in (span shrinks) & pins X=+5
    const xZoomIn = computeAxisDragZoomRange(start, 'x', 150, 0.75, {
      axisLengthPx: 800,
      minSpan: 0.01,
      maxSpan: 400,
    });
    expect(xZoomIn.x1 - xZoomIn.x0).toBeLessThan(20);
    expect(xZoomIn.x0 + 0.75 * (xZoomIn.x1 - xZoomIn.x0)).toBeCloseTo(5, 6);
    expect(xZoomIn.y0).toBe(0);
    expect(xZoomIn.y1).toBe(1000);

    // Drag Y up (-140 px) anchored at frac=0.8 (data Y = 200) -> zooms in (span shrinks) & pins Y=200
    const yZoomIn = computeAxisDragZoomRange(start, 'y', -140, 0.8, {
      axisLengthPx: 450,
      minSpan: 0.1,
      maxSpan: 20000,
    });
    expect(yZoomIn.y1 - yZoomIn.y0).toBeLessThan(1000);
    expect(yZoomIn.y1 - 0.8 * (yZoomIn.y1 - yZoomIn.y0)).toBeCloseTo(200, 6);

    // Shift+drag X right by half axis length pans left by half span
    const xPan = computeAxisDragZoomRange(start, 'x', 400, 0.5, {
      pan: true,
      axisLengthPx: 800,
      minSpan: 0.01,
      maxSpan: 400,
    });
    expect(xPan.x0).toBeCloseTo(-20, 6);
    expect(xPan.x1).toBeCloseTo(0, 6);
  });

  it('computes exact affine SVG transform mapping committed plot coords to live zoomed coords', () => {
    const base = { x0: -10, x1: 10, y0: 0, y1: 1000 };
    const live = { x0: -2, x1: 8, y0: 100, y1: 600 };
    const padL = 66;
    const padT = 20;
    const pw = 830;
    const ph = 454;

    const { sx, sy, tx, ty } = computePlotSvgTransform(base, live, padL, padT, pw, ph);

    // Verify arbitrary data point (X=3, Y=400) transforms to exact target screen coordinates
    const xOld = padL + ((3 - base.x0) / (base.x1 - base.x0)) * pw;
    const yOld = padT + ((base.y1 - 400) / (base.y1 - base.y0)) * ph;
    const xExpected = padL + ((3 - live.x0) / (live.x1 - live.x0)) * pw;
    const yExpected = padT + ((live.y1 - 400) / (live.y1 - live.y0)) * ph;

    expect(xOld * sx + tx).toBeCloseTo(xExpected, 6);
    expect(yOld * sy + ty).toBeCloseTo(yExpected, 6);
  });
});

describe('spectrum export encoders (BMP, TIFF, SVG)', () => {
  it('encodes 24-bit BMP with row padding and round-trips losslessly via decodeBmp', () => {
    const w = 5; // 5 * 3 = 15 -> padded stride 16
    const h = 3;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        rgba[p] = x * 50;
        rgba[p + 1] = y * 80;
        rgba[p + 2] = (x + y) * 30;
        rgba[p + 3] = 255;
      }
    }
    const bmp = encodeBmp24(rgba, w, h);
    expect(bmp[0]).toBe(0x42);
    expect(bmp[1]).toBe(0x4d);
    expect(bmp.byteLength).toBe(54 + 16 * h);

    const decoded = decodeBmp(
      (bmp.buffer as ArrayBuffer).slice(bmp.byteOffset, bmp.byteOffset + bmp.byteLength),
    );
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(Array.from(decoded.rgba)).toEqual(Array.from(rgba));
  });

  it('encodes valid baseline uncompressed 24-bit RGB TIFF 6.0', () => {
    const w = 3;
    const h = 2;
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
      10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255,
    ]);
    const tiff = encodeTiff24(rgba, w, h);
    const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    // Little-endian 'II', magic 42, IFD at 8
    expect(tiff[0]).toBe(0x49);
    expect(tiff[1]).toBe(0x49);
    expect(dv.getUint16(2, true)).toBe(42);
    expect(dv.getUint32(4, true)).toBe(8);
    expect(dv.getUint16(8, true)).toBe(12); // 12 IFD entries
    // First two tags: ImageWidth = 3, ImageLength = 2
    expect(dv.getUint16(10, true)).toBe(256);
    expect(dv.getUint32(18, true)).toBe(w);
    expect(dv.getUint16(22, true)).toBe(257);
    expect(dv.getUint32(30, true)).toBe(h);
    // Pixel data starts at offset 182: first pixel RGB(255, 0, 0), last pixel RGB(70, 80, 90)
    expect(tiff[182]).toBe(255);
    expect(tiff[183]).toBe(0);
    expect(tiff[184]).toBe(0);
    expect(tiff[182 + (w * h - 1) * 3]).toBe(70);
    expect(tiff[182 + (w * h - 1) * 3 + 1]).toBe(80);
    expect(tiff[182 + (w * h - 1) * 3 + 2]).toBe(90);
  });

  it('builds standalone light and dark spectrum SVGs honoring visibility toggles', () => {
    const base = {
      width: 920,
      height: 520,
      padL: 66,
      padR: 24,
      padT: 20,
      padB: 46,
      xMin: -10,
      xMax: 10,
      yLo: 0,
      yHi: 500,
      xAxisMode: 'ghz' as const,
      showRaw: true,
      showFit: true,
      rawPath: 'M 100 200 L 200 100',
      antiStokesPath: 'M 110 210 L 150 120',
      stokesPath: 'M 500 210 L 540 120',
      rayleighX: 480,
      antiCenterX: 300,
      stokesCenterX: 660,
      title: 'Slice <A & B>',
    };
    const lightSvg = buildSpectrumExportSvg({ ...base, theme: 'light' });
    expect(lightSvg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(lightSvg).toContain('fill="#ffffff"');
    expect(lightSvg).toContain('Slice &lt;A &amp; B&gt;');
    expect(lightSvg).toContain(base.rawPath);
    expect(lightSvg).toContain(base.antiStokesPath);
    expect(lightSvg).toContain(base.stokesPath);

    const darkRawOnly = buildSpectrumExportSvg({
      ...base,
      theme: 'dark',
      showFit: false,
      showFwhm: true,
      antiFwhmLine: { x1: 260, x2: 340, y: 260 },
      stokesFwhmLine: { x1: 620, x2: 700, y: 260 },
    });
    expect(darkRawOnly).toContain('fill="#080d17"');
    expect(darkRawOnly).toContain(base.rawPath);
    expect(darkRawOnly).not.toContain(base.antiStokesPath);
    expect(darkRawOnly).not.toContain('Anti-Stokes fit');
    expect(darkRawOnly).toContain('stroke-dasharray="2 3"');
  });

  it('generates data-anchored nice ticks (0 GHz / 660 nm) and finely resamples Lorentzian peaks across zoomed ranges', () => {
    const ghzTicks = generateNiceTicks(-11, 11, 6, 0);
    expect(ghzTicks.values).toContain(0);
    expect(ghzTicks.values.length).toBeGreaterThanOrEqual(4);

    const nmTicks = generateNiceTicks(659.98, 660.02, 6, 660);
    expect(nmTicks.values.some((v) => Math.abs(v - 660) < 1e-9)).toBe(true);

    const peak = {
      centerGHz: 6.2,
      centerNm: 660.009,
      fwhmGHz: 0.6,
      amplitude: 200,
      baseline: 10,
      r2: 0.99,
      valid: true,
    };
    const sampled = sampleLorentzianPoints(peak, 'stokes', 'ghz', 660, 5.8, 6.6, -12, 12, 480);
    expect(sampled.xs.length).toBe(480);
    // All samples stay focused tightly around zoomed window [5.8..6.6] (+25% pan margin)
    expect(sampled.xs[0]!).toBeGreaterThanOrEqual(5.59);
    expect(sampled.xs[sampled.xs.length - 1]!).toBeLessThanOrEqual(6.81);
    // Peak maximum near centerGHz = 6.2 is ~baseline + amplitude = 210
    const maxY = Math.max(...Array.from(sampled.ys));
    expect(maxY).toBeCloseTo(210, 0);
  });

  it('remaps spatial mask ops across BF <-> map-only coordinate spaces and persists extended session fields', () => {
    // BF space: 200x200 image, yellow frame at [50..90] -> interiorLeft=51, interiorTop=51, interiorSize=39, N=4
    const N = 4;
    const bfWidth = 200;
    const bfHeight = 200;
    const bfFrame = { left: 50, top: 50, right: 91, bottom: 91 }; // interior = 40 px => cellStep = 10
    const bfGeom = buildGridGeometry(bfFrame, N, N, N, bfWidth, bfHeight);
    expect(bfGeom.cellStep).toBe(10);

    // Dark 2x2 central cells (i=1..2, j=1..2) in BF grayscale + manual polygon drawn over cell (0,0) in BF space
    const bfGray = new Uint8Array(bfWidth * bfHeight).fill(200);
    for (let y = 61; y < 81; y++) {
      for (let x = 61; x < 81; x++) {
        bfGray[y * bfWidth + x] = 40;
      }
    }
    const bfSpace = gridSpaceFromGeom(bfGeom, false);
    const opsInBf: MaskOp[] = [
      { type: 'threshold', threshold: 100, object: 'dark' },
      {
        type: 'polygon',
        value: 1,
        target: 'foreground',
        space: bfSpace,
        points: [
          { x: 51, y: 51 },
          { x: 61, y: 51 },
          { x: 61, y: 61 },
          { x: 51, y: 61 },
        ],
      },
    ];

    const dummyMaps = {
      shift: new Float64Array(16).fill(6.2),
      fwhm: new Float64Array(16).fill(0.8),
      amplitude: new Float64Array(16).fill(1000),
    };

    const bfReplay = replayMaskOps(bfGray, bfWidth, bfHeight, opsInBf, 1000, {
      geom: bfGeom,
      maps: dummyMaps,
      mapOnly: false,
    });
    const bfReg = classifyCells(
      computeCellCoverage(bfReplay.foregroundMask, bfWidth, bfHeight, bfGeom),
      bfGeom,
      DEFAULT_SLICE_SETTINGS,
    );
    expect(bfReg[0 * N + 0]).toBe(RegionCode.Foreground);
    expect(bfReg[1 * N + 1]).toBe(RegionCode.Foreground);
    expect(bfReg[0 * N + 3]).toBe(RegionCode.Background);

    // Toggling off "Show BF image" replays the exact same cell classification in map-only space
    const mapSpace = buildMapOnlySpace(N);
    const mapGeom = buildGridGeometry(
      mapSpace.frame,
      N,
      N,
      N,
      mapSpace.width,
      mapSpace.height,
    );
    const mapReplay = replayMaskOps(
      new Uint8Array(mapSpace.width * mapSpace.height),
      mapSpace.width,
      mapSpace.height,
      opsInBf,
      null,
      {
        geom: mapGeom,
        maps: dummyMaps,
        mapOnly: true,
        bfFallback: { gray: bfGray, width: bfWidth, height: bfHeight, geom: bfGeom },
      },
    );
    const mapReg = classifyCells(
      computeCellCoverage(mapReplay.foregroundMask, mapSpace.width, mapSpace.height, mapGeom),
      mapGeom,
      DEFAULT_SLICE_SETTINGS,
    );
    expect(Array.from(mapReg)).toEqual(Array.from(bfReg));

    // Copying ops from a BF slice onto a "No BF image" slice drops un-replayable BF threshold & remaps polygons
    const copied = remapMaskOpsToSpace(
      opsInBf,
      bfSpace,
      gridSpaceFromGeom(mapGeom, true),
      false,
    );
    expect(copied.droppedBfThreshold).toBe(true);
    expect(copied.ops).toHaveLength(1);
    const copiedReplay = replayMaskOps(
      new Uint8Array(mapSpace.width * mapSpace.height),
      mapSpace.width,
      mapSpace.height,
      copied.ops,
      null,
      { geom: mapGeom, maps: dummyMaps, mapOnly: true },
    );
    const copiedReg = classifyCells(
      computeCellCoverage(copiedReplay.foregroundMask, mapSpace.width, mapSpace.height, mapGeom),
      mapGeom,
      DEFAULT_SLICE_SETTINGS,
    );
    expect(copiedReg[0 * N + 0]).toBe(RegionCode.Foreground);
    expect(copiedReg[1 * N + 1]).toBe(RegionCode.Background);

    // Session JSON round-trips dismissBf, manualPxPerMm, and op.space cleanly
    const sessionText = serializeSession(
      {
        s1: {
          ops: opsInBf,
          settings: DEFAULT_SLICE_SETTINGS,
          manualPxPerMm: 3125.5,
        },
      },
      { dismissBf: true },
    );
    const restored = parseSession(sessionText);
    expect(restored.dismissBf).toBe(true);
    expect(restored.slices.s1?.manualPxPerMm).toBeCloseTo(3125.5, 5);
    expect(restored.slices.s1?.ops).toEqual(opsInBf);
  });

  it('builds singularity-free camera basis and parallel-ray orthographic projection', () => {
    // Check orthonormality and right-handedness across general angles and exact ±π/2 poles
    const testAngles: [number, number][] = [
      [0, 0],
      [Math.PI / 2, 0],
      [-Math.PI / 2, 0],
      [Math.PI, 0],
      [0, Math.PI / 2],
      [0, -Math.PI / 2],
      [0.68, 0.45],
    ];
    for (const [yaw, pitch] of testAngles) {
      const { dir, right, up } = computeCameraBasis(yaw, pitch);
      expect(Math.hypot(...dir)).toBeCloseTo(1, 6);
      expect(Math.hypot(...right)).toBeCloseTo(1, 6);
      expect(Math.hypot(...up)).toBeCloseTo(1, 6);
      // Pairwise orthogonal
      expect(dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2]).toBeCloseTo(0, 6);
      expect(dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2]).toBeCloseTo(0, 6);
      expect(right[0] * up[0] + right[1] * up[1] + right[2] * up[2]).toBeCloseTo(0, 6);
      // Right-handed: up × dir = right
      expect(up[1] * dir[2] - up[2] * dir[1]).toBeCloseTo(right[0], 6);
      expect(up[2] * dir[0] - up[0] * dir[2]).toBeCloseTo(right[1], 6);
      expect(up[0] * dir[1] - up[1] * dir[0]).toBeCloseTo(right[2], 6);
    }

    // Orthographic projection keeps points at different depths on the exact same screen pixel (no parallax)
    const { dir, up } = computeCameraBasis(0, Math.PI / 2); // exact top-down +Y view
    const eye: [number, number, number] = [dir[0] * 300, dir[1] * 300, dir[2] * 300];
    const view = mat4LookAt(eye, [0, 0, 0], up);
    const ortho = mat4Ortho(-100, 100, -100, 100, -1000, 1000);
    const mvp = mat4Multiply(ortho, view);

    const pTop = projectWorldToScreen(mvp, 25, 50, -30, 400, 400);
    const pBottom = projectWorldToScreen(mvp, 25, -50, -30, 400, 400);
    expect(pTop).not.toBeNull();
    expect(pBottom).not.toBeNull();
    expect(pTop!.x).toBeCloseTo(pBottom!.x, 5);
    expect(pTop!.y).toBeCloseTo(pBottom!.y, 5);
    // +X = +25 in [-100, 100] maps to x = 250 px
    expect(pTop!.x).toBeCloseTo(250, 5);
  });
});
