import { useEffect, useState, type ReactNode } from 'react';
import { useWide } from '@/hooks/useWide';
import { cn } from '@/lib/cn';
import { isChangingRoute, isPageShown, markPageShown } from '@/lib/routing';
import { Segments, type Segment } from './Segments';

/** The frame of every page, with the one entrance its cards have. */
export function Page({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  const [entrance, setEntrance] = useState(() =>
    isChangingRoute() ? null : isPageShown() ? 'enter-content' : 'enter'
  );
  useEffect(markPageShown, []);
  return (
    <main className="shell">
      <div
        className={cn('page', entrance)}
        data-aside={aside ? '' : undefined}
        // A panel that is shown again would play the entrance again.
        onAnimationEnd={entrance === 'enter-content' ? () => setEntrance(null) : undefined}
      >
        {aside && <div className="page-aside">{aside}</div>}
        <div className="stack">{children}</div>
      </div>
    </main>
  );
}

interface TabbedPanelsProps<K extends string> {
  label: string;
  tabs: ReadonlyArray<Segment<K>>;
  active: K;
  onChange: (key: K) => void;
  panels: Record<K, ReactNode>;
}

/**
 * One copy of every card. A narrow screen shows one panel at a time and only
 * hides the others, so what was typed in them stays; a wide screen shows all.
 */
export function TabbedPanels<K extends string>({
  label,
  tabs,
  active,
  onChange,
  panels,
}: TabbedPanelsProps<K>) {
  const wide = useWide();
  const [leaving, setLeaving] = useState<{ key: K; dir: 'fwd' | 'back' } | null>(null);
  const [shown, setShown] = useState(active);

  if (shown !== active) {
    const at = (key: K) => tabs.findIndex((tab) => tab.key === key);
    setLeaving({ key: shown, dir: at(active) > at(shown) ? 'fwd' : 'back' });
    setShown(active);
  }

  const change = (key: K) => {
    onChange(key);
    // Pinned tabs mean the old panel was scrolled; the new one starts at its top.
    const bar = document.querySelector('.tabs');
    const area = document.querySelector('.panels');
    if (bar && area) {
      const over = bar.getBoundingClientRect().bottom - area.getBoundingClientRect().top;
      if (over > 0) window.scrollBy(0, -over);
    }
  };

  return (
    <>
      {!wide && (
        <div className="tabs">
          <Segments label={label} segments={tabs} value={active} onChange={change} tabs />
        </div>
      )}
      <div className="panels stack" data-tabbed={wide ? undefined : ''}>
        {tabs.map(({ key }) => {
          const out = !wide && leaving?.key === key && key !== active;
          return (
            <div
              key={key}
              id={`panel-${key}`}
              className="panel stack"
              hidden={!wide && key !== active && !out}
              inert={out}
              data-leave={out ? leaving.dir : undefined}
              data-enter={!wide && leaving && key === active ? leaving.dir : undefined}
              onAnimationEnd={(event) => {
                if (event.target !== event.currentTarget) return;
                // First the old panel goes, then the new one has arrived.
                if (out) setLeaving({ ...leaving, key: active });
                else if (key === active) setLeaving(null);
              }}
              {...(wide ? {} : { role: 'tabpanel', 'aria-labelledby': `tab-${key}` })}
            >
              {panels[key]}
            </div>
          );
        })}
      </div>
    </>
  );
}
