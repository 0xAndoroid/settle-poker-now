import { useEffect, useRef, useState } from 'react';
import { usePresence } from '@/hooks/usePresence';
import { Bang, Cross, Tick } from './Icons';

/** How long a message stays; a problem gets the time to be read. */
const STAY_MS = { success: 2000, error: 6000 };

export type ToastVariant = keyof typeof STAY_MS;

export interface ToastMessage {
  id: number;
  message: string;
  variant: ToastVariant;
}

interface ToastProps {
  toast: ToastMessage;
  onDismiss: (id: number) => void;
}

function Toast({ toast, onDismiss }: ToastProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  const mounted = usePresence(open, ref);
  const failed = toast.variant === 'error';

  useEffect(() => {
    const timer = window.setTimeout(() => setOpen(false), STAY_MS[toast.variant]);
    return () => window.clearTimeout(timer);
  }, [toast.variant]);

  useEffect(() => {
    if (!mounted) onDismiss(toast.id);
  }, [mounted, onDismiss, toast.id]);

  if (!mounted) return null;
  return (
    <div ref={ref} role={failed ? 'alert' : 'status'} className="toast" data-open={open}>
      <span className="dot-icon" data-tone={failed ? 'red' : undefined}>
        {failed ? <Bang /> : <Tick />}
      </span>
      <span className="break-anywhere min-w-0">{toast.message}</span>
      {failed && (
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="btn btn-ghost btn-sm btn-icon pointer-events-auto -mr-3"
          aria-label="Dismiss"
        >
          <Cross />
        </button>
      )}
    </div>
  );
}

interface ToastViewportProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
