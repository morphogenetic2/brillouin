import React, { useEffect, useRef, useState } from 'react';
import { MAX_DISPLAY_NAME_LENGTH } from '../core/displayNames';

interface RenameDialogProps {
  title: string;
  /** Explains what the rename does (e.g. how slices are numbered). */
  hint?: string;
  initialValue: string;
  /** Shown as placeholder; submitting an empty name restores it. */
  defaultName: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** Small in-app rename dialog (native prompt() blocks embedded browsers). */
export const RenameDialog: React.FC<RenameDialogProps> = ({
  title,
  hint,
  initialValue,
  defaultName,
  onSubmit,
  onCancel,
}) => {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 75 }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onCancel}
    >
      <form
        className="panel rename-dialog"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600 }}>{title}</div>
        <input
          ref={inputRef}
          type="text"
          aria-label="New name"
          value={value}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          placeholder={defaultName}
          onChange={(e) => setValue(e.target.value)}
        />
        {hint && (
          <div className="muted" style={{ fontSize: 11 }}>
            {hint}
          </div>
        )}
        <div className="muted" style={{ fontSize: 11 }}>
          Leave empty to restore “{defaultName}”.
        </div>
        <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Rename
          </button>
        </div>
      </form>
    </div>
  );
};
