/**
 * Shared helpers for the user-manual screenshot scripts (app/scripts/manual/*.mjs).
 *
 * The scripts drive the built single-file app (dist/index.html) in headless Edge with Playwright,
 * load real LightMachinery data from ../testdata (git-ignored), and write .webp images into
 * help/img/. Run `npm run build` first so dist/ matches src/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(HERE, '../..');
export const DIST_HTML = path.join(APP_DIR, 'dist', 'index.html');
export const HELP_IMG_DIR = path.join(APP_DIR, 'help', 'img');
// Folder that holds the dataset folders; override with BMA_TESTDATA_DIR when they live elsewhere
export const TESTDATA_DIR = process.env.BMA_TESTDATA_DIR
  ? path.resolve(process.env.BMA_TESTDATA_DIR)
  : path.resolve(APP_DIR, '..', 'testdata', 'brillouin_test_data');

/**
 * Copies a dataset folder without the (huge) raw Spectra sub-folders: only the top-level files of
 * each acquisition folder are kept, which is all the maps, stats and graphs need.
 */
export function makeLightCopy(datasetName, { moveX } = {}) {
  const src = path.join(TESTDATA_DIR, datasetName);
  if (!fs.existsSync(src)) throw new Error(`Test dataset not found: ${src}`);
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'bma-manual-'));
  const root = path.join(dst, datasetName);
  for (const acq of fs.readdirSync(src, { withFileTypes: true })) {
    if (!acq.isDirectory()) continue;
    const out = path.join(root, acq.name);
    fs.mkdirSync(out, { recursive: true });
    const shift = moveX?.folders.includes(acq.name) ? moveX.dx : 0;
    for (const f of fs.readdirSync(path.join(src, acq.name), { withFileTypes: true })) {
      if (!f.isFile()) continue;
      // Stacks are grouped by the stage position in the BMP file names (Xabs_<x>): shifting X
      // splits a single z-stack into two stacks, for figures that need more than one stack.
      const name = shift
        ? f.name.replace(/Xabs_([+-]?\d+(?:\.\d+)?)/, (_, x) => `Xabs_${(Number(x) + shift).toFixed(2)}`)
        : f.name;
      fs.copyFileSync(path.join(src, acq.name, f.name), path.join(out, name));
    }
  }
  return { root, cleanup: () => fs.rmSync(dst, { recursive: true, force: true }) };
}

/** Opens the app in headless Edge and loads one dataset folder. */
export async function openAppWithData(folder, { width = 1600, height = 1250, scale = 1 } = {}) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(DIST_HTML).href);
  await page.locator('input[webkitdirectory]').setInputFiles(folder);
  // Heading reads e.g. "Slices (5) · 1 stacks"
  await page.getByText(/^Slices \([1-9]\d*\)/).first().waitFor({ timeout: 120000 });
  // Let the worker finish the first analysis pass
  await page.getByText('Computing…', { exact: false }).waitFor({ state: 'hidden', timeout: 120000 }).catch(() => {});
  return { browser, page, errors };
}

/**
 * Screenshots an element and saves it as WebP (encoded by the browser's canvas). Logs the pixel
 * size: copy it into the <img width height> attributes in help/index.html.
 */
export async function saveWebp(page, locator, name, quality = 0.9) {
  const png = await locator.screenshot();
  const { dataUrl, width, height } = await page.evaluate(
    async ({ b64, q }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return { dataUrl: c.toDataURL('image/webp', q), width: c.width, height: c.height };
    },
    { b64: png.toString('base64'), q: quality },
  );
  const out = path.join(HELP_IMG_DIR, name);
  fs.writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log(`wrote ${path.relative(APP_DIR, out)} (${width} x ${height} px)`);
  return out;
}
