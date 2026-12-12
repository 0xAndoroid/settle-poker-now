import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Amount } from './Amount';
import { EmptyState } from './EmptyState';
import { LoadingView } from './LoadingView';
import { ErrorView } from './ErrorView';
import { MobileTabs, type EphemeralTabKey } from './MobileTabs';
import { EphemeralDesktopPanels, EphemeralMobilePanels } from './EphemeralGamePanels';
import { LedgerBalancingSelector } from './LedgerBalancingSelector';
import type { TickerItem } from './Masthead';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { useLedger } from '@/hooks/useLedger';
import {
  canonicalPayments,
  collapsePaymentPreferences,
  computePlan,
  prepareImportedLedger,
  roundAdjustmentAmountsToDollars,
} from '@/lib/settle';
import { parseLedgerCsv } from '@/lib/csv';
import { readHashFromLocation, writeHashToLocation } from '@/lib/hashState';
import { formatDollars } from '@/lib/money';
import { DEFAULT_LEDGER_BALANCING, formatImbalanceConfirmation } from '@/lib/ledgerBalancing';
import { DEFAULT_PAYMENT_NOTE } from '@/lib/paymentLinks';
import { createFinalizedGame } from '@/lib/apiClient';
import { errorMessage as getErrorMessage } from '@/lib/errors';
import { createLiveGameRemote } from '@/lib/liveApiClient';
import { gamePath, liveGamePath, navigate } from '@/lib/routing';
import { type AliasRule, buildCanonicalMap, canonicalize, canonicalOf, collapseIsolations } from '@/lib/aliases';
import {
  buildLedgerRecentGameEntry,
  getRecentGamesStorage,
  markRecentGameMissing,
  upsertRecentGame,
} from '@/lib/recentGames';
import type {
  Adjustment,
  IsolationRule,
  LedgerUnit,
  LedgerBalancing,
  PaymentPreference,
  PaymentRail,
  ParsedLedger,
} from '@/lib/types';

interface EphemeralViewProps {
  onTickerChange: (ticker: TickerItem[] | undefined) => void;
  /**
   * Imperatively register a reset handler so the parent's "new game" button
   * in the masthead can clear our state. We pass our `reset` up via a ref.
   */
  registerReset?: (reset: () => void) => void;
  pushToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
  confirm: ConfirmFn;
}

