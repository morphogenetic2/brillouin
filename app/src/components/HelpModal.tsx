import React, { useEffect, useState } from 'react';
import { APP_VERSION } from '../core/types';
import { IconHelp } from './Icons';

export type HelpTab = 'workflow' | 'methods' | 'shortcuts' | 'files';

interface HelpModalProps {
  initialTab?: HelpTab;
  onClose: () => void;
}

export const HelpModal: React.FC<HelpModalProps> = ({ initialTab = 'workflow', onClose }) => {
  const [tab, setTab] = useState<HelpTab>(initialTab);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Brillouin Map Analyzer Help"
      onClick={onClose}
    >
      <div className="help-modal-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <IconHelp size={16} />
            <span style={{ fontSize: 14, fontWeight: 600 }}>Brillouin Map Analyzer — Guide</span>
            <span className="version-tag">v{APP_VERSION}</span>
          </div>
          <button type="button" className="small" onClick={onClose}>
            Close (Esc)
          </button>
        </div>

        <div className="help-modal-tabs" role="tablist" aria-label="Help sections">
          {(
            [
              ['workflow', 'Quick Start'],
              ['methods', 'Methods & Math'],
              ['shortcuts', 'Shortcuts & Mouse'],
              ['files', 'Files & Flags'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`tab-btn${tab === id ? ' active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="help-modal-body">
          {tab === 'workflow' && (
            <div className="help-section-stack">
              <p className="help-lead">
                Brillouin Map Analyzer runs <strong>100% locally in your browser</strong>—no server,
                no uploads, and your acquisitions never leave this machine.
              </p>

              <ol className="help-steps">
                <li>
                  <strong>Load an acquisition or Z-stack</strong>
                  <p>
                    Click <em>Open folder</em> or drag &amp; drop a single LightMachinery
                    acquisition folder (or a parent folder containing multiple Z-slices) onto the
                    viewer.
                  </p>
                </li>
                <li>
                  <strong>Verify frame alignment &amp; scale</strong>
                  <p>
                    The 1 px yellow scan frame and LabVIEW Front Panel <span className="mono">px/mm</span>{' '}
                    calibration are detected automatically. If a slice shows a flag badge, open the{' '}
                    <em>Image Setup</em> tab to nudge the frame or enter a manual scale.
                  </p>
                </li>
                <li>
                  <strong>Segment the Foreground</strong>
                  <p>
                    Every slice starts as <strong>Background</strong>. Run <em>Auto (Otsu)</em> or
                    paint the object as <em>Foreground</em>; use <em>Exclude</em> to leave debris or
                    artifacts out of both regions, or <em>Start empty</em> to paint Foreground and
                    Background yourself. Select areas with <em>Marquee</em> (<kbd>S</kbd>),{' '}
                    <em>Lasso</em> (<kbd>L</kbd>), <em>Brush</em> (<kbd>B</kbd>), <em>Polygon</em>{' '}
                    (<kbd>P</kbd>), or <em>Auto (Otsu)</em> / histogram thresholding. Click any
                    Brillouin map below the viewer to maximize it and segment directly on Shift,
                    FWHM, or Amplitude.
                  </p>
                </li>
                <li>
                  <strong>Inspect spectra, stats &amp; 3D volume</strong>
                  <p>
                    Right-click any cell on the viewer or parameter maps to inspect its raw &amp;
                    Lorentzian-fitted Brillouin spectrum. Open the <em>Stats</em> tab for per-region
                    medians, box plots and FG − BG differences, label stacks with a condition in the{' '}
                    <em>Per-stack summary</em>, or click{' '}
                    <em>3D Explorer</em> for multi-slice Z-stacks.
                  </p>
                </li>
                <li>
                  <strong>Batch process &amp; export</strong>
                  <p>
                    Use <em>Batch Processing</em> to propagate settings (and optional Otsu) to
                    untouched slices without overwriting manual edits, review flagged slices in the{' '}
                    <em>Review Queue</em>, and export <span className="mono">results.csv</span>,{' '}
                    <span className="mono">cells.csv</span>, PNG overlays, or a resumable{' '}
                    <span className="mono">.json</span> session.
                  </p>
                </li>
              </ol>

              <div className="help-callout">
                <strong>Tip:</strong> Look for small <span className="helptip-inline-badge">?</span>{' '}
                badges next to controls throughout the workspace for instant explanations in context.
              </div>
            </div>
          )}

          {tab === 'methods' && (
            <div className="help-section-stack">
              <div className="help-card">
                <h4>Mask-to-Grid Projection</h4>
                <ul>
                  <li>
                    <strong>Direct:</strong> Computes the exact fractional overlap of your
                    full-resolution FG and BG masks inside each Brillouin scan cell via a
                    summed-area table. Cells with coverage &ge; <em>Feather</em> become{' '}
                    <strong>Foreground</strong> or <strong>Background</strong>; others stay
                    unselected.
                  </li>
                  <li>
                    <strong>Bilinear:</strong> Matches the Fiji workflow—downsamples the binary
                    FG/BG masks (0 / 255) to the map grid using bilinear area averaging. Only pure{' '}
                    <span className="mono">255</span> cells are selected; aliased boundary cells (
                    <span className="mono">0–254</span>) remain unselected.
                  </li>
                </ul>
              </div>

              <div className="help-card">
                <h4>Expansion Bands &amp; External Border</h4>
                <ul>
                  <li>
                    <strong>FG / BG bands:</strong> Reversibly expands the Foreground or Background
                    selection outward by <em>k</em> Chebyshev grid steps (into unselected cells and
                    across touching FG/BG borders). Resetting back to{' '}
                    <span className="mono">0</span> restores the exact original selection.
                  </li>
                  <li>
                    <strong>Edge gap:</strong> Background cells within <em>k</em> grid steps of
                    Foreground are left out (Direct mode, off by default), so mixed cells on the object
                    edge do not bias Background statistics.
                  </li>
                  <li>
                    <strong>Exclude external border:</strong> Keeps the 1-cell perimeter of the
                    measured scan grid (<span className="mono">i = 0, nx−1</span> or{' '}
                    <span className="mono">j = 0, ny−1</span>) unselected.
                  </li>
                </ul>
              </div>

              <div className="help-card">
                <h4>Brightfield vs. Parameter-Map Thresholding &amp; Map-Only Mode</h4>
                <p>
                  When a Brillouin map is maximized in the main viewer, the histogram and{' '}
                  <em>Auto (Otsu)</em> automatically target that map&apos;s values (defaulting to{' '}
                  <em>High values &ge;</em>). Check <em>Segment brightfield</em> to threshold the
                  underlying brightfield image while still viewing the map.
                </p>
                <p style={{ marginTop: 6 }}>
                  For datasets without a matching brightfield ROI, uncheck <em>Show BF image</em>{' '}
                  in the viewer toolbar to enter <strong>Map-only mode</strong> (automatically
                  active and disabled when no suitable brightfield image is found): the Brillouin
                  maps load at full uncropped resolution with dedicated mask space for thresholding
                  and manual drawing.
                </p>
              </div>

              <div className="help-card">
                <h4>Statistics: describing maps and comparing conditions</h4>
                <ul>
                  <li>
                    <strong>Per slice:</strong> median and interquartile range (robust to edge cells
                    and odd fits), plus mean and sample SD (<span className="mono">ddof = 1</span>).
                    Non-finite (<span className="mono">NaN</span>) cells are counted separately and
                    omitted.
                  </li>
                  <li>
                    <strong>FG vs BG:</strong> <em>Δ median</em> = FG − BG (the medium in the same
                    map cancels drift of the water shift) and <em>P(FG &gt; BG)</em>, the share of
                    cell pairs in which FG is higher (50% = full overlap).
                  </li>
                  <li>
                    <strong>Comparing conditions:</strong> map cells are not independent samples, so
                    cell-level p-values overstate significance. Label each stack in the{' '}
                    <em>Per-stack summary</em>, export <span className="mono">stacks.csv</span> (one
                    value per spheroid: median over slices of FG − BG) and test those values (Welch
                    t-test, or Mann-Whitney for small groups) with <em>n</em> = spheroids, ideally
                    from independent experiments.
                  </li>
                  <li>
                    <strong>Compare conditions:</strong> a SuperPlot of the labelled stacks (large
                    markers = analysis units, small dots = the level below, colour and shape = experiment
                    day) with Welch and Mann-Whitney tests against a reference condition, Holm-adjusted
                    for several comparisons. Choose <em>Unit: Day</em> when stacks come from several
                    days. With 3 vs 3 units, Mann-Whitney cannot go below p = 0.10.
                  </li>
                  <li>
                    <strong>Cell-level t-test:</strong> still available under <em>Advanced</em> in the
                    box-plot card for exploration, with the caveat above.
                  </li>
                </ul>
              </div>

              <div className="help-card">
                <h4>Perceptual Colormaps &amp; Overlay Contrast</h4>
                <p>
                  All 4 colormaps are perceptually uniform with out-of-gamut region overlays and a
                  subtle diagonal hatch on Background cells: <strong>Brightfield / Grayscale</strong>{' '}
                  use <strong>green FG / blue BG</strong>, <strong>Viridis &amp; Cividis</strong>{' '}
                  use <strong>magenta FG / amber-orange BG</strong>, and <strong>Turbo</strong> uses{' '}
                  <strong>magenta FG / white BG</strong>.
                </p>
              </div>
            </div>
          )}

          {tab === 'shortcuts' && (
            <div className="help-section-stack">
              <div className="help-two-col">
                <div className="help-card">
                  <h4>Keyboard Shortcuts</h4>
                  <table className="help-kv-table">
                    <tbody>
                      <tr>
                        <td>
                          <kbd>L</kbd> / <kbd>P</kbd> / <kbd>S</kbd> / <kbd>G</kbd> / <kbd>B</kbd> / <kbd>E</kbd>
                        </td>
                        <td>Lasso, Polygon, Marquee, Bucket, Brush, Eraser</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>[</kbd> / <kbd>]</kbd>
                        </td>
                        <td>Decrease / increase brush radius</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>M</kbd> / <kbd>R</kbd>
                        </td>
                        <td>Toggle Mask / Regions overlay</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>↑</kbd> / <kbd>↓</kbd> or <kbd>PgUp</kbd> / <kbd>PgDn</kbd>
                        </td>
                        <td>Previous / next Z-slice</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd>
                        </td>
                        <td>Undo / Redo mask operation</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>Enter</kbd> / <kbd>Esc</kbd>
                        </td>
                        <td>Close / cancel active polygon</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>F1</kbd> or <kbd>?</kbd>
                        </td>
                        <td>Open / close this Help guide</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="help-card">
                  <h4>Mouse &amp; Canvas Controls</h4>
                  <table className="help-kv-table">
                    <tbody>
                      <tr>
                        <td>Scroll wheel</td>
                        <td>Zoom viewer around cursor</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>Space</kbd> + drag or Middle-drag
                        </td>
                        <td>Pan viewer at any time</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>Alt</kbd> + draw
                        </td>
                        <td>Temporarily erase with Brush, Lasso, or Polygon</td>
                      </tr>
                      <tr>
                        <td>Click map</td>
                        <td>Send map to main viewer (or return to Brightfield)</td>
                      </tr>
                      <tr>
                        <td>Right-click cell</td>
                        <td>Inspect fitted spectrum, copy values, or clear mask</td>
                      </tr>
                      <tr>
                        <td>
                          <kbd>Ctrl</kbd> / <kbd>Shift</kbd> + click slice
                        </td>
                        <td>Toggle or range-select multiple slices</td>
                      </tr>
                      <tr>
                        <td>Right-click slice</td>
                        <td>Invert selection, mark reviewed, clear, remove selection / others</td>
                      </tr>
                      <tr>
                        <td>Drag splitter / corner</td>
                        <td>Resize viewer or parameter maps (double-click to reset)</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'files' && (
            <div className="help-section-stack">
              <div className="help-card">
                <h4>Expected Acquisition Folder Layout</h4>
                <p>
                  Each scan folder is named <span className="mono">DD-MM-YYYY_HH-MM-SS</span>{' '}
                  (optional <span className="mono">_N</span> suffix) and should contain:
                </p>
                <ul className="mono" style={{ fontSize: 11 }}>
                  <li>Shift_Map.csv, FWHM_Map.csv, Amplitude_Map.csv</li>
                  <li>Scan_Parameters*.csv &amp; Scan Fit*.csv</li>
                  <li>
                    Full_View_Camera_Image_with_Scan_Region*.bmp (optional — auto-places grid at
                    fit centre if absent or without a yellow frame)
                  </li>
                  <li>Front_Panel*.bmp (optional — auto-reads px/mm scale)</li>
                  <li>Spectra/Spectrum_NNNNN.csv (optional — enables per-cell spectrum inspector)</li>
                </ul>
              </div>

              <div className="help-card">
                <h4>Review Flags</h4>
                <table className="help-kv-table">
                  <tbody>
                    <tr>
                      <td>
                        <span className="flag-chip">no-frame</span>
                      </td>
                      <td>Yellow scan frame not detected — place at fit centre in Image Setup.</td>
                    </tr>
                    <tr>
                      <td>
                        <span className="flag-chip">centre-mismatch</span>
                      </td>
                      <td>Frame centre disagrees with fit parameters (&gt; 2 px).</td>
                    </tr>
                    <tr>
                      <td>
                        <span className="flag-chip">no-front-panel</span> /{' '}
                        <span className="flag-chip">scale-missing</span>
                      </td>
                      <td>Front Panel absent or unreadable — enter px/mm manually if needed.</td>
                    </tr>
                    <tr>
                      <td>
                        <span className="flag-chip">scale-fallback</span> /{' '}
                        <span className="flag-chip">scale-mismatch</span>
                      </td>
                      <td>
                        Scale inherited from previous slice or disagrees with scan step &times; N.
                      </td>
                    </tr>
                    <tr>
                      <td>
                        <span className="flag-chip">empty-region</span> /{' '}
                        <span className="flag-chip">low-n</span>
                      </td>
                      <td>Foreground or Background has 0 cells (or 1–4 cells).</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="help-card">
                <h4>Exports</h4>
                <ul>
                  <li>
                    <span className="mono">results.csv</span> — Per-slice, per-region summary (N,
                    mean, SD, settings, threshold, scale, flags).
                  </li>
                  <li>
                    <span className="mono">cells.csv</span> — Every scan point of the active slice
                    with physical coordinates, region code, Shift, FWHM, and Amplitude.
                  </li>
                  <li>
                    <strong>PNG exports</strong> — Binary mask, color-coded region map, BF+overlay
                    composite, and cropped brightfield image.
                  </li>
                  <li>
                    <strong>Session (.json)</strong> — Saves all mask operation logs, settings, and
                    frame adjustments so you can resume work later.
                  </li>
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
