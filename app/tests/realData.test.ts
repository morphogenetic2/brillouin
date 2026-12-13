import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeBmp } from '../src/core/bmp';
import { classifyCells, computeCellCoverage } from '../src/core/coverage';
import { checkScaleAgreement, readFrontPanelScale } from '../src/core/frontPanel';
import {
  buildGridGeometry,
  buildInpaintedGrayscale,
  buildMapOnlySpace,
  computeAutoFitCentreFrame,
  detectYellowFrame,
  isDarkBrightfieldImage,
  isFrameOutsideImage,
  validateFrameCentre,
} from '../src/core/geometry';
import {
  computeHistogramAndOtsu,
  computeMapHistogramAndOtsu,
  replayMaskOps,
} from '../src/core/maskOps';
import { parseFitParamsCsv, parseMapCsv, parseScanTableCsv } from '../src/core/parsers';
import { fitBrillouinDoublet, parseSpectrumCsv } from '../src/core/spectrum';
import { computeSliceStatsAndBoxPlots } from '../src/core/statistics';
import { DEFAULT_SLICE_SETTINGS, type MaskOp } from '../src/core/types';

const TESTDATA_DIR = path.resolve(__dirname, '../../testdata');
const HAS_TESTDATA = fs.existsSync(TESTDATA_DIR);

function findAcquisitionDirs(rootDir: string, maxPerParent = 2, maxTotal = 10): string[] {
  const found: string[] = [];
  const countByParent = new Map<string, number>();

  const walk = (dir: string) => {
    if (found.length >= maxTotal) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const fileNames = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    if (
      fileNames.has('Shift_Map.csv') &&
      fileNames.has('FWHM_Map.csv') &&
      fileNames.has('Amplitude_Map.csv') &&
      fileNames.has('Scan_Parameters_and_Analysis.csv')
    ) {
      const parent = path.dirname(dir);
      const count = countByParent.get(parent) ?? 0;
      if (count < maxPerParent) {
        countByParent.set(parent, count + 1);
        found.push(dir);
      }
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'Spectra') {
        walk(path.join(dir, entry.name));
      }
    }
  };

  walk(rootDir);
  return found;
}

