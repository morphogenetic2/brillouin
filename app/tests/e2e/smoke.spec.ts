import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeBmp24 } from '../../src/core/imageEncoders';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

function createSyntheticZStack(rootDir: string): void {
  const slices = [
    { folder: '10-12-2025_10-00-00', zAbs: 100.0, baseShift: 6.2 },
    { folder: '10-12-2025_10-05-00', zAbs: 120.0, baseShift: 6.35 },
  ];
  const N = 8;
  const imgW = 64;
  const imgH = 64;

  for (const s of slices) {
    const dir = path.join(rootDir, s.folder);
    fs.mkdirSync(path.join(dir, 'Spectra'), { recursive: true });

    // Synthetic 64x64 brightfield BMP with a 1px yellow ROI [12..51] and darker inner circle
    const rgba = new Uint8ClampedArray(imgW * imgH * 4);
    for (let y = 0; y < imgH; y++) {
      for (let x = 0; x < imgW; x++) {
        const p = (y * imgW + x) * 4;
        const onFrame =
          ((x === 12 || x === 51) && y >= 12 && y <= 51) ||
          ((y === 12 || y === 51) && x >= 12 && x <= 51);
        if (onFrame) {
          rgba[p] = 255;
          rgba[p + 1] = 255;
          rgba[p + 2] = 0;
          rgba[p + 3] = 255;
        } else {
          const dist = Math.hypot(x - 31.5, y - 31.5);
          const v = dist < 10 ? 70 : 185;
          rgba[p] = v;
          rgba[p + 1] = v;
          rgba[p + 2] = v;
          rgba[p + 3] = 255;
        }
      }
    }
    const bmpBytes = encodeBmp24(rgba, imgW, imgH);
    fs.writeFileSync(
      path.join(
        dir,
        `Full_View_Camera_Image_with_Scan_Region__Xabs_0.00__Yabs_0.00__Zabs_${s.zAbs.toFixed(2)}__${s.folder}.bmp`,
      ),
      bmpBytes,
    );

    const shiftRows: string[] = [];
    const fwhmRows: string[] = [];
    const ampRows: string[] = [];
    const scanLines = ['ID, Time (HH:MM:SS), X (mm), Y (mm), Shift (GHz), FWHM (GHz), Ampl.'];
    let id = 0;
    for (let j = 0; j < N; j++) {
      const sr: string[] = [];
      const fr: string[] = [];
      const ar: string[] = [];
      for (let i = 0; i < N; i++) {
        const inCore = i >= 2 && i <= 5 && j >= 2 && j <= 5;
        const sh = inCore ? s.baseShift + 0.25 : s.baseShift;
        const fw = inCore ? 0.85 : 0.72;
        const am = inCore ? 650 : 420;
        sr.push(sh.toFixed(3));
        fr.push(fw.toFixed(3));
        ar.push(am.toFixed(1));
        scanLines.push(
          `${id++}, 10:00:00, ${(i * 0.01).toFixed(3)}, ${(j * 0.01).toFixed(3)}, ${sh.toFixed(3)}, ${fw.toFixed(3)}, ${am.toFixed(1)}`,
        );
      }
      shiftRows.push(sr.join(','));
      fwhmRows.push(fr.join(','));
      ampRows.push(ar.join(','));
    }

    fs.writeFileSync(path.join(dir, 'Shift_Map.csv'), shiftRows.join('\n'));
    fs.writeFileSync(path.join(dir, 'FWHM_Map.csv'), fwhmRows.join('\n'));
    fs.writeFileSync(path.join(dir, 'Amplitude_Map.csv'), ampRows.join('\n'));
    fs.writeFileSync(path.join(dir, 'Scan_Parameters_and_Analysis.csv'), scanLines.join('\n'));
    fs.writeFileSync(
      path.join(dir, 'Scan Fitting Parameters.csv'),
      '[Scan Fitting Parameters]\nLaser Wavelength, nm = 660.000000\n\n[Scan Pattern]\nX Center, px = 31.5\nY Center, px = 31.5\n',
    );

    // Synthetic Lorentzian doublet raw spectrum for Cell (0, 0) [ID #0]
    const specLines = ['Wavelength,Amplitude'];
    const cNmGHz = 299792458; // nm * GHz
    const lam0 = 660.0;
    const peakGHz = s.baseShift;
    const gamma = 0.35;
    for (let k = -150; k <= 150; k++) {
      const ghz = k * 0.1;
      const lam = lam0 - (ghz * lam0 * lam0) / cNmGHz;
      const rayleigh = 2000 / (1 + (ghz / 0.18) ** 2);
      const anti = 450 / (1 + ((ghz + peakGHz) / gamma) ** 2);
      const stokes = 450 / (1 + ((ghz - peakGHz) / gamma) ** 2);
      specLines.push(`${lam.toFixed(6)},${(15 + rayleigh + anti + stokes).toFixed(2)}`);
    }
    fs.writeFileSync(path.join(dir, 'Spectra', 'Spectrum_00000.csv'), specLines.join('\n'));
  }
}

