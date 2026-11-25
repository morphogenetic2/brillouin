# Brillouin Map Analyzer — Functional Specification


## 1. Purpose and scope

The Brillouin Map Analyzer replaces a legacy Jupyter-notebook + Fiji pipeline for data acquired on a LightMachinery Brillouin spectroscopy set-up. For each acquisition it:

1. loads the Shift, FWHM and Amplitude maps, the scan table, the brightfield (BF) image with its yellow scan frame and the Front Panel screenshot;
2. aligns the map grid to the BF image using the yellow frame;
3. lets the user define a **foreground** region on the BF image (automatic Otsu, manual threshold, or drawing tools); everything else is **background**, and optionally a **non-analyzed** region that should not be included in the statistics.
4. overlays the resulting mask on the map grid and reports N, mean and SD of Shift, FWHM and Amplitude for each region;
5. repeats this over a z-stack (batch), flags slices that need review, and exports results.

It is a client-side web application: no server, no network access, no telemetry. Data never leaves the machine.

**Out of scope:** acquisition control, spectrum fitting (the maps are already fitted by the spectrometer), defining regions from the map values, 3D/volumetric analysis, any statistical test between regions, a desktop wrapper (possible later, e.g. Tauri).

---

## 2. Users and usage context

A single researcher on a desktop/laptop with a Chromium-based browser (Edge/Chrome). Typical dataset: one acquisition (single slice) or a z-stack (tens of slices), each slice a folder of ~6 files. Typical map size can vary from 1x1 to up to several thousand columns and rows.

---

## 3. Input data

### 3.1 Folder layout

- **Acquisition folder**: one scan. Its name is `DD-MM-YYYY_HH-MM-SS` optionally followed by `_N` (a numeric suffix; N is used to order acquisitions that share a timestamp).
- **Z-stack**: a parent folder whose sub-folders are acquisition folders (one slice each). Loading either a single acquisition folder or a parent folder is supported.
- Several folders with the same name in different parents are treated as different acquisitions and labelled with their distinguishing parent path.
- A folder without any map file is skipped and listed (with reason) under "Skipped".

### 3.2 Files per acquisition

| File | Content | Required |
|---|---|---|
| `Shift_Map.csv` | Brillouin shift (GHz), matrix | yes |
| `FWHM_Map.csv` | Linewidth (GHz), matrix | yes |
| `Amplitude_Map.csv` | Signal amplitude, matrix | yes |
| `Scan_Parameters_and_Analysis.csv` | Scan table: id, X/Y position (mm) per point, scan counts (`nx`, `ny`) | yes |
| `Scan Fitting Parameters.csv` | Fit parameters, includes the BF fit centre in pixels | yes |
| `Full_View_Camera_Image_with_Scan_Region__Xabs_<x> __Yabs_<y> __Zabs_<z>__<date>_<time>.bmp` | BF image with the yellow scan frame; the file name carries absolute X/Y/Z stage coordinates | yes |
| `Front_Panel*.bmp` | LabVIEW front-panel screenshot containing the image calibration (px/mm) | optional (flag if missing) |

### 3.3 Map conventions

- Maps are N×N where N = map width. A scan with fewer rows than columns (rectangular or interrupted scan) is padded with NaN up to N×N; the filled rows come first. The scan table's `nx`, `ny` define the **data region** (`nx` columns × `ny` rows, clipped to N).
- Non-finite values inside the data region are excluded from statistics and counted separately (see 7).
- Z of a slice is the `Zabs` value from the BF file name; slices are ordered by the timestamp in the folder name (then suffix).

---

## 4. Geometry

### 4.1 Yellow frame

- The frame is a 1-pixel square of exactly RGB (255, 255, 0) in the BF image. It is detected automatically.
- Pixel indices `left`, `right`, `top`, `bottom` are the positions of the four lines. Coordinates are top-down (BMP bottom-up storage is flipped on load); X to the right, Y downward; no Y flip between image and map rows. Row-major cell order: index `j*N + i` (`i` = column, `j` = row).
- The detected frame is validated against the fit centre from `Scan Fitting Parameters.csv` (2 px tolerance); a mismatch raises the `centre-mismatch` flag.
- If no frame is found the slice has no grid (`no-frame` flag); the user can place the frame at the fit centre or enter its edges manually (see 6.3).

### 4.2 Grid projection

