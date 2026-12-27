import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { useLiveGame } from '@/hooks/useLiveGame';
import type { PushToast } from '@/hooks/useToast';
import { describeBankIssue, describeInPlay } from '@/lib/chips';
import { cn } from '@/lib/cn';
import { formatDay } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { deleteLiveGameRemote } from '@/lib/liveApiClient';
import { describeChange } from '@/lib/liveHistory';
import { activeLivePlayers } from '@/lib/livePlayers';
import { latestBuyInId, normalizeLiveIsolations } from '@/lib/liveProjection';
import {
  clearLiveGameLocalState,
  clearLiveLocalPrefs,
  loadLiveLocalPrefs,
  resolvedIds,
  saveLiveLocalPrefs,
} from '@/lib/liveStorage';
import { countBlockedPending, describeLiveSync, type LiveSyncBadge } from '@/lib/liveSync';
import { count, formatDollars } from '@/lib/money';
import { motionAllowed } from '@/lib/motion';
import {
  buildLiveRecentGameEntry,
  getRecentGamesStorage,
  markRecentGameMissing,
  upsertRecentGame,
} from '@/lib/recentGames';
import { gamePath, liveGamePath, navigate } from '@/lib/routing';
import type {
  IsolationRule,
  LiveGameSnapshot,
  LiveSettlementChoice,
  PersistedGameSnapshot,
} from '@/lib/types';
import { AlreadyPaidPanel } from './AlreadyPaidPanel';
import { Amount } from './Amount';
import { ChipBankPanel } from './ChipBankPanel';
import { FailedChangesPanel } from './FailedChangesPanel';
import { Hero } from './Hero';
import { Bang } from './Icons';
import { LiveActivityPanel } from './LiveActivityPanel';
import type { LiveEntryMode } from './LiveEntryForm';
import { LiveFinishPanel } from './LiveFinishPanel';
import { LivePlayersPanel, type OpenEntry } from './LivePlayersPanel';
import { LiveRulesPanel } from './LiveRulesPanel';
import { LiveTablePanel } from './LiveTablePanel';
import { LoadProblem } from './LoadProblem';
import { Page, TabbedPanels } from './Page';
import { ShareButtons } from './ShareButtons';
import { SkeletonPage } from './SkeletonPage';
import { StatusCard } from './StatusCard';

interface LiveGameViewProps {
  gameId: string;
  /** Takes the finished game along to its page. */
  onFinished: (game: PersistedGameSnapshot) => void;
  pushToast: PushToast;
  confirm: ConfirmFn;
}

type Tab = 'table' | 'bank' | 'paid' | 'log';