test('portable dist/index.html loads cleanly via file:// and renders UI', async ({ page }) => {
  const distHtml = path.resolve(THIS_DIR, '../../dist/index.html');
  expect(fs.existsSync(distHtml)).toBe(true);

  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(pathToFileURL(distHtml).href);

  await expect(page.getByRole('heading', { name: 'Brillouin Map Analyzer' })).toBeVisible();
  await expect(page.getByText('Open folder', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open folder…' })).toBeVisible();
  await expect(page.getByText('Slices (0)')).toBeVisible();
  await expect(page.locator('.left-col').getByText('Exports', { exact: true })).toBeVisible();
  await expect(page.locator('.left-col').getByRole('button', { name: 'results.csv' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Auto (Otsu)' })).toBeDisabled();
  await expect(page.getByLabel('Segment brightfield')).toBeVisible();
  await expect(page.getByLabel('Segment brightfield')).toBeChecked();
  await expect(page.getByRole('button', { name: 'Foreground' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Background' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Marquee' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bucket' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pan', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Bilinear' })).toBeVisible();
  await expect(page.getByText('Feather', { exact: true })).toBeVisible();
  await expect(page.getByText('Excl', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Maps' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Colormap')).toHaveValue('viridis');

  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page.getByText('Slice Statistics')).toBeVisible();
  await expect(page.locator('.boxplot-svg').getByText('Shift (GHz)', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Image Setup' }).click();
  await expect(page.getByText('Image Scale')).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('full workflow on synthetic 2-slice z-stack: segmentation, bucket fill, map alpha, stats, spectrum, and 3D', async ({
  page,
}) => {
  const distHtml = path.resolve(THIS_DIR, '../../dist/index.html');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bma-e2e-'));

  try {
    createSyntheticZStack(tmpRoot);

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(pathToFileURL(distHtml).href);
    await page.locator('input[webkitdirectory]').setInputFiles(tmpRoot);

    await expect(page.getByText('Slices (2)', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.readout-val')).toHaveText(['0', '0']);

    // Stats tab renders cleanly on an unselected slice with 0 ± 0
    await page.getByRole('tab', { name: 'Stats' }).click();
    await expect(page.locator('.results-top-grid')).toContainText('0 ± 0');
    await page.getByRole('tab', { name: 'Maps' }).click();

    // Maximize Shift map -> Map opacity slider appears & updates cleanly
    await page.locator('.param-map-card').first().locator('canvas').click();
    const mapOpacity = page.getByLabel('Map opacity');
    await expect(mapOpacity).toBeVisible();
    await mapOpacity.fill('55');
    await expect(page.locator('.viewer-map-alpha-val')).toHaveText('55%');

    // Auto (Otsu) FG -> Background + Bucket fills remaining cells -> Undo restores BG to 0
    await page.getByRole('button', { name: 'Auto (Otsu)' }).click();
    await expect(page.locator('.readout-val').first()).toHaveText('16');
    await expect(page.locator('.readout-val').nth(1)).toHaveText('0');

    // Select Bucket tool -> does NOT fill immediately; choose Background -> click unselected outer ring -> fills remaining 48 cells
    await page.getByRole('button', { name: 'Bucket' }).click();
    await expect(page.locator('.readout-val')).toHaveText(['16', '0']);
    await page.getByRole('button', { name: 'Background' }).click();
    const viewerCanvas = page.locator('.viewer-canvas-wrap canvas');
    const vBox = await viewerCanvas.boundingBox();
    expect(vBox).not.toBeNull();
    const outerOffset = Math.min(vBox!.width, vBox!.height) * 0.35;
    await page.mouse.click(vBox!.x + vBox!.width / 2 - outerOffset, vBox!.y + vBox!.height / 2 - outerOffset);
    await expect(page.locator('.readout-val')).toHaveText(['16', '48']);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.readout-val')).toHaveText(['16', '0']);

    // Right-click Cell (0,0) on Shift map card -> open Spectrum Explorer & verify context menu toggles
    const shiftCanvas = page.locator('.param-map-card').first().locator('canvas');
    const sBox = await shiftCanvas.boundingBox();
    expect(sBox).not.toBeNull();
    await page.mouse.click(sBox!.x + 4, sBox!.y + 4, { button: 'right' });
    await page.getByRole('menuitem', { name: /Inspect spectrum — Cell \(0, 0\)/ }).click();
    await expect(page.getByRole('dialog', { name: 'Spectrum Explorer' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Maximize window' })).toBeVisible();
    const specPlot = page.locator('.modal-canvas-wrap > svg');
    await expect(specPlot).toBeVisible();
    await specPlot.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Hide raw spectrum' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Hide Lorentzian fits' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Show FWHM lines' })).toBeVisible();
    await page.getByRole('button', { name: 'Close Spectrum Explorer' }).click();

    // Open 3D Explorer -> verify 128 voxels (2 * 8 * 8), dual-range X clip, and close
    await page.getByRole('button', { name: '3D Explorer' }).click();
    await expect(page.getByRole('dialog', { name: '3D Voxel Explorer' })).toBeVisible();
    await expect(page.locator('.modal-header .mono')).toContainText('128 / 128 voxels');
    const xMinSlider = page.getByRole('slider', { name: 'X clip min' });
    await xMinSlider.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.locator('.modal-header .mono')).not.toContainText('128 / 128 voxels');
    await page.getByRole('button', { name: 'Close 3D Explorer' }).click();

    expect(pageErrors).toEqual([]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
