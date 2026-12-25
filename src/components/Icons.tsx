import type { ReactNode } from 'react';

function Line({ size = 20, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75 * (24 / 20)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none"
    >
      {children}
    </svg>
  );
}

export const ChevronDown = () => (
  <Line size={16}>
    <path d="M6 9.5l6 6 6-6" />
  </Line>
);

export const ChevronRight = () => (
  <Line size={16}>
    <path d="M9.5 6l6 6-6 6" />
  </Line>
);

export const CopyLink = () => (
  <Line>
    <path d="M10 14a4.2 4.2 0 0 0 6 .2l3-3a4.2 4.2 0 0 0-6-6l-1.2 1.2" />
    <path d="M14 10a4.2 4.2 0 0 0-6-.2l-3 3a4.2 4.2 0 0 0 6 6l1.2-1.2" />
  </Line>
);

export const Cross = () => (
  <Line size={18}>
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  </Line>
);

export const Plus = () => (
  <Line size={18}>
    <path d="M12 5v14M5 12h14" />
  </Line>
);

export const Tick = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M5.5 12.8l4.2 4.2 8.8-9.6"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const Bang = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 5v8M12 18.5v.1" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

export const Triangle = ({ down }: { down: boolean }) => (
  <svg viewBox="0 0 10 10" className="tri" aria-hidden="true">
    <path d={down ? 'M1.4 2.4h7.2L5 8.4z' : 'M1.4 7.6h7.2L5 1.6z'} />
  </svg>
);

export const VenmoMark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M20.1 2.35c.7 1.2 1 2.4 1 3.9 0 4.8-4.1 11-7.4 15.4H6L2.9 3.25l6.7-.6 1.7 13.2c1.5-2.5 3.4-6.4 3.4-9.1 0-1.5-.3-2.5-.7-3.3l5.7-.6.4-.5z"
    />
  </svg>
);

export const ZelleMark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="M5 4h14v2.5l-7 11h7V20H5v-2.5l7-11H5z" />
  </svg>
);
