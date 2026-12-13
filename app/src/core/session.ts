import {
  DEFAULT_SLICE_SETTINGS,
  type FrameRect,
  type MaskOp,
  type OpGridSpace,
  type PaintTarget,
  type Point,
  type SessionFile,
  type SessionSliceEntry,
  type SliceSettings,
} from './types';

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function validateOpSpace(raw: unknown): OpGridSpace | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (
    !isFiniteNumber(s.originX) ||
    !isFiniteNumber(s.originY) ||
    !isFiniteNumber(s.cellStep) ||
    s.cellStep <= 0
  ) {
    return null;
  }
  if (s.mapOnly !== undefined && typeof s.mapOnly !== 'boolean') return null;
  return s.mapOnly !== undefined
    ? { originX: s.originX, originY: s.originY, cellStep: s.cellStep, mapOnly: s.mapOnly }
    : { originX: s.originX, originY: s.originY, cellStep: s.cellStep };
}

function validatePoints(raw: unknown): Point[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Point[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const p = item as Record<string, unknown>;
    if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y)) return null;
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

function validateTarget(raw: unknown): 'foreground' | 'background' | undefined | null {
  if (raw === undefined) return undefined;
  if (raw === 'foreground' || raw === 'background') return raw;
  return null;
}

/** Paint targets; files from before the FG/BG revamp used 'excluded' for the same layer. */
function validatePaintTarget(raw: unknown): PaintTarget | undefined | null {
  if (raw === 'exclude' || raw === 'excluded') return 'exclude';
  return validateTarget(raw);
}

function validateOp(raw: unknown): MaskOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.type) {
    case 'threshold': {
      if (!isFiniteNumber(obj.threshold)) return null;
      if (obj.object !== 'dark' && obj.object !== 'bright') return null;
      const target = validateTarget(obj.target);
      if (target === null) return null;
      return {
        type: 'threshold',
        threshold: obj.threshold,
        object: obj.object,
        ...(target ? { target } : {}),
      };
    }
    case 'mapThreshold': {
      if (obj.param !== 'shift' && obj.param !== 'fwhm' && obj.param !== 'amplitude') return null;
      if (!isFiniteNumber(obj.threshold)) return null;
      if (obj.object !== 'dark' && obj.object !== 'bright') return null;
      const target = validateTarget(obj.target);
      if (target === null) return null;
      return {
        type: 'mapThreshold',
        param: obj.param,
        threshold: obj.threshold,
        object: obj.object,
        ...(target ? { target } : {}),
      };
    }
    case 'stroke': {
      const points = validatePoints(obj.points);
      if (!points || !isFiniteNumber(obj.radius)) return null;
      if (obj.value !== 0 && obj.value !== 1) return null;
      const target = validatePaintTarget(obj.target);
      if (target === null) return null;
      const space = obj.space === undefined ? undefined : validateOpSpace(obj.space);
      if (space === null) return null;
      return {
        type: 'stroke',
        points,
        radius: obj.radius,
        value: obj.value,
        ...(target ? { target } : {}),
        ...(space ? { space } : {}),
      };
    }
    case 'polygon':
    case 'lasso': {
      const points = validatePoints(obj.points);
      if (!points) return null;
      if (obj.value !== 0 && obj.value !== 1) return null;
      const target = validatePaintTarget(obj.target);
      if (target === null) return null;
      const space = obj.space === undefined ? undefined : validateOpSpace(obj.space);
      if (space === null) return null;
      return {
        type: obj.type,
        points,
        value: obj.value,
        ...(target ? { target } : {}),
        ...(space ? { space } : {}),
      };
    }
    case 'invert': {
      const target = validateTarget(obj.target);
      if (target === null) return null;
      return target ? { type: 'invert', target } : { type: 'invert' };
    }
    case 'fillHoles': {
      const target = validateTarget(obj.target);
      if (target === null) return null;
      return target ? { type: 'fillHoles', target } : { type: 'fillHoles' };
    }
    case 'fillUnselected': {
      const target = validatePaintTarget(obj.target);
      if (target === null) return null;
      let seed: Point | undefined;
      if (obj.seed !== undefined) {
        if (!obj.seed || typeof obj.seed !== 'object') return null;
        const sp = obj.seed as Record<string, unknown>;
        if (!isFiniteNumber(sp.x) || !isFiniteNumber(sp.y)) return null;
        seed = { x: sp.x, y: sp.y };
      }
      if (obj.value !== undefined && obj.value !== 0 && obj.value !== 1) return null;
      const space = obj.space === undefined ? undefined : validateOpSpace(obj.space);
      if (space === null) return null;
      return {
        type: 'fillUnselected',
        ...(target ? { target } : {}),
        ...(seed ? { seed } : {}),
        ...(obj.value === 0 ? { value: 0 } : {}),
        ...(space ? { space } : {}),
      };
    }
    case 'removeSmall': {
      if (!isFiniteNumber(obj.minAreaUm2) || obj.minAreaUm2 < 0) return null;
      const target = validateTarget(obj.target);
      if (target === null) return null;
      return {
        type: 'removeSmall',
        minAreaUm2: obj.minAreaUm2,
        ...(target ? { target } : {}),
      };
    }
    case 'reset': {
      if (obj.base !== 'background' && obj.base !== 'unselected') return null;
      return { type: 'reset', base: obj.base };
    }
    default:
      return null;
  }
}

