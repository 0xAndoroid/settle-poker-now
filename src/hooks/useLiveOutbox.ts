import { ApiError } from '@/lib/apiClient';
import { errorMessage, isConnectionError } from '@/lib/errors';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sendLiveOutboxRequest,
  type LiveOutboxRequest,
} from '@/lib/liveApiClient';
import {
  LiveStorageError,
  MAX_OUTBOX_ATTEMPTS,
  STORAGE_UNAVAILABLE_MESSAGE,
  deleteLiveOutboxItemsByIds,
  findDependentEventIds,
  isAutoRetryable,
  isPending,
  outboxBackoffMs,
  pendingInDependencyOrder,
  rejectDependencies,
  resolvedIds,
  resolveOutboxRequest,
  listLiveOutboxItems,
  newClientEventId,
  putLiveOutboxItem,
  updateLiveOutboxItem,
  type LiveOutboxItem,
  type LiveOutboxStatus,
} from '@/lib/liveStorage';
import { matchesLossOffer } from '@/lib/livePlayers';
import { deriveLiveBankSummary, deriveLivePlayerSummaries, latestBuyInId } from '@/lib/liveProjection';
import { count } from '@/lib/money';
import type { LiveChipCheckpoint, LiveEntry, LiveEntryInput, LiveGameSnapshot, LivePlayer } from '@/lib/types';

export type LiveSyncState = 'online' | 'syncing' | 'offline' | 'unsynced' | 'error';

interface Options {
  snapshot?: LiveGameSnapshot | null;
  actorLabel: string | null;
  onSnapshot: (snapshot: LiveGameSnapshot) => void;
  onError?: (message: string) => void;
  broadcast?: () => void;
}

export interface FlushOptions {
  background?: boolean;
  ignoreBackoff?: boolean;
}

