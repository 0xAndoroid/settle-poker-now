import { copyText } from '@/lib/clipboard';
import type { LiveSyncState } from '@/hooks/useLiveOutbox';
import type { LiveOutboxItem } from '@/lib/liveStorage';

interface SyncStatusPanelProps {
  syncState: LiveSyncState;
  pendingCount: number;
  failedItems?: ReadonlyArray<LiveOutboxItem>;
  onRetryItem?: (clientEventId: string) => Promise<void>;
  onDiscardItem?: (clientEventId: string) => Promise<void>;
  liveUrl: string;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function SyncStatusPanel({
  syncState,
  pendingCount,
  failedItems = [],
  onRetryItem,
  onDiscardItem,
  liveUrl,
  onToast,
}: SyncStatusPanelProps) {
  const copy = async () => {
    const ok = await copyText(liveUrl);
    onToast(ok ? 'live link copied' : 'could not copy live link', ok ? 'success' : 'error');
  };

  const share = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'settle.andrew.ee live game', url: liveUrl });
        return;
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
      }
    }
    await copy();
  };

  return (
    <section className="card" aria-labelledby="sync-status-heading">
      <div className="card-header">
        <span id="sync-status-heading" className="ticker-label-strong">
          sync
        </span>
        <span
          className={
            syncState === 'online'
              ? 'pill pill-gain'
              : syncState === 'error' || syncState === 'offline'
                ? 'pill pill-loss'
                : syncState === 'unsynced'
                  ? 'pill pill-warn'
                  : 'pill pill-live'
          }
        >
          {syncState}
        </span>
      </div>
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <span className="ticker-label">unsynced</span>
          <span className="num font-bold">{pendingCount}</span>
        </div>
        {failedItems.length > 0 && (
          <div className="border-t border-line pt-3 space-y-2">
            <span className="ticker-label-strong text-loss">
              sync paused · {failedItems.length}
            </span>
            {failedItems.map((item) => (
              <div
                key={item.clientEventId}
                className="border border-line bg-fill-1 p-2.5 space-y-2"
              >
                <p className="text-[12.5px] text-fg-dim break-words">
                  {item.lastError ?? 'Could not sync this change.'}
                </p>
                <div className="flex items-center gap-2">
                  {onRetryItem && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void onRetryItem(item.clientEventId)}
                    >
                      retry
                    </button>
                  )}
                  {onDiscardItem && (
                    <button
                      type="button"
                      className="btn btn-sm bg-transparent border-loss text-loss hover:bg-transparent hover:border-loss"
                      onClick={() => void onDiscardItem(item.clientEventId)}
                    >
                      discard
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={copy} className="btn h-11">
            copy link
          </button>
          <button type="button" onClick={share} className="btn btn-fill h-11">
            share
          </button>
        </div>
      </div>
    </section>
  );
}
