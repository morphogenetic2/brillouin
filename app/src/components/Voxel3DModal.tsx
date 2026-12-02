import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COLORMAP_OPTIONS, colormapCssGradient, sampleColormap } from '../core/colormaps';
import { RegionCode, type ColormapName, type ParameterKey } from '../core/types';
import {
  buildVoxelVolume,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  projectWorldToScreen,
  type VoxelSliceInput,
} from '../core/voxel3d';
import { triggerBlobDownload } from '../utils/canvasExports';

interface Voxel3DModalProps {
  slices: readonly VoxelSliceInput[];
  initialColormap: ColormapName;
  onApplyCutoffTo2D: (param: ParameterKey, threshold: number, keepHigher: boolean) => void;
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

out vec4 vColor;
out vec3 vNormal;

void main() {
  vec3 worldPos = aPos * uVoxelScale + aOffset;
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
  const [showEx, setShowEx] = useState(true);
  const [voxelFill, setVoxelFill] = useState(1.0); // 0.4..1.0 (1.0 = touching)
  const [alpha, setAlpha] = useState(1.0); // 0.05..1.0
  const [valueWeightedAlpha, setValueWeightedAlpha] = useState(true);
  const [zScale, setZScale] = useState(1.0); // 0.2..3.0
  // Symmetric cutoff: -95..+95 (0 = off; >0 removes lower values / keeps >= T; <0 removes higher values / keeps <= T)
  const [valueCutoffPct, setValueCutoffPct] = useState(0);
  const [confirmApply2D, setConfirmApply2D] = useState(false);
  // Symmetric clipping planes: -95..+95 (0 = off; >0 removes low side; <0 removes high side)
  const [clipX, setClipX] = useState(0);
  const [clipY, setClipY] = useState(0);
  const [clipZ, setClipZ] = useState(0);
  const [useStageOffset, setUseStageOffset] = useState(false);
  const [showAxes, setShowAxes] = useState(true);
  const [occludeAxes, setOccludeAxes] = useState(true);
  const [showDimensionLabels, setShowDimensionLabels] = useState(true);
  const [exportTransparentBg, setExportTransparentBg] = useState(true);
  const [exportIncludeColorbar, setExportIncludeColorbar] = useState(true);
  const [glError, setGlError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [isResizingModal, setIsResizingModal] = useState(false);
  const [resizeTick, setResizeTick] = useState(0);
  const shellRef = useRef<HTMLDivElement | null>(null);

  // Camera state: spherical orbit around target
  const [yaw, setYaw] = useState(0.68);
  const [pitch, setPitch] = useState(0.45);
  const [distance, setDistance] = useState(340);
  const [pan, setPan] = useState<[number, number, number]>([0, 0, 0]);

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

  const volume = useMemo(
    () => buildVoxelVolume(slices, param, useStageOffset),
    [slices, param, useStageOffset],
  );

  // Set sensible default camera distance when volume size changes
  useEffect(() => {
    const diag = Math.hypot(volume.sizeXUm, volume.sizeYUm, volume.sizeZUm * zScale);
    if (diag > 0) {
      setDistance(Math.max(60, diag * 1.65));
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

  // Filter & build base instance arrays (RGBA colors including per-voxel alpha)
  const instanced = useMemo(() => {
    const { count, positions, normCoords, values, regions, minVal, maxVal } = volume;
    if (count === 0) {
      return { visibleCount: 0, offsets: new Float32Array(0), colors: new Float32Array(0) };
    }
    const span = maxVal > minVal ? maxVal - minVal : 1;
    const xMinCut = clipX > 0 ? clipX / 100 - 1e-4 : -1;
    const xMaxCut = clipX < 0 ? 1 - Math.abs(clipX) / 100 + 1e-4 : 2;
    const yMinCut = clipY > 0 ? clipY / 100 - 1e-4 : -1;
    const yMaxCut = clipY < 0 ? 1 - Math.abs(clipY) / 100 + 1e-4 : 2;
    const zMinCut = clipZ > 0 ? clipZ / 100 - 1e-4 : -1;
    const zMaxCut = clipZ < 0 ? 1 - Math.abs(clipZ) / 100 + 1e-4 : 2;

    const offsetsArr: number[] = [];
    const colorsArr: number[] = [];

    for (let k = 0; k < count; k++) {
      const reg = regions[k]!;
      if (reg === RegionCode.Foreground && !showFg) continue;
      if (reg === RegionCode.Background && !showBg) continue;
      if (reg === RegionCode.Excluded && !showEx) continue;

      const nx = normCoords[k * 3]!;
      const ny = normCoords[k * 3 + 1]!;
      const nz = normCoords[k * 3 + 2]!;
      if (nx < xMinCut || nx > xMaxCut) continue;
      if (ny < yMinCut || ny > yMaxCut) continue;
      if (nz < zMinCut || nz > zMaxCut) continue;

      const v = values[k]!;
      if (cutoffInfo.active) {
        if (cutoffInfo.keepHigher ? v < cutoffInfo.threshold : v > cutoffInfo.threshold) continue;
      }

      offsetsArr.push(positions[k * 3]!, positions[k * 3 + 1]!, positions[k * 3 + 2]! * zScale);

      const t = Math.max(0, Math.min(1, (v - minVal) / span));
      // Value-weighted alpha makes low-value background much more see-through than high-value cores
      const voxelAlpha = valueWeightedAlpha ? Math.max(0.02, alpha * (0.04 + 0.96 * t * t)) : alpha;

      if (colorMode === 'region') {
        if (reg === RegionCode.Foreground) colorsArr.push(0.13, 0.77, 0.37, voxelAlpha);
        else if (reg === RegionCode.Background) colorsArr.push(0.23, 0.51, 0.96, voxelAlpha);
        else colorsArr.push(0.96, 0.62, 0.04, voxelAlpha);
      } else {
        const [r, g, b] = sampleColormap(colormap, t);
        colorsArr.push(r / 255, g / 255, b / 255, voxelAlpha);
      }
    }

    return {
      visibleCount: offsetsArr.length / 3,
      offsets: new Float32Array(offsetsArr),
      colors: new Float32Array(colorsArr),
    };
  }, [
    volume,
    showFg,
    showBg,
    showEx,
    clipX,
    clipY,
    clipZ,
    cutoffInfo,
    zScale,
    colorMode,
    colormap,
    alpha,
    valueWeightedAlpha,
  ]);

  // Initialize WebGL2 once (alpha: true + preserveDrawingBuffer: true for clean PNG export)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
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

      // Returns true if any visible voxel sits strictly closer to the camera
      // and projects over the given screen-space rectangle [x0..x1] x [y0..y1]
      const isOccludedByVoxels = (
        worldPt: [number, number, number],
        sx0: number,
        sy0: number,
        sx1: number,
        sy1: number,
      ): boolean => {
        if (!occludeAxes || instanced.visibleCount === 0) return false;
        // View-space depth along eye -> target (-dir): larger dot(pt, dir) is closer to camera
        const ptDepth = worldPt[0] * dirX + worldPt[1] * dirY + worldPt[2] * dirZ;
        const voxelRadius = Math.max(volume.dxUm, volume.dyUm, volume.dzUm * zScale) * voxelFill * 0.55;
        const distToPt = Math.hypot(
          worldPt[0] - eye[0],
          worldPt[1] - eye[1],
          worldPt[2] - eye[2],
        );
        const approxPxRad = (voxelRadius / Math.max(10, distToPt)) * ch * 1.1;

        const offsets = instanced.offsets;
        const n = instanced.visibleCount;
        for (let i = 0; i < n; i++) {
          const vx = offsets[i * 3]!;
          const vy = offsets[i * 3 + 1]!;
          const vz = offsets[i * 3 + 2]!;
          const vDepth = vx * dirX + vy * dirY + vz * dirZ;
          if (vDepth <= ptDepth + voxelRadius * 0.35) continue;
          const sp = proj(vx, vy, vz);
          if (!sp) continue;
          if (
            sp.x + approxPxRad >= sx0 &&
            sp.x - approxPxRad <= sx1 &&
            sp.y + approxPxRad >= sy0 &&
            sp.y - approxPxRad <= sy1
          ) {
            return true;
          }
        }
        return false;
      };

      const origin = proj(-hx, -hy, -hz);
      const xWorld: [number, number, number] = [hx, -hy, -hz];
      const yWorld: [number, number, number] = [-hx, hy, -hz];
      const zWorld: [number, number, number] = [-hx, -hy, hz];
      const xEnd = proj(xWorld[0], xWorld[1], xWorld[2]);
      const yEnd = proj(yWorld[0], yWorld[1], yWorld[2]);
      const zEnd = proj(zWorld[0], zWorld[1], zWorld[2]);

      const drawAxisTip = (
        p0: { x: number; y: number } | null,
        p1: { x: number; y: number } | null,
        tipWorld: [number, number, number],
        color: string,
        label: string,
      ) => {
        if (!p0 || !p1) return;

        // Arrowhead at tip (occluded if a voxel is in front of the tip)
        const head = 7 * dpr;
        if (!isOccludedByVoxels(tipWorld, p1.x - head, p1.y - head, p1.x + head, p1.y + head)) {
          const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p1.x - head * Math.cos(ang - 0.45), p1.y - head * Math.sin(ang - 0.45));
          ctx.lineTo(p1.x - head * Math.cos(ang + 0.45), p1.y - head * Math.sin(ang + 0.45));
          ctx.closePath();
          ctx.fill();
        }

        // Place label cleanly past the arrowhead tip
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;

        const fontSize = Math.round(12 * dpr);
        ctx.font = `600 ${fontSize}px "JetBrains Mono", Consolas, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const metrics = ctx.measureText(label);
        const padX = 5 * dpr;
        const padY = 3 * dpr;
        const boxW = metrics.width + padX * 2;
        const boxH = fontSize + padY * 2;

        const tipOffset = Math.abs(ux) * (boxW / 2) + Math.abs(uy) * (boxH / 2) + 8 * dpr;
        const lx = Math.max(boxW / 2 + 4, Math.min(cw - boxW / 2 - 4, p1.x + ux * tipOffset));
        const ly = Math.max(boxH / 2 + 4, Math.min(ch - boxH / 2 - 4, p1.y + uy * tipOffset));

        // Occlude label when a closer voxel sits over its screen box
        if (
          isOccludedByVoxels(
            tipWorld,
            lx - boxW / 2,
            ly - boxH / 2,
            lx + boxW / 2,
            ly + boxH / 2,
          )
        ) {
          return;
        }

        ctx.fillStyle = 'rgba(9, 14, 24, 0.85)';
        ctx.fillRect(lx - boxW / 2, ly - boxH / 2, boxW, boxH);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, dpr);
        ctx.strokeRect(lx - boxW / 2, ly - boxH / 2, boxW, boxH);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(label, lx, ly);
      };

      const xText = showDimensionLabels ? `X: ${volume.sizeXUm.toFixed(1)} µm` : 'X';
      const yText = showDimensionLabels ? `Y: ${volume.sizeYUm.toFixed(1)} µm` : 'Y';
      const zText = showDimensionLabels ? `Z: ${volume.sizeZUm.toFixed(1)} µm` : 'Z';

      drawAxisTip(origin, xEnd, xWorld, '#f87171', xText);
      drawAxisTip(origin, yEnd, yWorld, '#4ade80', yText);
      drawAxisTip(origin, zEnd, zWorld, '#38bdf8', zText);
    },
    [showAxes, occludeAxes, showDimensionLabels, volume, zScale, instanced, voxelFill],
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

      const cosP = Math.cos(pitch);
      const dirX = cosP * Math.sin(yaw);
      const dirY = Math.sin(pitch);
      const dirZ = cosP * Math.cos(yaw);
      const eye: [number, number, number] = [
        pan[0] + distance * dirX,
        pan[1] + distance * dirY,
        pan[2] + distance * dirZ,
      ];

      const proj = mat4Perspective(
        (42 * Math.PI) / 180,
        cw / ch,
        0.5,
        Math.max(5000, distance * 10),
      );
      const view = mat4LookAt(eye, pan, [0, 1, 0]);
      const mvp = mat4Multiply(proj, view);

      const draw3DAxesLines = (depthTest: boolean) => {
        if (!showAxes || volume.count === 0) return;
        const hx = volume.sizeXUm / 2;
        const hy = volume.sizeYUm / 2;
        const hz = (volume.sizeZUm * zScale) / 2;

        const verts: number[] = [];
        const pushSeg = (
          a: [number, number, number],
          b: [number, number, number],
          c: [number, number, number, number],
        ) => {
          verts.push(a[0], a[1], a[2], c[0], c[1], c[2], c[3]);
          verts.push(b[0], b[1], b[2], c[0], c[1], c[2], c[3]);
        };

        // Remaining 9 bounding-box edges in subtle slate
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

        // Primary X, Y, Z axes from (-hx, -hy, -hz)
        pushSeg([-hx, -hy, -hz], [hx, -hy, -hz], [0.97, 0.44, 0.44, 1.0]);
        pushSeg([-hx, -hy, -hz], [-hx, hy, -hz], [0.29, 0.87, 0.5, 1.0]);
        pushSeg([-hx, -hy, -hz], [-hx, -hy, hz], [0.22, 0.74, 0.97, 1.0]);

        const data = new Float32Array(verts);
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
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        gl.uniformMatrix4fv(uLineMvp, false, mvp);
        gl.drawArrays(gl.LINES, 0, data.length / 7);
        gl.bindVertexArray(null);
      };

      // When occluded + transparent voxels: draw axes first (writing depth) so front voxels blend over them
      if (occludeAxes && isTransparent) {
        draw3DAxesLines(true);
      }

      const n = instanced.visibleCount;
      if (n > 0) {
        gl.enable(gl.DEPTH_TEST);
        if (isTransparent) {
          const order = new Int32Array(n);
          const depths = new Float32Array(n);
          const srcOff = instanced.offsets;
          for (let i = 0; i < n; i++) {
            order[i] = i;
            depths[i] =
              srcOff[i * 3]! * dirX + srcOff[i * 3 + 1]! * dirY + srcOff[i * 3 + 2]! * dirZ;
          }
          order.sort((a, b) => depths[a]! - depths[b]!);

          const sortedOff = new Float32Array(n * 3);
          const sortedCol = new Float32Array(n * 4);
          const srcCol = instanced.colors;
          for (let i = 0; i < n; i++) {
            const idx = order[i]!;
            sortedOff[i * 3] = srcOff[idx * 3]!;
            sortedOff[i * 3 + 1] = srcOff[idx * 3 + 1]!;
            sortedOff[i * 3 + 2] = srcOff[idx * 3 + 2]!;
            sortedCol[i * 4] = srcCol[idx * 4]!;
            sortedCol[i * 4 + 1] = srcCol[idx * 4 + 1]!;
            sortedCol[i * 4 + 2] = srcCol[idx * 4 + 2]!;
            sortedCol[i * 4 + 3] = srcCol[idx * 4 + 3]!;
          }

          gl.bindBuffer(gl.ARRAY_BUFFER, offsetBuf);
          gl.bufferData(gl.ARRAY_BUFFER, sortedOff, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
          gl.bufferData(gl.ARRAY_BUFFER, sortedCol, gl.DYNAMIC_DRAW);

          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(
            gl.SRC_ALPHA,
            gl.ONE_MINUS_SRC_ALPHA,
            gl.ONE,
            gl.ONE_MINUS_SRC_ALPHA,
          );
          gl.depthMask(false);
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, offsetBuf);
          gl.bufferData(gl.ARRAY_BUFFER, instanced.offsets, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
          gl.bufferData(gl.ARRAY_BUFFER, instanced.colors, gl.DYNAMIC_DRAW);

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
      gl.finish();

      drawAxesOverlay(mvp, cw, ch, dpr, eye, dirX, dirY, dirZ);
    },
    [
      instanced,
      isTransparent,
      showAxes,
      occludeAxes,
      yaw,
      pitch,
      distance,
      pan,
      voxelFill,
      zScale,
      volume,
      drawAxesOverlay,
    ],
  );

  // Render live frame
  useEffect(() => {
    renderScene(false);
  }, [renderScene, resizeTick]);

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
    renderScene(exportTransparentBg);

    const dpr = window.devicePixelRatio || 1;
    const includeBar = exportIncludeColorbar && colorMode === 'parameter' && volume.count > 0;
    const barMarginW = includeBar ? Math.round(110 * dpr) : 0;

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
      const fontSize = Math.round(11 * dpr);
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
      if (exportTransparentBg) renderScene(false);
    }, 'image/png');
  };

  // Non-passive wheel zoom
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      setDistance((d) => Math.max(20, Math.min(4000, d * factor)));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const mode = e.button === 1 || e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    dragRef.current = {
      mode,
      sx: e.clientX,
      sy: e.clientY,
      yaw,
      pitch,
      pan: [...pan] as [number, number, number],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (d.mode === 'orbit') {
      setYaw(d.yaw - dx * 0.008);
      setPitch(Math.max(-1.5, Math.min(1.5, d.pitch + dy * 0.008)));
    } else {
      const scalePan = distance * 0.0018;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      setPan([
        d.pan[0] - dx * scalePan * rightX,
        d.pan[1] + dy * scalePan,
        d.pan[2] - dx * scalePan * rightZ,
      ]);
    }
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const resetCamera = (preset: 'iso' | 'xy' | 'xz' | 'yz') => {
    setPan([0, 0, 0]);
    const diag = Math.hypot(volume.sizeXUm, volume.sizeYUm, volume.sizeZUm * zScale);
    setDistance(Math.max(60, diag * 1.65));
    if (preset === 'iso') {
      setYaw(0.68);
      setPitch(0.45);
    } else if (preset === 'xy') {
      setYaw(0);
      setPitch(0);
    } else if (preset === 'xz') {
      setYaw(0);
      setPitch(1.48);
    } else {
      setYaw(Math.PI / 2);
      setPitch(0);
    }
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
          <div className="btn-row">
            <button type="button" className="small" onClick={() => resetCamera('iso')}>
              Iso
            </button>
            <button type="button" className="small" onClick={() => resetCamera('xy')}>
              XY
            </button>
            <button type="button" className="small" onClick={() => resetCamera('xz')}>
              XZ
            </button>
            <button type="button" className="small" onClick={() => resetCamera('yz')}>
              YZ
            </button>
            <button
              type="button"
              className={`small${isFullscreen ? ' active' : ''}`}
              title={isFullscreen ? 'Restore default modal size' : 'Expand to full window'}
              onClick={() => {
                setIsFullscreen((v) => !v);
                setModalSize(null);
              }}
            >
              {isFullscreen ? 'Restore' : 'Full screen'}
            </button>
            <button
              type="button"
              className="danger small"
              aria-label="Close 3D Explorer"
              onClick={onClose}
            >
              × Close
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
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showEx}
                    onChange={(e) => setShowEx(e.target.checked)}
                  />
                  <span className="legend-dot" style={{ background: 'var(--ex-color)' }} />
                  Excluded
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
                  Value-weighted transparency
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
                    <span className="muted">Value cutoff</span>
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
                    aria-label="Symmetric value cutoff"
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
                    <div className="btn-row">
                      <button
                        type="button"
                        className="danger small"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setConfirmApply2D(false);
                          onApplyCutoffTo2D(param, cutoffInfo.threshold, cutoffInfo.keepHigher);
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
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Clipping Planes</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(
                  [
                    ['X clip', clipX, setClipX],
                    ['Y clip', clipY, setClipY],
                    ['Z clip', clipZ, setClipZ],
                  ] as const
                ).map(([label, val, setter]) => (
                  <div key={label}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                      <span className="muted">{label}</span>
                      <span className="mono">
                        {val === 0
                          ? 'Off'
                          : val > 0
                            ? `≥ ${val}%`
                            : `≤ ${100 - Math.abs(val)}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label={label}
                      title="Double-click to reset to 0"
                      min={-95}
                      max={95}
                      value={val}
                      onChange={(e) => setter(Number(e.target.value))}
                      onDoubleClick={() => setter(0)}
                    />
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 10,
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span>← Cut high</span>
                      <span
                        style={{ cursor: 'pointer' }}
                        title="Click to reset to 0"
                        onClick={() => setter(0)}
                      >
                        0
                      </span>
                      <span>Cut low →</span>
                    </div>
                  </div>
                ))}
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
