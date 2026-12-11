import React, { useState } from 'react';
import type {
  MaskTarget,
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
  IconCopy,
  IconEraser,
  IconFillHoles,
  IconFilterSmall,
  IconInvert,
  IconLasso,
  IconPan,
  IconPolygon,
  IconRedo,
  IconTrash,
  IconUndo,
  IconWand,
} from './Icons';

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
  maskTarget: MaskTarget;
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
  onCopyPrevMask: () => void;
  onChangeTool: (t: ViewerTool) => void;
  onChangeMaskTarget: (t: MaskTarget) => void;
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
  const dis = disabled || !hasSlice;

  const cellUm =
    pxPerMm !== null && pxPerMm > 0 && cellStepPx !== null && cellStepPx > 0
      ? (cellStepPx / pxPerMm) * 1000
      : null;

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
            {thresholdSource === 'brightfield' ? 'Dark object' : 'Low values (≤)'}
          </button>
          <button
            type="button"
            className={activePolarity === 'bright' ? 'active' : ''}
            disabled={dis}
            onClick={() => onChangeObjectPolarity('bright')}
          >
            {thresholdSource === 'brightfield' ? 'Bright object' : 'High values (≥)'}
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
          <button type="button" className="danger" disabled={dis || !canClear} onClick={onClear}>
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

        <div className="segmented">
          <button
            type="button"
            className={maskTarget === 'foreground' ? 'active' : ''}
            disabled={dis}
            onClick={() => onChangeMaskTarget('foreground')}
          >
            Paint Foreground
          </button>
          <button
            type="button"
            className={maskTarget === 'excluded' ? 'active-ex' : ''}
            disabled={dis}
            onClick={() => onChangeMaskTarget('excluded')}
          >
            Paint Exclude
          </button>
        </div>

        <div className="tool-grid">
          {(
            [
              ['pan', 'Pan', 'Pan viewer (H or hold Space)', <IconPan key="i" size={13} />],
              ['brush', 'Brush', 'Brush tool (B) — [ / ] adjusts radius', <IconBrush key="i" size={13} />],
              ['eraser', 'Eraser', 'Eraser tool (E)', <IconEraser key="i" size={13} />],
              ['polygon', 'Polygon', 'Polygon tool (P) — click start point, Enter, or double-click to close', <IconPolygon key="i" size={13} />],
              ['lasso', 'Lasso', 'Freehand lasso tool (L)', <IconLasso key="i" size={13} />],
            ] as const
          ).map(([id, label, tip, icon]) => (
            <button
              key={id}
              type="button"
              className={tool === id ? 'active' : ''}
              title={tip}
              disabled={dis}
              onClick={() => onChangeTool(id)}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>

        <label className="check-row">
          <input type="checkbox" checked={eraseMode} disabled={dis} onChange={onToggleEraseMode} />
          Erase with brush, polygon, lasso (or Alt)
        </label>

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
            <span className="muted">Brush radius</span>
            <span className="mono">{brushRadius} px</span>
          </div>
          <input
            type="range"
            min={1}
            max={100}
            value={brushRadius}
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
          <button type="button" className="small" style={{ flex: 1 }} disabled={dis} onClick={onInvert}>
            <IconInvert size={13} /> Invert
          </button>
          <button type="button" className="small" style={{ flex: 1 }} disabled={dis} onClick={onFillHoles}>
            <IconFillHoles size={13} /> Fill holes
          </button>
        </div>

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

        <div className="divider" />

        <div className="panel-title" style={{ marginBottom: 2 }}>
          <span className="title-with-help">
            Grid Preview &amp; Erosion
            <HelpTip title="Mask-to-Grid Projection Modes">
              <strong>Coverage cutoff:</strong> Marks a scan cell Foreground when the fraction of
              masked brightfield pixels inside that cell is &ge; the cutoff slider.
              <br />
              <strong>Fiji bilinear:</strong> Downsamples the binary mask (0 / 255) to the map
              grid via bilinear averaging—only pure <span className="mono">255</span> cells stay
              Foreground, <span className="mono">0</span> stays Background, and aliased edge cells (
              <span className="mono">1–254</span>) become Excluded.
            </HelpTip>
          </span>
        </div>

        <div className="segmented" role="group" aria-label="Mask to grid mode">
          <button
            type="button"
            className={settings.maskDownsampleMode === 'coverage' ? 'active' : ''}
            disabled={dis}
            title="Classify each cell by fractional mask coverage vs cutoff slider"
            onClick={() => onChangeSettings({ maskDownsampleMode: 'coverage' })}
          >
            Coverage cutoff
          </button>
          <button
            type="button"
            className={settings.maskDownsampleMode === 'fiji-bilinear' ? 'active' : ''}
            disabled={dis}
            title="Fiji bilinear downsample to map size (8-bit): 255 = FG, 1–254 = Excluded, 0 = BG"
            onClick={() => onChangeSettings({ maskDownsampleMode: 'fiji-bilinear' })}
          >
            Fiji bilinear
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
            Bilinear downsample (8-bit): <span className="mono">255</span> → FG ·{' '}
            <span className="mono">1–254</span> → Excluded · <span className="mono">0</span> → BG
          </div>
        ) : (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
              <span className="muted">Coverage cutoff</span>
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
            <HelpTip title="FG & BG Erosion Bands">
              Excludes cells within <em>k</em> grid steps of the Foreground/Background border to
              avoid PSF mixing at cell boundaries. Bands are <strong>non-cascading</strong>: FG and
              BG bands are computed simultaneously from the initial boundary.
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

        <label className="check-row">
          <input
            type="checkbox"
            checked={settings.excludeOuterRing}
            disabled={dis}
            onChange={(e) => onChangeSettings({ excludeOuterRing: e.target.checked })}
          />
          Exclude outermost ring
        </label>

        <button type="button" className="small" disabled={dis} onClick={onApplySettingsToAllUntouched}>
          Apply settings to all untouched slices
        </button>

        <div className="divider" />

        <div className="legend-row">
          <span>
            <span className="legend-dot" style={{ background: 'var(--fg-color)' }} />
            FG
          </span>
          <span>
            <span className="legend-dot" style={{ background: 'var(--bg-color)' }} />
            BG
          </span>
          <span>
            <span className="legend-dot" style={{ background: 'var(--ex-color)' }} />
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
          <div className="readout-card">
            <div className="readout-label">Excl</div>
            <div className="readout-val" style={{ color: 'var(--ex-color)' }}>
              {stats ? stats.counts.excluded : '—'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
