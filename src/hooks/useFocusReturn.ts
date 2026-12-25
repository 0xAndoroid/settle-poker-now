import { useLayoutEffect, useRef } from 'react';

/**
 * When a form or a choice closes with the keyboard in it, gives the focus to
 * `target`, usually the button that opened it. Focus that is elsewhere stays there.
 */
export function useFocusReturn(open: boolean, target: () => HTMLElement | null | undefined): void {
  const latest = useRef(target);
  latest.current = target;
  const wasOpen = useRef(open);

  useLayoutEffect(() => {
    if (wasOpen.current && !open) {
      const held = document.activeElement;
      if (!held || held === document.body || held.closest('[inert]')) latest.current()?.focus();
    }
    wasOpen.current = open;
  }, [open]);
}
