import { useCallback, useState, type ReactNode } from 'react';
import { ConfirmDialog, type ConfirmDialogOptions } from '@/components/ConfirmDialog';

export type ConfirmFn = (options: ConfirmDialogOptions) => Promise<boolean>;

interface Pending {
  options: ConfirmDialogOptions;
  resolve: (confirmed: boolean) => void;
  answer: boolean | null;
}

/**
 * Asks one question at a time. The answer arrives once the dialog has left the
 * page, so whatever it starts is not hidden behind it.
 */
export function useConfirmDialog(): { confirm: ConfirmFn; dialog: ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        setPending((current) => {
          current?.resolve(false);
          return { options, resolve, answer: null };
        });
      }),
    []
  );

  // The first answer counts; a second press while the dialog closes changes nothing.
  const answer = useCallback((confirmed: boolean) => {
    setPending((current) =>
      current && current.answer === null ? { ...current, answer: confirmed } : current
    );
  }, []);

  return {
    confirm,
    dialog: pending ? (
      <ConfirmDialog
        request={pending.options}
        open={pending.answer === null}
        onAnswer={answer}
        onClosed={() => {
          pending.resolve(pending.answer === true);
          setPending(null);
        }}
      />
    ) : null,
  };
}
