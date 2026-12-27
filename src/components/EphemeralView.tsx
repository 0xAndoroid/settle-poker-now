import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLedger, type LedgerProblem } from '@/hooks/useLedger';
import { useSlow } from '@/hooks/useSlow';
import type { PushToast } from '@/hooks/useToast';
import {
  buildCanonicalMap,
  canonicalOf,
  collapseIsolations,
  collapseRows,
  countPeople,
  type AliasRule,
} from '@/lib/aliases';
import { createFinalizedGame } from '@/lib/apiClient';
import { parseLedgerCsv } from '@/lib/csv';
import { formatDay } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { readHashResultFromLocation, writeHashToLocation } from '@/lib/hashState';
import { newId } from '@/lib/id';
import { DEFAULT_LEDGER_BALANCING } from '@/lib/ledgerBalancing';
import { createLiveGameRemote } from '@/lib/liveApiClient';
import { count } from '@/lib/money';
import {
  buildLedgerRecentGameEntry,
  getRecentGamesStorage,
  markRecentGameMissing,
  upsertRecentGame,
} from '@/lib/recentGames';
import { gamePath, liveGamePath, navigate } from '@/lib/routing';
import {
  canonicalPayments,
  collapsePaymentPreferences,
  computePlan,
  prepareImportedLedger,
  roundAdjustmentAmountsToDollars,
} from '@/lib/settle';
import type {
  Adjustment,
  IsolationRule,
  LedgerBalancing,
  LedgerUnit,
  ParsedLedger,
  PaymentPreference,
  PaymentRail,
  PersistedGameSnapshot,
} from '@/lib/types';
import { AlreadyPaidPanel } from './AlreadyPaidPanel';
import { Amount } from './Amount';
import { DifferenceCard } from './DifferenceCard';
import { Hero } from './Hero';
import { Page } from './Page';
import { PaymentsPanel } from './PaymentsPanel';
import { PlayerSheet } from './PlayerSheet';
import { ResultsPanel, type MergedPlayer } from './ResultsPanel';
import { ShareSheet } from './ShareSheet';
import { SkeletonPage } from './SkeletonPage';
import { StartPage } from './StartPage';
import { StatusCard } from './StatusCard';
import { UnitLine, UnitQuestion } from './UnitSwitch';

interface EphemeralViewProps {
  /**
   * Imperatively register a reset handler so the masthead can clear our
   * state. We pass our `reset` up via a ref.
   */
  registerReset: (reset: () => void) => void;
  /** Whether there is a result on screen that "New game" would leave. */
  onResultChange: (hasResult: boolean) => void;
  /** Takes the created game along to its page. */
  onShared: (game: PersistedGameSnapshot) => void;
  pushToast: PushToast;
}

const PROBLEMS: Record<LedgerProblem | 'unreadable', { title: string; body: string }> = {
  missing: { title: 'We can’t find that game', body: 'Check the link.' },
  unanswered: {
    title: 'PokerNow is not answering',
    body: 'Try again in a minute. If it stays like this, check the link.',
  },
  offline: { title: 'You are offline', body: 'Check your connection and try again.' },
  disconnected: { title: 'The connection failed', body: 'Check your connection and try again.' },
  unreadable: {
    title: 'PokerNow sent something we can’t read',
    body: 'Try again in a minute, or use another link.',
  },
};

