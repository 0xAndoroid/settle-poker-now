import { useCallback, useEffect, useRef, useState } from 'react';
import { isConnectionError } from '@/lib/errors';
import { ledgerProxyUrl } from '@/lib/pokernow';
import type { LedgerUnit } from '@/lib/types';

/** Why there is no game: a wrong link, PokerNow itself, this device, or the way between. */
export type LedgerProblem = 'missing' | 'unanswered' | 'offline' | 'disconnected';

export type LedgerState =
  | { status: 'idle'; gameId: null }
  | { status: 'loading'; gameId: string }
  | {
      status: 'success';
      gameId: string;
      /** Raw CSV body returned by the proxy. Kept around so we can re-parse on unit-override changes. */
      csv: string;
      /**
       * Authoritative unit hint from the worker (sourced from PokerNow's
       * hand-replayer API). `null` if the worker couldn't determine it (the
       * parser falls back to its heuristic).
       */
      headerUnit: LedgerUnit | null;
    }
  | { status: 'error'; gameId: string; problem: LedgerProblem };

const IDLE: LedgerState = { status: 'idle', gameId: null };

const LEDGER_FETCH_TIMEOUT_MS = 15_000;

function readUnitHeader(headerValue: string | null): LedgerUnit | null {
  if (headerValue == null) return null;
  const v = headerValue.trim().toLowerCase();
  if (v === 'true' || v === '1') return 'cents';
  if (v === 'false' || v === '0') return 'dollars';
  return null;
}

/** Loads one PokerNow game at a time; `initialGameId` is the one in the address. */
export function useLedger(initialGameId: string | null) {
  const [state, setState] = useState<LedgerState>(
    initialGameId ? { status: 'loading', gameId: initialGameId } : IDLE
  );
  const abortRef = useRef<AbortController | null>(null);

  const fetchGame = useCallback(async (gameId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LEDGER_FETCH_TIMEOUT_MS);

    setState({ status: 'loading', gameId });

    try {
      const res = await fetch(ledgerProxyUrl(gameId), {
        signal: controller.signal,
        headers: { Accept: 'text/csv' },
      });
      if (!res.ok) {
        // 400 is an id PokerNow could never have given out.
        const problem = res.status === 404 || res.status === 400 ? 'missing' : 'unanswered';
        setState({ status: 'error', gameId, problem });
        return;
      }
      const csv = await res.text();
      const headerUnit = readUnitHeader(res.headers.get('X-Pokernow-Cents'));
      setState({ status: 'success', gameId, csv, headerUnit });
    } catch (err) {
      if ((err as Error).name === 'AbortError' && !timedOut) return;
      const problem = !isConnectionError(err)
        ? 'unanswered'
        : navigator.onLine
          ? 'disconnected'
          : 'offline';
      setState({ status: 'error', gameId, problem });
    } finally {
      window.clearTimeout(timeout);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setState(IDLE);
  }, []);

  useEffect(() => {
    if (initialGameId) void fetchGame(initialGameId);
    return () => abortRef.current?.abort();
  }, [fetchGame, initialGameId]);

  return { state, fetchGame, reset };
}
