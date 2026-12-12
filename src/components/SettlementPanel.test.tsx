import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { computePlan } from '@/lib/settle';
import { SettlementPanel } from './SettlementPanel';

it('keeps cycle members pending even with no transfers or a completed incoming leg', () => {
  const rows = Object.entries({ a: -6000, b: 11_000, c: -4000, d: -1000, e: 0 })
    .map(([playerId, netCents]) => ({
      playerId, nickname: playerId, netCents, buyInCents: 10_000, buyOutCents: 10_000 + netCents,
    }));
  const result = computePlan(rows, [], [
    { playerId: 'a', counterpartId: 'b' },
    { playerId: 'b', counterpartId: 'c' },
    { playerId: 'd', counterpartId: 'b' },
  ], [{ playerId: 'c', aliasToPlayerId: 'a' }]);
  expect(result.plan.txns).toMatchObject([{ fromId: 'd', toId: 'b' }]);
  const status = (id: string) => {
    const panel = document.createElement('div');
    panel.innerHTML = renderToStaticMarkup(
      <SettlementPanel
        {...result}
        currentPlayerId={id}
        identityNickname={id}
        onEditPaymentDetails={() => undefined}
        paymentIds={['p1']}
        completionByPaymentId={new Map([['p1', { completedAt: 1, completedBy: null }]])}
      />
    );
    return panel.textContent;
  };
  expect(status('a')).toContain('you are a · settlement pending');
  expect(status('b')).toContain('you are b · settlement pending');
  expect(status('d')).toContain("you are d · you're all settled");
  expect(status('e')).toContain("you are e · you're even");
});
