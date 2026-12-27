import { useState } from 'react';
import { StatusCard } from './StatusCard';

interface LoadProblemProps {
  /** The server answered that there is no such game. */
  missing: boolean;
  /** The link itself is malformed (truncated or trailing punctuation). */
  invalid?: boolean;
  what: 'game' | 'table';
  /** What the server said, when it answered with something else. */
  message: string | null;
  onRetry: () => Promise<void>;
  onStart: () => void;
}

/** A shared link or a live table that did not open. The page keeps trying by itself. */
export function LoadProblem({
  missing,
  invalid = false,
  what,
  message,
  onRetry,
  onStart,
}: LoadProblemProps) {
  const [trying, setTrying] = useState(false);
  if (missing) {
    const body = invalid
      ? `That ${what} link looks incomplete or invalid. Check the link or ask for a new one.`
      : `There is no ${what} at this link. Check it, or ask for a new one.`;
    return (
      <StatusCard title="Not found" body={body}>
        <button type="button" className="btn btn-primary" onClick={onStart}>
          Go to the start page
        </button>
      </StatusCard>
    );
  }
  return (
    <StatusCard title={`Can’t reach the ${what}`} body={`${message ?? ''} Trying again…`.trim()}>
      <button
        type="button"
        className="btn btn-primary"
        disabled={trying}
        aria-busy={trying}
        onClick={() => {
          setTrying(true);
          void onRetry().finally(() => setTrying(false));
        }}
      >
        Try now
      </button>
    </StatusCard>
  );
}
