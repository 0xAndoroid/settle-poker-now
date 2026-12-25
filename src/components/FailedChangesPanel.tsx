import type { LiveOutboxItem } from '@/lib/liveStorage';

interface FailedChangesPanelProps {
  items: ReadonlyArray<LiveOutboxItem>;
  describe: (item: LiveOutboxItem) => string;
  onRetry: (clientEventId: string) => Promise<void>;
  onDiscard: (clientEventId: string) => Promise<void>;
}

/** Changes that could not be saved and wait for a decision. */
export function FailedChangesPanel({
  items,
  describe,
  onRetry,
  onDiscard,
}: FailedChangesPanelProps) {
  if (items.length === 0) return null;
  return (
    <section className="card" role="alert" aria-labelledby="failed-heading">
      <div className="card-head">
        <h2 id="failed-heading">Not saved</h2>
      </div>
      <ul className="rows">
        {items.map((item) => (
          <li key={item.clientEventId} className="row">
            <p className="break-anywhere font-semibold">{describe(item)}</p>
            {item.lastError && <p className="break-anywhere caption">{item.lastError}</p>}
            <div className="mt-2 flex gap-2 pb-1">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void onRetry(item.clientEventId)}
              >
                Try again
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => void onDiscard(item.clientEventId)}
              >
                Discard
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
