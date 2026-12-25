import { useLayoutEffect, useRef, type RefObject } from 'react';
import { motionAllowed, timing } from '@/lib/motion';

interface Placed {
  width: number;
  height: number;
  rows: Map<string, { top: number; node: HTMLElement }>;
}

/**
 * Moves the `[data-row]` elements of a list to their new places whenever the
 * list changes: rows that stay slide, new ones fade in, removed ones fade out
 * and the list eases to its new height. The list must be positioned, so that
 * offsets are its own and neither scrolling nor cards above it matter.
 */
export function useRowMotion<T extends HTMLElement>(): RefObject<T | null> {
  const listRef = useRef<T>(null);
  const placed = useRef<Placed | null>(null);
  const growing = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) {
      placed.current = null;
      return;
    }
    // While the list is still growing its size is the animation's, not its own.
    const shownHeight = growing.current && list.offsetHeight;
    growing.current?.cancel();
    growing.current = null;
    const rows: Placed['rows'] = new Map();
    for (const node of list.querySelectorAll<HTMLElement>('[data-row]')) {
      rows.set(node.dataset.row!, { top: node.offsetTop, node });
    }
    const before = placed.current;
    const after = { width: list.offsetWidth, height: list.offsetHeight, rows };
    placed.current = after;
    // A hidden list has no size, and a turned screen moves every row at once.
    if (!before || !after.width || before.width !== after.width || !motionAllowed()) return;
    if (
      (shownHeight ?? before.height) === after.height &&
      before.rows.size === rows.size &&
      [...rows].every(([key, row]) => before.rows.get(key)?.top === row.top)
    ) {
      return;
    }

    const move = timing('--d-move', '--spring-soft');
    const fade = timing('--d-med', '--ease-out');
    for (const [key, { top, node }] of rows) {
      const old = before.rows.get(key);
      if (!old) {
        node.animate({ opacity: [0, 1] }, fade);
        continue;
      }
      // Pick the row up where it is now, even in the middle of an earlier move.
      const shift = old.top - top + new DOMMatrix(getComputedStyle(node).transform).m42;
      if (shift !== 0) {
        // Rows pass over each other; the one that comes from furthest is on top.
        const cover = { backgroundColor: 'var(--surface)', zIndex: Math.round(Math.abs(shift)) };
        node.animate(
          [
            { transform: `translateY(${shift}px)`, ...cover },
            { transform: 'none', ...cover },
          ],
          move
        );
      }
    }
    for (const [key, { top, node }] of before.rows) {
      if (rows.has(key)) continue;
      const ghost = node.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      ghost.removeAttribute('data-row');
      Object.assign(ghost.style, { position: 'absolute', top: `${top}px`, left: '0', right: '0' });
      list.append(ghost);
      ghost.animate({ opacity: [1, 0] }, { ...fade, fill: 'forwards' }).onfinish = () =>
        ghost.remove();
    }
    const height = shownHeight ?? before.height;
    if (height !== after.height) {
      const grow = list.animate({ height: [`${height}px`, `${after.height}px`] }, fade);
      growing.current = grow;
      grow.onfinish = () => {
        growing.current = null;
      };
    }
  });

  return listRef;
}
