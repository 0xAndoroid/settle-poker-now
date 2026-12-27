import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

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

/** Margin kept outside the active segment when scrolled, clearing the 18px edge fade. */
const REVEAL_PAD = 24;
/** Extra horizontal padding added per segment in scroll mode (14px vs 6px each side). */
const SCROLL_EXTRA_PAD = 16;

function updateFade(wrap: HTMLDivElement) {
  if (!wrap.hasAttribute('data-scroll')) {
    wrap.removeAttribute('data-fade');
    return;
  }
  const left = wrap.scrollLeft > 1;
  const right = wrap.scrollLeft + wrap.clientWidth < wrap.scrollWidth - 1;
  const next = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
  if (next) wrap.setAttribute('data-fade', next);
  else wrap.removeAttribute('data-fade');
}

function syncSegments(
  wrap: HTMLDivElement | null,
  track: HTMLDivElement | null,
  at: number,
  reveal: boolean,
  instant: boolean
) {
  if (!wrap || !track || wrap.clientWidth === 0) return;

  const buttons = Array.from(track.querySelectorAll<HTMLButtonElement>('button.segment'));
  if (buttons.length === 0) return;

  const wasScrolling = wrap.hasAttribute('data-scroll');
  let needsScroll: boolean;
  if (!wasScrolling) {
    needsScroll = buttons.some((b) => b.scrollWidth > b.clientWidth + 0.5);
  } else {
    const maxNatural = Math.max(
      0,
      ...buttons.map((b) => Math.max(0, b.offsetWidth - SCROLL_EXTRA_PAD))
    );
    needsScroll = maxNatural * buttons.length + 8 > wrap.clientWidth + 0.5;
  }

  const modeChanged = needsScroll !== wasScrolling;
  if (modeChanged) {
    if (needsScroll) wrap.setAttribute('data-scroll', '');
    else wrap.removeAttribute('data-scroll');
  }

  const snap = instant || modeChanged;
  if (snap) track.setAttribute('data-instant', '');

  if (needsScroll) {
    const btn = buttons[at];
    if (btn) {
      const left = btn.offsetLeft;
      const right = Math.max(4, track.offsetWidth - (left + btn.offsetWidth));
      track.style.setProperty('--thumb-l', `${left}px`);
      track.style.setProperty('--thumb-r', `${right}px`);
      if (reveal || modeChanged) {
        const btnRight = left + btn.offsetWidth;
        const viewL = wrap.scrollLeft;
        const viewR = viewL + wrap.clientWidth;
        if (left - REVEAL_PAD < viewL) {
          wrap.scrollLeft = Math.max(0, left - REVEAL_PAD);
        } else if (btnRight + REVEAL_PAD > viewR) {
          wrap.scrollLeft = Math.min(
            wrap.scrollWidth - wrap.clientWidth,
            btnRight + REVEAL_PAD - wrap.clientWidth
          );
        }
      }
    }
  } else {
    track.style.removeProperty('--thumb-l');
    track.style.removeProperty('--thumb-r');
    if (wrap.scrollLeft !== 0) wrap.scrollLeft = 0;
  }

  if (snap) {
    void track.offsetWidth;
    track.removeAttribute('data-instant');
  }

  updateFade(wrap);
}

/** The one round control for tabs and small choices, with a thumb that travels. */
export function Segments<K extends string>({
  label,
  segments,
  value,
  onChange,
  disabled = false,
  tabs = false,
}: SegmentsProps<K>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const emRef = useRef<HTMLSpanElement>(null);
  const at = Math.max(
    0,
    segments.findIndex((segment) => segment.key === value)
  );
  const [last, setLast] = useState<{ at: number; dir?: 'fwd' | 'back' }>({ at });
  if (last.at !== at) setLast({ at, dir: at > last.at ? 'fwd' : 'back' });

  const atRef = useRef(at);
  atRef.current = at;
  const mountedRef = useRef(false);
  const sig = segments.map((s) => `${s.key}:${s.label}:${s.count ?? ''}`).join('|');

  useLayoutEffect(() => {
    const first = !mountedRef.current;
    mountedRef.current = true;
    syncSegments(wrapRef.current, trackRef.current, at, true, first);
  }, [at, sig]);

  useEffect(() => {
    const wrap = wrapRef.current;
    const track = trackRef.current;
    const em = emRef.current;
    if (!wrap || !track || typeof ResizeObserver === 'undefined') return undefined;
    const run = () => syncSegments(wrap, track, atRef.current, false, true);
    const ro = new ResizeObserver(run);
    ro.observe(wrap);
    ro.observe(track);
    if (em) ro.observe(em);
    void document.fonts?.ready.then(run);
    return () => ro.disconnect();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (!step || disabled) return;
    event.preventDefault();
    const next = step(at, segments.length - 1);
    onChange(segments[next]!.key);
    event.currentTarget.querySelectorAll('button')[next]?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={wrapRef}
      className="segments-wrap"
      onScroll={(event) => updateFade(event.currentTarget)}
    >
      <div
        ref={trackRef}
        role={tabs ? 'tablist' : 'radiogroup'}
        aria-label={label}
        className="segments"
        data-dir={last.dir}
        style={{ '--at': at, '--of': segments.length }}
        onKeyDown={onKeyDown}
      >
        <span ref={emRef} className="segments-em" aria-hidden="true" />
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
    </div>
  );
}
