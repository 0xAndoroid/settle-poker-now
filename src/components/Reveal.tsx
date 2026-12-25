import { useRef, type ReactNode } from 'react';
import { usePresence } from '@/hooks/usePresence';

/** Opens and closes its content by height, in place. */
export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Something that is open from the start is part of the page and does not move.
  const openAtFirst = useRef(open);
  const mounted = usePresence(open, ref);
  if (!open) openAtFirst.current = false;
  if (!mounted) return null;
  return (
    <div
      ref={ref}
      className="reveal"
      data-open={open}
      data-animate={openAtFirst.current ? undefined : ''}
      inert={!open}
    >
      <div>{children}</div>
    </div>
  );
}
