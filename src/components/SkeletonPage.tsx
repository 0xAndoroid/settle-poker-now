import { useEffect } from 'react';
import { cn } from '@/lib/cn';
import { markPageShown } from '@/lib/routing';

interface SkeletonPageProps {
  /** What is loading, for screen readers. */
  label: string;
  /** Nothing was on screen before, so a quick answer should not flash the outline. */
  late?: boolean;
  onCancel?: () => void;
}

/** The outline of a game page: the large card and a list of rows. */
export function SkeletonPage({ label, late, onCancel }: SkeletonPageProps) {
  useEffect(() => {
    if (!late) markPageShown();
  }, [late]);

  return (
    <main
      className="shell skeleton-page"
      data-late={late ? '' : undefined}
      // It starts to fade in only when its wait is over.
      onAnimationStart={markPageShown}
    >
      <p role="status" className="sr-only">
        {label}
      </p>
      <div className="page" data-aside="">
        <div className="hero grid gap-4">
          <Block className="h-3.5 w-28" />
          <Block className="h-11 w-48 !rounded-[var(--r-sm)]" />
          <Block className="h-3.5 w-56" />
          {onCancel ? (
            <button type="button" className="btn mt-1" onClick={onCancel}>
              Cancel
            </button>
          ) : (
            <Block className="mt-1 h-11 !rounded-full" />
          )}
        </div>
        <div className="card">
          <div className="card-head">
            <Block className="h-4 w-24" />
          </div>
          {[36, 28, 40, 32, 24].map((width) => (
            <div key={width} className="flex items-center justify-between py-3.5">
              <div className="grid gap-2">
                <Block className="h-3.5" style={{ width: width * 4 }} />
                <Block className="h-3 w-20" />
              </div>
              <Block className="h-4 w-14" />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

function Block({ className, style }: { className: string; style?: { width: number } }) {
  return <div aria-hidden="true" className={cn('skeleton', className)} style={style} />;
}
