import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { formatDollars } from '@/lib/money';
import { motionAllowed, timing } from '@/lib/motion';
import { Triangle } from './Icons';

/** Counts from the value on screen to a new one; the first value just appears. */
function useRolled(target: number): number {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);

  useEffect(() => {
    const from = shownRef.current;
    if (from === target) return undefined;
    const show = (value: number) => {
      shownRef.current = value;
      setShown(value);
    };
    if (!motionAllowed()) {
      show(target);
      return undefined;
    }
    const { duration } = timing('--d-move', '--ease-out');
    // A count between two whole amounts stays whole, so the text keeps its width.
    const step = from % 100 === 0 && target % 100 === 0 ? 100 : 1;
    let start: number | null = null;
    let frame = requestAnimationFrame(function tick(now) {
      start ??= now;
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 4;
      show(t === 1 ? target : Math.round((from + (target - from) * eased) / step) * step);
      if (t < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return shown;
}

interface AmountProps {
  cents: number;
  signed?: boolean;
  className?: string;
}

export function Amount({ cents, signed, className }: AmountProps) {
  const shown = useRolled(cents);
  return <span className={cn('figure', className)}>{formatDollars(shown, { signed })}</span>;
}

/** A player's result: the figure stays neutral, the triangle says win or loss. */
export function Result({ cents }: { cents: number }) {
  if (cents === 0) return <span className="font-semibold text-muted">Even</span>;
  return (
    <span className="whitespace-nowrap">
      <span
        className={cn('mr-1.5 inline-block align-[0.1em]', cents > 0 ? 'text-green' : 'text-red')}
      >
        <Triangle down={cents < 0} />
      </span>
      <Amount cents={cents} signed className="text-[1.0625rem]" />
    </span>
  );
}
