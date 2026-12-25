import type { ReactNode } from 'react';
import { Sheet, SheetActions } from './Sheet';

export interface ConfirmDialogOptions {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: 'accent' | 'danger';
}

interface ConfirmDialogProps {
  request: ConfirmDialogOptions;
  open: boolean;
  onAnswer: (confirmed: boolean) => void;
  onClosed: () => void;
}

export function ConfirmDialog({ request, open, onAnswer, onClosed }: ConfirmDialogProps) {
  return (
    <Sheet
      open={open}
      role="alertdialog"
      title={request.title}
      onClose={() => onAnswer(false)}
      onClosed={onClosed}
    >
      <div className="stack text-muted">{request.body}</div>
      <SheetActions>
        <button type="button" className="btn" onClick={() => onAnswer(false)}>
          Cancel
        </button>
        <button
          type="button"
          className={request.tone === 'danger' ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={() => onAnswer(true)}
        >
          {request.confirmLabel}
        </button>
      </SheetActions>
    </Sheet>
  );
}
