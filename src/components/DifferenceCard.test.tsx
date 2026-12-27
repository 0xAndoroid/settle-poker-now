// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { prepareImportedLedger } from '@/lib/settle';
import type { LedgerRow } from '@/lib/types';
import { DifferenceCard } from './DifferenceCard';

const rows: LedgerRow[] = Object.entries({ w: 17_500, x: -10_000, y: -15_000, z: -4000 }).map(
  ([playerId, netCents]) => ({
    playerId, nickname: playerId, netCents, buyInCents: 20_000, buyOutCents: 20_000 + netCents,
  })
);

function shares(roundToDollars: boolean) {
  const ledger = prepareImportedLedger(rows, new Map(), { method: 'winnings' }, roundToDollars);
  const view = document.createElement('div');
  view.innerHTML = renderToStaticMarkup(
    <DifferenceCard
      rows={ledger.merged}
      settled={ledger.rows}
      value={ledger.balancing}
      onChange={() => undefined}
    />
  );
  return Array.from(view.querySelectorAll('li'), (row) => row.textContent);
}

it('leaves out people whose results only round, and says so', () => {
  const uneven: LedgerRow[] = Object.entries({ w: 12_044, x: -7037, y: -7812 }).map(
    ([playerId, netCents]) => ({
      playerId, nickname: playerId, netCents, buyInCents: 20_000, buyOutCents: 20_000 + netCents,
    })
  );
  const ledger = prepareImportedLedger(uneven, new Map(), { method: 'winnings' }, true);
  const view = document.createElement('div');
  view.innerHTML = renderToStaticMarkup(
    <DifferenceCard
      rows={ledger.merged}
      settled={ledger.rows}
      value={ledger.balancing}
      onChange={() => undefined}
    />
  );
  const names = Array.from(view.querySelectorAll('li > :first-child'), (row) => row.textContent);
  expect(names).toEqual(['x', 'y']);
  expect(view.textContent).toContain('Whole dollars move the other results by less than $1.');
});

it('lists the shares that the results carry, in whole dollars or in cents', () => {
  expect(shares(true)).toEqual(['x+$40', 'y+$59', 'z+$16']);
  expect(shares(false)).toEqual(['x+$39.66', 'y+$59.48', 'z+$15.86']);
});
