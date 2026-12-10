import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeBmp } from '../src/core/bmp';
import { classifyCells, computeCellCoverage } from '../src/core/coverage';
import { checkScaleAgreement, readFrontPanelScale } from '../src/core/frontPanel';
import {
  buildGridGeometry,
  buildInpaintedGrayscale,
  detectYellowFrame,
  isDarkBrightfieldImage,
  validateFrameCentre,
} from '../src/core/geometry';
import { computeHistogramAndOtsu, replayMaskOps } from '../src/core/maskOps';
import { parseFitParamsCsv, parseMapCsv, parseScanTableCsv } from '../src/core/parsers';
import { computeSliceStatsAndBoxPlots } from '../src/core/statistics';
import { fitBrillouinDoublet, parseSpectrumCsv } from '../src/core/spectrum';
import { DEFAULT_SLICE_SETTINGS } from '../src/core/types';

const TESTDATA_DIR = path.resolve(__dirname, '../../testdata');
const HAS_TESTDATA = fs.existsSync(TESTDATA_DIR);

describe.skipIf(!HAS_TESTDATA)('real LightMachinery testdata', () => {
  const dirs = HAS_TESTDATA
    ? fs
        .readdirSync(TESTDATA_DIR)
        .filter((d) => fs.statSync(path.join(TESTDATA_DIR, d)).isDirectory())
        .sort()
    : [];

  for (const dir of dirs) {
    it(`loads, aligns, reads Front Panel scale, and segments ${dir}`, () => {
      const base = path.join(TESTDATA_DIR, dir);
      const files = fs.readdirSync(base);
      const bfName = files.find((f) => f.startsWith('Full_View_Camera_Image'));
      const fpName = files.find((f) => f.startsWith('Front_Panel'));
      expect(bfName).toBeDefined();
      expect(fpName).toBeDefined();

      const shift = parseMapCsv(fs.readFileSync(path.join(base, 'Shift_Map.csv'), 'utf8'));
      const fwhm = parseMapCsv(fs.readFileSync(path.join(base, 'FWHM_Map.csv'), 'utf8'));
      const amp = parseMapCsv(fs.readFileSync(path.join(base, 'Amplitude_Map.csv'), 'utf8'));
      const scan = parseScanTableCsv(
        fs.readFileSync(path.join(base, 'Scan_Parameters_and_Analysis.csv'), 'utf8'),
      );
      const fit = parseFitParamsCsv(
        fs.readFileSync(path.join(base, 'Scan Fitting Parameters.csv'), 'utf8'),
      );

      expect(shift.width).toBe(27);
      expect(scan.nx).toBe(27);
      expect(scan.ny).toBeGreaterThan(0);
      expect(scan.ny).toBeLessThanOrEqual(27);
      expect(scan.stepMm).toBeCloseTo(0.006, 6);

      const bfBuf = fs.readFileSync(path.join(base, bfName!));
      const bf = decodeBmp(bfBuf.buffer.slice(bfBuf.byteOffset, bfBuf.byteOffset + bfBuf.byteLength));
      expect(bf.width).toBe(2048);
      expect(bf.height).toBe(2048);

      const frame = detectYellowFrame(bf.rgba, bf.width, bf.height);
      expect(frame).toEqual({ left: 736, top: 697, right: 1225, bottom: 1186 });
      expect(validateFrameCentre(frame!, fit.fitCenterX, fit.fitCenterY, 2)).toBe(true);

      const fpBuf = fs.readFileSync(path.join(base, fpName!));
      const fp = decodeBmp(fpBuf.buffer.slice(fpBuf.byteOffset, fpBuf.byteOffset + fpBuf.byteLength));
      const fpRes = readFrontPanelScale(fp);
      expect(fpRes.pxPerMm).toBeCloseTo(3134.2, 1);
      expect(checkScaleAgreement(fpRes.pxPerMm, frame, scan.stepMm, shift.width)).toBe(true);

      const geom = buildGridGeometry(frame!, shift.width, scan.nx, scan.ny, bf.width, bf.height);
      const gray = buildInpaintedGrayscale(bf.rgba, bf.width, bf.height);
      expect(isDarkBrightfieldImage(gray)).toBe(false);
      const hist = computeHistogramAndOtsu(gray, bf.width, bf.height, geom.cropRect);
      const replayed = replayMaskOps(
        gray,
        bf.width,
        bf.height,
        [{ type: 'threshold', threshold: hist.otsuThreshold, object: 'dark' }],
        fpRes.pxPerMm,
      );
      const cov = computeCellCoverage(replayed.foregroundMask, bf.width, bf.height, geom);
      const regions = classifyCells(cov, geom, DEFAULT_SLICE_SETTINGS);
      const { stats } = computeSliceStatsAndBoxPlots(
        { shift: shift.data, fwhm: fwhm.data, amplitude: amp.data },
        regions,
      );

      expect(stats.foreground.shift.n).toBeGreaterThan(0);
      expect(stats.background.shift.n).toBeGreaterThan(0);
      const totalDataCells =
        stats.foreground.shift.n +
        stats.foreground.shift.nExcluded +
        stats.background.shift.n +
        stats.background.shift.nExcluded;
      expect(totalDataCells).toBe(scan.nx * scan.ny);
      expect(stats.counts.nodata).toBe(shift.width * shift.width - scan.nx * scan.ny);
      expect(stats.foreground.shift.mean).toBeGreaterThan(6.1);
      expect(stats.background.shift.mean).toBeGreaterThan(6.1);

      // Verify raw spectrum parsing & Lorentzian doublet fit if Spectra/ exists
      const specPath = path.join(base, 'Spectra', 'Spectrum_00000.csv');
      if (fs.existsSync(specPath)) {
        const rawSpec = parseSpectrumCsv(fs.readFileSync(specPath, 'utf8'));
        expect(rawSpec.wavelengthNm.length).toBeGreaterThan(100);
        const fitRes = fitBrillouinDoublet(rawSpec, fit.laserWavelengthNm);
        expect(fitRes.antiStokes.valid).toBe(true);
        expect(fitRes.stokes.valid).toBe(true);
        expect(fitRes.meanShiftGHz).toBeCloseTo(shift.data[0]!, 0);
        expect(fitRes.antiStokes.r2).toBeGreaterThan(0.85);
        expect(fitRes.stokes.r2).toBeGreaterThan(0.85);
      }
    });
  }
});
