import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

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
  await expect(page.getByRole('button', { name: 'Excluded' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bilinear' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Maps' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Colormap')).toHaveValue('viridis');

  await page.getByRole('tab', { name: 'Stats' }).click();
  await expect(page.getByText('Slice Statistics')).toBeVisible();
  await expect(page.locator('.boxplot-svg').getByText('Shift (GHz)', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Image Setup' }).click();
  await expect(page.getByText('Image Scale')).toBeVisible();

  expect(pageErrors).toEqual([]);
});