- The yellow frame pixels mark the outer boundary and are **excluded** from the analysed image.
- The N×N map grid is projected to tile exactly the pixels strictly inside the frame lines: interior = `[left+1, right] × [top+1, bottom]`, cell step = interior width / N. Cell (0,0) is the top-left cell; cell (N−1, N−1) the bottom-right.
- The frame is treated as square; the horizontal extent defines the step in both directions.
- **Measured area** = union of the footprints of the `nx × ny` data cells (for a 21×9 interrupted scan, only 9 rows). **Crop rectangle** = smallest integer pixel rectangle containing the measured area, clamped to the image and at least 1×1 px.
- Cells outside the data region are NoData.

### 4.3 Image scale

- The px/mm calibration is read from the Front Panel screenshot by a deterministic glyph reader (no network, no OCR service). The cropped panel region is displayed so the user can verify the reading.
- Cross-check: the panel scale must agree with the scan extent (`stepMm × (N−1)`) against the frame extent; on disagreement the slice is flagged `scale-mismatch`.
- Fallbacks: if the panel cannot be read, the previous slice's scale is used (`scale-fallback`); if there is none, the scale is missing (`scale-missing`) and must be entered manually. A confirmed manual value is kept per slice.
- The scale is needed for µm conversions only (band widths in µm, "Remove small" area in µm²). Everything else works without it.

---

## 5. Segmentation model

### 5.1 Principles

- Regions are defined **only from the BF image**. The map channels never define regions.
- On load every slice is **all background**: Foreground N = 0, the numbers are shown immediately, no "empty region" flag is raised for the (deliberately) empty foreground. This supports samples where the whole image is the bulk material.
- The mask is a replay of an ordered **operation log**; the log supports undo, redo, and clear.

### 5.2 Mask operations

| Operation | Effect |
|---|---|
| Threshold(t, object) | Replaces the mask with pixels dark (`gray ≤ t`) or bright (`gray ≥ t`) relative to `t`; polarity from the *Object* selector (Dark/Bright) |
| Stroke(points, radius, value) | Brush (value 1) or eraser (value 0) along a polyline, radius in image pixels |
| Polygon(points, value) | Fill (1) or erase (0) a polygon (even–odd rule, pixel-centre sampling) |
| Lasso | A freehand stroke closed to a polygon |
| Invert | Swap foreground and background |
| Fill holes | Fill background regions enclosed by foreground |
| Remove small(min area µm²) | Delete foreground components smaller than the area (needs the scale) |

Rewriting the last threshold (dragging the histogram marker) is one undoable step. Geometry outside the image is clipped, never an error. Replaying the same log on the same image always gives the same mask.

### 5.3 Histogram and Otsu

- The histogram of the grayscale BF image (frame line inpainted away) is shown with the Otsu threshold marker and the current threshold; the threshold marker can be dragged (live preview) and committed.
- **Auto (Otsu)** sets a threshold op at the Otsu threshold.
- With "Crop to scan area" on, the histogram, Otsu marker, Auto (Otsu) and batch Otsu use **only the pixels inside the crop rectangle**; with it off, the whole image.

### 5.4 From mask to map regions

For each of the N×N cells:

1. **Coverage** = exact fraction of the cell's footprint covered by the mask (bilinear sampling of an integral image; cell area outside the image counts as 0 coverage).
2. **Classification** with the **coverage cutoff** (default 50%, slider 0–100%): coverage ≥ cutoff → Foreground, otherwise Background. Cells outside the data region are NoData.
3. **Erosion bands** (integer number of cells, Chebyshev distance, applied independently and non-cascading): the *foreground band* turns foreground cells within that distance of a non-foreground cell into **Excluded**; the *background band* does the same for background cells near foreground. Defaults 0 / 0. Band widths can be entered in cells or µm (when the scale is known).
4. Optional **Exclude outermost ring**: data-region border cells become Excluded.

Region values: Background, Foreground, Excluded, NoData. Excluded and NoData cells are in neither statistic.

---

## 6. User interface

### 6.1 Layout

