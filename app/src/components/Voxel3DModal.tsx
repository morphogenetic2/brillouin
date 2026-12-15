import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COLORMAP_OPTIONS, colormapCssGradient, sampleColormap } from '../core/colormaps';
import { RegionCode, type ColormapName, type ParameterKey } from '../core/types';
import {
  buildVoxelVolume,
  computeCameraBasis,
  createVoxelSortScratch,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  projectWorldToScreen,
  sortVoxelsBackToFront,
  type VoxelSliceInput,
  type VoxelSortScratch,
} from '../core/voxel3d';
import { triggerBlobDownload } from '../utils/canvasExports';
import { DualRangeSlider } from './DualRangeSlider';
import { IconCloseWin, IconMaximizeWin, IconRestoreWin } from './Icons';

interface Voxel3DModalProps {
  slices: readonly VoxelSliceInput[];
  initialColormap: ColormapName;
  onApplyCutoffTo2D: (
    param: ParameterKey,
    threshold: number,
    keepHigher: boolean,
    fillRemainingBg: boolean,
  ) => void;
  onClose: () => void;
}

// Unit cube (36 vertices: position xyz + normal xyz)
const CUBE_VERTS = new Float32Array([
  // +Z
  -0.5, -0.5, 0.5, 0, 0, 1, 0.5, -0.5, 0.5, 0, 0, 1, 0.5, 0.5, 0.5, 0, 0, 1,
  -0.5, -0.5, 0.5, 0, 0, 1, 0.5, 0.5, 0.5, 0, 0, 1, -0.5, 0.5, 0.5, 0, 0, 1,
  // -Z
  0.5, -0.5, -0.5, 0, 0, -1, -0.5, -0.5, -0.5, 0, 0, -1, -0.5, 0.5, -0.5, 0, 0, -1,
  0.5, -0.5, -0.5, 0, 0, -1, -0.5, 0.5, -0.5, 0, 0, -1, 0.5, 0.5, -0.5, 0, 0, -1,
  // +X
  0.5, -0.5, 0.5, 1, 0, 0, 0.5, -0.5, -0.5, 1, 0, 0, 0.5, 0.5, -0.5, 1, 0, 0,
  0.5, -0.5, 0.5, 1, 0, 0, 0.5, 0.5, -0.5, 1, 0, 0, 0.5, 0.5, 0.5, 1, 0, 0,
  // -X
  -0.5, -0.5, -0.5, -1, 0, 0, -0.5, -0.5, 0.5, -1, 0, 0, -0.5, 0.5, 0.5, -1, 0, 0,
  -0.5, -0.5, -0.5, -1, 0, 0, -0.5, 0.5, 0.5, -1, 0, 0, -0.5, 0.5, -0.5, -1, 0, 0,
  // +Y
  -0.5, 0.5, 0.5, 0, 1, 0, 0.5, 0.5, 0.5, 0, 1, 0, 0.5, 0.5, -0.5, 0, 1, 0,
  -0.5, 0.5, 0.5, 0, 1, 0, 0.5, 0.5, -0.5, 0, 1, 0, -0.5, 0.5, -0.5, 0, 1, 0,
  // -Y
  -0.5, -0.5, -0.5, 0, -1, 0, 0.5, -0.5, -0.5, 0, -1, 0, 0.5, -0.5, 0.5, 0, -1, 0,
  -0.5, -0.5, -0.5, 0, -1, 0, 0.5, -0.5, 0.5, 0, -1, 0, -0.5, -0.5, 0.5, 0, -1, 0,
]);

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aOffset;
layout(location = 3) in vec4 aColor;

uniform mat4 uMvp;
uniform vec3 uVoxelScale;
uniform float uZScale;

out vec4 vColor;
out vec3 vNormal;

void main() {
  vec3 center = vec3(aOffset.xy, aOffset.z * uZScale);
  vec3 worldPos = aPos * uVoxelScale + center;
  gl_Position = uMvp * vec4(worldPos, 1.0);
  vColor = aColor;
  vNormal = aNormal;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vNormal;
out vec4 outColor;

void main() {
  vec3 n = normalize(vNormal);
  vec3 l1 = normalize(vec3(0.55, 0.75, 0.85));
  vec3 l2 = normalize(vec3(-0.6, -0.35, -0.5));
  float diff = max(dot(n, l1), 0.0) * 0.65 + max(dot(n, l2), 0.0) * 0.25;
  float shade = 0.38 + diff;
  outColor = vec4(vColor.rgb * shade, vColor.a);
}
`;

const LINE_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uMvp;
out vec4 vColor;
void main() {
  gl_Position = uMvp * vec4(aPos, 1.0);
  vColor = aColor;
}
`;

const LINE_FRAG_SRC = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || 'Shader compile error';
    gl.deleteShader(s);
    throw new Error(log);
  }
  return s;
}

type GizmoAxisId = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

interface GizmoAxisDef {
  id: GizmoAxisId;
  opposite: GizmoAxisId;
  label: string;
  vec: readonly [number, number, number];
  color: string;
  positive: boolean;
  yaw: number;
  pitch: number;
}

const FOV_RAD = (42 * Math.PI) / 180;
const GIZMO_CSS_SIZE = 104;
const GIZMO_ARM_PX = 33;
const GIZMO_POS_R = 11;
const GIZMO_NEG_R = 7.5;

const GIZMO_AXES: readonly GizmoAxisDef[] = [
  { id: '+x', opposite: '-x', label: 'X', vec: [1, 0, 0], color: '#f87171', positive: true, yaw: Math.PI / 2, pitch: 0 },
  { id: '-x', opposite: '+x', label: '-X', vec: [-1, 0, 0], color: '#f87171', positive: false, yaw: -Math.PI / 2, pitch: 0 },
  { id: '+y', opposite: '-y', label: 'Y', vec: [0, 1, 0], color: '#4ade80', positive: true, yaw: 0, pitch: Math.PI / 2 },
  { id: '-y', opposite: '+y', label: '-Y', vec: [0, -1, 0], color: '#4ade80', positive: false, yaw: 0, pitch: -Math.PI / 2 },
  { id: '+z', opposite: '-z', label: 'Z', vec: [0, 0, 1], color: '#38bdf8', positive: true, yaw: 0, pitch: 0 },
  { id: '-z', opposite: '+z', label: '-Z', vec: [0, 0, -1], color: '#38bdf8', positive: false, yaw: Math.PI, pitch: 0 },
];

function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

const IconHomeIso: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 7.5L8 2.8L13.5 7.5" />
    <path d="M4.2 6.8V13.2H11.8V6.8" />
    <path d="M6.8 13.2V9.8H9.2V13.2" />
  </svg>
);

const IconOrthoProj: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 2L13.5 5.2V11.2L8 14.4L2.5 11.2V5.2L8 2Z" />
    <path d="M2.5 5.2L8 8.4L13.5 5.2M8 8.4V14.4" />
  </svg>
);

const IconPerspProj: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 2.5H11.5L14 13.5H2L4.5 2.5Z" />
    <path d="M3.5 7.5H12.5M6.8 2.5L6 13.5M9.2 2.5L10 13.5" />
  </svg>
);

