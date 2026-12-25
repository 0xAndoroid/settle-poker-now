import { formatDollars } from './money';
import type { PersistedAuditEntry, PersistedGameSnapshot } from './types';

/**
 * One sentence per entry of a shared game's history, or null for an entry that
 * repeats another one. Without a picked name the actor is "Someone".
 */
export function describeEntry(
  entry: PersistedAuditEntry,
  { players, payments }: Pick<PersistedGameSnapshot, 'players' | 'payments'>
): string | null {
  const payload = (entry.payload ?? {}) as Record<string, unknown>;
  const text = (key: string) => {
    const value = payload[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  const player = (key: string) => {
    const id = text(key);
    return id === null ? 'a player' : (players.find((p) => p.playerId === id)?.nickname ?? id);
  };
  const actor = entry.actorLabel?.trim() || 'Someone';

  switch (entry.action) {
    case 'create_game':
      return `${actor} made this link`;
    case 'finalize':
      // A link is locked the moment it is made; only an old game is locked later.
      return payload.atCreate === true ? null : `${actor} locked the payments`;
    case 'unfinalize':
      return `${actor} unlocked the payments`;
    case 'complete_payment':
    case 'reopen_payment': {
      const paid = entry.action === 'complete_payment' ? 'paid' : 'not paid';
      const payment = payments.find((p) => p.id === text('paymentId'));
      if (!payment) return `${actor} marked a payment as ${paid}`;
      const name = (id: string) => players.find((p) => p.playerId === id)?.nickname ?? id;
      const payer = name(payment.fromPlayerId);
      return `${actor} marked ${payer === actor ? 'their' : `${payer}’s`} ${formatDollars(
        payment.amountCents
      )} to ${name(payment.toPlayerId)} as ${paid}`;
    }
    case 'add_adjustment':
    case 'remove_adjustment': {
      const amount =
        typeof payload.amountCents === 'number' ? ` ${formatDollars(payload.amountCents)}` : '';
      const verb = entry.action === 'add_adjustment' ? 'recorded' : 'removed';
      return `${actor} ${verb}: ${player('fromPlayerId')} already paid ${player('toPlayerId')}${amount}`;
    }
    case 'set_isolation':
      return `${actor} set that ${player('playerId')} settles only with ${player('counterpartId')}`;
    case 'clear_isolation':
      return `${actor} let ${player('playerId')} settle with anyone again`;
    case 'add_alias':
      return `${actor} marked ${player('playerId')} as the same person as ${player('aliasToPlayerId')}`;
    case 'remove_alias':
      return `${actor} marked ${player('playerId')} as a separate person`;
    case 'set_payment_methods': {
      const methods = [
        payload.hasVenmo === true ? 'Venmo' : null,
        payload.hasZelle === true ? 'Zelle' : null,
      ].filter(Boolean);
      const owner = player('playerId');
      const whose = owner === actor ? '' : ` for ${owner}`;
      return methods.length > 0
        ? `${actor} added ${methods.join(' and ')}${whose}`
        : `${actor} removed Venmo and Zelle${whose}`;
    }
    case 'set_note': {
      const note = text('next');
      return note ? `${actor} changed the Venmo note to “${note}”` : `${actor} cleared the Venmo note`;
    }
  }
}