/**
 * Files written before `baseRegion` existed came from two models. Up to the FG/BG revamp every
 * slice started as Background (as now). Files from the revamp until this marker started
 * unselected; they are recognisable by explicit Background assignments or fills of unselected
 * pixels, and get a leading reset to 'unselected' so they replay exactly as they were saved.
 */
function isUnselectedBaseLegacyLog(ops: readonly MaskOp[]): boolean {
  return ops.some(
    (op) =>
      op.type === 'fillUnselected' ||
      ((op.type === 'threshold' ||
        op.type === 'mapThreshold' ||
        op.type === 'stroke' ||
        op.type === 'polygon' ||
        op.type === 'lasso' ||
        op.type === 'invert' ||
        op.type === 'fillHoles' ||
        op.type === 'removeSmall') &&
        op.target === 'background'),
  );
}

function validateSettings(raw: unknown): SliceSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const cutoff = isFiniteNumber(obj.cutoff)
    ? Math.max(0, Math.min(1, obj.cutoff))
    : DEFAULT_SLICE_SETTINGS.cutoff;
  const bandFgCells = isFiniteNumber(obj.bandFgCells)
    ? Math.max(0, Math.floor(obj.bandFgCells))
    : DEFAULT_SLICE_SETTINGS.bandFgCells;
  const bandBgCells = isFiniteNumber(obj.bandBgCells)
    ? Math.max(0, Math.floor(obj.bandBgCells))
    : DEFAULT_SLICE_SETTINGS.bandBgCells;
  const excludeOuterRing =
    typeof obj.excludeOuterRing === 'boolean'
      ? obj.excludeOuterRing
      : DEFAULT_SLICE_SETTINGS.excludeOuterRing;
  // Files written before the edge gap existed keep their results: missing means no gap
  const edgeGapCells = isFiniteNumber(obj.edgeGapCells)
    ? Math.max(0, Math.min(50, Math.floor(obj.edgeGapCells)))
    : 0;
  const objectPolarity =
    obj.objectPolarity === 'dark' || obj.objectPolarity === 'bright'
      ? obj.objectPolarity
      : DEFAULT_SLICE_SETTINGS.objectPolarity;
  const mapPolarity =
    obj.mapPolarity === 'dark' || obj.mapPolarity === 'bright'
      ? obj.mapPolarity
      : DEFAULT_SLICE_SETTINGS.mapPolarity;
  const maskDownsampleMode =
    obj.maskDownsampleMode === 'coverage' || obj.maskDownsampleMode === 'fiji-bilinear'
      ? obj.maskDownsampleMode
      : DEFAULT_SLICE_SETTINGS.maskDownsampleMode;

  return {
    cutoff,
    bandFgCells,
    bandBgCells,
    excludeOuterRing,
    edgeGapCells,
    objectPolarity,
    mapPolarity,
    maskDownsampleMode,
  };
}

function validateFrame(raw: unknown): FrameRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  if (
    !isFiniteNumber(f.left) ||
    !isFiniteNumber(f.top) ||
    !isFiniteNumber(f.right) ||
    !isFiniteNumber(f.bottom)
  ) {
    return null;
  }
  return {
    left: Math.round(f.left),
    top: Math.round(f.top),
    right: Math.round(f.right),
    bottom: Math.round(f.bottom),
  };
}

