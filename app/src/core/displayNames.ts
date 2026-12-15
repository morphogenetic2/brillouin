/**
 * User-chosen display names for slices and stacks.
 *
 * Names are purely cosmetic: the internal slice `id` (the acquisition folder name) never changes,
 * so session matching keeps working. Renaming a stack also renames its slices
 * "[stack name] 1", "[stack name] 2", … in load (acquisition) order.
 */

export interface DisplayNames {
  /** Slice id → display name. */
  slices: Record<string, string>;
  /** Stack key (see SliceStack.key) → display name. */
  stacks: Record<string, string>;
}

export const EMPTY_DISPLAY_NAMES: DisplayNames = Object.freeze({
  slices: Object.freeze({}) as Record<string, string>,
  stacks: Object.freeze({}) as Record<string, string>,
}) as DisplayNames;

/** Longest accepted display name (characters). */
export const MAX_DISPLAY_NAME_LENGTH = 80;

/** Trims, collapses internal whitespace and caps the length; '' means "no custom name". */
export function normalizeDisplayName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_DISPLAY_NAME_LENGTH).trim();
}

export function sliceDisplayName(id: string, names: DisplayNames): string {
  return names.slices[id] ?? id;
}

export function stackDisplayName(
  stack: { key: string; label: string },
  names: DisplayNames,
): string {
  return names.stacks[stack.key] ?? stack.label;
}

function withoutKey(rec: Record<string, string>, key: string): Record<string, string> {
  if (!(key in rec)) return rec;
  const out = { ...rec };
  delete out[key];
  return out;
}

/** Sets (or clears, when the normalized name is empty) one slice's display name. */
export function renameSlice(names: DisplayNames, id: string, rawName: string): DisplayNames {
  const name = normalizeDisplayName(rawName);
  return {
    stacks: names.stacks,
    slices: name ? { ...names.slices, [id]: name } : withoutKey(names.slices, id),
  };
}

export interface LoadOrderItem {
  id: string;
  timestampMs: number;
  suffix: number;
}

/** Ids sorted by acquisition (load) order: folder timestamp, then suffix, then id. */
export function sortByLoadOrder(items: readonly LoadOrderItem[]): string[] {
  return [...items]
    .sort((a, b) => {
      if (a.timestampMs !== b.timestampMs) return a.timestampMs < b.timestampMs ? -1 : 1;
      if (a.suffix !== b.suffix) return a.suffix - b.suffix;
      return a.id.localeCompare(b.id);
    })
    .map((it) => it.id);
}

/**
 * Names a stack and numbers its slices "[name] 1…n" following `sliceIdsInLoadOrder`.
 * An empty name clears the stack name and the slice names of that stack.
 */
export function renameStack(
  names: DisplayNames,
  stackKey: string,
  sliceIdsInLoadOrder: readonly string[],
  rawName: string,
): DisplayNames {
  const name = normalizeDisplayName(rawName);
  const slices = { ...names.slices };
  sliceIdsInLoadOrder.forEach((id, i) => {
    if (name) slices[id] = `${name} ${i + 1}`;
    else delete slices[id];
  });
  return {
    slices,
    stacks: name ? { ...names.stacks, [stackKey]: name } : withoutKey(names.stacks, stackKey),
  };
}

/** Drops names of slices that are no longer loaded (stack names are kept: keys can return). */
export function pruneSliceNames(names: DisplayNames, liveIds: ReadonlySet<string>): DisplayNames {
  const kept: Record<string, string> = {};
  let changed = false;
  for (const [id, n] of Object.entries(names.slices)) {
    if (liveIds.has(id)) kept[id] = n;
    else changed = true;
  }
  return changed ? { stacks: names.stacks, slices: kept } : names;
}

export function isEmptyDisplayNames(names: DisplayNames): boolean {
  return Object.keys(names.slices).length === 0 && Object.keys(names.stacks).length === 0;
}

/**
 * Lenient reader for the optional session field: keeps only non-empty string names and ignores
 * anything else, so a hand-edited or partial field never blocks loading a session.
 */
export function readDisplayNames(raw: unknown): DisplayNames {
  const readRec = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val !== 'string') continue;
      const n = normalizeDisplayName(val);
      if (n) out[k] = n;
    }
    return out;
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { slices: {}, stacks: {} };
  }
  const r = raw as Record<string, unknown>;
  return { slices: readRec(r.slices), stacks: readRec(r.stacks) };
}
