# Brillouin Map Analyzer — Agent & Developer Guide

## Overview
Client-side React + TypeScript + Vite web app for analyzing **LightMachinery Brillouin microscopy** datasets (`Shift`, `FWHM`, `Amplitude`, optional Brightfield BMPs, Front Panel scale crops, and raw point spectra). All data processing runs **100% locally in the browser** (main thread + bundled Web Worker + WebGL2); no user datasets are uploaded to any server.

The Vite build (`vite-plugin-singlefile`) outputs a self-contained single-file `app/dist/index.html` and is automatically deployed via **Cloudflare Workers Static Assets** (`https://brillouin.denovo31.workers.dev`) on pushes to `main`.

---

## Repository Layout
- `app/` — Application root (run all `npm` commands here; ignore any untracked `package-lock.json` at repo root).
  - `src/App.tsx` — Top-level state, multi-slice stack management, undo/redo, batch processing, session save/restore, exports, context menus, and keyboard shortcuts.
  - `src/core/` — Pure, deterministic TypeScript domain modules (unit-tested with Vitest):
    - `types.ts` — Core data types (`MaskOp`, `OpGridSpace`, `GridGeometry`, `SliceSettings`, `SessionFile`, etc.).
    - `parsers.ts` — Discovery and parsing of LightMachinery acquisition folders, CSV maps, scan tables, fit params, and spectra.
    - `bmp.ts` — Pure 8/24/32-bit BMP decoder.
    - `geometry.ts` — Yellow ROI frame detection (`detectYellowFrame`), inpainting, fit-centre auto-placement, `buildGridGeometry`, synthetic map-only space (`buildMapOnlySpace`), and dark/blank BF detection (`isDarkBrightfieldImage`, calibrated defaults `maxMean=45, maxP95=55, maxP99=65`).
    - `frontPanel.ts` — Front Panel `px/mm` OCR and scale agreement check.
    - `maskOps.ts` — Histograms + Otsu (BF & parameter maps), deterministic `replayMaskOps`, BF ↔ map-only coordinate-space remapping (`gridSpaceFromGeom`, `remapMaskOpsToSpace`).
    - `coverage.ts` — Exact fractional cell coverage & Fiji-compatible bilinear downsampling + non-cascading border erosion bands.
    - `statistics.ts` — Two-pass mean/SD (`ddof=1`), box-plot quartiles, Student/Welch t-tests, and slice quality flags.
    - `spectrum.ts` — Raw spectrum parsing, Rayleigh-anchored Brillouin doublet Lorentzian fitting, data-anchored tick generation (`0 GHz` / `660 nm`), axis-drag zoom math, and fine zoomed Lorentzian resampling (`sampleLorentzianPoints`).
    - `voxel3d.ts` — 3D volume builder, matrix helpers, and $O(N)$ 2048-bucket back-to-front voxel sorting.
    - `imageEncoders.ts` — Pure 24-bit BMP & Baseline TIFF 6.0 encoders and standalone light/dark spectrum SVG export builder.
    - `session.ts` — Session JSON v1 serializer/validator (`ops`, `settings`, `frame`, `manualPxPerMm`, `dismissBf`, `op.space`).
    - `exports.ts` & `batch.ts` — RFC 4180 `results.csv` / `cells.csv` builders and untouched-slice batch planner.
    - `sliceIO.ts` — Loaded slices → export inputs (`resultsCsvInputs`, `cellsCsvInput`) and session entries; `applySessionEntry` restores one slice from a session.
  - `src/app/` — App-level helpers split out of `App.tsx`: `contextMenus.ts` (viewer, map-cell and slice-list right-click menu builders) and `useKeyboardShortcuts.ts` (global shortcuts hook).
  - `src/worker/` — Inlined Blob-URL Web Worker (`analysis.worker.ts`, `protocol.ts`, `workerClient.ts`) built into `src/generated/analysis.worker.bundle.js` via `vite.worker.config.ts`.
  - `src/components/`:
    - `BFViewer.tsx` — High-performance 2D canvas viewer with cached offscreen bitmaps (`bfCanvas`, `paramMapCanvas`, `maskCanvas`, `regionCache` + `Path2D`), zoom/pan preservation across map switches and edits, brush/eraser/lasso/polygon (with snap-to-start single-click close), and **Show BF image** toggle.
    - `ParameterMaps.tsx` — Single-click Shift / FWHM / Amplitude cards below the viewer.
    - `FrameScalePanels.tsx` — Image Setup tab (frame edges, fit-centre placement, manual `px/mm` scale; disabled when map-only mode is active).
    - `ToolsPanel.tsx` & `HistogramControl.tsx` — Thresholding (BF or parameter map), Otsu, polarity, morphological ops, and segmentation tools.
    - `ResultsPanel.tsx`, `AllSlicesPanel.tsx`, `BoxPlot.tsx` — Stats tables, box plots, z-profile summary, and export bar.
    - `SpectrumModal.tsx` — Interactive Spectrum Explorer (wheel zoom, middle-button pan, X/Y axis-drag realtime SVG zoom, hover crosshair readout, optional FWHM lines unticked by default, fine Lorentzian resampling on zoom, and PNG/SVG/BMP/TIFF export modal).
    - `Voxel3DModal.tsx` — High-performance WebGL2 3D voxel explorer (`cameraRef` + `rAF`, `high-performance` GPU hint, `uZScale` uniform, single-pass axis occlusion, 3D cutoff → 2D `mapThreshold`).
  - `src/utils/wheelControls.ts` — Global capture listener enabling hover mouse-wheel stepping on `<select>` dropdowns and numeric `<input>` controls.
  - `src/utils/canvasExports.ts` — PNG/BMP/TIFF/SVG client-side file export helpers.
  - `tests/core.test.ts` & `tests/realData.test.ts` — Vitest unit & real-dataset regression suite.
  - `cloudflare.config.ts` — Cloudflare Workers Static Assets config (`name: 'brillouin'`, `assets: { directory: './dist' }`).
