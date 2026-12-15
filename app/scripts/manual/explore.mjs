/**
 * Loads a dataset and prints the slice list + saves a full-page PNG, to see what is on screen
 * before writing or fixing a screenshot script.
 *
 *   node scripts/manual/explore.mjs [datasetName] [out.png]
 */
import { makeLightCopy, openAppWithData } from './common.mjs';

const dataset = process.argv[2] ?? '251217-spheroids';
const out = process.argv[3] ?? 'explore.png';
const { root, cleanup } = makeLightCopy(dataset);
const { browser, page, errors } = await openAppWithData(root);
try {
  console.log(await page.locator('.left-col').innerText());
  await page.screenshot({ path: out });
  if (errors.length) console.log('page errors:', errors);
} finally {
  await browser.close();
  cleanup();
}
