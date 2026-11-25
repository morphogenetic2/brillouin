import { RegionCode, type GridGeometry, type MaskOp, type ParameterKey } from './types';

export interface VoxelSliceInput {
  id: string;
  xAbs: number | null;
  yAbs: number | null;
  zAbs: number | null;
  stepMm: number;
  xValuesMm: readonly number[];
  yValuesMm: readonly number[];
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  maps: Record<ParameterKey, Float64Array>;
}

export interface VoxelVolumeData {
  count: number;
  /** Centered physical positions in µm: [x0, y0, z0, x1, y1, z1, ...] */
  positions: Float32Array;
  /** Normalized [0..1] coordinates along X, Y, Z for clipping planes: [nx, ny, nz, ...] */
  normCoords: Float32Array;
  /** Parameter value per voxel */
  values: Float32Array;
  /** RegionCode per voxel (0=BG, 1=FG, 2=Excluded) */
  regions: Uint8Array;
  /** Voxel physical size in µm */
  dxUm: number;
  dyUm: number;
  dzUm: number;
  /** Physical bounding size in µm */
  sizeXUm: number;
  sizeYUm: number;
  sizeZUm: number;
  minVal: number;
  maxVal: number;
}

/**
 * Builds a centered physical 3D voxel dataset from loaded z-stack slices
 * for a chosen Brillouin parameter. Omits NoData and non-finite cells.
 */
