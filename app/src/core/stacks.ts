/**
 * Groups loaded acquisitions into z-stacks.
 *
 * A LightMachinery session folder often mixes several samples / stage positions, survey scans
 * and re-scans at a different step. Treating the whole folder as one stack (time order) makes the
 * 3D view, Z profiles, "copy previous mask" and stack-locked colour scales meaningless, so by
 * default acquisitions are grouped by stage position and scan step and sorted by Z inside a stack.
 */

export type StackMode = 'position' | 'single';

export interface StackSliceInput {
  id: string;
  timestampMs: number;
  suffix: number;
  /** Stage position parsed from the BF / Front Panel file name (µm), null when unknown. */
  xAbs: number | null;
  yAbs: number | null;
  zAbs: number | null;
  /** Scan step (mm) from Scan_Parameters_and_Analysis.csv. */
  stepMm: number;
  nx: number;
  ny: number;
}

export interface SliceStack {
  /** Stable key (derived from the earliest acquisition), safe for React keys / collapse state. */
  key: string;
  /** 1-based display number among multi-slice stacks (0 for single scans). */
  index: number;
  label: string;
  /** Slice ids in stack order (ascending Z in position mode, acquisition time in single mode). */
  sliceIds: string[];
  xAbs: number | null;
  yAbs: number | null;
  stepMm: number;
  nx: number;
  ny: number;
  zMin: number | null;
  zMax: number | null;
}

/** Stage XY tolerance (µm) for two acquisitions to count as the same position. */
export const STACK_XY_TOLERANCE_UM = 5;

/**
 * Decides whether acquisition `b` belongs to the same z-stack as `a` (the stack's earliest
 * acquisition). Called only in 'position' mode.
 */
export function isSameStack(a: StackSliceInput, b: StackSliceInput): boolean {
  // Unknown stage position: never merge, so unrelated scans can't silently become one stack
  if (a.xAbs === null || a.yAbs === null || b.xAbs === null || b.yAbs === null) return false;
  if (Math.abs(a.xAbs - b.xAbs) > STACK_XY_TOLERANCE_UM) return false;
  if (Math.abs(a.yAbs - b.yAbs) > STACK_XY_TOLERANCE_UM) return false;
  // Same scan step (relative tolerance for float CSV values). A re-scan at another step is a
  // different stack. The grid size is deliberately ignored: interrupted scans report fewer rows.
  const maxStep = Math.max(Math.abs(a.stepMm), Math.abs(b.stepMm));
  return Math.abs(a.stepMm - b.stepMm) <= 1e-3 * maxStep;
}

function compareByTime(a: StackSliceInput, b: StackSliceInput): number {
  if (a.timestampMs !== b.timestampMs) {
    // Unparseable folder names carry +Infinity; keep the subtraction NaN-free
    return a.timestampMs < b.timestampMs ? -1 : 1;
  }
  if (a.suffix !== b.suffix) return a.suffix - b.suffix;
  return a.id.localeCompare(b.id);
}

function compareByZ(a: StackSliceInput, b: StackSliceInput): number {
  const az = a.zAbs;
  const bz = b.zAbs;
  if (az !== null && bz !== null && az !== bz) return az - bz;
  if (az === null && bz !== null) return 1;
  if (az !== null && bz === null) return -1;
  return compareByTime(a, b);
}

function summarize(members: StackSliceInput[], key: string): Omit<SliceStack, 'index' | 'label'> {
  const first = members[0]!;
  let zMin: number | null = null;
  let zMax: number | null = null;
  // Report the nominal (largest) grid: an interrupted scan inside a stack has fewer rows/columns
  let nx = first.nx;
  let ny = first.ny;
  for (const m of members) {
    if (m.nx * m.ny > nx * ny) {
      nx = m.nx;
      ny = m.ny;
    }
    if (m.zAbs === null) continue;
    zMin = zMin === null ? m.zAbs : Math.min(zMin, m.zAbs);
    zMax = zMax === null ? m.zAbs : Math.max(zMax, m.zAbs);
  }
  return {
    key,
    sliceIds: members.map((m) => m.id),
    xAbs: first.xAbs,
    yAbs: first.yAbs,
    stepMm: first.stepMm,
    nx,
    ny,
    zMin,
    zMax,
  };
}

/**
 * Groups slices into stacks. Multi-slice stacks come first (ordered by their earliest
 * acquisition), followed by single scans in acquisition order.
 */
export function groupSlicesIntoStacks(
  slices: readonly StackSliceInput[],
  mode: StackMode,
): SliceStack[] {
  if (slices.length === 0) return [];
  const byTime = [...slices].sort(compareByTime);

  if (mode === 'single') {
    return [{ ...summarize(byTime, 'stack:all'), index: 1, label: 'All slices' }];
  }

  // Greedy clustering against each stack's earliest acquisition (its anchor)
  const groups: StackSliceInput[][] = [];
  for (const s of byTime) {
    const home = groups.find((g) => isSameStack(g[0]!, s));
    if (home) home.push(s);
    else groups.push([s]);
  }

  const multi = groups.filter((g) => g.length > 1);
  const singles = groups.filter((g) => g.length === 1);

  const out: SliceStack[] = multi.map((g, i) => ({
    ...summarize([...g].sort(compareByZ), `stack:${g[0]!.id}`),
    index: i + 1,
    label: `Stack ${i + 1}`,
  }));
  for (const g of singles) {
    out.push({ ...summarize(g, `single:${g[0]!.id}`), index: 0, label: 'Single scan' });
  }
  return out;
}

/** Flattened slice order matching the grouped slice list (used for ↑/↓ and range selection). */
export function stackDisplayOrder(stacks: readonly SliceStack[]): string[] {
  return stacks.flatMap((s) => s.sliceIds);
}

export function formatStackPosition(stack: Pick<SliceStack, 'xAbs' | 'yAbs'>): string {
  if (stack.xAbs === null || stack.yAbs === null) return 'position unknown';
  return `X ${stack.xAbs.toFixed(1)}, Y ${stack.yAbs.toFixed(1)} µm`;
}

export function formatStackGrid(stack: Pick<SliceStack, 'nx' | 'ny' | 'stepMm'>): string {
  const stepUm = stack.stepMm * 1000;
  const stepStr = stepUm >= 10 ? stepUm.toFixed(0) : stepUm.toFixed(1);
  return `${stack.nx}×${stack.ny} @ ${stepStr} µm`;
}

export function formatStackZRange(stack: Pick<SliceStack, 'zMin' | 'zMax'>): string {
  if (stack.zMin === null || stack.zMax === null) return 'Z —';
  if (stack.zMin === stack.zMax) return `Z ${stack.zMin.toFixed(1)}`;
  return `Z ${stack.zMin.toFixed(1)}–${stack.zMax.toFixed(1)}`;
}
