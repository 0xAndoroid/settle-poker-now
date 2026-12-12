import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PaymentCompletion } from './SettlementPanel';
import { PaymentDetailsModal, type PaymentDetailsResult } from './PaymentDetailsModal';
import { MobileTabs, type PersistentTabKey } from './MobileTabs';
import { CenteredStatusCard } from './CenteredStatusCard';
import { PersistentDesktopPanels, PersistentMobilePanels } from './PersistentGamePanels';
import type { TickerItem } from './Masthead';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { usePersistentGame } from '@/hooks/usePersistentGame';
import { useGameIdentity } from '@/hooks/useGameIdentity';
import { gamePath } from '@/lib/routing';
import { copyText } from '@/lib/clipboard';
import { formatDollars } from '@/lib/money';
import { canonicalOf } from '@/lib/aliases';
import { projectPersistedSnapshot } from '@/lib/persistedProjection';
import {
  buildPersistedRecentGameEntry,
  getRecentGamesStorage,
  markRecentGameMissing,
  upsertRecentGame,
} from '@/lib/recentGames';
import type { PersistedPaymentMethod } from '@/lib/types';

interface PersistentGameViewProps {
  gameId: string;
  onTickerChange: (ticker: TickerItem[] | undefined) => void;
  pushToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
  confirm: ConfirmFn;
}