export function serializeSession(
  slices: Record<string, SessionSliceEntry>,
  options?: {
    dismissBf?: boolean;
    stackMode?: 'position' | 'single';
    stackConditions?: Record<string, string>;
  },
): string {
  const conditions = Object.fromEntries(
    Object.entries(options?.stackConditions ?? {}).filter(([, v]) => v.trim() !== ''),
  );
  const payload: SessionFile = {
    version: 1,
    baseRegion: 'background',
    ...(options?.dismissBf !== undefined ? { dismissBf: options.dismissBf } : {}),
    ...(options?.stackMode !== undefined ? { stackMode: options.stackMode } : {}),
    ...(Object.keys(conditions).length > 0 ? { stackConditions: conditions } : {}),
    slices,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseSession(jsonText: string): SessionFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Malformed session file: invalid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Malformed session file: root must be an object');
  }

  const root = parsed as Record<string, unknown>;
  if (root.version !== 1) {
    throw new Error(`Unsupported session version: ${String(root.version)}`);
  }

  if (root.dismissBf !== undefined && typeof root.dismissBf !== 'boolean') {
    throw new Error('Malformed session file: dismissBf must be a boolean');
  }

  if (
    root.stackMode !== undefined &&
    root.stackMode !== 'position' &&
    root.stackMode !== 'single'
  ) {
    throw new Error('Malformed session file: stackMode must be "position" or "single"');
  }

  if (root.baseRegion !== undefined && root.baseRegion !== 'background') {
    throw new Error('Malformed session file: baseRegion must be "background"');
  }
  const isLegacyFile = root.baseRegion === undefined;
  const legacyManualSlices: string[] = [];

  if (!root.slices || typeof root.slices !== 'object' || Array.isArray(root.slices)) {
    throw new Error('Malformed session file: missing slices map');
  }

  const outSlices: Record<string, SessionSliceEntry> = {};
  for (const [id, rawEntry] of Object.entries(root.slices as Record<string, unknown>)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new Error(`Malformed session entry for slice "${id}"`);
    }
    const entry = rawEntry as Record<string, unknown>;
    if (!Array.isArray(entry.ops)) {
      throw new Error(`Malformed ops array for slice "${id}"`);
    }
    const ops: MaskOp[] = [];
    for (const rawOp of entry.ops) {
      const valid = validateOp(rawOp);
      if (!valid) {
        throw new Error(`Malformed operation in slice "${id}"`);
      }
      ops.push(valid);
    }
    if (isLegacyFile && isUnselectedBaseLegacyLog(ops)) {
      ops.unshift({ type: 'reset', base: 'unselected' });
      legacyManualSlices.push(id);
    }

    const settings = validateSettings(entry.settings);
    if (!settings) {
      throw new Error(`Malformed settings in slice "${id}"`);
    }

    let frame: FrameRect | undefined;
    if (entry.frame !== undefined) {
      const validFrame = validateFrame(entry.frame);
      if (!validFrame) {
        throw new Error(`Malformed frame in slice "${id}"`);
      }
      frame = validFrame;
    }

    let manualPxPerMm: number | undefined;
    if (entry.manualPxPerMm !== undefined) {
      if (!isFiniteNumber(entry.manualPxPerMm) || entry.manualPxPerMm <= 0) {
        throw new Error(`Malformed manualPxPerMm in slice "${id}"`);
      }
      manualPxPerMm = entry.manualPxPerMm;
    }

    let reviewed: boolean | undefined;
    if (entry.reviewed !== undefined) {
      if (typeof entry.reviewed !== 'boolean') {
        throw new Error(`Malformed reviewed flag in slice "${id}"`);
      }
      reviewed = entry.reviewed;
    }

    let autoSegmented: boolean | undefined;
    if (entry.autoSegmented !== undefined) {
      if (typeof entry.autoSegmented !== 'boolean') {
        throw new Error(`Malformed autoSegmented flag in slice "${id}"`);
      }
      autoSegmented = entry.autoSegmented;
    }

    outSlices[id] = {
      ops,
      settings,
      ...(frame ? { frame } : {}),
      ...(manualPxPerMm !== undefined ? { manualPxPerMm } : {}),
      ...(reviewed !== undefined ? { reviewed } : {}),
      ...(autoSegmented ? { autoSegmented } : {}),
    };
  }

  let stackConditions: Record<string, string> | undefined;
  if (root.stackConditions !== undefined) {
    const sc = root.stackConditions;
    if (!sc || typeof sc !== 'object' || Array.isArray(sc)) {
      throw new Error('Malformed session file: stackConditions must be an object');
    }
    stackConditions = {};
    for (const [k, v] of Object.entries(sc as Record<string, unknown>)) {
      if (typeof v !== 'string') {
        throw new Error(`Malformed session file: stackConditions.${k} must be a string`);
      }
      if (v.trim() !== '') stackConditions[k] = v.slice(0, 200);
    }
  }

  return {
    version: 1,
    baseRegion: 'background',
    ...(typeof root.dismissBf === 'boolean' ? { dismissBf: root.dismissBf } : {}),
    ...(root.stackMode === 'position' || root.stackMode === 'single'
      ? { stackMode: root.stackMode }
      : {}),
    ...(stackConditions ? { stackConditions } : {}),
    slices: outSlices,
    ...(legacyManualSlices.length > 0 ? { legacyManualSlices } : {}),
  };
}
