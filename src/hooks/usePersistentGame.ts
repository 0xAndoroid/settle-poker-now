import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchPersistentGame,
  finalizeGameRemote,
  setGameNoteRemote,
  setPaymentCompleted,
  setPaymentMethodsRemote,
  type PaymentMethodInput,
} from '@/lib/apiClient';
import { errorMessage, errorStatus as getErrorStatus, isConnectionError } from '@/lib/errors';
import { canonicalPayments } from '@/lib/settle';
import type { PersistedGameSnapshot, PersistedPayment } from '@/lib/types';

export type LoadStatus = 'loading' | 'success' | 'error';

interface PersistentGameState {
  status: LoadStatus;
  game: PersistedGameSnapshot | null;
  error: string | null;
  errorStatus: number | null;
}

const LOADING: PersistentGameState = {
  status: 'loading',
  game: null,
  error: null,
  errorStatus: null,
};

const POLL_INTERVAL_MS = 8000;

interface UsePersistentGameOptions {
  /** The game this browser has just created, shown while the first request runs. */
  initialGame?: PersistedGameSnapshot | null;
  /**
   * Called whenever a mutation fails. Lets the caller surface a toast.
   * The optimistic UI update is reverted automatically before this fires.
   * A failed load or poll is state instead: it is `state.error` until one succeeds.
   */
  onError?: (message: string) => void;
}

/**
 * `actorLabel` may override the hook-level label for this one call —
 * needed when identity and payment handles are saved in the same tick
 * (the hook's label still reflects the pre-pick identity).
 */
type SavePaymentMethodsArgs = Omit<PaymentMethodInput, 'gameId' | 'actorLabel'> & {
  actorLabel?: string | null;
};

/**
 * Owns the lifecycle of the post-finalize persistent game view.
 *
 * Mutation surface intentionally narrow:
 *   - `togglePayment` — flip a payment row's completion checkbox.
 *     Allowed even after finalize by design (the whole point of finalize
 *     is to lock the SHAPE of the plan while letting people check off
 *     who paid).
 *   - `savePaymentMethods` — register Venmo / Zelle handles for a player
 *     (also allowed after finalize — per-user UX setting).
 *   - `finalizeLegacy` — retroactively lock an old (pre-finalize-on-create)
 *     game. New games are always finalized at create time; this exists
 *     only for the demo + any legacy unfinalized D1 records.
 *
 * No structural mutations (adjustments / isolations / aliases) — those
 * are seeded at finalize time and the lock prevents further edits. The
 * worker enforces this with a 423 response.
 */
export function usePersistentGame(
  gameId: string,
  actorLabel: string | null,
  options: UsePersistentGameOptions = {}
): {
  state: PersistentGameState;
  refresh: () => Promise<void>;
  togglePayment: (paymentId: string, completed: boolean) => Promise<void>;
  savePaymentMethods: (
    args: SavePaymentMethodsArgs
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  saveNote: (note: string | null) => Promise<boolean>;
  finalizeLegacy: () => Promise<boolean>;
} {
  const [state, setState] = useState<PersistentGameState>(() =>
    options.initialGame?.game.id === gameId
      ? { status: 'success', game: options.initialGame, error: null, errorStatus: null }
      : LOADING
  );

  const abortRef = useRef<AbortController | null>(null);
  const writes = useRef(new Map<string, Promise<void>>());
  const [pending, setPending] = useState(
    () => new Map<string, Pick<PersistedPayment, 'completedAt' | 'completedBy'>>()
  );
  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;

  const currentId = useRef(gameId);
  currentId.current = gameId;
  const accept = useCallback((game: PersistedGameSnapshot) => {
    if (currentId.current !== game.game.id) return;
    setState((prev) => {
      if (prev.game && prev.game.game.updatedAt > game.game.updatedAt) {
        return prev;
      }
      return { status: 'success', game, error: null, errorStatus: null };
    });
  }, []);

  const refresh = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const game = await fetchPersistentGame(gameId, ctrl.signal);
      if (!ctrl.signal.aborted) accept(game);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      const message = errorMessage(err);
      const status = getErrorStatus(err);
      setState((prev) =>
        // Don't tear down a successfully-loaded view on a transient
        // poll error; keep the last good state and say so on the page.
        prev.game
          ? { status: 'success', game: prev.game, error: message, errorStatus: status }
          : { status: 'error', game: null, error: message, errorStatus: status }
      );
    }
  }, [accept, gameId]);

  useEffect(() => {
    setState((prev) => (prev.game?.game.id === gameId ? prev : LOADING));
    void refresh();
    return () => abortRef.current?.abort();
  }, [gameId, refresh]);

  useEffect(() => {
    let timer: number | null = null;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refresh();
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
        refresh();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);

  const reportError = useCallback((err: unknown) => {
    onErrorRef.current?.(`Not saved. ${errorMessage(err)}`);
  }, []);

  const togglePayment = useCallback(
    async (paymentId: string, completed: boolean) => {
      const next = {
        completedAt: completed ? Date.now() : null,
        completedBy: completed ? actorLabel : null,
      };
      setPending((prev) => new Map(prev).set(paymentId, next));
      const previous = writes.current.get(paymentId) ?? Promise.resolve();
      const write = previous
        .then(() => setPaymentCompleted({ gameId, paymentId, completed, actorLabel }))
        .then(accept, reportError);
      writes.current.set(paymentId, write);
      await write;
      if (writes.current.get(paymentId) !== write) return;
      writes.current.delete(paymentId);
      setPending((prev) => {
        const remaining = new Map(prev);
        remaining.delete(paymentId);
        return remaining;
      });
    },
    [accept, actorLabel, gameId, reportError]
  );

  const savePaymentMethods = useCallback(
    async ({
      actorLabel: actorOverride,
      ...args
    }: SavePaymentMethodsArgs): Promise<{ ok: true } | { ok: false; error: string }> => {
      try {
        const game = await setPaymentMethodsRemote({
          gameId,
          actorLabel: actorOverride !== undefined ? actorOverride : actorLabel,
          ...args,
        });
        accept(game);
        return { ok: true };
      } catch (err) {
        const error = isConnectionError(err)
          ? 'Not saved. Check your connection and try again—your Venmo and Zelle details are still in the form.'
          : `Not saved. ${errorMessage(err)} Your Venmo and Zelle details are still in the form.`;
        return { ok: false, error };
      }
    },
    [accept, actorLabel, gameId]
  );

  const finalizeLegacy = useCallback(async () => {
    if (!state.game) return false;
    try {
      const game = await finalizeGameRemote({
        gameId,
        actorLabel,
        expectedUpdatedAt: state.game.game.updatedAt,
        confirmedPayments: canonicalPayments(state.game.payments),
      });
      accept(game);
      return true;
    } catch (err) {
      reportError(err);
      return false;
    }
  }, [accept, actorLabel, gameId, reportError, state.game]);

  const saveNote = useCallback(
    async (note: string | null) => {
      try {
        const game = await setGameNoteRemote({ gameId, note, actorLabel });
        accept(game);
        return true;
      } catch (err) {
        reportError(err);
        return false;
      }
    },
    [accept, actorLabel, gameId, reportError]
  );

  const projected = useMemo(() => {
    if (!state.game || !pending.size) return state;
    return {
      ...state,
      game: {
        ...state.game,
        payments: state.game.payments.map((p) => ({ ...p, ...pending.get(p.id) })),
      },
    };
  }, [pending, state]);

  return {
    state: projected,
    refresh,
    togglePayment,
    savePaymentMethods,
    saveNote,
    finalizeLegacy,
  };
}
