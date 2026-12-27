import type { LiveSyncState } from '@/hooks/useLiveOutbox';
import { MAX_OUTBOX_ATTEMPTS, isPending, type LiveOutboxItem } from './liveStorage';
import { count } from './money';

export interface LiveSyncBadge {
  label: string;
  tone: 'orange' | 'red';
}

export function countFailedBlocking(items: ReadonlyArray<LiveOutboxItem>): number {
  return items.filter(
    (item) =>
      item.status === 'failed' ||
      (item.status === 'error' && item.attempts >= MAX_OUTBOX_ATTEMPTS)
  ).length;
}

export function countBlockedPending(items: ReadonlyArray<LiveOutboxItem>): number {
  const failedBlocking = countFailedBlocking(items);
  if (failedBlocking === 0) return 0;
  const pending = items.filter(isPending).length;
  return Math.max(0, pending - failedBlocking);
}

/** Says only what is wrong; a change on its first way to the server is not. */
export function describeLiveSync(input: {
  syncState: LiveSyncState;
  pendingCount: number;
  outboxItems: ReadonlyArray<LiveOutboxItem>;
  stateError: string | null;
  storageError: string | null;
}): LiveSyncBadge | null {
  const { syncState, pendingCount, outboxItems, stateError, storageError } = input;
  if (storageError) {
    return { label: 'Storage unavailable', tone: 'red' };
  }
  const waiting = pendingCount > 0 ? `${count(pendingCount, 'change')} waiting` : null;
  if (syncState === 'offline') {
    return { label: waiting ? `Offline, ${waiting}` : 'Offline', tone: 'orange' };
  }
  const failedBlocking = countFailedBlocking(outboxItems);
  if (failedBlocking > 0) {
    const blocked = Math.max(0, pendingCount - failedBlocking);
    return {
      label:
        blocked > 0
          ? `Not saved: ${count(failedBlocking, 'change')} failed, ${blocked} waiting`
          : `Not saved: ${count(failedBlocking, 'change')} failed`,
      tone: 'red',
    };
  }
  const rejectedCount = outboxItems.filter((item) => item.status === 'rejected').length;
  if (rejectedCount > 0) {
    return { label: `Not saved: ${count(rejectedCount, 'change')} rejected`, tone: 'red' };
  }
  if (
    outboxItems.some((item) => isPending(item) && (item.status === 'error' || item.attempts > 1))
  ) {
    return { label: `Not saved yet, ${waiting}`, tone: 'orange' };
  }
  return stateError ? { label: 'Not updating. Trying again…', tone: 'orange' } : null;
}