- **Header**: app title and the *Open folder* control (a folder picker; load is rejected while busy).
- **Left column**: *Slices* list (status pill per slice, "Background / Auto / Reviewed / Flagged"), *Run batch*, *Cancel*, progress bar, the "Segment untouched slices with Otsu" option, review queue (Previous / Next, "mark reviewed"), and the list of skipped folders.
- **Centre**: the BF *Viewer* with toolbar (Fit, Crop to scan area, Show cell centres, Mask, Regions toggles), plus the *Frame*, *Image scale* and *Segmentation* panels for the selected slice.
- **Right column**: *Tools* (object polarity, histogram, Auto (Otsu), Clear, tool buttons, brush radius, Undo/Redo, Invert, Fill holes, Remove small, grid-preview settings, legend, live N readout).
- **Bottom**: *Results* section (export buttons, statistics table, three parameter maps, box plot, all-slices table and Z plots).

### 6.2 Viewer

- Shows the full-resolution BF image with the grid overlaid at the final map resolution; the mask and the region classification (foreground/background/excluded/no-data) can each be toggled. NaN/no-data cells are hatched.
- Zoom with the wheel; pan with the Pan tool, middle button, or Space + drag. Fit resets the view (to the measured area when cropping).
- **Crop to scan area** toggle: the image is clipped to the crop rectangle (frame pixels excluded) and fitted.
- A live preview of the grid shows how the final map will look while painting, thresholding or adjusting.

### 6.3 Frame panel

Numeric fields with ±1 px nudge buttons for left, top, right (bottom is derived to keep the frame square). Buttons: *Place frame at fit centre*, *Reset frame* (back to the auto-detected frame). Any change recomputes the grid, coverage and statistics.

### 6.4 Tools panel

- **Object**: Dark / Bright.
- **Tools**: Pan, Brush, Eraser, Polygon (click vertices; double-click or Enter closes; Esc cancels), Lasso. *Erase with brush, polygon, lasso* checkbox, or hold Alt. Radius slider 1–100 image px.
- **Clear**: resets the slice to all background (disabled when the log is empty); it is a single undoable step, also clears the touched/reviewed marks.
- **Undo / Redo** (buttons; Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z outside text fields), **Invert**, **Fill holes**, **Remove small** (area in µm²).
- **Grid preview**: coverage cutoff slider, foreground band, background band (cells and µm), Exclude outermost ring, and *Apply settings to all untouched slices*.
- **Readout**: live N (Shift) for Foreground, Background, Excluded.

### 6.5 Results panel

- **Statistics table** for the selected slice: rows Foreground/Background × Shift/FWHM/Amplitude with columns N, Excluded, Mean, SD. Shows "Analysing…" while computing, the error with a *retry* link if the last request failed, or a "no grid" message.
- **Parameter maps**: three coloured maps (Shift, FWHM, Amplitude) with their value ranges; foreground and background borders outlined; Excluded cells tinted; NaN cells hatched.
- **Box plot** (live): Foreground vs Background distribution of one parameter, chosen with a selector (Shift / FWHM / Amplitude). Box = Q1–Q3 (linearly interpolated quartiles), thick line = median, whiskers = most extreme values within 1.5 × IQR, circles = outliers, N under each box. Updates with every segmentation, cutoff, band or ring change. Intended as a real-time check of segmentation quality: well separated boxes indicate a clean segmentation.
- **All slices** (shown with more than one slice): sortable table (time, Z), status, N fg/bg, Shift mean fg/bg; and three Mean-vs-Z plots (Shift, FWHM, Amplitude; green foreground, blue background). No Z direction is assumed: slices are plotted by ascending Z.

---

## 7. Statistics

For each slice, region (foreground, background) and parameter (Shift, FWHM, Amplitude):

| Quantity | Definition |
|---|---|
| N | Number of finite values in the region |
| N excluded | Non-finite (NaN/∞) values inside the region |
| Mean | Arithmetic mean of the finite values |
| SD | Sample standard deviation, ddof = 1 (two-pass); undefined (NaN) for N ≤ 1 |

An empty region yields N = 0 and empty (NaN) mean/SD. The standard error of the mean is **not** computed or exported (neighbouring pixels are not independent). The legacy notebook's population SD and swapped labels are deliberately not reproduced.

Box-plot quantities (6.5) are computed on the same finite values of the same regions.

---

## 8. Batch processing

*Run batch* processes all loaded slices in a worker with progress and cancellation.

