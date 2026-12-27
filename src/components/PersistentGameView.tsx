import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { useGameIdentity } from '@/hooks/useGameIdentity';
import { usePersistentGame } from '@/hooks/usePersistentGame';
import type { PushToast } from '@/hooks/useToast';
import { canonicalOf, countPeople } from '@/lib/aliases';
import { count, formatDollars } from '@/lib/money';
import { projectPersistedSnapshot } from '@/lib/persistedProjection';
import {
  buildPersistedRecentGameEntry,
  getRecentGamesStorage,
  markRecentGameMissing,
  upsertRecentGame,
} from '@/lib/recentGames';
import { gamePath, navigate } from '@/lib/routing';
import type { PersistedGameSnapshot } from '@/lib/types';
import { AdjustmentsPanel } from './AdjustmentsPanel';
import { HistoryPanel } from './HistoryPanel';
import { LedgerAdjustmentNotice } from './LedgerAdjustmentNotice';
import { LoadProblem } from './LoadProblem';
import { Page, TabbedPanels } from './Page';
import { PaymentDetailsSheet, type PaymentDetailsResult } from './PaymentDetailsSheet';
import { PaymentsPanel } from './PaymentsPanel';
import { ResultsPanel } from './ResultsPanel';
import { SharedHero } from './SharedHero';
import { SkeletonPage } from './SkeletonPage';
import { VenmoNote } from './VenmoNote';

interface PersistentGameViewProps {
  gameId: string;
  /** The game this browser has just made, so the page does not have to wait for it. */
  initialGame: PersistedGameSnapshot | null;
  pushToast: PushToast;
  confirm: ConfirmFn;
}

type Tab = 'payments' | 'results' | 'history';

