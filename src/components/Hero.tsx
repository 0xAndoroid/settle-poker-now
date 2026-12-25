import type { ReactNode } from 'react';

interface HeroProps {
  /** One quiet line over the figure, such as the date. */
  label?: ReactNode;
  corner?: ReactNode;
  title: ReactNode;
  /** A sentence, or a figure that needs a smaller size to share a line with its words. */
  long?: boolean;
  sub?: ReactNode;
  /** Small buttons at the end of the line under the title. */
  actions?: ReactNode;
  children?: ReactNode;
}

/** The one large card of a game page; its title is the page's main heading. */
export function Hero({ label, corner, title, long = false, sub, actions, children }: HeroProps) {
  return (
    <section className="hero">
      {(label || corner) && (
        <div className="mb-2.5 flex min-h-[22px] flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="label">{label}</p>
          {corner}
        </div>
      )}
      <h1 className="display" data-long={long}>
        {title}
      </h1>
      {(sub || actions) && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div
            className={`break-anywhere min-w-0 text-pretty text-[1rem] leading-6 text-muted${actions ? ' flex-1 basis-[4.5rem]' : ''}`}
          >
            {sub}
          </div>
          {actions}
        </div>
      )}
      {children && <div className="mt-[18px] grid grid-cols-1 gap-3">{children}</div>}
    </section>
  );
}