export function LiveGameView({ gameId, onFinished, pushToast, confirm }: LiveGameViewProps) {
  const live = useLiveGame(gameId, {
    onError: (message) => pushToast(message, 'error'),
  });
  const [finishing, setFinishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [initialPrefs] = useState(() => loadLiveLocalPrefs(gameId));
  const [roundToDollars, setRoundToDollars] = useState(initialPrefs.roundToDollars);
  const [localRules, setIsolations] = useState<IsolationRule[]>(initialPrefs.isolations);
  const prefsWarnedRef = useRef(false);
  const ids = useMemo(
    () => resolvedIds(live.outboxItems, live.state.serverGame),
    [live.outboxItems, live.state.serverGame]
  );
  const isolations = useMemo(() => normalizeLiveIsolations(localRules, ids), [localRules, ids]);

  useEffect(() => {
    const saved = saveLiveLocalPrefs(gameId, { roundToDollars, isolations });
    if (!saved && (!roundToDollars || isolations.length > 0) && !prefsWarnedRef.current) {
      prefsWarnedRef.current = true;
      pushToast(
        'Could not save your rules on this device because browser storage is unavailable. They will apply only until this tab reloads.',
        'error'
      );
    }
  }, [gameId, isolations, pushToast, roundToDollars]);
  const [tab, setTab] = useState<Tab>('table');
  const [logOpen, setLogOpen] = useState(false);
  const nextFormId = useRef(0);
  const [entry, setEntry] = useState<OpenEntry | null>(null);
  /** The card to bring into view once its tab is showing. */
  const [target, setTarget] = useState<string | null>(null);
  const recentVisitAtRef = useRef<number | null>(null);
  const recentSignatureRef = useRef<string | null>(null);

  const snapshot = live.state.game;
  const liveUrl = `${window.location.origin}${liveGamePath(gameId)}`;

  useEffect(() => {
    recentVisitAtRef.current = null;
    recentSignatureRef.current = null;
  }, [gameId]);

  useEffect(() => {
    if (live.state.errorStatus === 404) {
      markRecentGameMissing(getRecentGamesStorage(), 'live', gameId);
    }
  }, [gameId, live.state.errorStatus]);

  useEffect(() => {
    if (!snapshot) return;
    recentVisitAtRef.current ??= Date.now();
    const recent = buildLiveRecentGameEntry({
      snapshot,
      visitedAt: recentVisitAtRef.current,
    });
    const signature = `${recent.id}:${recent.label}:${recent.status}`;
    if (recentSignatureRef.current === signature) return;
    recentSignatureRef.current = signature;
    upsertRecentGame(getRecentGamesStorage(), recent);
  }, [snapshot]);

  useEffect(() => {
    if (!snapshot) return;
    const { shortLine } = describeInPlay(snapshot.bankSummary.chipsInPlayCents);
    document.title = `Live · ${count(activeLivePlayers(snapshot).length, 'player')} · ${shortLine}`;
  }, [snapshot]);

  useEffect(() => {
    if (!target) return;
    document
      .getElementById(target)
      ?.scrollIntoView({ block: 'center', behavior: motionAllowed() ? 'smooth' : 'instant' });
    setTarget(null);
  }, [target]);

  const handleFinish = useCallback(
    async (choice: LiveSettlementChoice) => {
      setFinishing(true);
      try {
        const result = await live.finalize(choice);
        if (result) {
          if (snapshot) {
            upsertRecentGame(
              getRecentGamesStorage(),
              buildLiveRecentGameEntry({
                snapshot: {
                  ...snapshot,
                  game: {
                    ...snapshot.game,
                    status: 'finalized',
                    finalizedAt: Date.now(),
                    finalizedGameId: result.game.game.id,
                  },
                },
              })
            );
          }
          clearLiveLocalPrefs(gameId);
          onFinished(result.game);
          navigate(result.redirectPath);
        }
      } finally {
        setFinishing(false);
      }
    },
    [gameId, live, onFinished, snapshot]
  );

  if (live.state.status === 'loading' && !snapshot) {
    return <SkeletonPage label="Loading the table" late />;
  }
  if (!snapshot) {
    return (
      <LoadProblem
        missing={live.state.errorStatus === 404}
        what="table"
        message={live.state.error}
        onRetry={live.refresh}
        onStart={() => navigate('/')}
      />
    );
  }

  const { game, players, entries } = snapshot;

  const playerName = (id: string) => {
    const found = players.find((p) => p.playerId === id);
    if (found) return found.name;
    if (id.startsWith('pending_')) {
      const pendingEventId = id.slice('pending_'.length);
      const added = live.outboxItems.find(
        (item) => item.clientEventId === pendingEventId && item.request.kind === 'add_player'
      );
      if (added && added.request.kind === 'add_player') return added.request.body.name;
    }
    return id;
  };

  if (game.status === 'finalized' && game.finalizedGameId) {
    const serverPlayerCount = activeLivePlayers(live.state.serverGame ?? snapshot).length;
    const unsavedItems = live.outboxItems.filter((item) => item.status !== 'synced');
    if (unsavedItems.length === 0) {
      return (
        <StatusCard
          tone="green"
          title="This game is finished"
          body={`${formatDay(game.finalizedAt ?? game.updatedAt)}, ${count(serverPlayerCount, 'player')}`}
        >
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate(gamePath(game.finalizedGameId!))}
          >
            See who pays whom
          </button>
        </StatusCard>
      );
    }
    return (
      <Page>
        <div className="mx-auto mt-6 grid w-full max-w-[480px] gap-3">
          <section className="hero grid w-full justify-items-center gap-2 text-center">
            <span className="dot-icon mb-2 mt-2 !h-12 !w-12" data-tone="orange">
              <Bang size={24} />
            </span>
            <h1 className="title text-[1.5rem]">This game is finished</h1>
            <p className="max-w-[36ch] text-muted">
              {formatDay(game.finalizedAt ?? game.updatedAt)}, {count(serverPlayerCount, 'player')}
            </p>
            <p
              role="alert"
              className="mt-2 w-full rounded-[var(--r-md)] bg-well px-3.5 py-3 text-left text-[0.875rem] leading-5"
            >
              This game was finished before {count(unsavedItems.length, 'change')} from this device{' '}
              {unsavedItems.length === 1 ? 'was' : 'were'} saved. Review what was not included
              before opening the final payments.
            </p>
          </section>
          <FailedChangesPanel
            items={unsavedItems}
            describe={(item) => describeChange(item, playerName)}
            onRetry={live.retryOutboxItem}
            onDiscard={live.discardOutboxItem}
            storageError={live.storageError}
            finalized
          />
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={() => navigate(gamePath(game.finalizedGameId!))}
          >
            See who pays whom
          </button>
        </div>
      </Page>
    );
  }

  const handleDelete = async () => {
    const confirmed = await confirm({
      title: 'Delete this table?',
      confirmLabel: 'Delete',
      tone: 'danger',
      body: (
        <p>
          This deletes the table and everything in it for everyone. It can’t be undone.
        </p>
      ),
    });
    if (!confirmed) return;
    setDeleting(true);
    try {
      await deleteLiveGameRemote(gameId);
    } catch (err) {
      pushToast(`The table was not deleted. ${errorMessage(err)}`, 'error');
      setDeleting(false);
      return;
    }
    markRecentGameMissing(getRecentGamesStorage(), 'live', gameId);
    clearLiveLocalPrefs(gameId);
    let localCleared = true;
    try {
      await clearLiveGameLocalState(gameId);
    } catch {
      localCleared = false;
    }
    if (localCleared) {
      pushToast('Table deleted');
    } else {
      pushToast('Table deleted. Local cached data on this device could not be cleared.', 'error');
    }
    navigate('/');
  };
  const openEntry = (mode: LiveEntryMode, playerId: string) => {
    if (entry?.mode === mode && entry.playerId === playerId) return;
    setEntry({
      formId: nextFormId.current++,
      mode,
      playerId,
      finalBuyInId: mode === 'cash_out' ? latestBuyInId(entries, playerId) : undefined,
    });
  };
  const paid = entries.filter((row) => row.entryType === 'prior_payment' && row.voidedAt === null);
  const { latestTableDeltaCents, latestBankDeltaCents } = snapshot.bankSummary;
  const bankIssue = describeBankIssue(snapshot.bankSummary);
  const syncProblem = describeLiveSync({
    syncState: live.syncState,
    pendingCount: live.pendingCount,
    outboxItems: live.outboxItems,
    stateError: live.state.error,
    storageError: live.storageError,
  });
  const blockedCount = countBlockedPending(live.outboxItems);

  return (
    <Page
      aside={
        <LiveHero
          snapshot={snapshot}
          liveUrl={liveUrl}
          syncProblem={syncProblem}
          pushToast={pushToast}
        />
      }
    >
      <FailedChangesPanel
        items={live.failedOutboxItems}
        describe={(item) => describeChange(item, playerName)}
        onRetry={live.retryOutboxItem}
        onDiscard={live.discardOutboxItem}
        blockedCount={blockedCount}
        storageError={live.storageError}
      />
      <TabbedPanels<Tab>
        label="Parts of this table"
        active={tab}
        onChange={setTab}
        tabs={[
          { key: 'table', label: 'Table', count: activeLivePlayers(snapshot).length },
          {
            key: 'bank',
            label: 'Bank',
            alert: bankIssue
              ? bankIssue.heading
              : latestTableDeltaCents || latestBankDeltaCents
                ? 'The chips do not match'
                : undefined,
          },
          { key: 'paid', label: 'Paid', count: paid.length },
          { key: 'log', label: 'Log' },
        ]}
        panels={{
          table: (
            <>
              <LivePlayersPanel
                snapshot={snapshot}
                roundToDollars={roundToDollars}
                entry={entry}
                onOpenEntry={openEntry}
                onCloseEntry={() => setEntry((current) => (current === entry ? null : current))}
                confirm={confirm}
                onError={(message) => pushToast(message, 'error')}
                onAddPlayer={live.addPlayer}
                onUpdatePlayer={live.updatePlayer}
                onAddEntry={live.addEntry}
                onVoidEntry={live.voidEntry}
              />
              <LiveFinishPanel
                snapshot={snapshot}
                roundToDollars={roundToDollars}
                onRoundingChange={setRoundToDollars}
                pendingCount={live.pendingCount}
                finishing={finishing}
                entryOpen={entry !== null}
                isolations={isolations}
                confirm={confirm}
                onLedgerBalancingChange={live.setLedgerBalancing}
                onCashOut={(playerId) => {
                  openEntry('cash_out', playerId);
                  setTarget(`player-${playerId}`);
                }}
                onFixRule={() => {
                  setTab('paid');
                  setTarget('live-rules');
                }}
                onFinish={handleFinish}
              />
            </>
          ),
          bank: (
            <ChipBankPanel
              snapshot={snapshot}
              onAddCheckpoint={live.addChipCheckpoint}
              onOpenLog={() => {
                setLogOpen(true);
                setTab('log');
                setTarget('activity-heading');
              }}
            />
          ),
          paid: (
            <>
              <AlreadyPaidPanel
                formStaysOpen
                players={activeLivePlayers(snapshot).map(({ playerId, name }) => ({
                  playerId,
                  nickname: name,
                }))}
                currentId={(id) => ids.get(id) ?? id}
                payments={paid.map((row) => ({
                  id: row.id,
                  fromName: playerName(row.playerId),
                  toName: playerName(row.toPlayerId ?? ''),
                  amountCents: row.amountCents,
                  onUndo: row.id.startsWith('pending_')
                    ? undefined
                    : () => void live.voidEntry(row.id, 'voided from activity').catch(() => undefined),
                }))}
                onAdd={({ fromId, toId, amountCents }) =>
                  live.addEntry({
                    playerId: fromId,
                    entryType: 'prior_payment',
                    amountCents,
                    toPlayerId: toId,
                  })
                }
              />
              <LiveRulesPanel
                snapshot={snapshot}
                ids={ids}
                isolations={isolations}
                onChange={setIsolations}
              />
            </>
          ),
          log: (
            <>
              <LiveActivityPanel
                snapshot={snapshot}
                playerName={playerName}
                outboxItems={live.outboxItems}
                onVoidEntry={live.voidEntry}
                open={logOpen}
                onOpenChange={setLogOpen}
              />
              <LiveTablePanel
                liveUrl={liveUrl}
                deleting={deleting}
                onDelete={() => void handleDelete()}
              />
            </>
          ),
        }}
      />
    </Page>
  );
}

