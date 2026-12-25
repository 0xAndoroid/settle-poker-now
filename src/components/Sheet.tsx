import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { usePresence } from '@/hooks/usePresence';
import { timing } from '@/lib/motion';

/** Past this distance, or this speed, letting go of the grip closes the sheet. */
const CLOSE_PX = 90;
const CLOSE_PX_PER_MS = 0.6;

interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  /** After the closing motion, when the sheet has left the page. */
  onClosed?: () => void;
  role?: 'dialog' | 'alertdialog';
  children: ReactNode;
}

/**
 * Every dialog on the site: the browser's own modal <dialog>, which holds the
 * keyboard, answers Escape and hands focus back. It rises from the bottom on a
 * phone and stands in the middle of a wider screen.
 */
export function Sheet({ open, title, onClose, onClosed, role, children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedOutside = useRef(false);
  const openedAt = useRef(0);
  const drag = useRef<{ y: number; at: number } | null>(null);
  // Closing it before it leaves is what makes the browser hand the focus back.
  const closeDialog = useCallback(() => ref.current?.close(), []);
  const mounted = usePresence(open, ref, closeDialog);

  const wasMounted = useRef(false);
  useEffect(() => {
    if (wasMounted.current && !mounted) onClosed?.();
    wasMounted.current = mounted;
  }, [mounted, onClosed]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!mounted || !dialog) return undefined;
    document.documentElement.style.setProperty('--peek', `${window.scrollY}px`);
    dialog.showModal();
    openedAt.current = performance.now();
    // The sheet takes the focus itself, so a phone does not open its keyboard over it.
    dialog.focus();
    return closeDialog;
  }, [closeDialog, mounted]);

  if (!mounted) return null;

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dy = event.clientY - drag.current.y;
    ref.current?.style.setProperty('--drag', `${dy > 0 ? dy : dy / 4}px`);
  };
  const release = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from) return;
    drag.current = null;
    delete ref.current?.dataset.dragging;
    const dy = event.clientY - from.y;
    const fast = dy / Math.max(1, event.timeStamp - from.at) > CLOSE_PX_PER_MS;
    if (event.type === 'pointerup' && (dy > CLOSE_PX || (dy > 0 && fast))) onClose();
    else ref.current?.style.setProperty('--drag', '0px');
  };

  return (
    <dialog
      ref={ref}
      role={role}
      tabIndex={-1}
      className="sheet"
      data-open={open}
      inert={!open}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // The browser closed it by itself, for example on a second Escape.
        if (ref.current && !ref.current.open) onClose();
      }}
      onPointerDown={(event) => {
        // The second half of a double press on the button that opened it is no answer.
        const arrived = event.timeStamp - openedAt.current > timing('--d-spring', '--spring').duration;
        pressedOutside.current = arrived && isBackdrop(event, ref.current);
      }}
      onClick={(event) => {
        if (pressedOutside.current && isBackdrop(event, ref.current)) onClose();
      }}
    >
      <div
        className="sheet-grip"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { y: event.clientY, at: event.timeStamp };
          if (ref.current) ref.current.dataset.dragging = '';
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
      />
      <div className="stack">
        <h2 id={titleId} className="text-[1.25rem] leading-[1.625rem]">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}

function isBackdrop(
  event: { target: EventTarget; clientX: number; clientY: number },
  dialog: HTMLDialogElement | null
): boolean {
  if (!dialog || event.target !== dialog) return false;
  const box = dialog.getBoundingClientRect();
  return (
    event.clientY < box.top ||
    event.clientY > box.bottom ||
    event.clientX < box.left ||
    event.clientX > box.right
  );
}

export function SheetActions({ children }: { children: ReactNode }) {
  return <div className="mt-2 grid auto-cols-fr grid-flow-col gap-2.5">{children}</div>;
}
