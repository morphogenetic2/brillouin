import { describe, expect, it } from 'vitest';
import { buildBatchPlan } from '../src/core/batch';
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
  detectYellowFrame,
  validateFrameCentre,
} from '../src/core/geometry';
import {
  computeHistogramAndOtsu,
  computeMapHistogramAndOtsu,
  getLastThreshold,
  getLastThresholdForSource,
  replayMaskOps,
  upsertMapThresholdOp,
  upsertThresholdOp,
} from '../src/core/maskOps';
import { parseBfFilenameCoords, parseFolderTimestamp } from '../src/core/parsers';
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
import { buildOpsFromMapCutoff, buildVoxelVolume } from '../src/core/voxel3d';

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
      'inferno',
      'magma',
      'plasma',
      'cividis',
      'rocket',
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

    expect(getColormapOverlayStyle('inferno').useGreenBlue).toBe(true);
    expect(getColormapOverlayStyle('rocket').useGreenBlue).toBe(true);
    expect(getColormapOverlayStyle('gray').useGreenBlue).toBe(true);
    expect(getColormapOverlayStyle('viridis').useGreenBlue).toBe(false);
    expect(getColormapOverlayStyle('cividis').useGreenBlue).toBe(false);
  });
});