export function useLiveOutbox(
  gameId: string,
  options: Options
): {
  items: LiveOutboxItem[];
  failedItems: LiveOutboxItem[];
  pendingCount: number;
  syncState: LiveSyncState;
  storageError: string | null;
  reload: () => Promise<void>;
  queue: (request: LiveOutboxRequest) => Promise<void>;
  flush: (opts?: FlushOptions) => Promise<void>;
  retryItem: (clientEventId: string) => Promise<void>;
  discardItem: (clientEventId: string) => Promise<void>;
} {
  const [items, setItems] = useState<LiveOutboxItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const flushingRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const reportStorageError = useCallback((err: unknown): LiveStorageError => {
    const storageErr =
      err instanceof LiveStorageError ? err : new LiveStorageError(STORAGE_UNAVAILABLE_MESSAGE, err);
    setStorageError(storageErr.message);
    optionsRef.current.onError?.(storageErr.message);
    return storageErr;
  }, []);

  const reload = useCallback(async () => {
    try {
      const rows = await listLiveOutboxItems(gameId);
      setItems(rows);
      setStorageError(null);
    } catch (err) {
      const message = err instanceof LiveStorageError ? err.message : STORAGE_UNAVAILABLE_MESSAGE;
      setStorageError(message);
    }
  }, [gameId]);

  const flush = useCallback(async (opts?: FlushOptions) => {
    if (flushingRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setLastError('offline');
      return;
    }
    flushingRef.current = true;
    setSyncing(true);
    setLastError(null);
    const notifiedDependents = new Set<string>();
    try {
      const rows = await listLiveOutboxItems(gameId);
      setItems(rows);
      setStorageError(null);
      const ids = resolvedIds(rows, optionsRef.current.snapshot);
      const now = Date.now();
      const pendingRows = pendingInDependencyOrder(rows);
      for (const item of pendingRows) {
        const key = `pending_${item.clientEventId}`;
        const saved = ids.get(key);
        if (saved) {
          await updateLiveOutboxItem(item.clientEventId, {
            status: 'synced', resolvedId: saved, nextRetryAt: null, lastError: null,
          });
          await reload();
          continue;
        }
        const { request, state } = resolveOutboxRequest(item.request, ids);
        if (state === 'pending') continue;
        if (state === 'rejected') {
          rejectDependencies(ids, item);
          await updateLiveOutboxItem(item.clientEventId, {
            status: 'rejected',
            nextRetryAt: null,
            lastError: 'Depends on a change that was not saved. Re-enter if still needed.',
          });
          if (!notifiedDependents.has(item.clientEventId)) {
            optionsRef.current.onError?.(
              'Could not save a dependent change because the table changed. Review and re-enter if still needed.'
            );
          }
          await reload();
          continue;
        }
        if (item.status === 'failed') break;
        if (item.attempts >= MAX_OUTBOX_ATTEMPTS) {
          await updateLiveOutboxItem(item.clientEventId, {
            status: 'failed',
            nextRetryAt: null,
            lastError: item.lastError ?? 'It was tried several times.',
          });
          await reload();
          break;
        }
        if (!opts?.ignoreBackoff && !isAutoRetryable(item, now)) break;
        const nextAttempts = item.attempts + 1;
        await updateLiveOutboxItem(item.clientEventId, {
          status: 'syncing',
          attempts: nextAttempts,
          nextRetryAt: null,
          lastError: null,
        });
        await reload();
        try {
          const snapshot = await sendLiveOutboxRequest({
            gameId,
            clientEventId: item.clientEventId,
            actorLabel: optionsRef.current.actorLabel,
            request,
          });
          for (const [id, saved] of resolvedIds([], snapshot)) ids.set(id, saved);
          await updateLiveOutboxItem(item.clientEventId, {
            status: 'synced',
            resolvedId: ids.get(key) ?? undefined,
            nextRetryAt: null,
            lastError: null,
          });
          optionsRef.current.onSnapshot(snapshot);
          optionsRef.current.broadcast?.();
        } catch (err) {
          const shortcut = request.kind === 'add_entry' && request.body.lossOffer !== undefined;
          const rejected = err instanceof ApiError &&
            (err.status === 400 || (shortcut && (err.status === 409 || err.status === 423)));
          const terminal = !rejected && err instanceof ApiError && (
            err.status === 404 ||
            err.status === 423 ||
            (err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 409 && err.status !== 429)
          );
          const exhausted = !rejected && !terminal && nextAttempts >= MAX_OUTBOX_ATTEMPTS;
          const failed = terminal || exhausted;
          if (rejected) rejectDependencies(ids, item);
          const dependentIds = rejected
            ? findDependentEventIds(pendingRows, item.clientEventId).filter(
                (id) => id !== item.clientEventId
              )
            : [];
          for (const id of dependentIds) notifiedDependents.add(id);
          const message = errorMessage(err, 'It could not be saved.');
          const toastMessage =
            dependentIds.length > 0
              ? `Could not save this change and ${count(dependentIds.length, 'dependent change')} because the table changed. Review and re-enter if still needed.`
              : message;
          const nextStatus: LiveOutboxStatus = rejected
            ? 'rejected'
            : failed
              ? 'failed'
              : 'error';
          const nextRetryAt = nextStatus === 'error' ? Date.now() + outboxBackoffMs(nextAttempts) : null;
          await updateLiveOutboxItem(item.clientEventId, {
            status: nextStatus,
            nextRetryAt,
            lastError: message,
          });
          setLastError(message);
          // A lost connection is no news: the change waits here and the page shows that.
          const suppressToast =
            isConnectionError(err) || (opts?.background === true && item.lastError === message);
          if (!suppressToast) {
            optionsRef.current.onError?.(toastMessage);
          }
          if (!rejected) break;
        } finally {
          await reload();
        }
      }
    } catch (err) {
      if (err instanceof LiveStorageError) {
        setStorageError(err.message);
        if (!opts?.background) optionsRef.current.onError?.(err.message);
      } else {
        throw err;
      }
    } finally {
      flushingRef.current = false;
      setSyncing(false);
    }
  }, [gameId, reload]);

  const queue = useCallback(
    async (request: LiveOutboxRequest) => {
      if (isFinalCashout(request) && request.body.finalBuyInId === undefined) {
        const snapshot = optionsRef.current.snapshot;
        if (!snapshot) throw new Error('Wait until the table has loaded, then cash out.');
        let existing: LiveOutboxItem[];
        try {
          existing = await listLiveOutboxItems(gameId);
        } catch (err) {
          throw reportStorageError(err);
        }
        const projected = projectPending(snapshot, existing);
        const finalBuyInId = latestBuyInId(projected.entries, request.body.playerId);
        request = { ...request };
        request.body = { ...request.body, finalBuyInId };
      }
      const clientEventId = newClientEventId();
      const item: LiveOutboxItem = {
        clientEventId,
        gameId,
        request,
        createdAt: Date.now(),
        attempts: 0,
        status: 'pending',
        lastError: null,
        nextRetryAt: null,
      };
      try {
        await putLiveOutboxItem(item);
        setStorageError(null);
      } catch (err) {
        throw reportStorageError(err);
      }
      await reload();
      optionsRef.current.broadcast?.();
      void flush();
    },
    [flush, gameId, reload, reportStorageError]
  );

  const retryItem = useCallback(
    async (clientEventId: string) => {
      try {
        await updateLiveOutboxItem(clientEventId, {
          status: 'pending',
          attempts: 0,
          nextRetryAt: null,
          lastError: null,
        });
        setStorageError(null);
      } catch (err) {
        reportStorageError(err);
        return;
      }
      setLastError(null);
      await reload();
      optionsRef.current.broadcast?.();
      await flush({ ignoreBackoff: true });
    },
    [flush, reload, reportStorageError]
  );

  const discardItem = useCallback(
    async (clientEventId: string) => {
      try {
        const rows = await listLiveOutboxItems(gameId);
        const idsToDelete = findDependentEventIds(rows, clientEventId);
        await deleteLiveOutboxItemsByIds(idsToDelete);
        setStorageError(null);
      } catch (err) {
        reportStorageError(err);
        return;
      }
      setLastError(null);
      await reload();
      optionsRef.current.broadcast?.();
    },
    [gameId, reload, reportStorageError]
  );

  const waitingForSnapshot = options.snapshot === null;
  useEffect(() => {
    if (waitingForSnapshot) void reload();
    else void flush({ background: true });
  }, [flush, reload, waitingForSnapshot]);

  useEffect(() => {
    const onOnline = () => {
      void flush({ background: true, ignoreBackoff: true });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flush]);

  const failedItems = items.filter(
    (item) =>
      item.status === 'failed' ||
      item.status === 'rejected' ||
      (item.status === 'error' && item.attempts >= MAX_OUTBOX_ATTEMPTS)
  );
  const pendingCount = items.filter(isPending).length;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const syncState: LiveSyncState = offline
    ? 'offline'
    : syncing
      ? 'syncing'
      : storageError || lastError || failedItems.length > 0
        ? 'error'
        : pendingCount > 0
          ? 'unsynced'
          : 'online';

  return {
    items,
    failedItems,
    pendingCount,
    syncState,
    storageError,
    reload,
    queue,
    flush,
    retryItem,
    discardItem,
  };
}

function isFinalCashout(
  request: LiveOutboxRequest
): request is Extract<LiveOutboxRequest, { kind: 'add_entry' }> {
  return request.kind === 'add_entry' && request.body.entryType === 'cash_out' && request.body.isFinal === true;
}

export function projectPending(
  snapshot: LiveGameSnapshot,
  items: ReadonlyArray<LiveOutboxItem>
): LiveGameSnapshot {
  // An item can be applied server-side before the outbox learns about it
  // (response lost, retry pending) — a poll snapshot then already contains
  // the entry. Replaying it on top would double-count the amount, so any
  // clientEventId already present in the snapshot is skipped.
  const appliedEventIds = new Set<string>();
  for (const player of snapshot.players) {
    if (player.clientEventId) appliedEventIds.add(player.clientEventId);
  }
  for (const entry of snapshot.entries) appliedEventIds.add(entry.clientEventId);
  for (const checkpoint of snapshot.chipCheckpoints) appliedEventIds.add(checkpoint.clientEventId);
  for (const event of snapshot.audit) {
    if (event.clientEventId) appliedEventIds.add(event.clientEventId);
  }
  const serverApplied = (clientEventId: string) => appliedEventIds.has(clientEventId);
  const pending = pendingInDependencyOrder(items).filter((item) => !serverApplied(item.clientEventId));
  if (pending.length === 0) return snapshot;
  const game = { ...snapshot.game };
  const players: LivePlayer[] = snapshot.players.map((player) => ({ ...player }));
  const entries: LiveEntry[] = snapshot.entries.map((entry) => ({ ...entry }));
  const chipCheckpoints: LiveChipCheckpoint[] = snapshot.chipCheckpoints.map((checkpoint) => ({
    ...checkpoint,
  }));

  const ids = resolvedIds(items, snapshot);
  for (const item of pending) {
    const createdAt = item.createdAt;
    const { request, state } = resolveOutboxRequest(item.request, ids);
    if (state === 'rejected') {
      rejectDependencies(ids, item);
      continue;
    }
    if (isFinalCashout(request) && request.body.finalBuyInId !== undefined &&
        request.body.finalBuyInId !== latestBuyInId(entries, request.body.playerId)) continue;
    if (request.kind === 'set_ledger_balancing') {
      game.ledgerBalancing = request.body.ledgerBalancing;
    } else if (request.kind === 'add_player') {
      const playerId = `pending_${item.clientEventId}`;
      players.push({
        gameId: snapshot.game.id,
        playerId,
        name: request.body.name,
        isHost: request.body.isHost === true,
        status: 'active',
        sortOrder: players.length,
        createdAt,
        updatedAt: createdAt,
      });
      if (request.body.isHost === true) {
        for (const player of players) player.isHost = player.playerId === playerId;
        game.hostPlayerId = playerId;
      }
    } else if (request.kind === 'patch_player') {
      const player = players.find((p) => p.playerId === request.playerId);
      if (player) {
        if (request.body.name !== undefined) player.name = request.body.name;
        if (request.body.status !== undefined) player.status = request.body.status;
        if (request.body.isHost === true) {
          for (const p of players) p.isHost = p.playerId === request.playerId;
          game.hostPlayerId = request.playerId;
        } else if (request.body.isHost === false && player.isHost) {
          player.isHost = false;
          game.hostPlayerId = null;
        }
      }
    } else if (request.kind === 'add_entry') {
      if (request.body.lossOffer && !matchesLossOffer(snapshot, request.body)) continue;
      entries.push(pendingEntry(snapshot.game.id, item, request.body));
      applyPendingPlayerStatus(
        players,
        request.body.playerId,
        request.body.entryType,
        request.body.amountCents,
        request.body.isFinal === true
      );
    } else if (request.kind === 'void_entry') {
      const entry = entries.find((row) => row.id === request.entryId);
      if (entry && entry.voidedAt === null) {
        entry.voidedAt = createdAt;
        entry.voidReason = request.body.voidReason ?? null;
        recalcPendingPlayerStatus(players, entries, entry.playerId);
      }
    } else {
      if (request.body.checkpointType === 'set_bank_total') {
        game.totalChipBankCents = request.body.amountCents;
      }
      const bank = deriveLiveBankSummary({
        ...snapshot,
        game,
        entries,
        chipCheckpoints,
      });
      const expected =
        request.body.checkpointType === 'set_bank_total'
          ? request.body.amountCents
          : request.body.checkpointType === 'verify_table_count'
            ? bank.chipsInPlayCents
            : bank.expectedBankOnHandCents;
      chipCheckpoints.push({
        id: `pending_${item.clientEventId}`,
        gameId: snapshot.game.id,
        checkpointType: request.body.checkpointType,
        amountCents: request.body.amountCents,
        expectedCents: expected,
        deltaCents: expected === null ? null : request.body.amountCents - expected,
        note: request.body.note ?? null,
        clientEventId: item.clientEventId,
        createdAt,
        createdBy: null,
      });
    }
  }

  const partial = {
    ...snapshot,
    game,
    players,
    entries,
    chipCheckpoints,
  };
  return {
    ...partial,
    playerSummaries: deriveLivePlayerSummaries(partial),
    bankSummary: deriveLiveBankSummary(partial),
  };
}

function applyPendingPlayerStatus(
  players: LivePlayer[],
  playerId: string,
  entryType: 'buy_in' | 'cash_out' | 'prior_payment',
  amountCents: number,
  isFinal: boolean
): void {
  const player = players.find((row) => row.playerId === playerId);
  if (!player) return;
  if (entryType === 'buy_in') {
    if (player.status === 'busted' || player.status === 'cashed_out') {
      player.status = 'active';
    }
    return;
  }
  if (entryType === 'cash_out' && isFinal) {
    player.status = amountCents === 0 ? 'busted' : 'cashed_out';
  }
}

/** Mirrors `recalcPlayerStatusStmt` in functions/lib/live-db.ts; entry order stands in for rowid. */
function recalcPendingPlayerStatus(players: LivePlayer[], entries: LiveEntry[], playerId: string): void {
  const player = players.find((row) => row.playerId === playerId);
  if (!player) return;
  let latest: LiveEntry | null = null;
  for (const entry of entries) {
    if (entry.playerId !== playerId || entry.voidedAt !== null) continue;
    if (entry.entryType !== 'buy_in' && !(entry.entryType === 'cash_out' && entry.isFinal)) continue;
    if (latest === null || entry.createdAt >= latest.createdAt) latest = entry;
  }
  if (latest) {
    player.status = latest.entryType === 'buy_in' ? 'active' : latest.amountCents === 0 ? 'busted' : 'cashed_out';
  } else if (player.status === 'busted' || player.status === 'cashed_out') {
    player.status = 'active';
  }
}

function pendingEntry(
  gameId: string,
  item: LiveOutboxItem,
  body: LiveEntryInput
): LiveEntry {
  return {
    id: `pending_${item.clientEventId}`,
    gameId,
    playerId: body.playerId,
    entryType: body.entryType,
    amountCents: body.amountCents,
    toPlayerId: body.toPlayerId ?? null,
    paymentMethod: body.paymentMethod ?? null,
    isFinal: body.isFinal === true,
    note: body.note ?? null,
    clientEventId: item.clientEventId,
    createdAt: item.createdAt,
    createdBy: null,
    voidedAt: null,
    voidedBy: null,
    voidReason: null,
  };
}