export function EphemeralView({
  registerReset,
  onResultChange,
  onShared,
  pushToast,
}: EphemeralViewProps) {
  const [initialHash] = useState(readHashResultFromLocation);
  const initial = initialHash.state;
  const [corruptedLink, setCorruptedLink] = useState(initialHash.corrupted);
  const { state: ledger, fetchGame, reset: resetLedger } = useLedger(initial.gameId);

  const [adjustments, setAdjustments] = useState<Adjustment[]>(initial.adjustments);
  const [isolations, setIsolations] = useState<IsolationRule[]>(initial.isolations);
  const [aliases, setAliases] = useState<AliasRule[]>(initial.aliases);
  const [paymentPreferences, setPaymentPreferences] = useState<PaymentPreference[]>(
    initial.paymentPreferences
  );
  const [unitOverride, setUnitOverride] = useState<LedgerUnit | null>(initial.unitOverride);
  const [roundToDollars, setRoundToDollars] = useState(initial.roundToDollars !== false);
  const [ledgerBalancing, setLedgerBalancing] = useState<LedgerBalancing>(
    initial.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING
  );

  /** What is in the link field; it stays there while a game loads and when it fails. */
  const [link, setLink] = useState('');
  const [openedFrom, setOpenedFrom] = useState<'address' | 'start' | 'retry'>('address');
  const [highlightedPlayerId, setHighlightedPlayerId] = useState<string | null>(null);
  const [playerSheet, setPlayerSheet] = useState({ open: false, playerId: '' });
  /** `null` while the sheet asks, then the answer it closes with. */
  const [sharing, setSharing] = useState<{ answer: boolean | null } | null>(null);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState('');
  const [startingLive, setStartingLive] = useState(false);
  const slow = useSlow(ledger.status === 'loading');

  useEffect(() => {
    if (corruptedLink) return;
    writeHashToLocation({
      gameId: ledger.gameId,
      adjustments,
      isolations,
      aliases,
      paymentPreferences,
      unitOverride,
      roundToDollars,
      ledgerBalancing,
    });
  }, [
    corruptedLink,
    ledger.gameId,
    adjustments,
    isolations,
    aliases,
    paymentPreferences,
    unitOverride,
    roundToDollars,
    ledgerBalancing,
  ]);

  const parsedLedger: ParsedLedger | null = useMemo(() => {
    if (ledger.status !== 'success') return null;
    const unit = unitOverride ?? ledger.headerUnit;
    try {
      return parseLedgerCsv(ledger.csv, unit ? { unit } : {});
    } catch {
      return null;
    }
  }, [ledger, unitOverride]);

  const problem =
    ledger.status === 'error'
      ? ledger.problem
      : ledger.status === 'success' && !parsedLedger
        ? 'unreadable'
        : null;

  useEffect(() => {
    if (problem === 'missing' && ledger.gameId) {
      markRecentGameMissing(getRecentGamesStorage(), 'ledger', ledger.gameId);
    }
  }, [problem, ledger.gameId]);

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
    if (!ledger.gameId || !parsedLedger) return;
    upsertRecentGame(
      getRecentGamesStorage(),
      buildLedgerRecentGameEntry({ gameId: ledger.gameId, ledger: parsedLedger })
    );
  }, [ledger.gameId, parsedLedger]);

  useEffect(() => {
    onResultChange(parsedLedger !== null);
    return () => onResultChange(false);
  }, [onResultChange, parsedLedger]);

  const canonical = useMemo(() => buildCanonicalMap(aliases), [aliases]);
  const balancedLedger = useMemo(
    () => prepareImportedLedger(parsedLedger?.rows ?? [], canonical, ledgerBalancing, roundToDollars),
    [parsedLedger, canonical, ledgerBalancing, roundToDollars]
  );
  const { rules } = collapseIsolations(isolations, canonical);

  const { balances, plan } = useMemo(() => {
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
  }, [balancedLedger, adjustments, isolations, aliases, paymentPreferences, roundToDollars]);

  const clearAdjustments = useCallback(() => {
    setAdjustments([]);
    setIsolations([]);
    setAliases([]);
    setPaymentPreferences([]);
    setUnitOverride(null);
    setLedgerBalancing(DEFAULT_LEDGER_BALANCING);
  }, []);

  const openGame = (gameId: string) => {
    clearAdjustments();
    setOpenedFrom('start');
    void fetchGame(gameId);
  };

  /** Back to the start page, with the link still in its field. */
  const backToStart = useCallback(() => {
    setCorruptedLink(false);
    resetLedger();
    clearAdjustments();
    setNote('');
  }, [clearAdjustments, resetLedger]);

  const reset = useCallback(() => {
    backToStart();
    setLink('');
  }, [backToStart]);

  useEffect(() => {
    registerReset(reset);
  }, [registerReset, reset]);

  const startLiveTable = async () => {
    setStartingLive(true);
    try {
      const { game } = await createLiveGameRemote({});
      navigate(liveGamePath(game.game.id));
    } catch (err) {
      pushToast(`The table was not started. ${errorMessage(err)}`, 'error');
      setStartingLive(false);
    }
  };

  const createLink = async () => {
    if (!parsedLedger || !ledger.gameId || creating) return;
    setCreating(true);
    try {
      const game = await createFinalizedGame({
        unitOverride: parsedLedger.unit,
        confirmedPayments: canonicalPayments(plan.txns),
        unitProvenance: unitOverride ? 'user' : parsedLedger.unitWasInferred ? 'heuristic' : 'header',
        pokernowUrl:
          ledger.gameId === 'demo' ? 'demo' : `https://www.pokernow.club/games/${ledger.gameId}`,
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
        note: note.trim() || null,
      });
      onShared(game);
      navigate(gamePath(game.game.id));
    } catch (err) {
      pushToast(`No link was made. ${errorMessage(err)}`, 'error');
      setCreating(false);
    }
  };

  if (corruptedLink) {
    return (
      <StatusCard
        title="Link couldn’t be loaded"
        body="That shared link was incomplete and couldn’t be loaded. Paste the PokerNow link or ask for the link again."
      >
        <button type="button" className="btn btn-primary" onClick={backToStart}>
          Go to the start page
        </button>
      </StatusCard>
    );
  }
  if (ledger.status === 'idle' || (ledger.status === 'loading' && openedFrom === 'start' && !slow)) {
    return (
      <StartPage
        link={link}
        onLinkChange={setLink}
        onOpenGame={openGame}
        loading={ledger.status === 'loading'}
        onStartLiveTable={() => void startLiveTable()}
        startingLive={startingLive}
      />
    );
  }
  if (ledger.status === 'loading') {
    return (
      <SkeletonPage
        label="Loading the game"
        late={openedFrom === 'address'}
        onCancel={backToStart}
      />
    );
  }
  if (problem || !parsedLedger) {
    const { title, body } = PROBLEMS[problem ?? 'unreadable'];
    // A game that does not exist will not be there on a second try either.
    const main = problem === 'missing' ? 'link' : 'retry';
    const actions = [
      { key: 'link', label: 'Use another link', act: backToStart },
      {
        key: 'retry',
        label: 'Try again',
        act: () => {
          if (!ledger.gameId) return;
          setOpenedFrom('retry');
          void fetchGame(ledger.gameId);
        },
      },
    ].sort((a, b) => Number(a.key === main) - Number(b.key === main));
    return (
      <StatusCard title={title} body={body}>
        {actions.map(({ key, label, act }) => (
          <button
            key={key}
            type="button"
            className={key === main ? 'btn btn-primary' : 'btn'}
            onClick={act}
          >
            {label}
          </button>
        ))}
      </StatusCard>
    );
  }

  const reportedUnit = ledger.status === 'success' ? ledger.headerUnit : null;
  const totalCents = plan.txns.reduce((sum, txn) => sum + txn.amountCents, 0);
  const nameById = new Map(parsedLedger.rows.map((row) => [row.playerId, row.nickname]));
  const name = (id: string) => nameById.get(id) ?? id;
  const railByPlayer = new Map(
    collapsePaymentPreferences(paymentPreferences, canonical).map((p) => [p.playerId, p.rail])
  );
  const counterpartByPlayer = new Map(rules.map((rule) => [rule.playerId, rule.counterpartId]));
  const merged: MergedPlayer[] = parsedLedger.rows
    .filter((row) => canonical.has(row.playerId))
    .map((row) => ({
      playerId: row.playerId,
      nickname: row.nickname,
      into: name(canonicalOf(row.playerId, canonical)),
    }));
  const tagsByPlayer = new Map(
    balances.map(({ playerId }) => {
      const rail = railByPlayer.get(playerId);
      const counterpart = counterpartByPlayer.get(playerId);
      return [
        playerId,
        [
          ...(rail ? [rail === 'venmo' ? 'Only Venmo' : 'Only Zelle'] : []),
          ...(counterpart ? [`Settles only with ${name(counterpart)}`] : []),
        ],
      ];
    })
  );

  const contradicts = plan.cyclePlayerIds.length > 0;
  const differenceCents = balancedLedger.rows.reduce((sum, row) => sum + row.netCents, 0);
  const unresolved = differenceCents !== 0;
  const blocked = contradicts || unresolved;
  const payers = countPeople(plan.txns.flatMap((txn) => [txn.fromId, txn.toId]), canonical);

  const setSamePerson = (playerId: string, into: string | null) => {
    setAliases((current) => [
      ...current.filter((alias) => alias.playerId !== playerId),
      ...(into ? [{ playerId, aliasToPlayerId: into }] : []),
    ]);
  };
  const setRail = (playerId: string, rail: PaymentRail | null) => {
    setPaymentPreferences((current) => [
      ...current.filter((p) => canonicalOf(p.playerId, canonical) !== playerId),
      ...(rail ? [{ playerId, rail }] : []),
    ]);
  };
  const setCounterpart = (playerId: string, counterpartId: string | null) => {
    setIsolations((current) => [
      ...current.filter((r) => canonicalOf(r.playerId, canonical) !== playerId),
      ...(counterpartId ? [{ playerId, counterpartId }] : []),
    ]);
  };
  const changeUnit = (unit: LedgerUnit) => setUnitOverride(unit === reportedUnit ? null : unit);
  const openPlayer = (playerId: string) => setPlayerSheet({ open: true, playerId });

  return (
    <Page
      aside={
        <Hero
          label={parsedLedger.startedAt ? formatDay(parsedLedger.startedAt.getTime()) : undefined}
          long={blocked}
          title={
            blocked
              ? 'Can’t settle yet'
              : plan.txns.length === 0
                ? 'All even'
                : count(plan.txns.length, 'payment')
          }
          sub={
            contradicts ? (
              'Two rules contradict each other.'
            ) : unresolved ? (
              'Choose who takes the difference.'
            ) : plan.txns.length === 0 ? (
              'Nobody owes anything.'
            ) : (
              <>
                <Amount cents={totalCents} /> changes hands between{' '}
                {count(payers, 'player')}
              </>
            )
          }
        >
          {(blocked || plan.txns.length > 0) && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={blocked || creating}
              aria-busy={creating}
              onClick={() => setSharing({ answer: null })}
            >
              {creating ? 'Making the link…' : 'Get the shared link'}
            </button>
          )}
        </Hero>
      }
    >
      <DifferenceCard
        rows={balancedLedger.merged}
        settled={collapseRows(balancedLedger.rows, canonical)}
        value={balancedLedger.balancing}
        onChange={setLedgerBalancing}
        disabled={creating}
      />
      <PaymentsPanel
        plan={plan}
        balances={balances}
        rounding={{ enabled: roundToDollars, onChange: setRoundToDollars }}
        onFixRule={openPlayer}
        note={blocked ? 'These payments will still change.' : undefined}
        onHighlight={setHighlightedPlayerId}
      />
      <ResultsPanel
        differenceCents={differenceCents}
        balances={balances}
        tagsByPlayer={tagsByPlayer}
        merged={merged}
        onOpenPlayer={openPlayer}
        highlightedPlayerId={highlightedPlayerId}
        onHighlight={setHighlightedPlayerId}
        above={
          parsedLedger.unitWasInferred && (
            <UnitQuestion unit={parsedLedger.unit} onChange={changeUnit} />
          )
        }
        below={
          !parsedLedger.unitWasInferred && (
            <UnitLine
              unit={parsedLedger.unit}
              chosen={unitOverride !== null}
              onChange={changeUnit}
            />
          )
        }
      />
      <AlreadyPaidPanel
        players={balances}
        payments={adjustments.map((adjustment) => ({
          id: adjustment.id,
          fromName: name(adjustment.fromId),
          toName: name(adjustment.toId),
          amountCents: adjustment.amountCents,
          onUndo: () =>
            setAdjustments((current) => current.filter((a) => a.id !== adjustment.id)),
        }))}
        onAdd={(payment) =>
          setAdjustments((current) => [...current, { id: newId('adj-'), ...payment }])
        }
      />

      <PlayerSheet
        open={playerSheet.open}
        player={{ playerId: playerSheet.playerId, nickname: name(playerSheet.playerId) }}
        others={balances}
        samePersonAs={canonical.get(playerSheet.playerId) ?? null}
        paysWith={railByPlayer.get(playerSheet.playerId) ?? null}
        settlesOnlyWith={counterpartByPlayer.get(playerSheet.playerId) ?? null}
        onSamePersonAs={(into) => setSamePerson(playerSheet.playerId, into)}
        onPaysWith={(rail) => setRail(playerSheet.playerId, rail)}
        onSettlesOnlyWith={(id) => setCounterpart(playerSheet.playerId, id)}
        onClose={() => setPlayerSheet((current) => ({ ...current, open: false }))}
      />
      {sharing && (
        <ShareSheet
          open={sharing.answer === null}
          paymentCount={plan.txns.length}
          totalCents={totalCents}
          rows={balancedLedger.merged}
          balancing={balancedLedger.balancing}
          note={note}
          onNoteChange={setNote}
          onAnswer={(answer) =>
            setSharing((current) => (current?.answer === null ? { answer } : current))
          }
          onClosed={() => {
            setSharing(null);
            if (sharing.answer) void createLink();
          }}
        />
      )}
    </Page>
  );
}
