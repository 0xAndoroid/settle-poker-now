import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ResultsPanel } from './ResultsPanel';

function lastLine(nets: Record<string, number>, stillIn: string[]): string {
  const rows = Object.entries(nets).map(([playerId, netCents]) => ({
    playerId, nickname: playerId, netCents, buyInCents: 10_000, buyOutCents: 10_000 + netCents,
  }));
  const view = document.createElement('div');
  view.innerHTML = renderToStaticMarkup(
    <ResultsPanel
      rows={rows}
      balances={rows.map(({ playerId, nickname, netCents }) => ({
        playerId, nickname, originalNetCents: netCents, effectiveNetCents: netCents,
      }))}
      stillIn={new Set(stillIn)}
    />
  );
  return view.querySelector('section > p')!.textContent!;
}

it('keeps money in play apart from cashing out too much, and both from a final difference', () => {
  expect(lastLine({ a: -10_000, b: -10_000, c: 5000 }, ['a', 'b'])).toBe('$150 still in play');
  expect(lastLine({ a: -10_000, b: -10_000, c: 25_000 }, ['a', 'b'])).toBe(
    '$50 more cashed out than bought in'
  );
  expect(lastLine({ a: -10_000, c: 7000 }, [])).toBe('$30 left over');
  expect(lastLine({ a: -10_000, c: 13_000 }, [])).toBe('$30 missing');
});
