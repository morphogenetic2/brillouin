import React from 'react';

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}) => (
  <div
    className="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={title}
    onClick={onCancel}
  >
    <div
      className="panel"
      style={{
        width: 'min(420px, 92vw)',
        padding: 16,
        background: 'var(--bg-card)',
        borderColor: 'var(--danger)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 14, fontWeight: 600, color: '#fecaca' }}>{title}</div>
      <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{message}</div>
      <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>
);