export const Voxel3DModal: React.FC<Voxel3DModalProps> = ({
  slices,
  initialColormap,
  onApplyCutoffTo2D,
  onClose,
}) => {
  const [param, setParam] = useState<ParameterKey>('shift');
  const [colormap, setColormap] = useState<ColormapName>(initialColormap);
  const [colorMode, setColorMode] = useState<'parameter' | 'region'>('parameter');
  const [showFg, setShowFg] = useState(true);
  const [showBg, setShowBg] = useState(true);
  const [voxelFill, setVoxelFill] = useState(1.0); // 0.4..1.0 (1.0 = touching)
  const [alpha, setAlpha] = useState(1.0); // 0.05..1.0
  const [valueWeightedAlpha, setValueWeightedAlpha] = useState(true);
  const [zScale, setZScale] = useState(1.0); // 0.2..3.0
  // Symmetric cutoff: -95..+95 (0 = off; >0 removes lower values / keeps >= T; <0 removes higher values / keeps <= T)
  const [valueCutoffPct, setValueCutoffPct] = useState(0);
  const [confirmApply2D, setConfirmApply2D] = useState(false);
  const [applyFillRemainingBg, setApplyFillRemainingBg] = useState(true);
  // Dual-end clipping ranges: [minPct, maxPct] in [0..100] ([0, 100] = no clipping)
  const [clipX, setClipX] = useState<[number, number]>([0, 100]);
  const [clipY, setClipY] = useState<[number, number]>([0, 100]);
  const [clipZ, setClipZ] = useState<[number, number]>([0, 100]);
  const [useStageOffset, setUseStageOffset] = useState(false);
  const [showAxes, setShowAxes] = useState(true);
  const [occludeAxes, setOccludeAxes] = useState(true);
  const [showDimensionLabels, setShowDimensionLabels] = useState(true);
  const [projection, setProjection] = useState<'perspective' | 'ortho'>('perspective');
  const [exportTransparentBg, setExportTransparentBg] = useState(true);
  const [exportIncludeColorbar, setExportIncludeColorbar] = useState(true);
  /** Axis / edge label font size (CSS px); larger values keep small exported figures readable. */
  const [labelFontSize, setLabelFontSize] = useState(12);
  /** Export labels as plain coloured text (no dark box / border), like a publication figure. */
  const [exportCleanLabels, setExportCleanLabels] = useState(true);
  /** Set only while compositing an export so the overlay is drawn in the clean label style. */
  const cleanLabelsRef = useRef(false);
  const [glError, setGlError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [isResizingModal, setIsResizingModal] = useState(false);
  const [resizeTick, setResizeTick] = useState(0);
  const shellRef = useRef<HTMLDivElement | null>(null);

  // Camera state kept in a ref (driven via requestAnimationFrame) so orbiting/panning/zooming
  // never triggers React re-renders of the entire modal DOM tree.
  const cameraRef = useRef<{
    yaw: number;
    pitch: number;
    distance: number;
    pan: [number, number, number];
  }>({
    yaw: 0.68,
    pitch: 0.45,
    distance: 340,
    pan: [0, 0, 0],
  });
  const rafIdRef = useRef<number | null>(null);
  const cameraAnimRef = useRef<number | null>(null);
  const renderSceneRef = useRef<(transparentBg: boolean) => void>(() => {});
  const gizmoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gizmoHoverRef = useRef<GizmoAxisId | null>(null);
  const gizmoBgHoverRef = useRef(false);
  const gizmoDragRef = useRef<{
    sx: number;
    sy: number;
    yaw: number;
    pitch: number;
    moved: boolean;
    hitAxis: GizmoAxisId | null;
  } | null>(null);
  const sortScratchRef = useRef<VoxelSortScratch>(createVoxelSortScratch(0));
  const gpuUploadRef = useRef<{
    capacity: number;
    instancedRef: { visibleCount: number; offsets: Float32Array; colors: Float32Array } | null;
    isTransparent: boolean;
    dirX: number;
    dirY: number;
    dirZ: number;
    zScale: number;
    lineKey: string;
    lineVertCount: number;
  }>({
    capacity: 0,
    instancedRef: null,
    isTransparent: false,
    dirX: Number.NaN,
    dirY: Number.NaN,
    dirZ: Number.NaN,
    zScale: Number.NaN,
    lineKey: '',
    lineVertCount: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    program: WebGLProgram;
    vao: WebGLVertexArrayObject;
    offsetBuf: WebGLBuffer;
    colorBuf: WebGLBuffer;
    uMvp: WebGLUniformLocation | null;
    uVoxelScale: WebGLUniformLocation | null;
    uZScale: WebGLUniformLocation | null;
    lineProgram: WebGLProgram;
    lineVao: WebGLVertexArrayObject;
    lineBuf: WebGLBuffer;
    uLineMvp: WebGLUniformLocation | null;
  } | null>(null);
  const dragRef = useRef<{
    mode: 'orbit' | 'pan';
    sx: number;
    sy: number;
    yaw: number;
    pitch: number;
    pan: [number, number, number];
  } | null>(null);

  const scheduleRender = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      renderSceneRef.current(false);
    });
  }, []);

  const cancelCameraAnimation = useCallback(() => {
    if (cameraAnimRef.current !== null) {
      window.cancelAnimationFrame(cameraAnimRef.current);
      cameraAnimRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (cameraAnimRef.current !== null) {
        window.cancelAnimationFrame(cameraAnimRef.current);
        cameraAnimRef.current = null;
      }
    };
  }, []);

  const volume = useMemo(
    () => buildVoxelVolume(slices, param, useStageOffset),
    [slices, param, useStageOffset],
  );

  // Set sensible default camera distance when volume size changes
  useEffect(() => {
    const diag = Math.hypot(volume.sizeXUm, volume.sizeYUm, volume.sizeZUm * zScale);
    if (diag > 0) {
      cameraRef.current.distance = Math.max(60, diag * 1.65);
      scheduleRender();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volume.sizeXUm, volume.sizeYUm, volume.sizeZUm]);

  // Esc key closes modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const isTransparent = alpha < 0.99 || valueWeightedAlpha;

  const cutoffInfo = useMemo(() => {
    const span = volume.maxVal > volume.minVal ? volume.maxVal - volume.minVal : 1;
    if (valueCutoffPct === 0) {
      return { active: false, keepHigher: true, threshold: volume.minVal };
    }
    if (valueCutoffPct > 0) {
      return {
        active: true,
        keepHigher: true,
        threshold: volume.minVal + (valueCutoffPct / 100) * span,
      };
    }
    return {
      active: true,
      keepHigher: false,
      threshold: volume.maxVal - (Math.abs(valueCutoffPct) / 100) * span,
    };
  }, [volume.minVal, volume.maxVal, valueCutoffPct]);

  // Pre-build a 256-entry RGB Float32 LUT so filtering/re-coloring never allocates per-voxel tuples
  const colormapLut = useMemo(() => {
    const lut = new Float32Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const [r, g, b] = sampleColormap(colormap, i / 255);
      lut[i * 3] = r / 255;
      lut[i * 3 + 1] = g / 255;
      lut[i * 3 + 2] = b / 255;
    }
    return lut;
  }, [colormap]);

  // Filter & build base instance arrays (unscaled Z; uZScale applied in vertex shader)
  const instanced = useMemo(() => {
    const { count, positions, normCoords, values, regions, minVal, maxVal } = volume;
    if (count === 0) {
      return { visibleCount: 0, offsets: new Float32Array(0), colors: new Float32Array(0) };
    }
    const invSpan = maxVal > minVal ? 1 / (maxVal - minVal) : 0;
    const xMinCut = clipX[0] > 0 ? clipX[0] / 100 - 1e-4 : -1;
    const xMaxCut = clipX[1] < 100 ? clipX[1] / 100 + 1e-4 : 2;
    const yMinCut = clipY[0] > 0 ? clipY[0] / 100 - 1e-4 : -1;
    const yMaxCut = clipY[1] < 100 ? clipY[1] / 100 + 1e-4 : 2;
    const zMinCut = clipZ[0] > 0 ? clipZ[0] / 100 - 1e-4 : -1;
    const zMaxCut = clipZ[1] < 100 ? clipZ[1] / 100 + 1e-4 : 2;

    const offsets = new Float32Array(count * 3);
    const colors = new Float32Array(count * 4);
    const isRegionMode = colorMode === 'region';
    const cutActive = cutoffInfo.active;
    const cutHigher = cutoffInfo.keepHigher;
    const cutThresh = cutoffInfo.threshold;
    let vis = 0;

    for (let k = 0; k < count; k++) {
      const reg = regions[k]!;
      if (reg === RegionCode.Foreground) {
        if (!showFg) continue;
      } else if (reg === RegionCode.Background) {
        if (!showBg) continue;
      } else if (reg === RegionCode.Unselected) {
        // Show unselected voxels when viewing the full volume (both FG & BG on); hide when isolating one region
        if (!showFg || !showBg) continue;
      }

      const p3 = k * 3;
      const nx = normCoords[p3]!;
      if (nx < xMinCut || nx > xMaxCut) continue;
      const ny = normCoords[p3 + 1]!;
      if (ny < yMinCut || ny > yMaxCut) continue;
      const nz = normCoords[p3 + 2]!;
      if (nz < zMinCut || nz > zMaxCut) continue;

      const v = values[k]!;
      if (cutActive) {
        if (cutHigher ? v < cutThresh : v > cutThresh) continue;
      }

      const d3 = vis * 3;
      offsets[d3] = positions[p3]!;
      offsets[d3 + 1] = positions[p3 + 1]!;
      offsets[d3 + 2] = positions[p3 + 2]!;

      let t = (v - minVal) * invSpan;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const voxelAlpha = valueWeightedAlpha
        ? Math.max(0.02, alpha * (0.04 + 0.96 * t * t))
        : alpha;

      const d4 = vis * 4;
      if (isRegionMode) {
        if (reg === RegionCode.Foreground) {
          colors[d4] = 0.13;
          colors[d4 + 1] = 0.77;
          colors[d4 + 2] = 0.37;
        } else if (reg === RegionCode.Background) {
          colors[d4] = 0.23;
          colors[d4 + 1] = 0.51;
          colors[d4 + 2] = 0.96;
        } else {
          colors[d4] = 0.45;
          colors[d4 + 1] = 0.52;
          colors[d4 + 2] = 0.62;
        }
      } else {
        const lutIdx = ((t * 255 + 0.5) | 0) * 3;
        colors[d4] = colormapLut[lutIdx]!;
        colors[d4 + 1] = colormapLut[lutIdx + 1]!;
        colors[d4 + 2] = colormapLut[lutIdx + 2]!;
      }
      colors[d4 + 3] = voxelAlpha;
      vis++;
    }

    return {
      visibleCount: vis,
      offsets: vis === count ? offsets : offsets.subarray(0, vis * 3),
      colors: vis === count ? colors : colors.subarray(0, vis * 4),
    };
  }, [
    volume,
    showFg,
    showBg,
    clipX,
    clipY,
    clipZ,
    cutoffInfo,
    colorMode,
    colormapLut,
    alpha,
    valueWeightedAlpha,
  ]);

  // Initialize WebGL2 once; request high-performance GPU & omit preserveDrawingBuffer for fast swap-chain presentation
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      setGlError('WebGL2 is not available in this browser.');
      return;
    }

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      const program = gl.createProgram()!;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || 'Program link failed');
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);

      const cubeBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, cubeBuf);
      gl.bufferData(gl.ARRAY_BUFFER, CUBE_VERTS, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

      const offsetBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, offsetBuf);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(2, 1);

      const colorBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(3, 1);

      gl.bindVertexArray(null);

      // Line shader + VAO for 3D bounding box & axes (depth-tested with voxels)
      const lvs = compileShader(gl, gl.VERTEX_SHADER, LINE_VERT_SRC);
      const lfs = compileShader(gl, gl.FRAGMENT_SHADER, LINE_FRAG_SRC);
      const lineProgram = gl.createProgram()!;
      gl.attachShader(lineProgram, lvs);
      gl.attachShader(lineProgram, lfs);
      gl.linkProgram(lineProgram);
      if (!gl.getProgramParameter(lineProgram, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(lineProgram) || 'Line program link failed');
      }
      gl.deleteShader(lvs);
      gl.deleteShader(lfs);

      const lineVao = gl.createVertexArray()!;
      gl.bindVertexArray(lineVao);
      const lineBuf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
      // 7 floats per vertex: x, y, z, r, g, b, a
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
      gl.bindVertexArray(null);

      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);

      glStateRef.current = {
        gl,
        program,
        vao,
        offsetBuf,
        colorBuf,
        uMvp: gl.getUniformLocation(program, 'uMvp'),
        uVoxelScale: gl.getUniformLocation(program, 'uVoxelScale'),
        uZScale: gl.getUniformLocation(program, 'uZScale'),
        lineProgram,
        lineVao,
        lineBuf,
        uLineMvp: gl.getUniformLocation(lineProgram, 'uMvp'),
      };

      return () => {
        gl.deleteBuffer(cubeBuf);
        gl.deleteBuffer(offsetBuf);
        gl.deleteBuffer(colorBuf);
        gl.deleteVertexArray(vao);
        gl.deleteProgram(program);
        gl.deleteBuffer(lineBuf);
        gl.deleteVertexArray(lineVao);
        gl.deleteProgram(lineProgram);
        glStateRef.current = null;
        gpuUploadRef.current = {
          capacity: 0,
          instancedRef: null,
          isTransparent: false,
          dirX: Number.NaN,
          dirY: Number.NaN,
          dirZ: Number.NaN,
          zScale: Number.NaN,
          lineKey: '',
          lineVertCount: 0,
        };
      };
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  }, []);

  const drawAxesOverlay = useCallback(
    (
      mvp: Float32Array,
      cw: number,
      ch: number,
      dpr: number,
      eye: [number, number, number],
      dirX: number,
      dirY: number,
      dirZ: number,
    ) => {
      const overlay = overlayCanvasRef.current;
      if (!overlay) return;
      if (overlay.width !== cw || overlay.height !== ch) {
        overlay.width = cw;
        overlay.height = ch;
      }
      const ctx = overlay.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, cw, ch);

      if (!showAxes || volume.count === 0) return;

      const hx = volume.sizeXUm / 2;
      const hy = volume.sizeYUm / 2;
      const hz = (volume.sizeZUm * zScale) / 2;

      const proj = (x: number, y: number, z: number) =>
        projectWorldToScreen(mvp, x, y, z, cw, ch);

      const origin = proj(-hx, -hy, -hz);
      const xWorld: [number, number, number] = [hx, -hy, -hz];
      const yWorld: [number, number, number] = [-hx, hy, -hz];
      const zWorld: [number, number, number] = [-hx, -hy, hz];
      const xEnd = proj(xWorld[0], xWorld[1], xWorld[2]);
      const yEnd = proj(yWorld[0], yWorld[1], yWorld[2]);
      const zEnd = proj(zWorld[0], zWorld[1], zWorld[2]);

      const labelScale = labelFontSize / 12;
      const head = 7 * dpr * Math.max(1, labelScale * 0.85);
      const fontSize = Math.round(labelFontSize * dpr);
      const cleanLabels = cleanLabelsRef.current;
      ctx.font = cleanLabels
        ? `600 ${fontSize}px "Inter", "Segoe UI", Helvetica, Arial, sans-serif`
        : `600 ${fontSize}px "JetBrains Mono", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const xText = showDimensionLabels ? `X: ${volume.sizeXUm.toFixed(1)} µm` : 'X';
      const yText = showDimensionLabels ? `Y: ${volume.sizeYUm.toFixed(1)} µm` : 'Y';
      const zText = showDimensionLabels ? `Z: ${volume.sizeZUm.toFixed(1)} µm` : 'Z';

      interface TipLayout {
        p0: { x: number; y: number };
        p1: { x: number; y: number };
        color: string;
        label: string;
        tipDepth: number;
        approxPxRad: number;
        lx: number;
        ly: number;
        boxW: number;
        boxH: number;
        arrowOccluded: boolean;
        labelOccluded: boolean;
      }

      const voxelRadius =
        Math.max(volume.dxUm, volume.dyUm, volume.dzUm * zScale) * voxelFill * 0.55;
      const depthMargin = voxelRadius * 0.35;
      // Maximum possible voxel depth inside the bounding box; tips on the front side skip scanning
      const maxBoxDepth = Math.abs(hx * dirX) + Math.abs(hy * dirY) + Math.abs(hz * dirZ);

      const rawTips: Array<{
        p1: { x: number; y: number } | null;
        world: [number, number, number];
        color: string;
        label: string;
      }> = [
        { p1: xEnd, world: xWorld, color: '#f87171', label: xText },
        { p1: yEnd, world: yWorld, color: '#4ade80', label: yText },
        { p1: zEnd, world: zWorld, color: '#38bdf8', label: zText },
      ];

      const tips: TipLayout[] = [];
      if (origin) {
        const padX = (cleanLabels ? 2 : 5) * dpr * Math.max(1, labelScale * 0.8);
        const padY = (cleanLabels ? 1 : 3) * dpr * Math.max(1, labelScale * 0.8);
        for (const rt of rawTips) {
          if (!rt.p1) continue;
          const dx = rt.p1.x - origin.x;
          const dy = rt.p1.y - origin.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const boxW = ctx.measureText(rt.label).width + padX * 2;
          const boxH = fontSize + padY * 2;
          const tipOffset = Math.abs(ux) * (boxW / 2) + Math.abs(uy) * (boxH / 2) + 8 * dpr;
          const lx = Math.max(boxW / 2 + 4, Math.min(cw - boxW / 2 - 4, rt.p1.x + ux * tipOffset));
          const ly = Math.max(boxH / 2 + 4, Math.min(ch - boxH / 2 - 4, rt.p1.y + uy * tipOffset));
          const tipDepth = rt.world[0] * dirX + rt.world[1] * dirY + rt.world[2] * dirZ;
          const distToPt =
            projection === 'ortho'
              ? cameraRef.current.distance
              : Math.hypot(
                  rt.world[0] - eye[0],
                  rt.world[1] - eye[1],
                  rt.world[2] - eye[2],
                );
          const approxPxRad = (voxelRadius / Math.max(10, distToPt)) * ch * 1.1;
          tips.push({
            p0: origin,
            p1: rt.p1,
            color: rt.color,
            label: rt.label,
            tipDepth,
            approxPxRad,
            lx,
            ly,
            boxW,
            boxH,
            arrowOccluded: false,
            labelOccluded: false,
          });
        }
      }

      // Single zero-allocation pass for all axis arrowheads & labels combined
      if (occludeAxes && instanced.visibleCount > 0 && tips.length > 0) {
        const candidates = tips.filter((t) => t.tipDepth + depthMargin < maxBoxDepth);
        if (candidates.length > 0) {
          let minThresholdDepth = Number.POSITIVE_INFINITY;
          for (const t of candidates) {
            const th = t.tipDepth + depthMargin;
            if (th < minThresholdDepth) minThresholdDepth = th;
          }

          const offsets = instanced.offsets;
          const n = instanced.visibleCount;
          const stride = dragRef.current && n > 12000 ? Math.ceil(n / 8000) : 1;
          const m0 = mvp[0]!, m1 = mvp[1]!, m3 = mvp[3]!;
          const m4 = mvp[4]!, m5 = mvp[5]!, m7 = mvp[7]!;
          const m8 = mvp[8]!, m9 = mvp[9]!, m11 = mvp[11]!;
          const m12 = mvp[12]!, m13 = mvp[13]!, m15 = mvp[15]!;
          const halfW = cw * 0.5;
          const halfH = ch * 0.5;
          const scaledDirZ = dirZ * zScale;
          let remaining = candidates.length * 2;

          for (let i = 0; i < n && remaining > 0; i += stride) {
            const p3 = i * 3;
            const vx = offsets[p3]!;
            const vy = offsets[p3 + 1]!;
            const rawZ = offsets[p3 + 2]!;
            const vDepth = vx * dirX + vy * dirY + rawZ * scaledDirZ;
            if (vDepth <= minThresholdDepth) continue;

            const vz = rawZ * zScale;
            const clipW = m3 * vx + m7 * vy + m11 * vz + m15;
            if (clipW <= 1e-5) continue;
            const invW = 1 / clipW;
            const sx = ((m0 * vx + m4 * vy + m8 * vz + m12) * invW + 1) * halfW;
            const sy = (1 - (m1 * vx + m5 * vy + m9 * vz + m13) * invW) * halfH;

            for (let c = 0; c < candidates.length; c++) {
              const t = candidates[c]!;
              if (t.arrowOccluded && t.labelOccluded) continue;
              if (vDepth <= t.tipDepth + depthMargin) continue;
              const r = t.approxPxRad;
              if (
                !t.arrowOccluded &&
                sx + r >= t.p1.x - head &&
                sx - r <= t.p1.x + head &&
                sy + r >= t.p1.y - head &&
                sy - r <= t.p1.y + head
              ) {
                t.arrowOccluded = true;
                remaining--;
              }
              if (
                !t.labelOccluded &&
                sx + r >= t.lx - t.boxW / 2 &&
                sx - r <= t.lx + t.boxW / 2 &&
                sy + r >= t.ly - t.boxH / 2 &&
                sy - r <= t.ly + t.boxH / 2
              ) {
                t.labelOccluded = true;
                remaining--;
              }
            }
          }
        }
      }

      for (const t of tips) {
        if (!t.arrowOccluded) {
          const ang = Math.atan2(t.p1.y - t.p0.y, t.p1.x - t.p0.x);
          ctx.fillStyle = t.color;
          ctx.beginPath();
          ctx.moveTo(t.p1.x, t.p1.y);
          ctx.lineTo(t.p1.x - head * Math.cos(ang - 0.45), t.p1.y - head * Math.sin(ang - 0.45));
          ctx.lineTo(t.p1.x - head * Math.cos(ang + 0.45), t.p1.y - head * Math.sin(ang + 0.45));
          ctx.closePath();
          ctx.fill();
        }
        if (!t.labelOccluded && cleanLabels) {
          // Publication style: plain text in the axis colour, no box or border
          ctx.fillStyle = t.color;
          ctx.fillText(t.label, t.lx, t.ly);
        } else if (!t.labelOccluded) {
          ctx.fillStyle = 'rgba(9, 14, 24, 0.85)';
          ctx.fillRect(t.lx - t.boxW / 2, t.ly - t.boxH / 2, t.boxW, t.boxH);
          ctx.strokeStyle = t.color;
          ctx.lineWidth = Math.max(1, dpr);
          ctx.strokeRect(t.lx - t.boxW / 2, t.ly - t.boxH / 2, t.boxW, t.boxH);
          ctx.fillStyle = '#f8fafc';
          ctx.fillText(t.label, t.lx, t.ly);
        }
      }
    },
    [
      showAxes,
      occludeAxes,
      showDimensionLabels,
      projection,
      volume,
      zScale,
      instanced,
      voxelFill,
      labelFontSize,
    ],
  );

  const drawGizmo = useCallback(
    (
      right: readonly [number, number, number],
      up: readonly [number, number, number],
      dir: readonly [number, number, number],
    ) => {
      const gCanvas = gizmoCanvasRef.current;
      if (!gCanvas) return;
      const dpr = window.devicePixelRatio || 1;
      const pxSize = Math.round(GIZMO_CSS_SIZE * dpr);
      if (gCanvas.width !== pxSize || gCanvas.height !== pxSize) {
        gCanvas.width = pxSize;
        gCanvas.height = pxSize;
      }
      const ctx = gCanvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, GIZMO_CSS_SIZE, GIZMO_CSS_SIZE);

      const cx = GIZMO_CSS_SIZE / 2;
      const cy = GIZMO_CSS_SIZE / 2;
      const bgR = GIZMO_CSS_SIZE / 2 - 2;

      // Subtle circular backdrop
      ctx.beginPath();
      ctx.arc(cx, cy, bgR, 0, Math.PI * 2);
      ctx.fillStyle = gizmoBgHoverRef.current
        ? 'rgba(15, 23, 42, 0.78)'
        : 'rgba(9, 14, 24, 0.62)';
      ctx.fill();
      ctx.strokeStyle = gizmoBgHoverRef.current
        ? 'rgba(148, 163, 184, 0.45)'
        : 'rgba(37, 51, 77, 0.85)';
      ctx.lineWidth = 1;
      ctx.stroke();

      const projected = GIZMO_AXES.map((axis) => {
        const [vx, vy, vz] = axis.vec;
        const sx = vx * right[0] + vy * right[1] + vz * right[2];
        const sy = -(vx * up[0] + vy * up[1] + vz * up[2]);
        const sz = vx * dir[0] + vy * dir[1] + vz * dir[2];
        return {
          axis,
          x: cx + sx * GIZMO_ARM_PX,
          y: cy + sy * GIZMO_ARM_PX,
          depth: sz,
        };
      }).sort((a, b) => a.depth - b.depth);

      const hovered = gizmoHoverRef.current;

      for (const item of projected) {
        const { axis, x, y, depth } = item;
        const isHovered = hovered === axis.id;
        const depthFade = 0.55 + 0.45 * Math.max(0, Math.min(1, (depth + 1) * 0.5));

        if (axis.positive) {
          // Axis stem from center
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(x, y);
          ctx.strokeStyle = axis.color;
          ctx.globalAlpha = isHovered ? 1 : depthFade;
          ctx.lineWidth = isHovered ? 2.6 : 2;
          ctx.stroke();

          // Filled circle handle
          const r = isHovered ? GIZMO_POS_R + 1.5 : GIZMO_POS_R;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = axis.color;
          ctx.globalAlpha = isHovered ? 1 : Math.max(0.75, depthFade);
          ctx.fill();

          if (isHovered) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }

          // Crisp axis label
          ctx.globalAlpha = 1;
          ctx.font = '700 11px "Inter", "Segoe UI", system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#090e18';
          ctx.fillText(axis.label, x, y + 0.5);
        } else {
          // Negative axis handle (subtle hollow/tinted circle; filled with label on hover or when aligned front-center)
          const showNegLabel = isHovered || depth > 0.95;
          const r = isHovered ? GIZMO_NEG_R + 2 : showNegLabel ? GIZMO_POS_R : GIZMO_NEG_R;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = showNegLabel ? axis.color : 'rgba(15, 23, 42, 0.85)';
          ctx.globalAlpha = isHovered ? 1 : showNegLabel ? 0.92 : depthFade * 0.85;
          ctx.fill();
          ctx.strokeStyle = isHovered ? '#ffffff' : axis.color;
          ctx.lineWidth = isHovered ? 1.6 : 1.4;
          ctx.stroke();

          if (showNegLabel) {
            ctx.globalAlpha = 1;
            ctx.font = '700 9.5px "Inter", "Segoe UI", system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#090e18';
            ctx.fillText(axis.label, x, y + 0.5);
          }
        }
      }

      ctx.restore();
    },
    [],
  );

  const renderScene = useCallback(
    (transparentBg: boolean) => {
      const state = glStateRef.current;
      const canvas = canvasRef.current;
      if (!state || !canvas) return;
      const {
        gl,
        program,
        vao,
        offsetBuf,
        colorBuf,
        uMvp,
        uVoxelScale,
        uZScale,
        lineProgram,
        lineVao,
        lineBuf,
        uLineMvp,
      } = state;

      const dpr = window.devicePixelRatio || 1;
      const cw = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const ch = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }

      gl.viewport(0, 0, cw, ch);
      if (transparentBg) {
        gl.clearColor(0, 0, 0, 0);
      } else {
        gl.clearColor(0.035, 0.055, 0.095, 1.0);
      }
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const { yaw, pitch, distance, pan } = cameraRef.current;
      const { dir, right, up } = computeCameraBasis(yaw, pitch);
      const [dirX, dirY, dirZ] = dir;
      const eye: [number, number, number] = [
        pan[0] + distance * dirX,
        pan[1] + distance * dirY,
        pan[2] + distance * dirZ,
      ];

      const aspect = cw / Math.max(1, ch);
      const proj =
        projection === 'ortho'
          ? (() => {
              const halfH = Math.max(1, distance * Math.tan(FOV_RAD / 2));
              const halfW = halfH * aspect;
              const diag = Math.hypot(volume.sizeXUm, volume.sizeYUm, volume.sizeZUm * zScale);
              const extent = Math.max(2000, diag * 4, distance * 4);
              return mat4Ortho(-halfW, halfW, -halfH, halfH, -extent, extent);
            })()
          : mat4Perspective(FOV_RAD, aspect, 0.5, Math.max(5000, distance * 10));
      const view = mat4LookAt(eye, pan, up);
      const mvp = mat4Multiply(proj, view);

      const upload = gpuUploadRef.current;

      const draw3DAxesLines = (depthTest: boolean) => {
        if (!showAxes || volume.count === 0) return;
        const hx = volume.sizeXUm / 2;
        const hy = volume.sizeYUm / 2;
        const hz = (volume.sizeZUm * zScale) / 2;
        const lineKey = `${hx.toFixed(3)}|${hy.toFixed(3)}|${hz.toFixed(3)}`;

        if (upload.lineKey !== lineKey) {
          const verts: number[] = [];
          const pushSeg = (
            a: [number, number, number],
            b: [number, number, number],
            c: [number, number, number, number],
          ) => {
            verts.push(a[0], a[1], a[2], c[0], c[1], c[2], c[3]);
            verts.push(b[0], b[1], b[2], c[0], c[1], c[2], c[3]);
          };

          const boxCol: [number, number, number, number] = [0.58, 0.64, 0.72, 0.35];
          const corners: [number, number, number][] = [
            [-hx, -hy, -hz],
            [hx, -hy, -hz],
            [hx, hy, -hz],
            [-hx, hy, -hz],
            [-hx, -hy, hz],
            [hx, -hy, hz],
            [hx, hy, hz],
            [-hx, hy, hz],
          ];
          const boxEdges: [number, number][] = [
            [1, 2],
            [2, 3],
            [4, 5],
            [5, 6],
            [6, 7],
            [7, 4],
            [1, 5],
            [2, 6],
            [3, 7],
          ];
          for (const [ia, ib] of boxEdges) {
            pushSeg(corners[ia]!, corners[ib]!, boxCol);
          }

          pushSeg([-hx, -hy, -hz], [hx, -hy, -hz], [0.97, 0.44, 0.44, 1.0]);
          pushSeg([-hx, -hy, -hz], [-hx, hy, -hz], [0.29, 0.87, 0.5, 1.0]);
          pushSeg([-hx, -hy, -hz], [-hx, -hy, hz], [0.22, 0.74, 0.97, 1.0]);

          const data = new Float32Array(verts);
          gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          upload.lineKey = lineKey;
          upload.lineVertCount = data.length / 7;
        }

        if (depthTest) {
          gl.enable(gl.DEPTH_TEST);
          gl.depthMask(true);
        } else {
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
        }
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(
          gl.SRC_ALPHA,
          gl.ONE_MINUS_SRC_ALPHA,
          gl.ONE,
          gl.ONE_MINUS_SRC_ALPHA,
        );
        gl.useProgram(lineProgram);
        gl.bindVertexArray(lineVao);
        gl.uniformMatrix4fv(uLineMvp, false, mvp);
        gl.drawArrays(gl.LINES, 0, upload.lineVertCount);
        gl.bindVertexArray(null);
      };

      // When occluded + transparent voxels: draw axes first (writing depth) so front voxels blend over them
      if (occludeAxes && isTransparent) {
        draw3DAxesLines(true);
      }

      const n = instanced.visibleCount;
      if (n > 0) {
        const uploadInstanceBuffers = (offData: Float32Array, colData: Float32Array) => {
          if (n > upload.capacity) {
            upload.capacity = n;
            gl.bindBuffer(gl.ARRAY_BUFFER, offsetBuf);
            gl.bufferData(gl.ARRAY_BUFFER, offData, gl.DYNAMIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
            gl.bufferData(gl.ARRAY_BUFFER, colData, gl.DYNAMIC_DRAW);
          } else {
            gl.bindBuffer(gl.ARRAY_BUFFER, offsetBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, offData);
            gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, colData);
          }
        };

        gl.enable(gl.DEPTH_TEST);
        if (isTransparent) {
          const dataChanged =
            upload.instancedRef !== instanced ||
            !upload.isTransparent ||
            upload.zScale !== zScale;
          const dirDot = dirX * upload.dirX + dirY * upload.dirY + dirZ * upload.dirZ;
          const isOrbiting = dragRef.current?.mode === 'orbit';
          // Skip redundant re-sort on zoom/pan (dirDot === 1) or tiny sub-2.5deg orbit steps
          const angleThreshold = isOrbiting ? 0.999 : 0.999999;
          const needsSort = dataChanged || !Number.isFinite(dirDot) || dirDot < angleThreshold;

          if (needsSort) {
            const { sortedOffsets, sortedColors } = sortVoxelsBackToFront(
              instanced.offsets,
              instanced.colors,
              n,
              dirX,
              dirY,
              dirZ,
              zScale,
              sortScratchRef.current,
            );
            uploadInstanceBuffers(sortedOffsets, sortedColors);
            upload.instancedRef = instanced;
            upload.isTransparent = true;
            upload.dirX = dirX;
            upload.dirY = dirY;
            upload.dirZ = dirZ;
            upload.zScale = zScale;
          }

          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(
            gl.SRC_ALPHA,
            gl.ONE_MINUS_SRC_ALPHA,
            gl.ONE,
            gl.ONE_MINUS_SRC_ALPHA,
          );
          gl.depthMask(false);
        } else {
          if (upload.instancedRef !== instanced || upload.isTransparent) {
            uploadInstanceBuffers(instanced.offsets, instanced.colors);
            upload.instancedRef = instanced;
            upload.isTransparent = false;
            upload.dirX = Number.NaN;
            upload.dirY = Number.NaN;
            upload.dirZ = Number.NaN;
            upload.zScale = zScale;
          }

          gl.disable(gl.BLEND);
          gl.depthMask(true);
        }

        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.uniformMatrix4fv(uMvp, false, mvp);
        gl.uniform3f(
          uVoxelScale,
          volume.dxUm * voxelFill,
          volume.dyUm * voxelFill,
          volume.dzUm * zScale * voxelFill,
        );
        gl.uniform1f(uZScale, zScale);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, n);
        gl.bindVertexArray(null);
      }

      // Draw axes after voxels when opaque (depth-tested) or when occlusion is disabled (always on top)
      if (!occludeAxes) {
        draw3DAxesLines(false);
      } else if (!isTransparent) {
        draw3DAxesLines(true);
      }

      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);

      drawAxesOverlay(mvp, cw, ch, dpr, eye, dirX, dirY, dirZ);
      drawGizmo(right, up, dir);
    },
    [
      instanced,
      isTransparent,
      showAxes,
      occludeAxes,
      projection,
      voxelFill,
      zScale,
      volume,
      drawAxesOverlay,
      drawGizmo,
    ],
  );

  renderSceneRef.current = renderScene;

  // Render live frame whenever data, visual settings, or canvas size change
  useEffect(() => {
    scheduleRender();
  }, [renderScene, resizeTick, scheduleRender]);

  // Re-render crisply whenever the 3D canvas container is resized
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setResizeTick((t) => t + 1);
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const handleModalResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect.width;
    const startH = rect.height;
    setIsFullscreen(false);
    setIsResizingModal(true);

    const calcSize = (ev: PointerEvent) => {
      // Modal is centered, so dragging the bottom-right corner grows symmetrically by 2*delta
      const maxW = Math.max(720, window.innerWidth - 16);
      const maxH = Math.max(520, window.innerHeight - 16);
      return {
        w: Math.max(720, Math.min(maxW, Math.round(startW + (ev.clientX - startX) * 2))),
        h: Math.max(520, Math.min(maxH, Math.round(startH + (ev.clientY - startY) * 2))),
      };
    };

    const onMove = (ev: PointerEvent) => setModalSize(calcSize(ev));
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      resizeCleanupRef.current = null;
    };
    const onUp = (ev: PointerEvent) => {
      setModalSize(calcSize(ev));
      setIsResizingModal(false);
      cleanup();
    };
    const onCancel = () => {
      setIsResizingModal(false);
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    resizeCleanupRef.current = cleanup;
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    cleanLabelsRef.current = exportCleanLabels;
    try {
      renderScene(exportTransparentBg);
    } finally {
      cleanLabelsRef.current = false;
    }

    const dpr = window.devicePixelRatio || 1;
    const includeBar = exportIncludeColorbar && colorMode === 'parameter' && volume.count > 0;
    // Colorbar text follows the label size so the whole figure scales together
    const textScale = Math.max(1, labelFontSize / 12);
    const barMarginW = includeBar ? Math.round((70 + 40 * textScale) * dpr) : 0;

    // Composite WebGL2 canvas + 2D axes/labels overlay + optional colorbar into a single PNG
    const outCanvas = document.createElement('canvas');
    outCanvas.width = canvas.width + barMarginW;
    outCanvas.height = canvas.height;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;

    if (!exportTransparentBg) {
      ctx.fillStyle = '#090e18';
      ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    }

    ctx.drawImage(canvas, 0, 0);
    if (showAxes && overlayCanvasRef.current) {
      ctx.drawImage(overlayCanvasRef.current, 0, 0);
    }
    // Restore the on-screen background and (boxed) label style after compositing the export
    if (exportTransparentBg || exportCleanLabels) {
      renderScene(false);
    }

    if (includeBar) {
      const barX = canvas.width + Math.round(14 * dpr);
      const barW = Math.round(18 * dpr);
      const barTop = Math.round(44 * dpr);
      const barH = Math.max(Math.round(80 * dpr), canvas.height - Math.round(88 * dpr));

      // Draw colorbar ramp (top = maxVal, bottom = minVal)
      for (let y = 0; y < barH; y++) {
        const t = 1 - y / Math.max(1, barH - 1);
        const [r, g, b] = sampleColormap(colormap, t);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(barX, barTop + y, barW, 1.5);
      }
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.7)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeRect(barX, barTop, barW, barH);

      const title =
        param === 'shift' ? 'Shift (GHz)' : param === 'fwhm' ? 'FWHM (GHz)' : 'Amplitude';
      const digits = param === 'amplitude' ? 0 : 3;
      const fontSize = Math.round(11 * textScale * dpr);
      ctx.font = `600 ${fontSize}px "JetBrains Mono", Consolas, monospace`;
      ctx.fillStyle = exportTransparentBg ? '#e2e8f0' : '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(title, barX, barTop - Math.round(8 * dpr));

      // Tick labels (max, mid, min)
      const labelX = barX + barW + Math.round(6 * dpr);
      const midVal = (volume.minVal + volume.maxVal) / 2;
      const drawTick = (val: number, y: number) => {
        ctx.textBaseline = 'middle';
        ctx.fillText(val.toFixed(digits), labelX, y);
      };
      drawTick(volume.maxVal, barTop);
      drawTick(midVal, barTop + barH / 2);
      drawTick(volume.minVal, barTop + barH);
    }

    outCanvas.toBlob((blob) => {
      if (blob) {
        triggerBlobDownload(blob, `brillouin_3d_${param}_${colorMode}.png`);
      }
    }, 'image/png');
  };

  // Non-passive wheel zoom (ref-driven, zero React re-renders)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelCameraAnimation();
      const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      const cur = cameraRef.current.distance;
      cameraRef.current.distance = Math.max(20, Math.min(20000, cur * factor));
      scheduleRender();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [scheduleRender, cancelCameraAnimation]);

  const animateCameraTo = useCallback(
    (
      targetYaw: number,
      targetPitch: number,
      opts?: { resetPan?: boolean; targetDistance?: number },
    ) => {
      cancelCameraAnimation();
      const cam = cameraRef.current;
      const startYaw = cam.yaw;
      const startPitch = cam.pitch;
      const startPan: [number, number, number] = [cam.pan[0], cam.pan[1], cam.pan[2]];
      const startDist = cam.distance;
      const endPan: [number, number, number] = opts?.resetPan ? [0, 0, 0] : startPan;
      const endDist = opts?.targetDistance ?? startDist;
      const dYaw = shortestAngleDelta(startYaw, targetYaw);
      const dPitch = targetPitch - startPitch;

      const reduceMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotion) {
        cam.yaw = startYaw + dYaw;
        cam.pitch = targetPitch;
        cam.pan = endPan;
        cam.distance = endDist;
        scheduleRender();
        return;
      }

      const durationMs = 180;
      const t0 = performance.now();
      const step = (now: number) => {
        const rawT = Math.min(1, (now - t0) / durationMs);
        const ease = 1 - Math.pow(1 - rawT, 3);
        cam.yaw = startYaw + dYaw * ease;
        cam.pitch = startPitch + dPitch * ease;
        cam.pan = [
          startPan[0] + (endPan[0] - startPan[0]) * ease,
          startPan[1] + (endPan[1] - startPan[1]) * ease,
          startPan[2] + (endPan[2] - startPan[2]) * ease,
        ];
        cam.distance = startDist + (endDist - startDist) * ease;
        if (rafIdRef.current !== null) {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        renderSceneRef.current(false);
        if (rawT < 1) {
          cameraAnimRef.current = window.requestAnimationFrame(step);
        } else {
          cameraAnimRef.current = null;
        }
      };
      cameraAnimRef.current = window.requestAnimationFrame(step);
    },
    [cancelCameraAnimation, scheduleRender],
  );

  const hitTestGizmo = (clientX: number, clientY: number): GizmoAxisId | null => {
    const gCanvas = gizmoCanvasRef.current;
    if (!gCanvas) return null;
    const rect = gCanvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const cx = GIZMO_CSS_SIZE / 2;
    const cy = GIZMO_CSS_SIZE / 2;
    const { right, up, dir } = computeCameraBasis(cameraRef.current.yaw, cameraRef.current.pitch);

    // Check front-to-back so overlapping handles pick the frontmost axis
    const handles = GIZMO_AXES.map((axis) => {
      const [vx, vy, vz] = axis.vec;
      const sx = vx * right[0] + vy * right[1] + vz * right[2];
      const sy = -(vx * up[0] + vy * up[1] + vz * up[2]);
      const sz = vx * dir[0] + vy * dir[1] + vz * dir[2];
      return {
        axis,
        x: cx + sx * GIZMO_ARM_PX,
        y: cy + sy * GIZMO_ARM_PX,
        depth: sz,
        hitR: axis.positive ? GIZMO_POS_R + 3 : GIZMO_NEG_R + 3,
      };
    }).sort((a, b) => b.depth - a.depth);

    for (const h of handles) {
      if (Math.hypot(mx - h.x, my - h.y) <= h.hitR) {
        return h.axis.id;
      }
    }
    return null;
  };

  const snapToGizmoAxis = (axisId: GizmoAxisId) => {
    const def = GIZMO_AXES.find((a) => a.id === axisId);
    if (!def) return;
    const { dir } = computeCameraBasis(cameraRef.current.yaw, cameraRef.current.pitch);
    const alignment = dir[0] * def.vec[0] + dir[1] * def.vec[1] + dir[2] * def.vec[2];
    // Clicking an already-aligned axis (positive or negative) flips to its opposite side (Blender convention)
    const target =
      alignment > 0.995
        ? GIZMO_AXES.find((a) => a.id === def.opposite) ?? def
        : def;
    animateCameraTo(target.yaw, target.pitch);
  };

  const handleGizmoPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.stopPropagation();
    cancelCameraAnimation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const hitAxis = hitTestGizmo(e.clientX, e.clientY);
    const cam = cameraRef.current;
    gizmoDragRef.current = {
      sx: e.clientX,
      sy: e.clientY,
      yaw: cam.yaw,
      pitch: cam.pitch,
      moved: false,
      hitAxis,
    };
  };

  const handleGizmoPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = gizmoDragRef.current;
    if (d) {
      const dx = e.clientX - d.sx;
      const dy = e.clientY - d.sy;
      if (!d.moved && Math.hypot(dx, dy) > 4) {
        d.moved = true;
      }
      if (d.moved) {
        const cam = cameraRef.current;
        cam.yaw = d.yaw - dx * 0.012;
        cam.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d.pitch + dy * 0.012));
        scheduleRender();
      }
      return;
    }

    const hit = hitTestGizmo(e.clientX, e.clientY);
    const changed = hit !== gizmoHoverRef.current || !gizmoBgHoverRef.current;
    gizmoHoverRef.current = hit;
    gizmoBgHoverRef.current = true;
    e.currentTarget.style.cursor = hit ? 'pointer' : 'grab';
    if (changed) {
      const { right, up, dir } = computeCameraBasis(cameraRef.current.yaw, cameraRef.current.pitch);
      drawGizmo(right, up, dir);
    }
  };

  const handleGizmoPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = gizmoDragRef.current;
    if (!d) return;
    gizmoDragRef.current = null;
    if (!d.moved) {
      const hit = hitTestGizmo(e.clientX, e.clientY) ?? d.hitAxis;
      if (hit) {
        snapToGizmoAxis(hit);
      }
    } else {
      scheduleRender();
    }
  };

  const handleGizmoPointerCancel = () => {
    if (!gizmoDragRef.current) return;
    gizmoDragRef.current = null;
    scheduleRender();
  };

  const handleGizmoPointerLeave = () => {
    if (gizmoDragRef.current) return;
    if (gizmoHoverRef.current !== null || gizmoBgHoverRef.current) {
      gizmoHoverRef.current = null;
      gizmoBgHoverRef.current = false;
      const { right, up, dir } = computeCameraBasis(cameraRef.current.yaw, cameraRef.current.pitch);
      drawGizmo(right, up, dir);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    cancelCameraAnimation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const mode = e.button === 1 || e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    const cam = cameraRef.current;
    dragRef.current = {
      mode,
      sx: e.clientX,
      sy: e.clientY,
      yaw: cam.yaw,
      pitch: cam.pitch,
      pan: [...cam.pan] as [number, number, number],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    const cam = cameraRef.current;
    if (d.mode === 'orbit') {
      cam.yaw = d.yaw - dx * 0.008;
      cam.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d.pitch + dy * 0.008));
    } else {
      const scalePan = cam.distance * 0.0018;
      const { right, up } = computeCameraBasis(cam.yaw, cam.pitch);
      cam.pan = [
        d.pan[0] - dx * scalePan * right[0] + dy * scalePan * up[0],
        d.pan[1] + dy * scalePan * up[1],
        d.pan[2] - dx * scalePan * right[2] + dy * scalePan * up[2],
      ];
    }
    scheduleRender();
  };

  const handlePointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    // Trigger one crisp idle frame for exact final sort & full axis occlusion check
    scheduleRender();
  };

  const resetToIsometric = () => {
    const diag = Math.hypot(volume.sizeXUm, volume.sizeYUm, volume.sizeZUm * zScale);
    const targetDistance = Math.max(60, diag * 1.65);
    animateCameraTo(0.68, 0.45, { resetPan: true, targetDistance });
  };

  const shellStyle: React.CSSProperties | undefined = isFullscreen
    ? { width: '98vw', height: '96vh' }
    : modalSize
      ? { width: modalSize.w, height: modalSize.h }
      : undefined;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="3D Voxel Explorer">
      <div ref={shellRef} className="modal-shell" style={shellStyle}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 15 }}>3D Voxel Explorer</h2>
            <span className="muted mono">
              {slices.length} slices | {instanced.visibleCount.toLocaleString()} /{' '}
              {volume.count.toLocaleString()} voxels
            </span>
          </div>
          <div className="modal-win-controls">
            <button
              type="button"
              className={`modal-win-btn${isFullscreen ? ' active' : ''}`}
              aria-label={isFullscreen ? 'Restore window size' : 'Maximize window'}
              title={isFullscreen ? 'Restore' : 'Maximize'}
              onClick={() => {
                setIsFullscreen((v) => !v);
                setModalSize(null);
              }}
            >
              {isFullscreen ? <IconRestoreWin /> : <IconMaximizeWin />}
            </button>
            <button
              type="button"
              className="modal-win-btn modal-win-close"
              aria-label="Close 3D Explorer"
              title="Close (Esc)"
              onClick={onClose}
            >
              <IconCloseWin />
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div className="modal-canvas-wrap">
            {glError ? (
              <div className="viewer-empty">
                <div style={{ color: '#fca5a5' }}>{glError}</div>
              </div>
            ) : (
              <>
                <canvas
                  ref={canvasRef}
                  style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }}
                  onContextMenu={(e) => e.preventDefault()}
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                />
                <canvas
                  ref={overlayCanvasRef}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none',
                  }}
                />
                <div className="voxel-gizmo-overlay">
                  <div className="voxel-gizmo-stage">
                    <button
                      type="button"
                      className="voxel-gizmo-home"
                      aria-label="Reset to isometric view"
                      title="Reset to isometric view"
                      onClick={resetToIsometric}
                    >
                      <IconHomeIso />
                    </button>
                    <canvas
                      ref={gizmoCanvasRef}
                      className="voxel-gizmo-canvas"
                      aria-label="3D orientation gizmo — click X, Y, or Z to snap view, or drag to orbit"
                      title="Click X, Y, or Z (or opposite dots) to align view; click again to flip; drag to orbit"
                      onContextMenu={(e) => e.preventDefault()}
                      onPointerDown={handleGizmoPointerDown}
                      onPointerMove={handleGizmoPointerMove}
                      onPointerUp={handleGizmoPointerUp}
                      onPointerCancel={handleGizmoPointerCancel}
                      onPointerLeave={handleGizmoPointerLeave}
                    />
                  </div>
                  <div className="voxel-proj-toggle" role="group" aria-label="Projection mode">
                    <button
                      type="button"
                      className={`voxel-proj-btn${projection === 'ortho' ? ' active' : ''}`}
                      aria-pressed={projection === 'ortho'}
                      title="Orthographic projection (parallel rays — exact flat clipping cross-sections)"
                      onClick={() => setProjection('ortho')}
                    >
                      <IconOrthoProj />
                      <span>Ortho</span>
                    </button>
                    <button
                      type="button"
                      className={`voxel-proj-btn${projection === 'perspective' ? ' active' : ''}`}
                      aria-pressed={projection === 'perspective'}
                      title="Perspective projection (realistic depth foreshortening)"
                      onClick={() => setProjection('perspective')}
                    >
                      <IconPerspProj />
                      <span>Perspective</span>
                    </button>
                  </div>
                </div>
              </>
            )}
            <div className="modal-canvas-hint mono">
              Left-drag: orbit | Right/Middle/Shift-drag: pan | Wheel: zoom | Volume:{' '}
              {volume.sizeXUm.toFixed(0)} × {volume.sizeYUm.toFixed(0)} ×{' '}
              {volume.sizeZUm.toFixed(0)} µm
            </div>
          </div>

          <aside className="modal-controls">
            <div>
              <div className="panel-title">Parameter &amp; Color</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <select
                  aria-label="3D Parameter"
                  value={param}
                  onChange={(e) => setParam(e.target.value as ParameterKey)}
                >
                  <option value="shift">Shift (GHz)</option>
                  <option value="fwhm">FWHM (GHz)</option>
                  <option value="amplitude">Amplitude (a.u.)</option>
                </select>

                <div className="segmented">
                  <button
                    type="button"
                    className={colorMode === 'parameter' ? 'active' : ''}
                    onClick={() => setColorMode('parameter')}
                  >
                    By Parameter
                  </button>
                  <button
                    type="button"
                    className={colorMode === 'region' ? 'active' : ''}
                    onClick={() => setColorMode('region')}
                  >
                    By Region
                  </button>
                </div>

                {colorMode === 'parameter' && (
                  <>
                    <select
                      aria-label="3D Colormap"
                      value={colormap}
                      onChange={(e) => setColormap(e.target.value as ColormapName)}
                    >
                      {COLORMAP_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <div
                      className="colorbar"
                      style={{ background: colormapCssGradient(colormap) }}
                    />
                    <div className="colorbar-labels">
                      <span>{volume.minVal.toFixed(param === 'amplitude' ? 0 : 3)}</span>
                      <span>{volume.maxVal.toFixed(param === 'amplitude' ? 0 : 3)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Segmented Regions</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showFg}
                    onChange={(e) => setShowFg(e.target.checked)}
                  />
                  <span className="legend-dot" style={{ background: 'var(--fg-color)' }} />
                  Foreground
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showBg}
                    onChange={(e) => setShowBg(e.target.checked)}
                  />
                  <span className="legend-dot" style={{ background: 'var(--bg-color)' }} />
                  Background
                </label>
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Geometry &amp; Transparency</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span className="muted">Voxel opacity (alpha)</span>
                    <span className="mono">{Math.round(alpha * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Voxel opacity"
                    min={5}
                    max={100}
                    value={Math.round(alpha * 100)}
                    onChange={(e) => setAlpha(Number(e.target.value) / 100)}
                  />
                </div>

                <label className="check-row" title="Makes low-value background voxels more transparent so high-value internal structures stand out">
                  <input
                    type="checkbox"
                    checked={valueWeightedAlpha}
                    onChange={(e) => setValueWeightedAlpha(e.target.checked)}
                  />
                  Transparent
                </label>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span className="muted">Voxel size</span>
                    <span className="mono">{Math.round(voxelFill * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={100}
                    value={Math.round(voxelFill * 100)}
                    onChange={(e) => setVoxelFill(Number(e.target.value) / 100)}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span className="muted">Z scale</span>
                    <span className="mono">{zScale.toFixed(1)}×</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={300}
                    value={Math.round(zScale * 100)}
                    onChange={(e) => setZScale(Number(e.target.value) / 100)}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span className="muted">Threshold</span>
                    <span className="mono">
                      {!cutoffInfo.active
                        ? 'Off'
                        : `${cutoffInfo.keepHigher ? '≥' : '≤'} ${cutoffInfo.threshold.toFixed(
                            param === 'amplitude' ? 0 : 3,
                          )}`}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Symmetric threshold"
                    title="Double-click to reset to 0"
                    min={-95}
                    max={95}
                    value={valueCutoffPct}
                    onChange={(e) => {
                      setValueCutoffPct(Number(e.target.value));
                      setConfirmApply2D(false);
                    }}
                    onDoubleClick={() => {
                      setValueCutoffPct(0);
                      setConfirmApply2D(false);
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>← Keep low</span>
                    <span
                      style={{ cursor: 'pointer' }}
                      title="Click to reset to 0"
                      onClick={() => {
                        setValueCutoffPct(0);
                        setConfirmApply2D(false);
                      }}
                    >
                      0
                    </span>
                    <span>Keep high →</span>
                  </div>
                </div>

                {!confirmApply2D ? (
                  <button
                    type="button"
                    className="small"
                    disabled={!cutoffInfo.active}
                    title="Replace 2D segmentation across all slices using this 3D value cutoff"
                    onClick={() => setConfirmApply2D(true)}
                  >
                    Apply cutoff to 2D segmentation…
                  </button>
                ) : (
                  <div className="error-banner" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                    <div style={{ fontSize: 11 }}>
                      <strong>Warning:</strong> This will replace the current 2D segmentation on all{' '}
                      {slices.length} slices with{' '}
                      <span className="mono">
                        {param} {cutoffInfo.keepHigher ? '≥' : '≤'}{' '}
                        {cutoffInfo.threshold.toFixed(param === 'amplitude' ? 0 : 3)}
                      </span>
                      .
                    </div>
                    <label className="check-row" style={{ fontSize: 11 }}>
                      <input
                        type="checkbox"
                        checked={applyFillRemainingBg}
                        onChange={(e) => setApplyFillRemainingBg(e.target.checked)}
                      />
                      Rest of each slice is Background (untick to leave it unselected)
                    </label>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="danger small"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setConfirmApply2D(false);
                          onApplyCutoffTo2D(
                            param,
                            cutoffInfo.threshold,
                            cutoffInfo.keepHigher,
                            applyFillRemainingBg,
                          );
                        }}
                      >
                        Replace &amp; Apply
                      </button>
                      <button
                        type="button"
                        className="small"
                        onClick={() => setConfirmApply2D(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={useStageOffset}
                    onChange={(e) => setUseStageOffset(e.target.checked)}
                  />
                  Align by stage XY (Xabs, Yabs)
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showAxes}
                    onChange={(e) => setShowAxes(e.target.checked)}
                  />
                  Show 3D axes
                </label>

                <label className="check-row" style={{ opacity: showAxes ? 1 : 0.5 }}>
                  <input
                    type="checkbox"
                    checked={occludeAxes}
                    disabled={!showAxes}
                    onChange={(e) => setOccludeAxes(e.target.checked)}
                  />
                  Occlude axes behind voxels
                </label>

                <label className="check-row" style={{ opacity: showAxes ? 1 : 0.5 }}>
                  <input
                    type="checkbox"
                    checked={showDimensionLabels}
                    disabled={!showAxes}
                    onChange={(e) => setShowDimensionLabels(e.target.checked)}
                  />
                  Label dimensions (µm)
                </label>

                <div style={{ opacity: showAxes ? 1 : 0.5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                    <span className="muted">Label size</span>
                    <span className="mono">{labelFontSize} px</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={36}
                    step={1}
                    value={labelFontSize}
                    disabled={!showAxes}
                    aria-label="Axis label font size"
                    onChange={(e) => setLabelFontSize(Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                </div>
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">
                <span>Clipping Planes</span>
                {(clipX[0] > 0 ||
                  clipX[1] < 100 ||
                  clipY[0] > 0 ||
                  clipY[1] < 100 ||
                  clipZ[0] > 0 ||
                  clipZ[1] < 100) && (
                  <button
                    type="button"
                    className="small"
                    style={{ fontSize: 10, padding: '1px 6px', textTransform: 'none' }}
                    onClick={() => {
                      setClipX([0, 100]);
                      setClipY([0, 100]);
                      setClipZ([0, 100]);
                    }}
                  >
                    Reset
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {(
                  [
                    ['X clip', clipX, setClipX, '#f87171'],
                    ['Y clip', clipY, setClipY, '#4ade80'],
                    ['Z clip', clipZ, setClipZ, '#38bdf8'],
                  ] as const
                ).map(([label, range, setter, color]) => {
                  const active = range[0] > 0 || range[1] < 100;
                  return (
                    <div key={label}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 }}>
                        <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <span className="legend-dot" style={{ background: color, width: 7, height: 7 }} />
                          {label}
                        </span>
                        <span className="mono">
                          {active ? `${range[0]}% – ${range[1]}%` : 'Off'}
                        </span>
                      </div>
                      <DualRangeSlider
                        label={label}
                        value={range}
                        accentColor={color}
                        onChange={setter}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Export View</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={exportTransparentBg}
                    onChange={(e) => setExportTransparentBg(e.target.checked)}
                  />
                  Transparent background
                </label>
                <label className="check-row" style={{ opacity: colorMode === 'parameter' ? 1 : 0.5 }}>
                  <input
                    type="checkbox"
                    checked={exportIncludeColorbar}
                    disabled={colorMode !== 'parameter'}
                    onChange={(e) => setExportIncludeColorbar(e.target.checked)}
                  />
                  Include colorbar in PNG
                </label>
                <label
                  className="check-row"
                  style={{ opacity: showAxes ? 1 : 0.5 }}
                  title="Draws the axis labels as plain coloured text without the dark box and border"
                >
                  <input
                    type="checkbox"
                    checked={exportCleanLabels}
                    disabled={!showAxes}
                    onChange={(e) => setExportCleanLabels(e.target.checked)}
                  />
                  Clean labels (no box)
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={Boolean(glError) || instanced.visibleCount === 0}
                  onClick={handleExportPng}
                >
                  Export current view (PNG)
                </button>
              </div>
            </div>
          </aside>
        </div>

        <div
          role="separator"
          aria-label="Resize 3D Explorer modal"
          title="Drag corner to resize 3D Explorer (double-click to reset)"
          className={`corner-resize-handle${isResizingModal ? ' dragging' : ''}`}
          onPointerDown={handleModalResizePointerDown}
          onDoubleClick={() => {
            setIsFullscreen(false);
            setModalSize(null);
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path
              d="M12 3L3 12M12 7L7 12M12 11L11 12"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
};