export function EphemeralView({
  onTickerChange,
  registerReset,
  pushToast,
  confirm,
}: EphemeralViewProps) {
  const { state: ledgerState, fetchGame, reset: resetLedger } = useLedger();

  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [isolations, setIsolations] = useState<IsolationRule[]>([]);
  const [aliases, setAliases] = useState<AliasRule[]>([]);
  const [paymentPreferences, setPaymentPreferences] = useState<PaymentPreference[]>([]);
  const [unitOverride, setUnitOverride] = useState<LedgerUnit | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<EphemeralTabKey>('ledger');
  const [highlightedPlayerId, setHighlightedPlayerId] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [note, setNote] = useState('');
  const [startingLive, setStartingLive] = useState(false);
  const [roundToDollars, setRoundToDollars] = useState(true);
  const [ledgerBalancing, setLedgerBalancing] = useState<LedgerBalancing>(DEFAULT_LEDGER_BALANCING);

  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const initial = readHashFromLocation();
    setRoundToDollars(initial.roundToDollars !== false);
    setLedgerBalancing(initial.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING);
    if (initial.adjustments.length > 0) setAdjustments(initial.adjustments);
    if (initial.isolations.length > 0) setIsolations(initial.isolations);
    if (initial.aliases.length > 0) setAliases(initial.aliases);
    if (initial.paymentPreferences.length > 0) {
      setPaymentPreferences(initial.paymentPreferences);
    }
    if (initial.unitOverride !== null) setUnitOverride(initial.unitOverride);
    if (initial.gameId) fetchGame(initial.gameId);
  }, [fetchGame]);

  useEffect(() => {
    if (!hydratedRef.current) return;
    writeHashToLocation({
      gameId: ledgerState.gameId,
      adjustments,
      isolations,
      aliases,
      paymentPreferences,
      unitOverride,
      roundToDollars,
      ledgerBalancing,
    });
  }, [ledgerState.gameId, adjustments, isolations, aliases, paymentPreferences, unitOverride, roundToDollars, ledgerBalancing]);

  const parsedLedger: ParsedLedger | null = useMemo(() => {
    if (!ledgerState.csv) return null;
    const effectiveHint = unitOverride ?? ledgerState.headerUnit;
    try {
      return parseLedgerCsv(
        ledgerState.csv,
        effectiveHint ? { unit: effectiveHint } : {}
      );
    } catch (err) {
      const message = getErrorMessage(err, 'Unknown parse error');
      queueMicrotask(() => setParseError(message));
      return null;
    }
  }, [ledgerState.csv, ledgerState.headerUnit, unitOverride]);

  useEffect(() => {
    if (ledgerState.status !== 'success') setParseError(null);
  }, [ledgerState.status]);

  useEffect(() => {
    if (ledgerState.errorStatus === 404 && ledgerState.gameId) {
      markRecentGameMissing(getRecentGamesStorage(), 'ledger', ledgerState.gameId);
    }
  }, [ledgerState.errorStatus, ledgerState.gameId]);

  useEffect(() => {
    if (!parsedLedger) return;
    const validIds = new Set(parsedLedger.rows.map((r) => r.playerId));
    setAdjustments((current) => {
      const filtered = current.filter(
        (a) => validIds.has(a.fromId) && validIds.has(a.toId)
      );
      return filtered.length === current.length ? current : filtered;
    });
    setIsolations((current) => {
      const filtered = current.filter(
        (r) => validIds.has(r.playerId) && validIds.has(r.counterpartId)
      );
      return filtered.length === current.length ? current : filtered;
    });
    setAliases((current) => {
      const filtered = current.filter(
        (a) =>
          validIds.has(a.playerId) && validIds.has(a.aliasToPlayerId)
      );
      return filtered.length === current.length ? current : filtered;
    });
    setPaymentPreferences((current) => {
      const filtered = current.filter((p) => validIds.has(p.playerId));
      return filtered.length === current.length ? current : filtered;
    });
  }, [parsedLedger]);

  useEffect(() => {
    if (ledgerState.status !== 'success' || !ledgerState.gameId || !parsedLedger) return;
    upsertRecentGame(
      getRecentGamesStorage(),
      buildLedgerRecentGameEntry({
        gameId: ledgerState.gameId,
        ledger: parsedLedger,
      })
    );
  }, [ledgerState.gameId, ledgerState.status, parsedLedger]);

  const canonical = useMemo(() => buildCanonicalMap(aliases), [aliases]);
  const balancedLedger = useMemo(
    () => prepareImportedLedger(parsedLedger?.rows ?? [], canonical, ledgerBalancing, roundToDollars),
    [parsedLedger, canonical, ledgerBalancing, roundToDollars]
  );
  const preferences = collapsePaymentPreferences(paymentPreferences, canonical);
  const { rules } = collapseIsolations(isolations, canonical);

  const changePreference = (playerId: string, rail: PaymentRail | null) => {
    setPaymentPreferences((current) => {
      const rest = current.filter((p) => canonicalOf(p.playerId, canonical) !== playerId);
      return rail ? [...rest, { playerId, rail }] : rest;
    });
  };
  const changeIsolation = (playerId: string, counterpartId: string | null) => {
    setIsolations((current) => {
      const rest = current.filter((r) => canonicalOf(r.playerId, canonical) !== playerId);
      return counterpartId ? [...rest, { playerId, counterpartId }] : rest;
    });
  };

  const { balances, plan } = useMemo(() => {
    if (!parsedLedger) {
      return {
        balances: [],
        plan: {
          txns: [],
          isFullyBalanced: true,
          residueCents: 0,
          cyclePlayerIds: [],
          appliedIsolations: [],
          algorithm: 'optimal' as const,
          subsetCount: 0,
          paymentPreferenceStatus: {
            applied: false,
            reason: 'none' as const,
            venmoPlayerIds: [],
            zellePlayerIds: [],
          },
        },
      };
    }
    const computed = computePlan(
      balancedLedger.rows,
      roundToDollars ? roundAdjustmentAmountsToDollars(adjustments) : adjustments,
      isolations,
      aliases,
      paymentPreferences
    );
    const rawNetById = new Map(
      balancedLedger.merged.map((row) => [row.playerId, row.netCents])
    );
    return {
      ...computed,
      balances: computed.balances.map((balance) => ({
        ...balance,
        originalNetCents: rawNetById.get(balance.playerId) ?? balance.originalNetCents,
      })),
    };
  }, [parsedLedger, balancedLedger, adjustments, isolations, aliases, paymentPreferences, roundToDollars]);

  useEffect(() => {
    if (!parsedLedger) {
      onTickerChange(undefined);
      return;
    }
    const totalMoved = plan.txns.reduce((acc, t) => acc + t.amountCents, 0);
    const biggestWinner = balances.reduce<typeof balances[number] | null>(
      (best, b) =>
        b.effectiveNetCents > 0 &&
        (!best || b.effectiveNetCents > best.effectiveNetCents)
          ? b
          : best,
      null
    );
    const ticker: TickerItem[] = [
      { label: 'players', value: String(parsedLedger.rows.length) },
      { label: 'payments', value: String(plan.txns.length), tone: 'accent' },
      { label: 'total', value: formatDollars(totalMoved) },
      ...(biggestWinner
        ? ([
            {
              label: 'top',
              value: `${biggestWinner.nickname} ${formatDollars(biggestWinner.effectiveNetCents)}`,
              tone: 'gain',
            },
          ] satisfies TickerItem[])
        : []),
    ];
    onTickerChange(ticker);
  }, [parsedLedger, balances, plan, onTickerChange]);

  const handleAddAdjustment = useCallback((adj: Adjustment) => {
    setAdjustments((current) => [...current, adj]);
  }, []);

  const handleRemoveAdjustment = useCallback((id: string) => {
    setAdjustments((current) => current.filter((a) => a.id !== id));
  }, []);

  const handleAnalyze = useCallback(
    (id: string) => {
      setAdjustments([]);
      setIsolations([]);
      setAliases([]);
      setPaymentPreferences([]);
      setUnitOverride(null);
      setLedgerBalancing(DEFAULT_LEDGER_BALANCING);
      setParseError(null);
      fetchGame(id);
    },
    [fetchGame]
  );

  const handleStartLiveGame = useCallback(async () => {
    setStartingLive(true);
    try {
      const { game } = await createLiveGameRemote({});
      navigate(liveGamePath(game.game.id));
    } catch (err) {
      pushToast(getErrorMessage(err, 'Could not start live game.'), 'error');
      setStartingLive(false);
    }
  }, [pushToast]);

  const handleAddAlias = useCallback(
    async (input: AliasRule) => {
      if (input.playerId === input.aliasToPlayerId) {
        pushToast('A player cannot be aliased to themselves.', 'error');
        return;
      }
      setAliases((current) => {
        const proposed = new Map<string, string>();
        for (const a of current) {
          if (a.playerId !== input.playerId) {
            proposed.set(a.playerId, a.aliasToPlayerId);
          }
        }
        proposed.set(input.playerId, input.aliasToPlayerId);
        const canonicalTarget = canonicalize(input.aliasToPlayerId, proposed);
        if (canonicalTarget === null) {
          pushToast('Refusing alias: would form a cycle.', 'error');
          return current;
        }
        if (canonicalTarget === input.playerId) {
          pushToast(
            `Refusing alias: target collapses back to ${input.playerId}.`,
            'error'
          );
          return current;
        }
        const next = current.filter((a) => a.playerId !== input.playerId);
        next.push({
          playerId: input.playerId,
          aliasToPlayerId: canonicalTarget,
        });
        return next;
      });
    },
    [pushToast]
  );

  const handleRemoveAlias = useCallback(async (playerId: string) => {
    setAliases((current) => current.filter((a) => a.playerId !== playerId));
  }, []);

  const handleFinalize = useCallback(async () => {
    if (!parsedLedger || !ledgerState.gameId) {
      pushToast('nothing to finalize yet', 'error');
      return;
    }
    if (plan.cyclePlayerIds.length > 0) {
      pushToast('break the isolation cycle first', 'error');
      return;
    }
    if (balancedLedger.rows.reduce((sum, row) => sum + row.netCents, 0) !== 0) {
      pushToast('Choose a balancing method with eligible players first.', 'error');
      return;
    }
    const trimmedNote = note.trim();
    const finalizeNote = trimmedNote.length > 0 ? trimmedNote : DEFAULT_PAYMENT_NOTE;
    const finalizeTotal = plan.txns.reduce((acc, txn) => acc + txn.amountCents, 0);
    const confirmed = await confirm({
      title: 'Finalize this settlement?',
      confirmLabel: 'finalize',
      body: (
        <div className="space-y-3">
          {balancedLedger.proportionalAdjustments.length > 0 && (
            <div>
              <p>{formatImbalanceConfirmation(parsedLedger.rows.reduce((sum, row) => sum + row.netCents, 0), balancedLedger.balancing, balancedLedger.merged)}</p>
              {balancedLedger.proportionalAdjustments.map((adjustment) => (
                <p key={adjustment.playerId}>
                  {parsedLedger.rows.find((row) => row.playerId === adjustment.playerId)?.nickname}: {formatDollars(adjustment.amountCents, { signed: true })}
                </p>
              ))}
            </div>
          )}
          <p>
            The settlement plan will lock and a shareable link will be minted. The group can still
            mark payments complete after finalization.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[6px] border border-line bg-fill-1 p-3">
              <p className="ticker-label mb-1">payments</p>
              <p className="num text-fg font-bold text-[15px]">{plan.txns.length}</p>
            </div>
            <div className="rounded-[6px] border border-line bg-fill-1 p-3">
              <p className="ticker-label mb-1">total moved</p>
              <p className="text-fg font-bold text-[15px]">
                <Amount cents={finalizeTotal} />
              </p>
            </div>
          </div>
          <p>
            Venmo note: <span className="font-mono text-fg">{finalizeNote}</span>
          </p>
        </div>
      ),
    });
    if (!confirmed) return;
    setFinalizing(true);
    try {
      const game = await createFinalizedGame({
        unitOverride: parsedLedger.unit,
        confirmedPayments: canonicalPayments(plan.txns),
        unitProvenance: unitOverride ? 'user' : parsedLedger.unitWasInferred ? 'heuristic' : 'header',
        pokernowUrl:
          ledgerState.gameId === 'demo'
            ? 'demo'
            : `https://www.pokernow.club/games/${ledgerState.gameId}`,
        adjustments: adjustments.map((a) => ({
          fromPlayerId: a.fromId,
          toPlayerId: a.toId,
          amountCents: a.amountCents,
        })),
        isolations: isolations.map((r) => ({
          playerId: r.playerId,
          counterpartId: r.counterpartId,
        })),
        aliases: aliases.map((a) => ({
          playerId: a.playerId,
          aliasToPlayerId: a.aliasToPlayerId,
        })),
        paymentPreferences,
        roundToDollars,
        ledgerBalancing,
        note: trimmedNote.length > 0 ? trimmedNote : null,
      });
      navigate(gamePath(game.game.id));
    } catch (err) {
      pushToast(getErrorMessage(err, 'Could not finalize game.'), 'error');
      setFinalizing(false);
    }
  }, [adjustments, aliases, balancedLedger, confirm, isolations, ledgerState.gameId, note, parsedLedger, paymentPreferences, plan.cyclePlayerIds.length, plan.txns, pushToast, roundToDollars, ledgerBalancing, unitOverride]);

  const reset = useCallback(() => {
    resetLedger();
    setAdjustments([]);
    setIsolations([]);
    setAliases([]);
    setPaymentPreferences([]);
    setUnitOverride(null);
    setLedgerBalancing(DEFAULT_LEDGER_BALANCING);
    setParseError(null);
    setNote('');
    setStartingLive(false);
    writeHashToLocation({
      gameId: null,
      adjustments: [],
      isolations: [],
      aliases: [],
      paymentPreferences: [],
      unitOverride: null,
    });
  }, [resetLedger]);

  useEffect(() => {
    registerReset?.(reset);
  }, [registerReset, reset]);

  const viewErrorMessage =
    parseError ??
    (ledgerState.status === 'error' ? ledgerState.error ?? 'unknown error' : null);

  if (ledgerState.status === 'idle') {
    return (
      <EmptyState
        onAnalyze={handleAnalyze}
        onStartLiveGame={handleStartLiveGame}
        startingLive={startingLive}
      />
    );
  }
  if (ledgerState.status === 'loading') {
    return <LoadingView gameId={ledgerState.gameId ?? '...'} onCancel={reset} />;
  }
  if (ledgerState.status === 'error' || (parsedLedger === null && parseError)) {
    return (
      <ErrorView
        message={viewErrorMessage ?? 'unknown error'}
        gameId={ledgerState.gameId}
        onRetry={() => ledgerState.gameId && fetchGame(ledgerState.gameId)}
        onReset={reset}
      />
    );
  }
  if (!parsedLedger) return null;

  return (
    <>
      <MobileTabs
        mode="ephemeral"
        active={activeTab}
        onChange={setActiveTab}
        playerCount={balances.length}
      />

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-6 sm:py-8 pb-24">
        {parsedLedger.rows.reduce((sum, row) => sum + row.netCents, 0) !== 0 && (
          <div className="mb-5">
            <LedgerBalancingSelector
              rows={balancedLedger.merged}
              value={balancedLedger.balancing}
              onChange={setLedgerBalancing}
              disabled={finalizing}
            />
          </div>
        )}
        <EphemeralDesktopPanels
          parsedLedger={{ ...parsedLedger, rows: balancedLedger.rows }}
          balances={balances}
          plan={plan}
          unitOverride={unitOverride}
          onUnitChange={setUnitOverride}
          highlightedPlayerId={highlightedPlayerId}
          onHighlight={setHighlightedPlayerId}
          aliases={aliases}
          onAddAlias={handleAddAlias}
          onRemoveAlias={handleRemoveAlias}
          adjustments={adjustments}
          onAddAdjustment={handleAddAdjustment}
          onRemoveAdjustment={handleRemoveAdjustment}
          paymentPreferences={preferences}
          onPaymentPreferencesChange={changePreference}
          isolations={rules}
          onIsolationsChange={changeIsolation}
          note={note}
          onNoteChange={setNote}
          onFinalize={handleFinalize}
          finalizing={finalizing}
          rounding={{ enabled: roundToDollars, onChange: setRoundToDollars }}
        />

        <EphemeralMobilePanels
          activeTab={activeTab}
          parsedLedger={{ ...parsedLedger, rows: balancedLedger.rows }}
          balances={balances}
          plan={plan}
          unitOverride={unitOverride}
          onUnitChange={setUnitOverride}
          highlightedPlayerId={highlightedPlayerId}
          onHighlight={setHighlightedPlayerId}
          aliases={aliases}
          onAddAlias={handleAddAlias}
          onRemoveAlias={handleRemoveAlias}
          adjustments={adjustments}
          onAddAdjustment={handleAddAdjustment}
          onRemoveAdjustment={handleRemoveAdjustment}
          paymentPreferences={preferences}
          onPaymentPreferencesChange={changePreference}
          isolations={rules}
          onIsolationsChange={changeIsolation}
          note={note}
          onNoteChange={setNote}
          onFinalize={handleFinalize}
          finalizing={finalizing}
          rounding={{ enabled: roundToDollars, onChange: setRoundToDollars }}
        />
      </main>
    </>
  );
}
