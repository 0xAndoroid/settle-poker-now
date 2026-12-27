import { MAX_OUTBOX_ATTEMPTS, type LiveOutboxItem } from '@/lib/liveStorage';
import { count } from '@/lib/money';

interface FailedChangesPanelProps {
  items: ReadonlyArray<LiveOutboxItem>;
  describe: (item: LiveOutboxItem) => string;
  onRetry: (clientEventId: string) => Promise<void>;
  onDiscard: (clientEventId: string) => Promise<void>;
  /** Count of newer queued changes blocked behind failed items. */
  blockedCount?: number;
  /** Local browser storage failure preventing durable saves. */
  storageError?: string | null;
  /** True when the live table is already finalized on the server. */
  finalized?: boolean;
}

/** Changes that could not be saved and wait for a decision. */
export function FailedChangesPanel({
  items,
  describe,
  onRetry,
  onDiscard,
  blockedCount = 0,
  storageError = null,
  finalized = false,
}: FailedChangesPanelProps) {
  if (items.length === 0 && !storageError) return null;
  const failedBlockingCount = items.filter(
    (item) =>
      item.status === 'failed' ||
      (item.status === 'error' && item.attempts >= MAX_OUTBOX_ATTEMPTS)
  ).length;

  return (
    <section className="card" role="alert" aria-labelledby="failed-heading">
      <div className="card-head">
        <h2 id="failed-heading">
          Not saved
          {items.length > 0 && (
            <span className="num ml-2 text-[0.875rem] font-medium text-muted">
              {items.length}
            </span>
          )}
        </h2>
      </div>
      {storageError && <p className="mt-1 text-red">{storageError}</p>}
      {!finalized && blockedCount > 0 && failedBlockingCount > 0 && (
        <p className="mt-1 text-muted">
          Not saved: {count(failedBlockingCount, 'change')} failed and{' '}
          {count(blockedCount, 'newer change')} {blockedCount === 1 ? 'is' : 'are'} waiting behind{' '}
          {failedBlockingCount === 1 ? 'it' : 'them'}. Retry or discard the failed{' '}
          {failedBlockingCount === 1 ? 'change' : 'changes'} to resume syncing.
        </p>
      )}
      {items.length > 0 && (
        <ul className="rows mt-1">
          {items.map((item) => {
            const rejected = item.status === 'rejected';
            const reason =
              item.lastError ??
              (finalized
                ? 'Was still waiting on this device when the table was finished.'
                : rejected
                  ? 'Could not be saved because the table changed. Re-enter if still needed.'
                  : null);
            return (
              <li key={item.clientEventId} className="row">
                <p className="break-anywhere font-semibold">{describe(item)}</p>
                {reason && <p className="break-anywhere caption">{reason}</p>}
                <div className="mt-2 flex gap-2 pb-1">
                  {finalized || rejected ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void onDiscard(item.clientEventId).catch(() => undefined)}
                    >
                      Dismiss
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void onRetry(item.clientEventId).catch(() => undefined)}
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => void onDiscard(item.clientEventId).catch(() => undefined)}
                      >
                        Discard
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
