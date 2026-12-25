import { formatDollars } from './money';
import type { LiveOutboxItem } from './liveStorage';
import type { LiveAuditEntry, LiveChipCheckpoint, LiveEntry } from './types';

export type PlayerName = (id: string) => string;

/** One sentence per line of a live table's log. */
export function describeLiveEntry(
  entry: Pick<LiveEntry, 'playerId' | 'entryType' | 'amountCents'> & {
    toPlayerId?: string | null;
    isFinal?: boolean;
  },
  name: PlayerName
): string {
  const player = name(entry.playerId);
  const amount = formatDollars(entry.amountCents);
  if (entry.entryType === 'buy_in') return `${player} bought in for ${amount}`;
  if (entry.entryType === 'prior_payment') {
    return `${player} paid ${name(entry.toPlayerId ?? '')} ${amount}`;
  }
  if (!entry.isFinal) return `${player} took ${amount} off the table`;
  return entry.amountCents === 0 ? `${player} busted` : `${player} cashed out ${amount}`;
}

export function describeCheckpoint(
  checkpoint: Pick<LiveChipCheckpoint, 'checkpointType' | 'amountCents'> & {
    deltaCents?: number | null;
  }
): string {
  const amount = formatDollars(checkpoint.amountCents);
  if (checkpoint.checkpointType === 'set_bank_total') return `All chips set to ${amount}`;
  const where = checkpoint.checkpointType === 'verify_table_count' ? 'on the table' : 'in the box';
  const delta = checkpoint.deltaCents ?? 0;
  const off = `${formatDollars(Math.abs(delta))} ${delta < 0 ? 'short' : 'too much'}`;
  return `Counted ${amount} ${where}${delta === 0 ? '' : `, ${off}`}`;
}

export function describeLiveAudit(audit: LiveAuditEntry, name: PlayerName): string | null {
  const payload =
    audit.payload !== null && typeof audit.payload === 'object'
      ? (audit.payload as Record<string, unknown>)
      : {};
  const text = (key: string) => {
    const value = payload[key];
    return typeof value === 'string' && value.trim() ? value : null;
  };
  const player = name(text('playerId') ?? '');
  switch (audit.action) {
    case 'create_live_game':
      return 'Table started';
    case 'add_player':
      return `${text('name') ?? player} joined`;
    case 'set_host':
      return `${player} hosts now`;
    case 'set_ledger_balancing':
      return `Difference split ${
        payload.method === 'player'
          ? `to ${player}`
          : payload.method === 'cashout'
            ? 'by cash-out'
            : 'by result'
      }`;
    case 'update_player': {
      if (text('name')) return `${player} has a new name: ${text('name')}`;
      const status = text('status');
      return status ? `${player} is ${status.replaceAll('_', ' ')}` : `${player} was changed`;
    }
    case 'void_entry':
      // The line of the entry itself says that and when it was undone.
      return null;
    case 'busted_paid_host':
      return typeof payload.amountCents === 'number'
        ? `${player} busted and paid ${formatDollars(payload.amountCents)}`
        : `${player} busted and paid`;
    case 'force_finalize':
      return 'Finished although the chips did not match';
    case 'finalize_live_game':
      return 'Game finished';
    case 'abandon_live_game':
      return 'Table deleted';
  }
}

/** A change that this device has not saved yet. */
export function describeChange({ request }: LiveOutboxItem, name: PlayerName): string {
  switch (request.kind) {
    case 'add_player':
      return `${request.body.name} joined`;
    case 'patch_player':
      if (request.body.name) return `${name(request.playerId)} is now ${request.body.name}`;
      return request.body.isHost
        ? `${name(request.playerId)} hosts now`
        : `${name(request.playerId)} was changed`;
    case 'add_entry':
      return describeLiveEntry(request.body, name);
    case 'void_entry':
      return 'Undo of an entry';
    case 'chip_checkpoint':
      return describeCheckpoint(request.body);
    case 'set_ledger_balancing':
      return 'Who takes the difference';
  }
}