export function PersistentGameView({
  gameId,
  initialGame,
  pushToast,
  confirm,
}: PersistentGameViewProps) {
  const { identity, setIdentity } = useGameIdentity(gameId);
  const { state, refresh, togglePayment, savePaymentMethods, saveNote, finalizeLegacy } =
    usePersistentGame(gameId, identity?.nickname ?? null, {
      initialGame,
      onError: (message) => pushToast(message, 'error'),
    });

  const [tab, setTab] = useState<Tab>('payments');
  const [details, setDetails] = useState({ open: false, opened: 0 });
  const recentVisitAtRef = useRef<number | null>(null);
  const recentSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    recentVisitAtRef.current = null;
    recentSignatureRef.current = null;
  }, [gameId]);

  const projection = useMemo(
    () => (state.game ? projectPersistedSnapshot(state.game) : null),
    [state.game]
  );

  const game = state.game;
  const paymentMethodsByPlayerId = useMemo(
    () => new Map((game?.paymentMethods ?? []).map((method) => [method.playerId, method])),
    [game]
  );

  useEffect(() => {
    if (state.errorStatus === 404) {
      markRecentGameMissing(getRecentGamesStorage(), 'game', gameId);
    }
  }, [gameId, state.errorStatus]);

  useEffect(() => {
    if (!state.game) return;
    recentVisitAtRef.current ??= Date.now();
    const entry = buildPersistedRecentGameEntry({
      snapshot: state.game,
      visitedAt: recentVisitAtRef.current,
    });
    const signature = `${entry.id}:${entry.label}:${entry.status}`;
    if (recentSignatureRef.current === signature) return;
    recentSignatureRef.current = signature;
    upsertRecentGame(getRecentGamesStorage(), entry);
  }, [state.game]);

  useEffect(() => {
    if (!projection || !state.game) return;
    const { isFullyBalanced, allSettled, canonical } = projection.plan;
    const { players, payments } = state.game;
    const totalMoved = payments.reduce((acc, p) => acc + p.amountCents, 0);
    const everybody = count(countPeople(players.map((p) => p.playerId), canonical), 'player');
    document.title = !isFullyBalanced
      ? `Settlement pending · ${everybody}`
      : allSettled
        ? `Settled · ${everybody} · ${formatDollars(totalMoved)} moved`
        : `Settlement · ${everybody} · ${count(payments.length, 'payment')}`;
  }, [projection, state.game]);

  const handleSavePaymentDetails = useCallback(
    async ({ player, venmoUsername, zelleHandle }: PaymentDetailsResult) => {
      const existing = paymentMethodsByPlayerId.get(player.playerId);
      if (
        (existing?.venmoUsername ?? null) === venmoUsername &&
        (existing?.zelleHandle ?? null) === zelleHandle
      ) {
        setIdentity(player);
        setDetails((current) => ({ ...current, open: false }));
        return { ok: true as const };
      }
      const outcome = await savePaymentMethods({
        playerId: player.playerId,
        venmoUsername,
        zelleHandle,
        actorLabel: player.nickname,
      });
      if (outcome.ok) {
        setIdentity(player);
        setDetails((current) => ({ ...current, open: false }));
        pushToast('Saved');
      }
      return outcome;
    },
    [paymentMethodsByPlayerId, pushToast, savePaymentMethods, setIdentity]
  );

  const handleFinalizeLegacy = useCallback(async () => {
    const confirmed = await confirm({
      title: 'Lock the payments?',
      confirmLabel: 'Lock',
      body: <p>The payments can’t change after that. Ticking them off still works.</p>,
    });
    if (!confirmed) return;
    if (await finalizeLegacy()) pushToast('Payments locked');
  }, [confirm, finalizeLegacy, pushToast]);

  if (state.status === 'loading') return <SkeletonPage label="Loading the game" late />;
  if (!projection || !game) {
    return (
      <LoadProblem
        missing={state.errorStatus === 404}
        what="game"
        message={state.error}
        onRetry={refresh}
        onStart={() => navigate('/')}
      />
    );
  }

  const { plan } = projection;
  const playerName = (id: string) =>
    game.players.find((player) => player.playerId === id)?.nickname ?? id;

  return (
    <Page
      aside={
        <SharedHero
          snapshot={game}
          plan={plan}
          reader={
            identity && {
              nickname: identity.nickname,
              playerId: canonicalOf(identity.playerId, plan.canonical),
            }
          }
          shareUrl={`${window.location.origin}${gamePath(game.game.id)}?rev=${game.game.updatedAt}`}
          stale={state.error !== null}
          onPickReader={setIdentity}
          onOpenPaymentDetails={() =>
            setDetails(({ opened }) => ({ open: true, opened: opened + 1 }))
          }
          pushToast={pushToast}
        />
      }
    >
      {game.game.finalizedAt === null && (
        <section aria-labelledby="unlocked-heading" className="card">
          <div className="card-head">
            <h2 id="unlocked-heading">Not locked yet</h2>
            <button
              type="button"
              onClick={() => void handleFinalizeLegacy()}
              disabled={!plan.isFullyBalanced}
              className="btn btn-sm"
            >
              Lock the payments
            </button>
          </div>
          <p className="mt-1 text-muted">
            {plan.isFullyBalanced
              ? 'This game is from before links were locked when made. Ticking payments off works either way.'
              : 'The plan is not complete, so it cannot be locked. Check the results with the group.'}
          </p>
        </section>
      )}
      <TabbedPanels<Tab>
        label="Parts of this game"
        active={tab}
        onChange={setTab}
        tabs={[
          { key: 'payments', label: 'Payments', count: plan.txns.length },
          { key: 'results', label: 'Results' },
          { key: 'history', label: 'History' },
        ]}
        panels={{
          payments: (
            <PaymentsPanel
              plan={plan}
              balances={projection.originalBalances}
              shared={{
                ids: game.payments.map((payment) => payment.id),
                completionById: new Map(game.payments.map((payment) => [payment.id, payment])),
                onToggle: togglePayment,
                methodsByPlayerId: paymentMethodsByPlayerId,
                gameNote: game.game.note,
                currentPlayerId:
                  identity && !plan.allSettled
                    ? canonicalOf(identity.playerId, plan.canonical)
                    : null,
                pushToast,
              }}
              below={
                plan.txns.length > 0 && <VenmoNote note={game.game.note} onSave={saveNote} />
              }
            />
          ),
          results: (
            <>
              <ResultsPanel
                differenceCents={projection.originalRows.reduce((sum, row) => sum + row.netCents, 0)}
                balances={projection.balances}
                merged={game.players
                  .filter((player) => plan.canonical.has(player.playerId))
                  .map(({ playerId, nickname }) => ({
                    playerId,
                    nickname,
                    into: playerName(canonicalOf(playerId, plan.canonical)),
                  }))}
              />
              {projection.proportionalAdjustments.length > 0 && (
                <LedgerAdjustmentNotice
                  adjustments={projection.proportionalAdjustments}
                  rows={projection.countedRows}
                  balancing={projection.balancing}
                />
              )}
              <AdjustmentsPanel snapshot={game} />
            </>
          ),
          history: <HistoryPanel snapshot={game} />,
        }}
      />
      {identity && (
        <PaymentDetailsSheet
          key={details.opened}
          open={details.open}
          players={game.players}
          paymentMethodsByPlayerId={paymentMethodsByPlayerId}
          initialPlayerId={identity.playerId}
          onClose={() => setDetails((current) => ({ ...current, open: false }))}
          onSave={handleSavePaymentDetails}
        />
      )}
    </Page>
  );
}