describe.skipIf(!HAS_TESTDATA)('real LightMachinery testdata', () => {
  const dirs = HAS_TESTDATA ? findAcquisitionDirs(TESTDATA_DIR) : [];

  for (const base of dirs) {
    const label = path.relative(TESTDATA_DIR, base).replace(/\\/g, '/');

    it(`loads, aligns, reads scale, and segments ${label}`, () => {
      const files = fs.readdirSync(base);
      const bfName = files.find((f) => f.startsWith('Full_View_Camera_Image'));
      const fpName = files.find((f) => f.startsWith('Front_Panel'));
      const fitName = files.find((f) => f.toLowerCase().includes('fitting'));

      const shift = parseMapCsv(fs.readFileSync(path.join(base, 'Shift_Map.csv'), 'utf8'));
      const fwhm = parseMapCsv(fs.readFileSync(path.join(base, 'FWHM_Map.csv'), 'utf8'));
      const amp = parseMapCsv(fs.readFileSync(path.join(base, 'Amplitude_Map.csv'), 'utf8'));
      const scan = parseScanTableCsv(
        fs.readFileSync(path.join(base, 'Scan_Parameters_and_Analysis.csv'), 'utf8'),
      );
      const fit = fitName
        ? parseFitParamsCsv(fs.readFileSync(path.join(base, fitName), 'utf8'))
        : { fitCenterX: null, fitCenterY: null, laserWavelengthNm: null };

      const N = Math.max(shift.width, shift.height, fwhm.width, fwhm.height, amp.width, amp.height);
      expect(N).toBeGreaterThan(0);
      expect(scan.nx).toBeGreaterThan(0);
      expect(scan.ny).toBeGreaterThan(0);
      expect(scan.stepMm).toBeGreaterThan(0);

      let pxPerMm: number | null = null;
      if (fpName) {
        const fpBuf = fs.readFileSync(path.join(base, fpName));
        const fp = decodeBmp(
          fpBuf.buffer.slice(fpBuf.byteOffset, fpBuf.byteOffset + fpBuf.byteLength),
        );
        const fpRes = readFrontPanelScale(fp);
        pxPerMm = fpRes.pxPerMm;
        if (pxPerMm !== null) {
          expect(pxPerMm).toBeGreaterThan(100);
        }
      }

      if (bfName) {
        const bfBuf = fs.readFileSync(path.join(base, bfName));
        const bf = decodeBmp(
          bfBuf.buffer.slice(bfBuf.byteOffset, bfBuf.byteOffset + bfBuf.byteLength),
        );
        expect(bf.width).toBeGreaterThan(0);
        expect(bf.height).toBeGreaterThan(0);

        const detected = detectYellowFrame(bf.rgba, bf.width, bf.height);
        const gray = buildInpaintedGrayscale(bf.rgba, bf.width, bf.height);
        const isDark = isDarkBrightfieldImage(gray);

        const frame =
          detected ??
          computeAutoFitCentreFrame({
            fitCenterX: fit.fitCenterX,
            fitCenterY: fit.fitCenterY,
            effectivePxPerMm: pxPerMm,
            stepMm: scan.stepMm,
            N,
            imgWidth: bf.width,
            imgHeight: bf.height,
          });
        expect(frame).not.toBeNull();

        if (detected) {
          expect(validateFrameCentre(detected, fit.fitCenterX, fit.fitCenterY, 2)).toBe(true);
          expect(checkScaleAgreement(pxPerMm, detected, scan.stepMm, N)).toBe(true);
        }

        const useCompactMask = isDark || isFrameOutsideImage(frame!, bf.width, bf.height);
        const bfGeom = buildGridGeometry(frame!, N, scan.nx, scan.ny, bf.width, bf.height);
        const compact = useCompactMask ? buildMapOnlySpace(N) : null;
        const maskW = compact ? compact.width : bf.width;
        const maskH = compact ? compact.height : bf.height;
        const maskGeom = compact
          ? buildGridGeometry(compact.frame, N, scan.nx, scan.ny, maskW, maskH)
          : bfGeom;

        // Explicitly segment FG via Otsu + fill remaining unselected as BG (current app workflow)
        let ops: MaskOp[];
        if (useCompactMask) {
          const hist = computeMapHistogramAndOtsu(shift.data, N, scan.nx, scan.ny);
          ops = [
            { type: 'mapThreshold', param: 'shift', threshold: hist.otsuThreshold, object: 'bright' },
            { type: 'fillUnselected', target: 'background' },
          ];
        } else {
          const hist = computeHistogramAndOtsu(gray, bf.width, bf.height, bfGeom.cropRect);
          ops = [
            { type: 'threshold', threshold: hist.otsuThreshold, object: 'dark' },
            { type: 'fillUnselected', target: 'background' },
          ];
        }

        const replayed = replayMaskOps(
          useCompactMask ? new Uint8Array(0) : gray,
          maskW,
          maskH,
          ops,
          pxPerMm,
          {
            geom: maskGeom,
            maps: { shift: shift.data, fwhm: fwhm.data, amplitude: amp.data },
            mapOnly: useCompactMask,
            bfFallback: useCompactMask
              ? { gray, width: bf.width, height: bf.height, geom: bfGeom }
              : null,
          },
        );
        const fgCov = computeCellCoverage(replayed.foregroundMask, maskW, maskH, maskGeom);
        const bgCov = computeCellCoverage(replayed.backgroundMask, maskW, maskH, maskGeom);
        const regions = classifyCells(fgCov, maskGeom, DEFAULT_SLICE_SETTINGS, bgCov);
        const { stats } = computeSliceStatsAndBoxPlots(
          { shift: shift.data, fwhm: fwhm.data, amplitude: amp.data },
          regions,
        );

        expect(stats.foreground.shift.n + stats.background.shift.n).toBeGreaterThan(0);
        expect(stats.counts.nodata).toBe(N * N - scan.nx * scan.ny);
      }

      // Verify raw spectrum parsing & Lorentzian doublet fit if Spectra/ exists
      const specPath = path.join(base, 'Spectra', 'Spectrum_00000.csv');
      if (fs.existsSync(specPath)) {
        const rawSpec = parseSpectrumCsv(fs.readFileSync(specPath, 'utf8'));
        expect(rawSpec.wavelengthNm.length).toBeGreaterThan(100);
        const fitRes = fitBrillouinDoublet(rawSpec, fit.laserWavelengthNm);
        expect(fitRes.antiStokes.valid).toBe(true);
        expect(fitRes.stokes.valid).toBe(true);
        expect(fitRes.meanShiftGHz).toBeCloseTo(shift.data[0]!, 0);
        expect(fitRes.antiStokes.r2).toBeGreaterThan(0.8);
        expect(fitRes.stokes.r2).toBeGreaterThan(0.8);
      }
    });
  }
});
