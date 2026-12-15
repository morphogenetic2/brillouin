/**
 * Manual screenshots of the comparison graph (section "Comparison graph" of help/index.html):
 *   help/img/comparison-light.webp      whole dialog, light figure theme
 *   help/img/comparison-dark-graph.webp graph area only, dark figure theme
 *
 * Dataset: testdata/brillouin_test_data/testdata (one 5-slice z-stack). Two of its slices are
 * moved in X in the temporary copy so the app shows two stacks: "Treated" (2 slices) and
 * "Control" (3 slices). Conditions: one slice ("Treated 1") + both stacks.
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

  // Conditions: one slice, then the "Treated" (moved) stack, then the "Control" stack
  const addFromMenu = async (target, item) => {
    await target.click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).click();
  };
  await addFromMenu(left.getByText(TREATED[0], { exact: true }), 'Add slice to comparison graph');
  const headers = left.locator('.stack-header');
  const treatedHeader = headers.filter({ hasText: 'X -4871.4' });
  const controlHeader = headers.filter({ hasText: 'X -5171.4' });
  await addFromMenu(treatedHeader, /to comparison graph/);
  await addFromMenu(controlHeader, /to comparison graph/);

  await page.getByRole('tab', { name: 'Stats' }).click();
  await page.getByRole('button', { name: /^Open comparison graph/ }).click();
  const dialog = page.locator('.comparison-modal');
  await dialog.waitFor();

  // Name the conditions by double-clicking them in the graph
  const names = ['Treated 1', 'Treated', 'Control'];
  for (let i = 0; i < names.length; i++) {
    await dialog.locator(`[data-label-key="cond-${i}"]`).dblclick();
    const input = dialog.getByLabel('Edit label');
    await input.fill(names[i]);
    await input.press('Enter');
  }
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
