import { expect, it } from 'vitest';
import { describeEntry } from './history';
import type { AuditAction, PersistedPayment } from './types';

const game = {
  players: [
    { playerId: 'j', nickname: 'Jordan', netCents: -4000 },
    { playerId: 'k', nickname: 'Kedar', netCents: 4000 },
  ],
  payments: [
    { id: 'p1', fromPlayerId: 'j', toPlayerId: 'k', amountCents: 4000 } as PersistedPayment,
  ],
};
const say = (action: AuditAction, payload: unknown, actorLabel: string | null = 'Kevin') =>
  describeEntry({ id: 'x', action, actorLabel, payload, createdAt: 0 }, game);

it('names the payment, the person and nothing twice', () => {
  expect(say('complete_payment', { paymentId: 'p1' })).toBe("Kevin marked Jordan’s $40 to Kedar as paid");
  expect(say('reopen_payment', { paymentId: 'p1' }, null)).toBe(
    "Someone marked Jordan’s $40 to Kedar as not paid"
  );
  expect(say('set_payment_methods', { playerId: 'k', hasZelle: true }, 'Kedar')).toBe('Kedar added Zelle');
  expect(say('set_payment_methods', { playerId: 'k', hasVenmo: true })).toBe('Kevin added Venmo for Kedar');
  expect(say('set_note', { next: 'friday cards' })).toBe('Kevin changed the Venmo note to “friday cards”');
  expect(say('create_game', {}, null)).toBe('Someone made this link');
  expect(say('finalize', { atCreate: true })).toBeNull();
});