export function buildVoxelVolume(
  slices: readonly VoxelSliceInput[],
  param: ParameterKey,
  useStageOffset: boolean,
): VoxelVolumeData {
  const validSlices = slices
    .filter((s) => s.geom !== null)
    .slice()
    .sort((a, b) => (a.zAbs ?? 0) - (b.zAbs ?? 0));

  if (validSlices.length === 0) {
    return {
      count: 0,
      positions: new Float32Array(0),
      normCoords: new Float32Array(0),
      values: new Float32Array(0),
      regions: new Uint8Array(0),
      dxUm: 6,
      dyUm: 6,
      dzUm: 20,
      sizeXUm: 0,
      sizeYUm: 0,
      sizeZUm: 0,
      minVal: 0,
      maxVal: 1,
    };
  }

  // Compute physical XY step (µm)
  const stepCandidates = validSlices
    .map((s) => s.stepMm * 1000)
    .filter((v) => Number.isFinite(v) && v > 0);
  const dxUm = stepCandidates.length > 0 ? stepCandidates[0]! : 6;
  const dyUm = dxUm;

  // Compute physical Z step (µm) from median positive diff of unique sorted Zabs
  const zVals = Array.from(
    new Set(validSlices.map((s, idx) => (s.zAbs !== null ? s.zAbs : idx * dxUm))),
  ).sort((a, b) => a - b);
  const zDiffs: number[] = [];
  for (let i = 1; i < zVals.length; i++) {
    const d = zVals[i]! - zVals[i - 1]!;
    if (d > 1e-6) zDiffs.push(d);
  }
  zDiffs.sort((a, b) => a - b);
  const dzUm = zDiffs.length > 0 ? zDiffs[Math.floor(zDiffs.length / 2)]! : dxUm;

  // Reference stage origin for optional stage alignment
  const refXAbs = validSlices[0]!.xAbs ?? 0;
  const refYAbs = validSlices[0]!.yAbs ?? 0;

  // First pass: collect raw voxel coordinates & bounds
  const rawX: number[] = [];
  const rawY: number[] = [];
  const rawZ: number[] = [];
  const rawV: number[] = [];
  const rawR: number[] = [];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;

  for (let sIdx = 0; sIdx < validSlices.length; sIdx++) {
    const s = validSlices[sIdx]!;
    const geom = s.geom!;
    const data = s.maps[param];
    const regs = s.regions;
    const zUm = s.zAbs !== null ? s.zAbs : sIdx * dzUm;
    const stageDx = useStageOffset && s.xAbs !== null ? s.xAbs - refXAbs : 0;
    const stageDy = useStageOffset && s.yAbs !== null ? s.yAbs - refYAbs : 0;

    const x0 = (s.xValuesMm[0] ?? 0) * 1000;
    const y0 = (s.yValuesMm[0] ?? 0) * 1000;
    const stepUm = s.stepMm > 0 ? s.stepMm * 1000 : dxUm;

    for (let j = 0; j < geom.ny; j++) {
      const yUm = (j < s.yValuesMm.length ? s.yValuesMm[j]! * 1000 : y0 + j * stepUm) + stageDy;
      for (let i = 0; i < geom.nx; i++) {
        const idx = j * geom.N + i;
        const reg = regs ? regs[idx]! : RegionCode.Background;
        if (reg === RegionCode.NoData) continue;
        const v = data[idx]!;
        if (!Number.isFinite(v)) continue;

        const xUm = (i < s.xValuesMm.length ? s.xValuesMm[i]! * 1000 : x0 + i * stepUm) + stageDx;

        rawX.push(xUm);
        rawY.push(yUm);
        rawZ.push(zUm);
        rawV.push(v);
        rawR.push(reg);

        if (xUm < minX) minX = xUm;
        if (xUm > maxX) maxX = xUm;
        if (yUm < minY) minY = yUm;
        if (yUm > maxY) maxY = yUm;
        if (zUm < minZ) minZ = zUm;
        if (zUm > maxZ) maxZ = zUm;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
  }

  const count = rawV.length;
  if (count === 0) {
    return {
      count: 0,
      positions: new Float32Array(0),
      normCoords: new Float32Array(0),
      values: new Float32Array(0),
      regions: new Uint8Array(0),
      dxUm,
      dyUm,
      dzUm,
      sizeXUm: 0,
      sizeYUm: 0,
      sizeZUm: 0,
      minVal: 0,
      maxVal: 1,
    };
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const spanZ = Math.max(1e-6, maxZ - minZ);

  const positions = new Float32Array(count * 3);
  const normCoords = new Float32Array(count * 3);
  const values = new Float32Array(count);
  const regions = new Uint8Array(count);

  for (let k = 0; k < count; k++) {
    const x = rawX[k]!;
    const y = rawY[k]!;
    const z = rawZ[k]!;
    positions[k * 3] = x - cx;
    // Flip Y so top-left of 2D map corresponds to +Y up in 3D view
    positions[k * 3 + 1] = -(y - cy);
    positions[k * 3 + 2] = z - cz;

    normCoords[k * 3] = (x - minX) / spanX;
    normCoords[k * 3 + 1] = (y - minY) / spanY;
    normCoords[k * 3 + 2] = (z - minZ) / spanZ;

    values[k] = rawV[k]!;
    regions[k] = rawR[k]!;
  }

  return {
    count,
    positions,
    normCoords,
    values,
    regions,
    dxUm,
    dyUm,
    dzUm,
    sizeXUm: maxX - minX + dxUm,
    sizeYUm: maxY - minY + dyUm,
    sizeZUm: maxZ - minZ + dzUm,
    minVal,
    maxVal,
  };
}

/** Column-major 4x4 perspective matrix */
export function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(1e-4, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

/** Column-major 4x4 lookAt matrix */
export function mat4LookAt(
  eye: [number, number, number],
  target: [number, number, number],
  up: [number, number, number],
): Float32Array {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len;
  xy /= len;
  xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = new Float32Array(16);
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

/** Column-major 4x4 matrix multiply: a * b */
export function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r]! * b[c * 4]! +
        a[4 + r]! * b[c * 4 + 1]! +
        a[8 + r]! * b[c * 4 + 2]! +
        a[12 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
}

/**
 * Projects a 3D world point (x, y, z) through a column-major MVP matrix
 * into 2D canvas pixel coordinates (top-left origin). Returns null if behind camera.
 */
export function projectWorldToScreen(
  mvp: Float32Array,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
): { x: number; y: number } | null {
  const cx = mvp[0]! * x + mvp[4]! * y + mvp[8]! * z + mvp[12]!;
  const cy = mvp[1]! * x + mvp[5]! * y + mvp[9]! * z + mvp[13]!;
  const cw = mvp[3]! * x + mvp[7]! * y + mvp[11]! * z + mvp[15]!;
  if (cw <= 1e-5) return null;
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
  };
}

/**
 * Converts a 3D parameter value cutoff into deterministic foreground PolygonOps
 * (merged by horizontal cell runs per row) so each matching cell gets 100% coverage
 * in the 2D mask and stays 100% compatible with Undo/Redo and Session JSON v1.
 */
export function buildOpsFromMapCutoff(
  geom: GridGeometry,
  mapData: Float64Array,
  threshold: number,
  keepHigher: boolean,
): MaskOp[] {
  const ops: MaskOp[] = [];
  const { N, nx, ny, interiorLeft, interiorTop, cellStep } = geom;

  for (let j = 0; j < ny; j++) {
    let runStart = -1;
    const flushRun = (runEnd: number) => {
      const x0 = interiorLeft + runStart * cellStep;
      const x1 = interiorLeft + (runEnd + 1) * cellStep;
      const y0 = interiorTop + j * cellStep;
      const y1 = y0 + cellStep;
      ops.push({
        type: 'polygon',
        value: 1,
        target: 'foreground',
        points: [
          { x: x0, y: y0 },
          { x: x1, y: y0 },
          { x: x1, y: y1 },
          { x: x0, y: y1 },
        ],
      });
    };

    for (let i = 0; i < nx; i++) {
      const v = mapData[j * N + i]!;
      const match = Number.isFinite(v) && (keepHigher ? v >= threshold : v <= threshold);
      if (match) {
        if (runStart === -1) runStart = i;
      } else if (runStart !== -1) {
        flushRun(i - 1);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushRun(nx - 1);
    }
  }

  return ops;
}
