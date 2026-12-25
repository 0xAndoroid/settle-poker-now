import { describeSplit } from '@/lib/ledgerBalancing';
import { formatDollars } from '@/lib/money';
import type { PersistedLedgerAdjustment } from '@/lib/persistedProjection';
import type { LedgerBalancing, LedgerRow } from '@/lib/types';
import { DifferenceShares } from './DifferenceShares';

interface LedgerAdjustmentNoticeProps {
  adjustments: PersistedLedgerAdjustment[];
  /** The results as they were counted, one row per person. */
  rows: LedgerRow[];
  balancing?: LedgerBalancing;
}

/** Why the results of a shared game are not exactly cash-out minus buy-in. */
export function LedgerAdjustmentNotice({
  adjustments,
  rows,
  balancing,
}: LedgerAdjustmentNoticeProps) {
  const moved = new Map(adjustments.map((a) => [a.playerId, a.amountCents]));
  const deltaCents = -adjustments.reduce((acc, adjustment) => acc + adjustment.amountCents, 0);
  const amount = formatDollars(Math.abs(deltaCents));

  return (
    <section className="card" aria-labelledby="difference-heading">
      <div className="card-head">
        <h2 id="difference-heading">
          {deltaCents === 0
            ? 'Rounded to whole dollars'
            : `${amount} ${deltaCents > 0 ? 'was missing' : 'was left over'}`}
        </h2>
      </div>
      <p className="text-muted">
        {deltaCents === 0
          ? 'The payments have no cents, so some results moved a little.'
          : balancing
            ? describeSplit(balancing, deltaCents, rows)
            : 'How it was split was not recorded.'}
      </p>
      <DifferenceShares
        rows={rows}
        moved={moved}
        balancing={deltaCents === 0 ? undefined : balancing}
      />
    </section>
  );
}
