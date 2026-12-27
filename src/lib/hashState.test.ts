import { describe, expect, it } from 'vitest';
import { decodeHashResult, encodeHash, type HashState } from './hashState';

describe('hashState', () => {
  it('defaults a malformed balancing field without losing the rest of the hash', () => {
    const hash = btoa(JSON.stringify({
      g: 'kept-game',
      a: [{ i: 'paid', f: 'a', t: 'b', c: 100 }],
      al: [{ p: 'duplicate', t: 'a' }],
      iso: [{ p: 'a', c: 'b' }],
      pp: [{ p: 'a', r: 'venmo' }],
      u: 'cents',
      lb: { method: 'player' },
    }));
    expect(decodeHashResult(hash).state).toEqual({
      gameId: 'kept-game',
      adjustments: [{ id: 'paid', fromId: 'a', toId: 'b', amountCents: 100 }],
      aliases: [{ playerId: 'duplicate', aliasToPlayerId: 'a' }],
      isolations: [{ playerId: 'a', counterpartId: 'b' }],
      paymentPreferences: [{ playerId: 'a', rail: 'venmo' }],
      unitOverride: 'cents',
      ledgerBalancing: { method: 'winnings' },
    });
  });

  it('defaults legacy hashes without a balancing field to winnings', () => {
    const decoded = decodeHashResult(btoa(JSON.stringify({ g: 'legacy-game' }))).state;
    expect(decoded.ledgerBalancing).toEqual({ method: 'winnings' });
    expect(decoded.gameId).toBe('legacy-game');
  });

  it('round-trips a cash-out choice without a game id', () => {
    const state: HashState = {
      gameId: null, adjustments: [], isolations: [], aliases: [], paymentPreferences: [],
      unitOverride: null, ledgerBalancing: { method: 'cashout' },
    };
    expect(encodeHash(state)).not.toBe('');
    expect(decodeHashResult(encodeHash(state)).state).toEqual(state);
  });
  it('round-trips a populated state', () => {
    const state: HashState = {
      gameId: 'abc123',
      adjustments: [
        { id: 'a1', fromId: 'andrew', toId: 'kevin', amountCents: 40000 },
      ],
      isolations: [
        { playerId: 'andrew', counterpartId: 'kevin' },
        { playerId: 'sam', counterpartId: 'kevin' },
      ],
      aliases: [
        { playerId: 'andrew2', aliasToPlayerId: 'andrew' },
      ],
      paymentPreferences: [
        { playerId: 'andrew', rail: 'venmo' },
        { playerId: 'kevin', rail: 'zelle' },
      ],
      unitOverride: 'dollars',
      roundToDollars: false,
      ledgerBalancing: { method: 'player', playerId: 'kevin' },
    };
    const encoded = encodeHash(state);
    expect(encoded).not.toContain('+');
    expect(encoded).not.toContain('/');
    expect(encoded).not.toContain('=');
    expect(decodeHashResult(encoded).state).toEqual(state);
  });

  it('produces an empty string for empty state', () => {
    expect(
      encodeHash({
        gameId: null,
        adjustments: [],
        isolations: [],
        aliases: [],
        paymentPreferences: [],
        unitOverride: null,
      })
    ).toBe('');
  });

  it('non-empty when only unitOverride is set', () => {
    const state: HashState = {
      gameId: null,
      adjustments: [],
      isolations: [],
      aliases: [],
      paymentPreferences: [],
      unitOverride: 'cents',
    };
    expect(encodeHash(state)).not.toBe('');
    expect(decodeHashResult(encodeHash(state)).state.unitOverride).toBe('cents');
  });

  it('non-empty when only aliases are set', () => {
    const state: HashState = {
      gameId: null,
      adjustments: [],
      isolations: [],
      aliases: [{ playerId: 'a', aliasToPlayerId: 'b' }],
      paymentPreferences: [],
      unitOverride: null,
    };
    expect(encodeHash(state)).not.toBe('');
    expect(decodeHashResult(encodeHash(state)).state.aliases).toEqual([
      { playerId: 'a', aliasToPlayerId: 'b' },
    ]);
  });

  it('flags non-empty invalid hashes as corrupted while returning empty state', () => {
    expect(decodeHashResult('')).toMatchObject({ corrupted: false, state: { gameId: null } });
    const invalid = decodeHashResult('#invalid!!!');
    expect(invalid.corrupted).toBe(true);
    expect(invalid.state.gameId).toBeNull();
    expect(invalid.state.adjustments).toEqual([]);

    const decoded = decodeHashResult('not-base64-not-json').state;
    expect(decoded.gameId).toBeNull();
    expect(decoded.adjustments).toEqual([]);
    expect(decoded.isolations).toEqual([]);
    expect(decoded.aliases).toEqual([]);
    expect(decoded.paymentPreferences).toEqual([]);
    expect(decoded.unitOverride).toBeNull();
  });

  it('non-empty when only payment preferences are set', () => {
    const state: HashState = {
      gameId: null,
      adjustments: [],
      isolations: [],
      aliases: [],
      paymentPreferences: [{ playerId: 'a', rail: 'venmo' }],
      unitOverride: null,
    };
    expect(encodeHash(state)).not.toBe('');
    expect(decodeHashResult(encodeHash(state)).state.paymentPreferences).toEqual([
      { playerId: 'a', rail: 'venmo' },
    ]);
  });

  it('strips invalid alias rows (self-alias) on decode', () => {
    const fakeState: HashState = {
      gameId: 'g',
      adjustments: [],
      isolations: [],
      aliases: [
        { playerId: 'andrew', aliasToPlayerId: 'andrew' },
        { playerId: 'kev', aliasToPlayerId: 'kevin' },
      ],
      paymentPreferences: [],
      unitOverride: null,
    };
    const decoded = decodeHashResult(encodeHash(fakeState)).state;
    expect(decoded.aliases).toEqual([
      { playerId: 'kev', aliasToPlayerId: 'kevin' },
    ]);
  });

  it('handles unicode in nicknames safely', () => {
    const state: HashState = {
      gameId: 'g',
      adjustments: [{ id: 'unicode-id-✨', fromId: 'a-é', toId: 'b-π', amountCents: 100 }],
      isolations: [],
      aliases: [],
      paymentPreferences: [],
      unitOverride: null,
    };
    expect(decodeHashResult(encodeHash(state)).state).toEqual({ ...state, ledgerBalancing: { method: 'winnings' } });
  });

  it('rejects invalid unit override values', () => {
    const bogus: HashState = {
      gameId: 'x',
      adjustments: [],
      isolations: [],
      aliases: [],
      paymentPreferences: [],
      unitOverride: 'pesos' as unknown as HashState['unitOverride'],
    };
    expect(decodeHashResult(encodeHash(bogus)).state.unitOverride).toBeNull();
  });
});
