/**
 * Manual screenshots of the Stats tab (section "Statistics" of help/index.html):
 *   help/img/stats-tab.webp      table | splitter | box plot, as laid out side by side
 *   help/img/boxplot-panel.webp  the box-plot panel on its own
 *
 * Dataset: testdata/brillouin_test_data/testdata (one 5-slice z-stack), segmented with batch
 * Otsu on the brightfield image; the third slice is shown.
 *
 *   npm run build && node scripts/manual/stats.mjs
 */
import { makeLightCopy, openAppWithData, saveWebp } from './common.mjs';

const { root, cleanup } = makeLightCopy('testdata');
const { browser, page, errors } = await openAppWithData(root, { width: 1600, height: 1300, scale: 1.5 });

try {
  await page.addStyleTag({ content: '.app-toast { display: none !important; }' });
  // Start from the default table / plot split, whatever an earlier run stored
  await page.evaluate(() => localStorage.removeItem('bma_stats_split'));
  const left = page.locator('.left-col');

  const otsu = left.getByLabel('Segment untouched slices with Otsu');
  if (!(await otsu.isChecked())) await otsu.check();
  await left.getByRole('button', { name: /^All slices/ }).click();
  await left.getByRole('button', { name: 'Run batch' }).click();
  await page.waitForFunction(() => !document.querySelector('.left-col')?.textContent?.includes('Not segmented'), null, {
    timeout: 120000,
  });

  await left.getByText('30-10-2025_15-29-43', { exact: true }).click();
  await page.getByRole('tab', { name: 'Stats' }).click();
  const grid = page.locator('.results-top-grid');
  await grid.waitFor();
  await page.getByText('Analysing…').waitFor({ state: 'hidden', timeout: 60000 }).catch(() => {});
  await grid.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);

  await saveWebp(page, grid, 'stats-tab.webp');
  await saveWebp(page, grid.locator(':scope > .panel').last(), 'boxplot-panel.webp');

  if (errors.length) throw new Error(`Page errors: ${errors.join('; ')}`);
} finally {
  await browser.close();
  cleanup();
}
