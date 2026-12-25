import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseLedgerCsv } from './csv';
import { EXAMPLE_PAYMENT_COUNT, EXAMPLE_PAYMENTS } from './example';
import { orderPaymentsBySenderTotal } from './paymentOrdering';
import { computePlan } from './settle';

it('shows the payments that opening the example gives', () => {
  const { rows } = parseLedgerCsv(readFileSync('public/demo-ledger.csv', 'utf8'), { unit: 'cents' });
  const name = (id: string) => rows.find((row) => row.playerId === id)?.nickname;
  const { txns } = computePlan(rows, [], []).plan;
  const payments = orderPaymentsBySenderTotal(txns)
    .slice(0, EXAMPLE_PAYMENTS.length)
    .map(({ payment }) => ({
      from: name(payment.fromId),
      to: name(payment.toId),
      cents: payment.amountCents,
    }));
  expect(payments).toEqual(EXAMPLE_PAYMENTS);
  expect(txns).toHaveLength(EXAMPLE_PAYMENT_COUNT);
});