- Every slice keeps its own operation log; slices with no ops stay all background (batch never silently overwrites edits).
- Option **Segment untouched slices with Otsu** (off by default): untouched slices (and touched ones without ops) get an automatic Otsu mask with the current polarity; settings (cutoff, bands, ring) — never masks — are carried from the current slice, each slice keeping its own image scale.
- When "Crop to scan area" is on the Otsu is computed on the crop area.
- A slice that throws is recorded with the `error` flag; the batch never aborts.

### 8.1 Flags and review

| Flag | Raised when |
|---|---|
| `no-frame` | No yellow frame found |
| `centre-mismatch` | Frame centre differs from the fit centre by more than 2 px |
| `no-front-panel` | No Front Panel image in the folder |
| `empty-region` | Foreground N = 0 (not raised for a deliberately all-background slice) or Background N = 0 |
| `low-n` | A region's N is between 1 and 4 (same exemption for an all-background foreground) |
| `scale-mismatch`, `scale-fallback`, `scale-missing` | Image scale problems (4.3) |
| `error` | The slice's analysis threw |

Slice status: *Background* (no segmentation, all background), *Auto* (automatic result, unreviewed), *Reviewed* (user marked), *Flagged* (has flags and is not reviewed). The **review queue** lists flagged slices; Previous/Next step through them; *mark reviewed* clears a slice from the queue. Editing a slice's segmentation marks it touched and removes "reviewed".

---

## 9. Outputs

| Output | Content |
|---|---|
| `results.csv` | One row per slice × region × parameter (6 rows per slice). Columns: `acquisition, z_abs, region, parameter, n, n_excluded, mean, sd, cutoff, band_fg_cells, band_bg_cells, exclude_outer_ring, threshold, app_version, image_scale_px_per_mm, flags, reviewed`. Flags are `;`-joined. NaN/∞/null are written as empty fields; numbers use the shortest round-trip text. RFC 4180 quoting. |
| `cells.csv` | Per-cell table of the selected slice: `acquisition, x_um, y_um, region (foreground/background/excluded/nodata), shift, fwhm, amplitude` |
| `mask_<id>.png` | Binary BF mask at image resolution |
| Region map PNG | Classified grid (foreground/background/excluded/no-data) |
| Overlay PNG | BF image with grid, mask and regions as seen in the viewer |
| `<id>_cropped.png` | BF image with the frame inpainted away, cut to the crop rectangle (inside the yellow frame), at image resolution — the equivalent of the old Fiji crop |
| Session (`.json`) | `{ version: 1, slices: { <id>: { ops, settings, frame? } } }`: per-slice operation log, settings and manual frame. *Open session…* restores them for the currently loaded folders; unsupported versions or malformed files are rejected with a message. |

All exports are client-side downloads. Export buttons are disabled until the data needed exists and while a computation is in flight (so exported numbers always match what is displayed).

---

## 10. Non-functional requirements

- **Portability**: static build; `app/dist/index.html` runs by double-click from disk (relative paths, classic script, inlined worker) in Edge/Chrome. Any static file server also works.
- **Privacy**: no network requests with user data; everything runs in the browser.
- **Responsiveness**: heavy work (decode, frame detection, front-panel read, segmentation replay + coverage + stats, batch) runs in a Web Worker; requests are coalesced per slice and correlated so stale results are dropped; a failed or crashed worker is recovered and the UI shows the error with a retry.
- **Determinism**: same inputs, ops and settings always give identical masks, regions and numbers.
- **Memory**: ~45 MB per loaded slice (maps, BF image, worker copy); large stacks may need loading in parts.
- **Browser support**: current Chromium-based browsers; tested with Edge.
- **Quality**: strict TypeScript, unit tests for the core library (geometry, coverage, mask ops, statistics, exports, batch plan, session), real-data tests (skipped when `testdata/` is absent) and a Playwright smoke test.

---

## 11. Known limitations

- The glyph reader for the Front Panel lacks some digits for the px/mm field; unusual calibrations may need manual entry.
- Excluded regions cannot be drawn manually: exclusion arises only from erosion bands and the outer ring.
- The frame is assumed square and axis-aligned; the grid assumes the scan fills the interior of the frame.
- The scale cross-check still assumes the frame passes through the outermost scan points, so it is approximate (one step difference) for the in-frame grid projection.
- Sessions are matched by acquisition id; a session saved for different folders only restores slices with matching ids.
- No Z direction is assumed; Z plots are by ascending Z only.