export function PersistentGameView({
  gameId,
  onTickerChange,
  pushToast,
  confirm,
}: PersistentGameViewProps) {
  const { identity, setIdentity } = useGameIdentity(gameId);
  const actorLabel = identity?.nickname ?? null;

  const { state, togglePayment, savePaymentMethods, saveNote, finalizeLegacy } = usePersistentGame(
    gameId,
    actorLabel,
    {
      onError: (message) => pushToast(message, 'error'),
    }
  );

  const [activeTab, setActiveTab] = useState<PersistentTabKey>('payments');
  const [paymentDetailsOpen, setPaymentDetailsOpen] = useState(false);
  const recentVisitAtRef = useRef<number | null>(null);
  const recentSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    recentVisitAtRef.current = null;
    recentSignatureRef.current = null;
  }, [gameId]);

  // Project the persisted snapshot into the same shape the panels expect.
  // Read-only: we render the ORIGINAL ledger (pre-modification players)
  // and surface the post-mod settlement plan separately.
  const projection = useMemo(
    () => (state.game ? projectPersistedSnapshot(state.game) : null),
    [state.game]
  );

  const game = state.game;
  const paymentMethodsByPlayerId = useMemo(() => {
    const map = new Map<string, PersistedPaymentMethod>();
    if (!game) return map;
    for (const m of game.paymentMethods ?? []) {
      map.set(m.playerId, m);
    }
    return map;
  }, [game]);
  const currentPaymentPlayerId = identity && projection
    ? canonicalOf(identity.playerId, projection.plan.canonical)
    : null;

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
    if (!projection || !state.game) {
      onTickerChange(undefined);
      return;
    }
    const { isFullyBalanced, allSettled, settledCount } = projection.plan;
    const totalMoved = state.game.payments.reduce((acc, p) => acc + p.amountCents, 0);
    const ticker: TickerItem[] = [
      { label: 'players', value: String(state.game.players.length) },
      isFullyBalanced
        ? { label: 'settled', value: `${settledCount}/${state.game.payments.length}`, tone: 'gain' }
        : { label: 'plan', value: 'pending' },
      { label: isFullyBalanced ? 'total' : 'listed', value: formatDollars(totalMoved) },
    ];
    onTickerChange(ticker);
    if (typeof document !== 'undefined') {
      document.title = !isFullyBalanced
        ? `Settlement pending · ${state.game.players.length} players`
        : allSettled
          ? `Settled · ${state.game.players.length} players · ${formatDollars(totalMoved, {
              fixedDecimals: false,
            })} moved`
          : `Settlement · ${state.game.players.length} players · ${state.game.payments.length} payments`;
    }
  }, [onTickerChange, projection, state.game]);

  const shareUrl = game && typeof window !== 'undefined'
    ? `${window.location.origin}${gamePath(game.game.id)}?rev=${game.game.updatedAt}`
    : null;
  const handleCopyLink = useCallback(async () => {
    if (!shareUrl) return;
    const ok = await copyText(shareUrl);
    pushToast(
      ok ? 'link copied' : 'could not copy link',
      ok ? 'success' : 'error'
    );
  }, [shareUrl, pushToast]);

  const handleShare = useCallback(async () => {
    if (!shareUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'settle.andrew.ee — settlement',
          url: shareUrl,
        });
        return;
      } catch (err) {
        // AbortError = user dismissed the sheet; not an error worth toasting.
        if ((err as Error).name === 'AbortError') return;
      }
    }
    const ok = await copyText(shareUrl);
    pushToast(ok ? 'link copied' : 'could not share or copy link', ok ? 'success' : 'error');
  }, [shareUrl, pushToast]);

  const openPaymentDetails = useCallback(() => setPaymentDetailsOpen(true), []);

  const handleSavePaymentDetails = useCallback(
    async (result: PaymentDetailsResult) => {
      setPaymentDetailsOpen(false);
      setIdentity(result.player);
      const existing = paymentMethodsByPlayerId.get(result.player.playerId);
      const changed =
        (existing?.venmoUsername ?? null) !== result.venmoUsername ||
        (existing?.zelleHandle ?? null) !== result.zelleHandle;
      if (changed) {
        const saved = await savePaymentMethods({
          playerId: result.player.playerId,
          venmoUsername: result.venmoUsername,
          zelleHandle: result.zelleHandle,
          actorLabel: result.player.nickname,
        });
        if (saved) {
          pushToast(`payment handles saved for ${result.player.nickname}`, 'success');
        }
      } else {
        pushToast(`you are ${result.player.nickname}`, 'info');
      }
    },
    [paymentMethodsByPlayerId, pushToast, savePaymentMethods, setIdentity]
  );

  const handleFinalizeLegacy = useCallback(async () => {
    const confirmed = await confirm({
      title: 'Finalize this game?',
      confirmLabel: 'finalize',
      body: (
        <p>
          After finalizing, no one can add more aliases, prior payments, or private rules. Marking
          payments complete still works.
        </p>
      ),
    });
    if (!confirmed) return;
    const finalized = await finalizeLegacy();
    if (finalized) pushToast('game finalized ✓', 'success');
  }, [confirm, finalizeLegacy, pushToast]);

  if (state.status === 'loading' && !projection) {
    return <CenteredStatusCard label="loading game" />;
  }
  if (state.status === 'error' || !projection || !state.game) {
    return (
      <CenteredStatusCard
        failed
        label="not found"
        body={state.error ?? `No persistent game with id "${gameId}".`}
      />
    );
  }

  const isFinalized = state.game.game.finalizedAt !== null;

  const plan = projection.plan;
  const paymentIds: string[] = state.game.payments.map((p) => p.id);
  const completionByPaymentId = new Map<string, PaymentCompletion>(
    state.game.payments.map((p) => [
      p.id,
      { completedAt: p.completedAt, completedBy: p.completedBy },
    ])
  );
  const modsTotal =
    state.game.aliases.length + state.game.adjustments.length + state.game.isolations.length;

  return (
    <>
      <MobileTabs
        mode="persistent"
        active={activeTab}
        onChange={setActiveTab}
        txnCount={plan.txns.length}
        playerCount={projection.originalRows.length}
        modsCount={modsTotal}
        historyCount={state.game.audit.length}
      />

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-6 sm:py-8 pb-24">
        {!isFinalized && (
          <div className="mb-5 card border-warn/60">
            <div className="card-header bg-warn/[0.08]">
              <span className="ticker-label-strong text-warn">⚠ legacy game · not finalized</span>
              <button
                type="button"
                onClick={() => void handleFinalizeLegacy()}
                disabled={!plan.isFullyBalanced}
                className="btn btn-fill btn-sm"
              >
                finalize ›
              </button>
            </div>
            <p className="px-4 py-3 text-[12.5px] text-fg-dim leading-relaxed">
              {plan.isFullyBalanced
                ? 'This game was created before finalize-on-create existed. Click finalize to lock the plan in. Marking payments works either way.'
                : 'You can’t finalize an incomplete plan. Check the rules and balances with the group.'}
            </p>
          </div>
        )}

        <PersistentDesktopPanels
          gameId={gameId}
          snapshot={state.game}
          projection={projection}
          paymentIds={paymentIds}
          completionByPaymentId={completionByPaymentId}
          onTogglePayment={togglePayment}
          onCopyLink={handleCopyLink}
          onShare={handleShare}
          paymentMethodsByPlayerId={paymentMethodsByPlayerId}
          currentPaymentPlayerId={currentPaymentPlayerId}
          identityNickname={identity?.nickname ?? null}
          onEditPaymentDetails={openPaymentDetails}
          pushToast={pushToast}
          isFinalized={isFinalized}
          onSaveNote={saveNote}
        />

        <PersistentMobilePanels
          activeTab={activeTab}
          gameId={gameId}
          snapshot={state.game}
          projection={projection}
          paymentIds={paymentIds}
          completionByPaymentId={completionByPaymentId}
          onTogglePayment={togglePayment}
          onCopyLink={handleCopyLink}
          onShare={handleShare}
          paymentMethodsByPlayerId={paymentMethodsByPlayerId}
          currentPaymentPlayerId={currentPaymentPlayerId}
          identityNickname={identity?.nickname ?? null}
          onEditPaymentDetails={openPaymentDetails}
          pushToast={pushToast}
          isFinalized={isFinalized}
          onSaveNote={saveNote}
        />
      </main>

      {paymentDetailsOpen && (
        <PaymentDetailsModal
          players={state.game.players}
          paymentMethodsByPlayerId={paymentMethodsByPlayerId}
          initialPlayerId={identity?.playerId ?? null}
          onCancel={() => setPaymentDetailsOpen(false)}
          onSave={handleSavePaymentDetails}
        />
      )}
    </>
  );
}
