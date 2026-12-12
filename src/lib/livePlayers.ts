import { compareIds } from './id';
import { validateLiveFinalization } from './liveProjection';
import { applyAdjustments } from './settle';
import type { LiveEntryInput, LiveGameSnapshot, LivePlayer, LivePlayerSummary } from './types';

function normalizePlayerName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

export function hasLivePlayerNameConflict(
  snapshot: LiveGameSnapshot,
  name: string,
  excludePlayerId?: string
): boolean {
  const normalized = normalizePlayerName(name);
  return snapshot.players.some(
    (player) =>
      player.status !== 'removed' &&
      player.playerId !== excludePlayerId &&
      normalizePlayerName(player.name) === normalized
  );
}

export function activeLivePlayers(snapshot: LiveGameSnapshot): LivePlayer[] {
  return snapshot.players
    .filter((player) => player.status !== 'removed')
    .sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name) ||
        compareIds(a.playerId, b.playerId)
    );
}

export interface SendLossToHostOffer {
  hostPlayerId: string;
  hostName: string;
  /** Remaining loss in cents. Always positive. */
  amountCents: number;
}

/**
 * One-tap "send loss to host" eligibility: offered only after a player's
 * final cashout, while they still owe money into the pool. Gated on the
 * player's CURRENT status (not just the final-cashout flag) so a rebuy
 * after a final cashout — which reactivates the player — withdraws the
 * offer until they are done playing again.
 *
 * Keep offers in cents during play. Once all cashouts are final, the
 * offer must match the selected settlement mode, including prior credits.
 */
export function sendLossToHostOffer(
  snapshot: LiveGameSnapshot,
  summary: LivePlayerSummary,
  roundToDollars = true
): SendLossToHostOffer | null {
  if (snapshot.game.status !== 'active') return null;
  const hostPlayerId = snapshot.game.hostPlayerId;
  if (!hostPlayerId || hostPlayerId === summary.playerId) return null;
  const host = snapshot.players.find((player) => player.playerId === hostPlayerId);
  if (!host || host.status === 'removed') return null;
  if (summary.status !== 'cashed_out' && summary.status !== 'busted') return null;
  if (!summary.hasFinalCashout) return null;
  const ledger = validateLiveFinalization(snapshot, { roundToDollars });
  let outstandingCents = -summary.netCents - summary.priorPaymentCents + summary.priorReceivedCents;
  if (ledger.gameComplete) {
    const balance = applyAdjustments(ledger.rows, ledger.adjustments)
      .find((b) => b.playerId === summary.playerId);
    if (!balance) return null;
    outstandingCents = -balance.effectiveNetCents;
  }
  if (outstandingCents <= 0) return null;
  return { hostPlayerId, hostName: host.name, amountCents: outstandingCents };
}

export function matchesLossOffer(snapshot: LiveGameSnapshot, entry: LiveEntryInput): boolean {
  const offer = entry.lossOffer;
  if (!offer || offer.gameId !== snapshot.game.id || offer.expectedVersion !== snapshot.game.version ||
      typeof offer.roundToDollars !== 'boolean' || entry.entryType !== 'prior_payment') return false;
  const player = snapshot.playerSummaries.find((p) => p.playerId === entry.playerId);
  if (!player) return false;
  const current = sendLossToHostOffer(snapshot, player, offer.roundToDollars);
  return current !== null && current.hostPlayerId === entry.toPlayerId &&
    current.amountCents === entry.amountCents;
}
