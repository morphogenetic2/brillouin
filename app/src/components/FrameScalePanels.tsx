import React, { useEffect, useRef, useState } from 'react';
import type { FrameRect, ScaleInfo, SliceFlag, SliceStatus } from '../core/types';
import { SLICE_STATUS_LABEL } from '../core/sliceModel';

interface FrameScalePanelsProps {
  frame: FrameRect | null;
  detectedFrame: FrameRect | null;
  hasBfImage?: boolean;
  isDarkBfImage?: boolean;
  mapOnly?: boolean;
  fitCenterX: number | null;
  fitCenterY: number | null;
  N: number;
  nx: number;
  ny: number;
  stepMm: number;
  scaleInfo: ScaleInfo;
  opCount: number;
  status: SliceStatus;
  flags: readonly SliceFlag[];
  disabled: boolean;
  onChangeFrame: (next: FrameRect) => void;
  onPlaceAtFitCentre: () => void;
  onResetFrame: () => void;
  onSetManualScale: (pxPerMm: number) => void;
}

export const FrameScalePanels: React.FC<FrameScalePanelsProps> = ({
  frame,
  detectedFrame,
  hasBfImage = true,
  isDarkBfImage = false,
  mapOnly = false,
  fitCenterX,
  fitCenterY,
  N,
  nx,
  ny,
  stepMm,
  scaleInfo,
  opCount,
  status,
  flags,
  disabled,
  onChangeFrame,
  onPlaceAtFitCentre,
  onResetFrame,
  onSetManualScale,
}) => {
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [edgeDrafts, setEdgeDrafts] = useState<{ left: string; top: string; right: string }>({
    left: frame ? String(frame.left) : '',
    top: frame ? String(frame.top) : '',
    right: frame ? String(frame.right) : '',
  });

  useEffect(() => {
    setEdgeDrafts({
      left: frame ? String(frame.left) : '',
      top: frame ? String(frame.top) : '',
      right: frame ? String(frame.right) : '',
    });
  }, [frame]);

  useEffect(() => {
    if (scaleInfo.effectivePxPerMm !== null) {
      setManualInput(String(scaleInfo.effectivePxPerMm));
    } else {
      setManualInput('');
    }
  }, [scaleInfo.effectivePxPerMm]);

  useEffect(() => {
    const canvas = cropCanvasRef.current;
    if (
      !canvas ||
      !scaleInfo.panelCropRgba ||
      !scaleInfo.panelCropWidth ||
      !scaleInfo.panelCropHeight
    ) {
      return;
    }
    canvas.width = scaleInfo.panelCropWidth;
    canvas.height = scaleInfo.panelCropHeight;
    const ctx = canvas.getContext('2d')!;
    const imgData = new ImageData(
      new Uint8ClampedArray(scaleInfo.panelCropRgba),
      scaleInfo.panelCropWidth,
      scaleInfo.panelCropHeight,
    );
    ctx.putImageData(imgData, 0, 0);
  }, [scaleInfo.panelCropRgba, scaleInfo.panelCropWidth, scaleInfo.panelCropHeight]);

  const updateEdge = (edge: 'left' | 'top' | 'right', val: number) => {
    if (!Number.isFinite(val)) return;
    const base = frame ?? { left: 100, top: 100, right: 300, bottom: 300 };
    let left = base.left;
    let top = base.top;
    let right = base.right;

    if (edge === 'left') left = Math.round(val);
    if (edge === 'top') top = Math.round(val);
    if (edge === 'right') right = Math.round(val);
    if (right <= left + 2) right = left + 2;
    const bottom = top + (right - left);
    onChangeFrame({ left, top, right, bottom });
  };

  const nudge = (edge: 'left' | 'top' | 'right', delta: number) => {
    if (!frame) return;
    updateEdge(edge, frame[edge] + delta);
  };

  return (
    <div className="center-subpanels">
      {/* Frame Panel */}
      <div className="panel">
        <div className="panel-title">
          <span>Frame</span>
          {!mapOnly && frame && (
            <span className="mono muted">
              {frame.right - frame.left}×{frame.bottom - frame.top} px
            </span>
          )}
        </div>
        {mapOnly ? (
          <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>
            {!hasBfImage
              ? 'No brightfield image — operating in map-only mode (scan grid sized directly from map dimensions).'
              : isDarkBfImage && !detectedFrame
                ? 'Brightfield image is blank/dark with no yellow frame — operating in map-only mode.'
                : 'Map-only mode active ("Show BF image" is off) — brightfield frame & px/mm scale are bypassed.'}
          </div>
        ) : (
          !detectedFrame &&
          frame && (
            <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>
              No yellow frame detected — auto-placed at fit centre.
            </div>
          )
        )}

        {(['left', 'top', 'right'] as const).map((edge) => (
          <div key={edge} className="frame-row">
            <span style={{ textTransform: 'capitalize', color: 'var(--text-secondary)' }}>
              {edge}
            </span>
            <div className="frame-nudge">
              <button
                type="button"
                className="small"
                disabled={disabled || mapOnly || !frame}
                onClick={() => nudge(edge, -1)}
              >
                −1
              </button>
              <input
                type="number"
                aria-label={`Frame ${edge}`}
                value={edgeDrafts[edge]}
                disabled={disabled || mapOnly}
                onChange={(e) => {
                  const raw = e.target.value;
                  setEdgeDrafts((prev) => ({ ...prev, [edge]: raw }));
                  if (raw.trim() === '') return;
                  const num = Number(raw);
                  if (Number.isFinite(num)) updateEdge(edge, num);
                }}
                onBlur={() => {
                  setEdgeDrafts({
                    left: frame ? String(frame.left) : '',
                    top: frame ? String(frame.top) : '',
                    right: frame ? String(frame.right) : '',
                  });
                }}
              />
              <button
                type="button"
                className="small"
                disabled={disabled || mapOnly || !frame}
                onClick={() => nudge(edge, 1)}
              >
                +1
              </button>
            </div>
          </div>
        ))}
        <div className="frame-row muted">
          <span>Bottom (derived)</span>
          <span className="mono">{!mapOnly && frame ? frame.bottom : '—'}</span>
        </div>

        <div className="btn-row" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="small"
            disabled={disabled || mapOnly || fitCenterX === null || fitCenterY === null}
            onClick={onPlaceAtFitCentre}
          >
            Place at fit centre
          </button>
          <button
            type="button"
            className="small"
            disabled={disabled || mapOnly || !detectedFrame}
            onClick={onResetFrame}
          >
            Reset frame
          </button>
        </div>
      </div>

      {/* Image Scale Panel */}
      <div className="panel">
        <div className="panel-title">
          <span>Image Scale</span>
          <span className="mono muted">{mapOnly ? 'map step' : scaleInfo.source}</span>
        </div>

        {scaleInfo.panelCropRgba ? (
          <canvas
            ref={cropCanvasRef}
            style={{
              width: '100%',
              maxWidth: 210,
              height: 'auto',
              imageRendering: 'pixelated',
              border: '1px solid var(--border-strong)',
              borderRadius: 4,
              marginBottom: 6,
              display: 'block',
            }}
          />
        ) : (
          <div className="muted" style={{ marginBottom: 6 }}>
            No Front Panel preview
          </div>
        )}

        <div className="btn-row">
          <input
            type="number"
            min={0}
            step="0.1"
            aria-label="Manual scale px/mm"
            placeholder="px/mm"
            value={manualInput}
            disabled={disabled || mapOnly}
            onChange={(e) => setManualInput(e.target.value)}
            style={{ width: 96 }}
          />
          <button
            type="button"
            className="small"
            disabled={
              disabled ||
              mapOnly ||
              !Number.isFinite(Number(manualInput)) ||
              Number(manualInput) <= 0
            }
            onClick={() => onSetManualScale(Number(manualInput))}
          >
            Set px/mm
          </button>
        </div>
        <div className="muted mono" style={{ marginTop: 6 }}>
          Panel OCR: {scaleInfo.panelPxPerMm !== null ? `${scaleInfo.panelPxPerMm} px/mm` : 'unreadable'}
        </div>
      </div>

      {/* Segmentation Info Panel */}
      <div className="panel">
        <div className="panel-title">
          <span>Segmentation</span>
          <span className={`pill pill-${status}`}>{SLICE_STATUS_LABEL[status]}</span>
        </div>
        <div className="muted mono">
          Grid: {N}×{N} (data: {nx}×{ny})
        </div>
        <div className="muted mono">Step: {(stepMm * 1000).toFixed(2)} µm</div>
        <div className="muted mono">Ops in log: {opCount}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8 }}>
          {flags.length === 0 ? (
            <span className="muted">No flags</span>
          ) : (
            flags.map((f) => (
              <span key={f} className="flag-chip">
                {f}
              </span>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
