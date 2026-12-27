import type { ReactNode } from 'react';
import { Page } from './Page';
import { Bang, Tick } from './Icons';

interface StatusCardProps {
  title: string;
  body?: ReactNode;
  tone?: 'red' | 'green' | 'orange';
  /** Buttons, the main one last. */
  children?: ReactNode;
}

/** A page that has one thing to say, and what to do about it. */
export function StatusCard({ title, body, tone = 'red', children }: StatusCardProps) {
  return (
    <Page>
      <section
        className="hero mx-auto mt-6 grid w-full max-w-[480px] justify-items-center gap-2 text-center"
        role={tone === 'green' ? undefined : 'alert'}
      >
        <span className="dot-icon mb-2 mt-2 !h-12 !w-12" data-tone={tone}>
          {tone === 'green' ? <Tick size={24} /> : <Bang size={24} />}
        </span>
        <h1 className="title text-[1.5rem]">{title}</h1>
        {body && <p className="max-w-[36ch] text-muted">{body}</p>}
        <div className="mt-3 flex flex-wrap justify-center gap-2.5">{children}</div>
      </section>
    </Page>
  );
}
