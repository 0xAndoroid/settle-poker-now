import { useState, type KeyboardEvent } from 'react';

export interface Segment<K extends string> {
  key: K;
  label: string;
  count?: number;
  /** A red dot for something that needs a look, until it is open; the text is for screen readers. */
  alert?: string;
}

interface SegmentsProps<K extends string> {
  label: string;
  segments: ReadonlyArray<Segment<K>>;
  value: K;
  onChange: (key: K) => void;
  disabled?: boolean;
  /** Tabs name their panels `panel-<key>`; without it this is one choice of a form. */
  tabs?: boolean;
}

const STEP: Record<string, (at: number, last: number) => number> = {
  ArrowLeft: (at, last) => (at === 0 ? last : at - 1),
  ArrowUp: (at, last) => (at === 0 ? last : at - 1),
  ArrowRight: (at, last) => (at === last ? 0 : at + 1),
  ArrowDown: (at, last) => (at === last ? 0 : at + 1),
  Home: () => 0,
  End: (_at, last) => last,
};

/** The one round control for tabs and small choices, with a thumb that travels. */
export function Segments<K extends string>({
  label,
  segments,
  value,
  onChange,
  disabled = false,
  tabs = false,
}: SegmentsProps<K>) {
  const at = Math.max(
    0,
    segments.findIndex((segment) => segment.key === value)
  );
  const [last, setLast] = useState<{ at: number; dir?: 'fwd' | 'back' }>({ at });
  if (last.at !== at) setLast({ at, dir: at > last.at ? 'fwd' : 'back' });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (!step) return;
    event.preventDefault();
    const next = step(at, segments.length - 1);
    onChange(segments[next]!.key);
    event.currentTarget.querySelectorAll('button')[next]?.focus();
  };

  return (
    <div
      role={tabs ? 'tablist' : 'radiogroup'}
      aria-label={label}
      className="segments"
      data-dir={last.dir}
      style={{ '--at': at, '--of': segments.length }}
      onKeyDown={onKeyDown}
    >
      <span className="segments-thumb" aria-hidden="true" />
      {segments.map((segment, i) => {
        const on = i === at;
        return (
          <button
            key={segment.key}
            type="button"
            className="segment"
            data-on={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(segment.key)}
            {...(tabs
              ? {
                  role: 'tab',
                  id: `tab-${segment.key}`,
                  'aria-selected': on,
                  'aria-controls': `panel-${segment.key}`,
                }
              : { role: 'radio', 'aria-checked': on })}
          >
            {segment.label}
            {segment.count !== undefined && segment.count > 0 && (
              <span className="num">{segment.count}</span>
            )}
            {segment.alert && !on && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--red-mark)]">
                <span className="sr-only">{segment.alert}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