- `.github/workflows/ci.yml` — GitHub Actions CI running `typecheck`, `test`, and `build` in `app/`.

---

## Key Architectural Conventions & Invariants
1. **BF vs Map-Only Mode (`Show BF image`)**:
   - Each slice has `sliceHasUsableBf(s)` = `s.hasBfImage && (!s.isDarkBfImage || s.detectedFrame !== null)`.
   - Slices without a usable BF image show an orange `No BF image` pill in the slices list, force map-only mode (full-resolution map space from `buildMapOnlySpace(N)`), and disable the **Show BF image** checkbox.
   - Spatial `MaskOp`s (`stroke`, `polygon`, `lasso`) store `space?: OpGridSpace` (`originX, originY, cellStep, mapOnly`) so `replayMaskOps` and **Copy previous slice mask** remap cleanly between BF and map-only spaces.
   - Brightfield `threshold` ops replay against `bfFallback` when **Show BF image** is toggled off on a BF slice, and are skipped cleanly when copying onto a `No BF image` slice.
2. **Worker Bundle Rebuild**:
   - Whenever `src/worker/*` or `src/core/*` changes, `npm run build` (or `npm run build:worker`) MUST be run so `src/generated/analysis.worker.bundle.js` stays in sync with `src/`.
3. **2D & 3D Performance**:
   - `BFViewer` avoids React re-renders during drag/zoom by using `viewRef` + cached offscreen bitmaps + `requestAnimationFrame`. Do not re-add `updateStatusBar` or volatile callbacks to `fitView`'s dependency array (doing so resets zoom on map switches/annotations).
   - `Voxel3DModal` uses `cameraRef` + `rAF`, avoids `gl.finish()` / `preserveDrawingBuffer`, and uses $O(N)$ counting sort for transparent voxels.
4. **Session Compatibility**:
   - Keep `brillouin_session.json` at `version: 1` with optional fields (`dismissBf`, `manualPxPerMm`, `op.space`) so older sessions always load cleanly.
5. **Repo Hygiene**:
   - Never stage or commit an untracked root `package-lock.json` — the real lockfile is `app/package-lock.json`.

---

## Commands (run inside `app/`)
```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run (core + real LightMachinery dataset tests)
npm run build       # builds worker bundle + single-file dist/index.html
npm run dev         # local Vite dev server
```

### User Manual Screenshots
- The manual lives in `app/help/` (`index.html` + `img/*.webp`) and is copied into `dist/help/` by `npm run build`.
- Screenshots are taken with Playwright (headless Edge) by the scripts in `app/scripts/manual/`, using the real `testdata/brillouin_test_data/testdata` dataset (git-ignored; Spectra folders are skipped in a temp copy). `common.mjs` has the shared helpers, `explore.mjs` dumps the slice list + a PNG, and one script per manual figure writes into `help/img/` (e.g. `comparison.mjs`, `stats.mjs`). If the dataset folders live elsewhere, set `BMA_TESTDATA_DIR` to the folder that contains `testdata/`.
- When a feature's UI changes: `npm run build`, run (or add) its script from `app/`, update the `<img width height>` it logs in `help/index.html`, then `npm run build` again so `dist/help` matches.

### Cloudflare Deployment
- Automatic **Cloudflare Workers Builds** deploys `app/dist` to `https://brillouin.denovo31.workers.dev` on every push to `main` (root path: `app`, build: `npm run typecheck && npm test && npm run build`, deploy: `npx cf deploy ./dist`).
- Dry-run locally from `app/`: `npx cf deploy ./dist --dry-run`.
