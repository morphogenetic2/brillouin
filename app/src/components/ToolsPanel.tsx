import React, { useState } from 'react';
import { DEFAULT_SLICE_SETTINGS } from '../core/types';
import type {
  BaseRegion,
  PaintTarget,
  ObjectPolarity,
  ParameterKey,
  SliceSettings,
  SliceStats,
  ThresholdSource,
} from '../core/types';
import type { ViewerTool } from './BFViewer';
import { HelpTip } from './HelpTip';
import { HistogramControl } from './HistogramControl';
import {
  IconBrush,
  IconBucket,
  IconCopy,
  IconEraser,
  IconFillHoles,
  IconFilterSmall,
  IconInvert,
  IconLasso,
  IconMarquee,
  IconPolygon,
  IconRedo,
  IconTrash,
  IconUndo,
  IconWand,
} from './Icons';

const ADVANCED_OPEN_KEY = 'bma_tools_advanced_open';

interface ToolsPanelProps {
  hasSlice: boolean;
  disabled: boolean;
  settings: SliceSettings;
  histogramBins: Uint32Array | null;
  histogramRange: { min: number; max: number } | null;
  otsuThreshold: number | null;
  currentThreshold: number | null;
  thresholdSource: ThresholdSource;
  activeViewerMap: ParameterKey | null;
  dismissBf?: boolean;
  segmentBrightfield: boolean;
  tool: ViewerTool;
  maskTarget: PaintTarget;
  /** What unpainted pixels count as on this slice (manual mode = 'unselected'). */
  baseRegion: BaseRegion;
  /** Viewer overlay style, so the legend matches what is drawn. */
  overlayStyle: 'clean' | 'classic';
  eraseMode: boolean;
  brushRadius: number;
  canUndo: boolean;
  canRedo: boolean;
  canClear: boolean;
  canCopyPrevMask: boolean;
  pxPerMm: number | null;
  cellStepPx: number | null;
  stats: SliceStats | null;
  onChangeObjectPolarity: (p: ObjectPolarity) => void;
  onToggleSegmentBrightfield: (checked: boolean) => void;
  onPreviewThreshold: (t: number) => void;
  onCommitThreshold: (t: number) => void;
  onCancelThresholdDrag?: () => void;
  onAutoOtsu: () => void;
  onClear: () => void;
  onStartEmpty: () => void;
  onFillRestBackground: () => void;
  onCopyPrevMask: () => void;
  onChangeTool: (t: ViewerTool) => void;
  onChangeMaskTarget: (t: PaintTarget) => void;
  onToggleEraseMode: () => void;
  onChangeBrushRadius: (r: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onInvert: () => void;
  onFillHoles: () => void;
  onRemoveSmall: (minAreaUm2: number) => void;
  onChangeSettings: (patch: Partial<SliceSettings>) => void;
  onApplySettingsToAllUntouched: () => void;
}

export const ToolsPanel: React.FC<ToolsPanelProps> = ({
  hasSlice,
  disabled,
  settings,
  histogramBins,
  histogramRange,
  otsuThreshold,
  currentThreshold,
  thresholdSource,
  activeViewerMap,
  dismissBf = false,
  segmentBrightfield,
  tool,
  maskTarget,
  baseRegion,
  overlayStyle,
  eraseMode,
  brushRadius,
  canUndo,
  canRedo,
  canClear,
  canCopyPrevMask,
  pxPerMm,
  cellStepPx,
  stats,
  onChangeObjectPolarity,
  onToggleSegmentBrightfield,
  onPreviewThreshold,
  onCommitThreshold,
  onCancelThresholdDrag,
  onAutoOtsu,
  onClear,
  onStartEmpty,
  onFillRestBackground,
  onCopyPrevMask,
  onChangeTool,
  onChangeMaskTarget,
  onToggleEraseMode,
  onChangeBrushRadius,
  onUndo,
  onRedo,
  onInvert,
  onFillHoles,
  onRemoveSmall,
  onChangeSettings,
  onApplySettingsToAllUntouched,
}) => {
  const [minAreaUm2, setMinAreaUm2] = useState(25);
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ADVANCED_OPEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleAdvanced = () => {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    try {
      localStorage.setItem(ADVANCED_OPEN_KEY, next ? '1' : '0');
    } catch {
      // storage unavailable: keep the in-memory state only
    }
  };
  // Hidden settings must not silently change results: flag non-defaults on the collapsed header
  const advancedModified =
    hasSlice &&
    (settings.maskDownsampleMode !== DEFAULT_SLICE_SETTINGS.maskDownsampleMode ||
      settings.cutoff !== DEFAULT_SLICE_SETTINGS.cutoff ||
      settings.bandFgCells !== DEFAULT_SLICE_SETTINGS.bandFgCells ||
      settings.bandBgCells !== DEFAULT_SLICE_SETTINGS.bandBgCells ||
      settings.excludeOuterRing !== DEFAULT_SLICE_SETTINGS.excludeOuterRing ||
      settings.edgeGapCells !== DEFAULT_SLICE_SETTINGS.edgeGapCells);
  const dis = disabled || !hasSlice;

  const cellUm =
    pxPerMm !== null && pxPerMm > 0 && cellStepPx !== null && cellStepPx > 0
      ? (cellStepPx / pxPerMm) * 1000
      : null;

  const maxBrushRadius = Math.max(100, Math.round((cellStepPx ?? 20) * 4));
  const brushStep = maxBrushRadius > 200 ? Math.max(1, Math.round(maxBrushRadius / 100)) : 1;
  const brushUm =
    pxPerMm !== null && pxPerMm > 0 ? (brushRadius / pxPerMm) * 1000 : null;

  const sourceLabel =
    thresholdSource === 'brightfield'
      ? 'Brightfield'
      : thresholdSource === 'shift'
        ? 'Shift map'
        : thresholdSource === 'fwhm'
          ? 'FWHM map'
          : 'Amplitude map';

  const activePolarity =
    thresholdSource === 'brightfield' ? settings.objectPolarity : settings.mapPolarity;

  return (
    <div className="right-col">
      <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="panel-title">
          <span>Threshold &amp; Polarity</span>
          <span
            className="mono"
            style={{
              fontSize: 10,
              textTransform: 'none',
              letterSpacing: 0,
              color: thresholdSource === 'brightfield' ? 'var(--text-muted)' : 'var(--accent)',
            }}
          >
            {sourceLabel}
          </span>
        </div>

        <div className="segmented">
          <button
            type="button"
            className={activePolarity === 'dark' ? 'active' : ''}
            disabled={dis}
            onClick={() => onChangeObjectPolarity('dark')}
          >
            {thresholdSource === 'brightfield' ? 'Dark' : 'Low values (≤)'}
          </button>
          <button
            type="button"
            className={activePolarity === 'bright' ? 'active' : ''}
            disabled={dis}
            onClick={() => onChangeObjectPolarity('bright')}
          >
            {thresholdSource === 'brightfield' ? 'Bright' : 'High values (≥)'}
          </button>
        </div>

        <HistogramControl
          bins={histogramBins}
          otsuThreshold={otsuThreshold}
          currentThreshold={currentThreshold}
          range={histogramRange}
          source={thresholdSource}
          objectPolarity={activePolarity}
          disabled={dis}
          onPreviewThreshold={onPreviewThreshold}
          onCommitThreshold={onCommitThreshold}
          onCancelThresholdDrag={onCancelThresholdDrag}
        />

        <div className="check-row-with-help">
          <label
            className="check-row"
            style={{ opacity: dismissBf ? 0.5 : 1 }}
            title={
              dismissBf
                ? 'Brightfield image is hidden or unavailable (map-only mode)'
                : activeViewerMap === null
                  ? 'Brightfield image is currently loaded in the viewer'
                  : 'Threshold the brightfield image instead of the parameter map loaded in the viewer'
            }
          >
            <input
              type="checkbox"
              checked={dismissBf ? false : activeViewerMap === null ? true : segmentBrightfield}
              disabled={dis || dismissBf || activeViewerMap === null}
              onChange={(e) => onToggleSegmentBrightfield(e.target.checked)}
            />
            Segment brightfield
          </label>
          <HelpTip title="Brightfield vs. Map Thresholding">
            When you maximize a Brillouin map (Shift, FWHM, or Amplitude) into the main viewer, the
            histogram and <strong>Auto (Otsu)</strong> automatically target that map. Check this box
            to keep thresholding the Brightfield image while viewing a parameter map.
          </HelpTip>
        </div>

        <div className="btn-row">
          <button type="button" className="primary" style={{ flex: 1 }} disabled={dis} onClick={onAutoOtsu}>
            <IconWand /> Auto (Otsu)
          </button>
          <button
            type="button"
            className="danger"
            disabled={dis || !canClear}
            title="Remove all segmentation: the whole slice becomes Background again (undoable)"
            onClick={onClear}
          >
            <IconTrash /> Clear
          </button>
        </div>

        <button
          type="button"
          className="small"
          disabled={dis || !canCopyPrevMask}
          title="Copy the segmentation operation log from the previous slice (undoable)"
          onClick={onCopyPrevMask}
        >
          <IconCopy size={13} /> Copy mask from previous slice
        </button>

        <div className="divider" />

        <div className="panel-title" style={{ marginBottom: 2 }}>
          <span>Drawing Tools</span>
        </div>

        <div className="segmented three" role="group" aria-label="Paint target">
          <button
            type="button"
            className={maskTarget === 'foreground' ? 'active-fg' : ''}
            disabled={dis}
            title="Paint the object you want to measure"
            onClick={() => onChangeMaskTarget('foreground')}
          >
            Foreground
          </button>
          <button
            type="button"
            className={maskTarget === 'background' ? 'active-bg' : ''}
            disabled={dis}
            title="Paint areas back to Background"
            onClick={() => onChangeMaskTarget('background')}
          >
            Background
          </button>
          <button
            type="button"
            className={maskTarget === 'exclude' ? 'active-ex' : ''}
            disabled={dis}
            title="Exclude debris, bubbles or artifacts from both Foreground and Background. Exclusions survive re-thresholding; erase with this target to un-exclude."
            onClick={() => onChangeMaskTarget('exclude')}
          >
            Exclude
          </button>
        </div>

        {baseRegion === 'unselected' ? (
          <div className="base-note manual">
            <span>
              <strong>Manual mode:</strong> unpainted areas count as neither Foreground nor
              Background.
            </span>
            <button type="button" className="small" disabled={dis} onClick={onFillRestBackground}>
              Fill rest as Background
            </button>
          </div>
        ) : (
          <div className="base-note">
            <span>Unpainted areas are Background.</span>
            <button
              type="button"
              className="link-btn"
              disabled={dis}
              title="Start from an empty slice and paint both Foreground and Background yourself (undoable)"
              onClick={onStartEmpty}
            >
              Start empty
            </button>
          </div>
        )}

        <div className="tool-grid">
          <button
            type="button"
            className={tool === 'lasso' ? 'active' : ''}
            title="Freehand lasso tool (L)"
            disabled={dis}
            onClick={() => onChangeTool('lasso')}
          >
            <IconLasso size={13} />
            Lasso
          </button>
          <button
            type="button"
            className={tool === 'polygon' ? 'active' : ''}
            title="Polygon tool (P) — click start point, Enter, or double-click to close"
            disabled={dis}
            onClick={() => onChangeTool('polygon')}
          >
            <IconPolygon size={13} />
            Polygon
          </button>
          <button
            type="button"
            className={tool === 'marquee' ? 'active' : ''}
            title="Rectangular marquee selection tool (S)"
            disabled={dis}
            onClick={() => onChangeTool('marquee')}
          >
            <IconMarquee size={13} />
            Marquee
          </button>
          <button
            type="button"
            className={tool === 'bucket' ? 'active' : ''}
            title="Bucket flood-fill tool (G) — click inside a closed shape or contiguous region to fill with Foreground or Background (Alt-click to erase)"
            disabled={dis}
            onClick={() => onChangeTool('bucket')}
          >
            <IconBucket size={13} />
            Bucket
          </button>
          <button
            type="button"
            className={tool === 'brush' ? 'active' : ''}
            title="Brush tool (B) — [ / ] adjusts radius"
            disabled={dis}
            onClick={() => onChangeTool('brush')}
          >
            <IconBrush size={13} />
            Brush
          </button>
          <button
            type="button"
            className={`tool-eraser${tool === 'eraser' ? ' active' : ''}`}
            title="Eraser tool (E)"
            disabled={dis}
            onClick={() => onChangeTool('eraser')}
          >
            <IconEraser size={13} />
            Eraser
          </button>
        </div>

        <label className="check-row">
          <input type="checkbox" checked={eraseMode} disabled={dis} onChange={onToggleEraseMode} />
          Erase with brush, marquee, polygon, lasso (or Alt)
        </label>

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
            <span className="muted">Brush radius</span>
            <span className="mono">
              {brushRadius} px{brushUm !== null ? ` · ${brushUm.toFixed(1)} µm` : ''}
            </span>
          </div>
          <input
            type="range"
            min={1}
            max={maxBrushRadius}
            step={brushStep}
            value={Math.min(brushRadius, maxBrushRadius)}
            disabled={dis}
            onChange={(e) => onChangeBrushRadius(Number(e.target.value))}
          />
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="small"
            style={{ flex: 1 }}
            title="Undo last mask edit (Ctrl+Z)"
            disabled={dis || !canUndo}
            onClick={onUndo}
          >
            <IconUndo size={13} /> Undo
          </button>
          <button
            type="button"
            className="small"
            style={{ flex: 1 }}
            title="Redo mask edit (Ctrl+Y or Ctrl+Shift+Z)"
            disabled={dis || !canRedo}
            onClick={onRedo}
          >
            <IconRedo size={13} /> Redo
          </button>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="small"
            style={{ flex: 1 }}
            disabled={dis}
            title="Swap Foreground and Background labels (leaves unselected pixels untouched)"
            onClick={onInvert}
          >
            <IconInvert size={13} /> Invert
          </button>
          <button type="button" className="small" style={{ flex: 1 }} disabled={dis} onClick={onFillHoles}>
            <IconFillHoles size={13} /> Fill holes
          </button>
        </div>


        <div className="divider" />

        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advancedOpen}
          title="Mask clean-up, grid projection, feather and FG/BG bands"
          onClick={toggleAdvanced}
        >
          <span className="stack-chevron">{advancedOpen ? '▾' : '▸'}</span>
          <span>Advanced</span>
          {advancedModified && (
            <span
              className="advanced-badge"
              title="Settings differ from the defaults (Direct, Feather 50%, bands 0, edge gap 0, border kept)"
            >
              modified
            </span>
          )}
        </button>

        {advancedOpen && (
          <div className="advanced-body">
            <div className="btn-row">
              <input
                type="number"
                min={1}
                step={5}
                aria-label="Remove small min area um2"
                value={minAreaUm2}
                disabled={dis || pxPerMm === null}
                onChange={(e) => setMinAreaUm2(Math.max(0, Number(e.target.value)))}
                style={{ width: 72 }}
              />
              <span className="muted">µm²</span>
              <button
                type="button"
                className="small"
                style={{ flex: 1 }}
                disabled={dis || pxPerMm === null || minAreaUm2 <= 0}
                onClick={() => onRemoveSmall(minAreaUm2)}
              >
                <IconFilterSmall size={13} /> Remove small
              </button>
              <HelpTip title="Remove Small Objects">
                Deletes isolated foreground islands smaller than the given physical area in µm²
                (requires a valid <span className="mono">px/mm</span> image scale). Useful for cleaning
                up dust specks after thresholding.
              </HelpTip>
            </div>

            <div className="panel-title" style={{ marginBottom: 2 }}>
              <span className="title-with-help">
                Grid Preview &amp; Bands
                <HelpTip title="Mask-to-Grid Projection Modes">
                  <strong>Direct:</strong> Assigns a scan cell to Foreground or Background when the
                  fraction of masked pixels inside that cell is &ge; the Feather slider.
                  <br />
                  <strong>Bilinear:</strong> Downsamples the binary FG/BG masks (0 / 255) to the map
                  grid via bilinear averaging—only pure <span className="mono">255</span> cells are
                  selected, while aliased edge cells (<span className="mono">1–254</span>) remain
                  unselected.
                </HelpTip>
              </span>
            </div>

            <div className="segmented" role="group" aria-label="Mask to grid mode">
              <button
                type="button"
                className={settings.maskDownsampleMode === 'coverage' ? 'active' : ''}
                disabled={dis}
                title="Classify each cell by fractional mask coverage vs Feather slider"
                onClick={() => onChangeSettings({ maskDownsampleMode: 'coverage' })}
              >
                Direct
              </button>
              <button
                type="button"
                className={settings.maskDownsampleMode === 'fiji-bilinear' ? 'active' : ''}
                disabled={dis}
                title="Bilinear downsample to map size (8-bit): pure 255 = selected FG/BG, 0–254 = unselected"
                onClick={() => onChangeSettings({ maskDownsampleMode: 'fiji-bilinear' })}
              >
                Bilinear
              </button>
            </div>

            {settings.maskDownsampleMode === 'fiji-bilinear' ? (
              <div
                className="muted"
                style={{
                  fontSize: 11,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  padding: '5px 8px',
                  lineHeight: 1.35,
                }}
              >
                Bilinear downsample (8-bit): pure <span className="mono">255</span> → FG / BG ·{' '}
                <span className="mono">0–254</span> → Unselected
              </div>
            ) : (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                  <span className="muted">Feather</span>
                  <span className="mono">{Math.round(settings.cutoff * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(settings.cutoff * 100)}
                  disabled={dis}
                  onChange={(e) => onChangeSettings({ cutoff: Number(e.target.value) / 100 })}
                />
              </div>
            )}

            <div className="frame-row">
              <span className="muted title-with-help">
                FG band (cells)
                <HelpTip title="FG & BG Expansion Bands">
                  Reversibly expands the Foreground or Background selection outward by <em>k</em> grid
                  steps (into unselected cells and across touching FG/BG borders). Resetting back to{' '}
                  <span className="mono">0</span> restores the exact starting selection.
                </HelpTip>
              </span>
              <div className="btn-row">
                <input
                  type="number"
                  min={0}
                  max={50}
                  aria-label="Foreground band cells"
                  value={settings.bandFgCells}
                  disabled={dis}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(50, Math.floor(raw))) : 0;
                    onChangeSettings({ bandFgCells: clamped });
                  }}
                  style={{ width: 56 }}
                />
                {cellUm !== null && (
                  <span className="mono muted" style={{ width: 54, textAlign: 'right' }}>
                    {(settings.bandFgCells * cellUm).toFixed(1)} µm
                  </span>
                )}
              </div>
            </div>

            <div className="frame-row">
              <span className="muted">BG band (cells)</span>
              <div className="btn-row">
                <input
                  type="number"
                  min={0}
                  max={50}
                  aria-label="Background band cells"
                  value={settings.bandBgCells}
                  disabled={dis}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(50, Math.floor(raw))) : 0;
                    onChangeSettings({ bandBgCells: clamped });
                  }}
                  style={{ width: 56 }}
                />
                {cellUm !== null && (
                  <span className="mono muted" style={{ width: 54, textAlign: 'right' }}>
                    {(settings.bandBgCells * cellUm).toFixed(1)} µm
                  </span>
                )}
              </div>
            </div>

            <div className="frame-row">
              <span className="muted title-with-help">
                Edge gap (cells)
                <HelpTip title="Edge gap">
                  Background cells within <em>k</em> grid steps of Foreground are left out, so mixed
                  cells on the object edge do not pull Background statistics toward Foreground.
                  Applies in <strong>Direct</strong> mode; Bilinear already leaves mixed edge cells
                  unselected.
                </HelpTip>
              </span>
              <div className="btn-row">
                <input
                  type="number"
                  min={0}
                  max={50}
                  aria-label="Edge gap cells"
                  value={settings.edgeGapCells}
                  disabled={dis || settings.maskDownsampleMode === 'fiji-bilinear'}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(50, Math.floor(raw))) : 0;
                    onChangeSettings({ edgeGapCells: clamped });
                  }}
                  style={{ width: 56 }}
                />
                {cellUm !== null && (
                  <span className="mono muted" style={{ width: 54, textAlign: 'right' }}>
                    {(settings.edgeGapCells * cellUm).toFixed(1)} µm
                  </span>
                )}
              </div>
            </div>

            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.excludeOuterRing}
                disabled={dis}
                onChange={(e) => onChangeSettings({ excludeOuterRing: e.target.checked })}
              />
              Exclude external border
            </label>

            <button type="button" className="small" disabled={dis} onClick={onApplySettingsToAllUntouched}>
              Apply settings to all untouched slices
            </button>
          </div>
        )}

        <div className="divider" />

        <div className="legend-row">
          <span title={overlayStyle === 'clean' ? 'Foreground: marching-ants outline' : undefined}>
            <span
              className={`legend-dot${overlayStyle === 'clean' ? ' legend-dot-ants' : ''}`}
              style={overlayStyle === 'clean' ? undefined : { background: 'var(--fg-color)' }}
            />
            FG
          </span>
          <span title={overlayStyle === 'clean' ? 'Background: no overlay, the map shows through' : undefined}>
            <span
              className={`legend-dot${overlayStyle === 'clean' ? ' legend-dot-clear' : ''}`}
              style={overlayStyle === 'clean' ? undefined : { background: 'var(--bg-color)' }}
            />
            BG
          </span>
          <span title="Excluded or unselected cells: not in Foreground or Background statistics">
            <span
              className={`legend-dot ${overlayStyle === 'clean' ? 'legend-dot-dimmed' : 'legend-dot-hollow'}`}
            />
            Excluded
          </span>
          <span>
            <span className="legend-dot" style={{ background: 'var(--nd-color)' }} />
            NoData
          </span>
        </div>

        <div className="readout-grid">
          <div className="readout-card">
            <div className="readout-label">N FG</div>
            <div className="readout-val" style={{ color: 'var(--fg-color)' }}>
              {stats ? stats.foreground.shift.n : '—'}
            </div>
          </div>
          <div className="readout-card">
            <div className="readout-label">N BG</div>
            <div className="readout-val" style={{ color: 'var(--bg-color)' }}>
              {stats ? stats.background.shift.n : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
