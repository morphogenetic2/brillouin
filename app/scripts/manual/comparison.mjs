/**
 * Manual screenshots of the comparison graph (section "Comparison graph" of help/index.html):
 *   help/img/comparison-light.webp      whole dialog, light figure theme
 *   help/img/comparison-dark-graph.webp graph area only, dark figure theme
 *
 * Dataset: testdata/brillouin_test_data/testdata (one 5-slice z-stack). Two of its slices are
 * moved in X in the temporary copy so the app shows two stacks: "Treated" (2 slices) and
 * "Control" (3 slices). Columns: the two Treated slices, grouped as "Treated" (two replicates),
 * and the Control stack with "Each slice is a replicate" (three replicates), shown as
 * replicate means.
 *
 *   npm run build && node scripts/manual/comparison.mjs
 */
import { makeLightCopy, openAppWithData, saveWebp } from './common.mjs';

const TREATED = ['30-10-2025_15-37-33', '30-10-2025_15-45-25'];
const { root, cleanup } = makeLightCopy('testdata', { moveX: { folders: TREATED, dx: 300 } });
const { browser, page, errors } = await openAppWithData(root, { width: 1600, height: 1300, scale: 1.5 });

try {
  await page.addStyleTag({ content: '.app-toast { display: none !important; }' });
  const left = page.locator('.left-col');
  await left.getByText(/· 2 stacks/i).waitFor();

  // Batch Otsu (Brightfield) on every slice
  const otsu = left.getByLabel('Segment untouched slices with Otsu');
  if (!(await otsu.isChecked())) await otsu.check();
  await left.getByRole('button', { name: /^All slices/ }).click();
  await left.getByRole('button', { name: 'Run batch' }).click();
  await page.waitForFunction(() => !document.querySelector('.left-col')?.textContent?.includes('Not segmented'), null, {
    timeout: 120000,
  });

  // Columns: both Treated slices, then the "Control" stack
  const addFromMenu = async (target, item) => {
    await target.click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).click();
  };
  for (const id of TREATED) {
    await addFromMenu(left.getByText(id, { exact: true }), 'Add slice to comparison graph');
  }
  const controlHeader = left.locator('.stack-header').filter({ hasText: 'X -5171.4' });
  await addFromMenu(controlHeader, /to comparison graph/);

  await page.getByRole('tab', { name: 'Stats' }).click();
  await page.getByRole('button', { name: /^Open comparison graph/ }).click();
  const dialog = page.locator('.comparison-modal');
  await dialog.waitFor();

  // Group the two Treated slices into one column
  for (const id of TREATED) await dialog.getByLabel(`Select ${id} for grouping`).check();
  await dialog.getByRole('button', { name: 'Group as…' }).click();
  await dialog.getByLabel('Group name').fill('Treated');
  await dialog.getByRole('button', { name: 'Group', exact: true }).click();

  // Control: every slice of the stack is its own replicate; name it in the graph
  await dialog.locator('.comparison-cond').nth(1).getByLabel('Each slice is a replicate').check();
  await dialog.locator('[data-label-key="cond-1"]').dblclick();
  const input = dialog.getByLabel('Edit label');
  await input.fill('Control');
  await input.press('Enter');
  await page.mouse.move(0, 0);

  await dialog.getByRole('button', { name: 'Light', exact: true }).click();
  await saveWebp(page, dialog, 'comparison-light.webp');

  await dialog.getByRole('button', { name: 'Dark', exact: true }).click();
  await saveWebp(page, dialog.locator('.comparison-graph'), 'comparison-dark-graph.webp');

  if (errors.length) throw new Error(`Page errors: ${errors.join('; ')}`);
} finally {
  await browser.close();
  cleanup();
}
