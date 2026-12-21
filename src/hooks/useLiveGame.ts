import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchLiveGameRemote,
  finalizeLiveGameRemote,
} from '@/lib/liveApiClient';
import { errorMessage, errorStatus as getErrorStatus } from '@/lib/errors';
import {
  deleteCachedLiveSnapshot,
  getCachedLiveSnapshot,
  newClientEventId,
  putCachedLiveSnapshot,
  type LiveOutboxItem,
} from '@/lib/liveStorage';
import type {
  LiveSettlementChoice,
  LedgerBalancing,
  LiveGameSnapshot,
  LiveEntryInput,
  LivePlayerStatus,
  PersistedGameSnapshot,
} from '@/lib/types';
import { projectPending, useLiveOutbox, type LiveSyncState } from './useLiveOutbox';

export type LiveLoadStatus = 'loading' | 'success' | 'error';

interface LiveGameState {
  status: LiveLoadStatus;
  game: LiveGameSnapshot | null;
  serverGame: LiveGameSnapshot | null;
  error: string | null;
  errorStatus: number | null;
}

interface Options {
  actorLabel?: string | null;
  onError?: (message: string) => void;
}

const POLL_INTERVAL_MS = 4000;
const CHANNEL_NAME = 'settle-live-game';

export function useLiveGame(
  gameId: string,
  options: Options = {}
): {
  state: LiveGameState;
  outboxItems: LiveOutboxItem[];
  failedOutboxItems: LiveOutboxItem[];
  pendingCount: number;
  syncState: LiveSyncState;
  refresh: () => Promise<void>;
  retryOutboxItem: (clientEventId: string) => Promise<void>;
  discardOutboxItem: (clientEventId: string) => Promise<void>;
  setLedgerBalancing: (ledgerBalancing: LedgerBalancing) => Promise<void>;
  addPlayer: (name: string, isHost?: boolean) => Promise<void>;
  updatePlayer: (
    playerId: string,
    patch: { name?: string; status?: LivePlayerStatus; isHost?: boolean }
  ) => Promise<void>;
  addEntry: (body: LiveEntryInput) => Promise<void>;
  voidEntry: (entryId: string, voidReason?: string | null) => Promise<void>;
  addChipCheckpoint: (body: {
    checkpointType: 'set_bank_total' | 'verify_table_count' | 'verify_bank_count';
    amountCents: number;
    note?: string | null;
  }) => Promise<void>;
  finalize: (
    choice: LiveSettlementChoice
  ) => Promise<{ game: PersistedGameSnapshot; redirectPath: string } | null>;
} {
  const actorLabel = options.actorLabel ?? null;
  const [state, setState] = useState<LiveGameState>({
    status: 'loading',
    game: null,
    serverGame: null,
    error: null,
    errorStatus: null,
  });
  const abortRef = useRef<AbortController | null>(null);
  const version = useRef<number | null>(0);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const lastRefreshErrorRef = useRef<string | null>(null);
  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;

  const acceptSnapshot = useCallback(
    (snapshot: LiveGameSnapshot, source: 'cache' | 'poll' | 'mutation' | 'peer') => {
      if (snapshot.game.id !== gameId || version.current === null) return;
      if (snapshot.game.version < version.current) return;
      version.current = snapshot.game.version;
      lastRefreshErrorRef.current = null;
      if (source !== 'cache') void putCachedLiveSnapshot(snapshot);
      setState({
        status: 'success',
        game: snapshot,
        serverGame: snapshot,
        error: null,
        errorStatus: null,
      });
      if (source === 'mutation') {
        channelRef.current?.postMessage({ type: 'snapshot', gameId, snapshot });
      }
    },
    [gameId]
  );

  const {
    items,
    failedItems,
    pendingCount,
    syncState,
    reload,
    queue: enqueue,
    flush,
    retryItem,
    discardItem,
  } = useLiveOutbox(gameId, {
    actorLabel,
    snapshot: state.serverGame,
    onSnapshot: (snapshot) => acceptSnapshot(snapshot, 'mutation'),
    onError: (message) => onErrorRef.current?.(message),
    broadcast: () => {
      channelRef.current?.postMessage({ type: 'outbox', gameId });
    },
  });

  useEffect(() => {
    setState({
      status: 'loading',
      game: null,
      serverGame: null,
      error: null,
      errorStatus: null,
    });
    version.current = 0;
    let active = true;
    void getCachedLiveSnapshot(gameId).then((cached) => {
      if (cached && active) acceptSnapshot(cached, 'cache');
    });
    return () => {
      active = false;
      version.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [acceptSnapshot, gameId]);

  const refresh = useCallback(async (opts?: { background?: boolean }) => {
    if (abortRef.current || version.current === null) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const snapshot = await fetchLiveGameRemote(gameId, ctrl.signal);
      if (!ctrl.signal.aborted) acceptSnapshot(snapshot, 'poll');
    } catch (err) {
      if (ctrl.signal.aborted || (err as Error).name === 'AbortError') return;
      const message = errorMessage(err);
      const status = getErrorStatus(err);
      if (status === 404) {
        version.current = null;
        void deleteCachedLiveSnapshot(gameId);
      }
      setState((prev) =>
        prev.game && status !== 404
          ? { ...prev, error: message, errorStatus: status }
          : {
              status: 'error',
              game: null,
              serverGame: null,
              error: message,
              errorStatus: status,
            }
      );
      const suppressToast = opts?.background === true && lastRefreshErrorRef.current === message;
      lastRefreshErrorRef.current = message;
      if (!suppressToast) onErrorRef.current?.(message);
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  }, [acceptSnapshot, gameId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const projected = useMemo(() => state.serverGame
    ? { ...state, game: projectPending(state.serverGame, items) }
    : state, [state, items]);

  useEffect(() => {
    const channel =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    channelRef.current = channel;
    if (!channel) return undefined;
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as
        | { type: 'snapshot'; gameId: string; snapshot: LiveGameSnapshot }
        | { type: 'outbox'; gameId: string };
      if (data.gameId !== gameId) return;
      if (data.type === 'snapshot') {
        acceptSnapshot(data.snapshot, 'peer');
      } else {
        void reload().then(() => flush({ background: true }));
      }
    };
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [acceptSnapshot, flush, gameId, reload]);

  useEffect(() => {
    let timer: number | null = null;
    const tick = () => {
      if (document.hidden || version.current === null) return;
      void refresh({ background: true });
      void flush({ background: true });
    };
    const start = () => {
      if (timer !== null) return;
      timer = window.setInterval(tick, POLL_INTERVAL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        tick();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush, refresh]);

  const finalize = useCallback(
    async (choice: LiveSettlementChoice) => {
      if (!state.serverGame) return null;
      if (pendingCount > 0) {
        onErrorRef.current?.('Sync pending live changes before finalizing.');
        return null;
      }
      try {
        return await finalizeLiveGameRemote({
          gameId,
          actorLabel,
          ...choice,
          clientEventId: newClientEventId(),
        });
      } catch (err) {
        const message = errorMessage(err, 'Could not finalize live game.');
        onErrorRef.current?.(message);
        return null;
      }
    },
    [actorLabel, gameId, pendingCount, state.serverGame]
  );

  return useMemo(
    () => ({
      state: projected,
      outboxItems: items,
      failedOutboxItems: failedItems,
      pendingCount,
      syncState,
      refresh: () => refresh(),
      retryOutboxItem: retryItem,
      discardOutboxItem: discardItem,
      setLedgerBalancing: (ledgerBalancing: LedgerBalancing) =>
        enqueue({ kind: 'set_ledger_balancing', body: { ledgerBalancing } }),
      addPlayer: (name: string, isHost?: boolean) =>
        enqueue({ kind: 'add_player', body: { name, isHost } }),
      updatePlayer: (
        playerId: string,
        patch: { name?: string; status?: LivePlayerStatus; isHost?: boolean }
      ) => enqueue({ kind: 'patch_player', playerId, body: patch }),
      addEntry: (body: LiveEntryInput) => enqueue({ kind: 'add_entry', body }),
      voidEntry: (entryId: string, voidReason?: string | null) =>
        enqueue({ kind: 'void_entry', entryId, body: { voidReason } }),
      addChipCheckpoint: (body: {
        checkpointType: 'set_bank_total' | 'verify_table_count' | 'verify_bank_count';
        amountCents: number;
        note?: string | null;
      }) => {
        if (
          body.checkpointType === 'verify_bank_count' &&
          state.game?.bankSummary.totalChipBankCents === null
        ) {
          return Promise.reject(new Error('Set a total chip bank before verifying bank count.'));
        }
        return enqueue({ kind: 'chip_checkpoint', body });
      },
      finalize,
    }),
    [discardItem, enqueue, failedItems, finalize, items, pendingCount, projected, refresh, retryItem, state, syncState]
  );
}
