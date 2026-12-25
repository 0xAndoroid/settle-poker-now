import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * Keeps a closing element on the page until the transitions its closed state
 * started have finished. Mount it while this returns true; `open` drives the state.
 * `onLeave` runs while the element is still there; pass a stable function.
 */
export function usePresence(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  onLeave?: () => void
): boolean {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useLayoutEffect(() => {
    if (open || !mounted) return undefined;
    let current = true;
    // getAnimations() is missing in jsdom; there is nothing to wait for then.
    const running = ref.current?.getAnimations?.() ?? [];
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      if (!current) return;
      onLeave?.();
      setMounted(false);
    });
    return () => {
      current = false;
    };
  }, [open, mounted, ref, onLeave]);

  return mounted;
}
