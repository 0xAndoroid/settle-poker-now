import { useCallback, useState } from 'react';
import type { ToastMessage, ToastVariant } from '@/components/Toast';

export type PushToast = (message: string, variant?: ToastVariant) => void;

let toastCounter = 0;

export function useToast() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const push = useCallback<PushToast>((message, variant = 'success') => {
    const id = ++toastCounter;
    // The same news twice is one message that starts over.
    setToasts((current) => [
      ...current.filter((toast) => toast.message !== message),
      { id, message, variant },
    ]);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((t) => t.id !== id));
  }, []);

  return { toasts, push, dismiss };
}
