interface MastheadProps {
  onReset: () => void;
  showReset: boolean;
}

export function Masthead({ onReset, showReset }: MastheadProps) {
  return (
    <header className="masthead">
      <div className="shell">
        <button
          type="button"
          onClick={onReset}
          className="-ml-1 flex min-h-11 items-center gap-2.5 rounded-[var(--r-sm)] px-1 py-1"
          aria-label="settle.andrew.ee, go to the start page"
        >
          <Brandmark />
          <span className="text-[0.9375rem] font-[650] tracking-[-0.01em]">
            settle<span className="font-medium text-muted">.andrew.ee</span>
          </span>
        </button>
        {showReset && (
          <button type="button" onClick={onReset} className="btn btn-sm">
            New game
          </button>
        )}
      </div>
    </header>
  );
}

function Brandmark() {
  return (
    <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true" className="flex-none">
      <rect width="32" height="32" rx="10" fill="var(--surface)" />
      <path
        d="M7 21.5 L12.5 14.5 L17 18 L25 10.5"
        stroke="var(--blue-mark)"
        strokeWidth="2.2"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12.5" cy="14.5" r="2.1" fill="var(--green-mark)" />
      <circle cx="25" cy="10.5" r="2.1" fill="var(--red-mark)" />
    </svg>
  );
}
