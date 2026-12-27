// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ResultsPanel } from './ResultsPanel';

function lastLine(
  nets: Record<string, number>,
  stillIn: string[],
  differenceCents = Object.values(nets).reduce((sum, net) => sum + net, 0)
): string | null {
  const balances = Object.entries(nets).map(([playerId, netCents]) => ({
    playerId,
    nickname: playerId,
    originalNetCents: netCents,
    effectiveNetCents: netCents,
  }));
  const view = document.createElement('div');
  view.innerHTML = renderToStaticMarkup(
    <ResultsPanel
      differenceCents={differenceCents}
      balances={balances}
      stillIn={new Set(stillIn)}
    />
  );
  return view.querySelector('section > p')?.textContent ?? null;
}

it('keeps money in play apart from cashing out too much, and both from a final difference', () => {
  expect(lastLine({ a: -10_000, b: -10_000, c: 5000 }, ['a', 'b'])).toBe('$150 still in play');
  expect(lastLine({ a: -10_000, b: -10_000, c: 25_000 }, ['a', 'b'])).toBe(
    '$50 more cashed out than bought in'
  );
  expect(lastLine({ a: -10_000, c: 7000 }, [])).toBe('$30 left over');
  expect(lastLine({ a: -10_000, c: 13_000 }, [])).toBe('$30 missing');
});

it('uses the exact difference even when displayed results are rounded to whole dollars', () => {
  expect(lastLine({ a: -10_000, b: -10_000, c: 25_000 }, ['a', 'b'], 5_040)).toBe(
    '$50.40 more cashed out than bought in'
  );
  expect(lastLine({ a: -10_000, b: -10_000, c: 20_000 }, ['a', 'b'], 40)).toBe(
    '$0.40 more cashed out than bought in'
  );
  expect(lastLine({ a: -5_000, b: -5_000 }, [], -10_070)).toBe('$100.70 left over');
  expect(lastLine({ a: -5_000, b: 5_000 }, [], 0)).toBeNull();
});