function LiveHero({
  snapshot,
  liveUrl,
  syncProblem,
  pushToast,
}: {
  snapshot: LiveGameSnapshot;
  liveUrl: string;
  syncProblem: LiveSyncBadge | null;
  pushToast: PushToast;
}) {
  const { players, playerSummaries, bankSummary } = snapshot;
  const host = players.find((player) => player.playerId === snapshot.game.hostPlayerId);
  const boughtIn = playerSummaries.reduce((sum, summary) => sum + summary.buyInCents, 0);
  const allOut =
    boughtIn > 0 &&
    playerSummaries.every((summary) => summary.buyInCents === 0 || summary.hasFinalCashout);
  const playerCount = activeLivePlayers(snapshot).length;
  const empty = playerCount === 0;
  const inPlay = describeInPlay(bankSummary.chipsInPlayCents);
  // That takes a whole sentence, which stands under the figure.
  const { overdrawn } = inPlay;
  const share = { url: liveUrl, title: 'Live poker table', pushToast };

  return (
    <Hero
      label="Live table"
      corner={
        syncProblem && (
          <span role="status" className="badge" data-tone={syncProblem.tone}>
            {syncProblem.label}
          </span>
        )
      }
      title={
        empty ? (
          'New table'
        ) : allOut ? (
          'Everyone is out'
        ) : (
          <>
            <Amount cents={inPlay.amountCents} className="!font-bold" />{' '}
            <small className={cn(overdrawn && 'mt-1.5 block')}>{inPlay.short}</small>
          </>
        )
      }
      long={allOut || overdrawn || inPlay.amountCents >= 100_000_00}
      sub={
        empty
          ? 'Add players as they sit down.'
          : [
              count(playerCount, 'player'),
              allOut ? `${formatDollars(boughtIn)} bought in` : host && `${host.name} hosts`,
            ]
              .filter(Boolean)
              .join(', ')
      }
      actions={!empty && <ShareButtons small {...share} />}
    >
      {empty && <ShareButtons primary {...share} />}
    </Hero>
  );
}


