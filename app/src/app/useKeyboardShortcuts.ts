/**
 * Global keyboard shortcuts: undo / redo, slice stepping, drawing tools, brush size, overlays
 * and the help guide. Keys go to a focused text field, select or slider first; a confirm dialog
 * takes only Esc, and any other open modal takes everything except F1 / ?.
 */
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ViewerTool } from '../components/BFViewer';
import type { SliceRecord } from '../core/sliceModel';
import { focusedElementOwnsKey } from '../utils/keyboardTargets';

export interface KeyboardShortcutOptions {
  /** A confirm dialog is open: Esc closes it, nothing else reaches the app. */
  confirmOpen: boolean;
  closeConfirm: () => void;
  /** A modal other than help is open (3D, spectrum, comparison, rename): shortcuts are off. */
  otherModalOpen: boolean;
  helpOpen: boolean;
  setHelpOpen: Dispatch<SetStateAction<boolean>>;
  /** Long operation running: undo / redo are ignored. */
  isBusy: boolean;
  onUndo: () => void;
  onRedo: () => void;
  selectedId: string | null;
  /** Slice order of the list, for ↑ / ↓ and PgUp / PgDn. */
  orderedIdsRef: MutableRefObject<readonly string[]>;
  onSelectSlice: (id: string, e: { shiftKey?: boolean }) => void;
  setTool: (tool: ViewerTool) => void;
  setBrushRadius: Dispatch<SetStateAction<number>>;
  /** Latest selected slice, for the largest brush its grid allows. */
  selectedIdRef: MutableRefObject<string | null>;
  slicesRef: MutableRefObject<SliceRecord[]>;
  setShowMask: Dispatch<SetStateAction<boolean>>;
  setShowRegions: Dispatch<SetStateAction<boolean>>;
}

const TOOL_KEYS: Record<string, ViewerTool> = {
  b: 'brush',
  s: 'marquee',
  l: 'lasso',
  p: 'polygon',
  e: 'eraser',
  g: 'bucket',
};

export function useKeyboardShortcuts(o: KeyboardShortcutOptions): void {
  const {
    confirmOpen,
    closeConfirm,
    otherModalOpen,
    helpOpen,
    setHelpOpen,
    isBusy,
    onUndo,
    onRedo,
    selectedId,
    orderedIdsRef,
    onSelectSlice,
    setTool,
    setBrushRadius,
    selectedIdRef,
    slicesRef,
    setShowMask,
    setShowRegions,
  } = o;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Yield only to controls that use the key themselves (text fields, selects, slider arrows);
      // a just-clicked checkbox or button must not swallow tool keys, ↑/↓ or Ctrl+Z.
      if (focusedElementOwnsKey(e)) return;

      if (confirmOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeConfirm();
        }
        return;
      }

      if (e.key === 'F1' || (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        if (!otherModalOpen) {
          e.preventDefault();
          setHelpOpen((v) => !v);
        }
        return;
      }

      if (otherModalOpen || helpOpen) return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (isBusy) return;
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        if (isBusy) return;
        onRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'ArrowDown' || e.key === 'PageDown') {
        const order = orderedIdsRef.current;
        if (order.length > 1 && selectedId) {
          e.preventDefault();
          const idx = order.indexOf(selectedId);
          const up = e.key === 'ArrowUp' || e.key === 'PageUp';
          const next = up ? (idx > 0 ? order[idx - 1] : undefined) : idx >= 0 ? order[idx + 1] : undefined;
          if (next) onSelectSlice(next, { shiftKey: e.shiftKey });
        }
      } else if (TOOL_KEYS[key]) {
        setTool(TOOL_KEYS[key]);
      } else if (e.key === '[' || e.key === ']') {
        const curSlice = selectedIdRef.current
          ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
          : null;
        const maxR = Math.max(100, Math.round((curSlice?.geom?.cellStep ?? 20) * 4));
        const delta = Math.max(2, Math.round(maxR / 50));
        setBrushRadius((r) => (e.key === '[' ? Math.max(1, r - delta) : Math.min(maxR, r + delta)));
      } else if (key === 'm') {
        setShowMask((v) => !v);
      } else if (key === 'r') {
        setShowRegions((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    confirmOpen,
    closeConfirm,
    otherModalOpen,
    helpOpen,
    setHelpOpen,
    isBusy,
    onUndo,
    onRedo,
    selectedId,
    orderedIdsRef,
    onSelectSlice,
    setTool,
    setBrushRadius,
    selectedIdRef,
    slicesRef,
    setShowMask,
    setShowRegions,
  ]);
}
