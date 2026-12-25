import { balanceFinalLedgerRows } from '@/lib/ledgerBalancing';
import { formatDollars } from '@/lib/money';
import type { LedgerBalancing, LedgerRow } from '@/lib/types';
import { Result } from './Amount';

interface DifferenceSharesProps {
  /** The results as they were counted, one row per person. */
  rows: ReadonlyArray<LedgerRow>;
  /** How much each result moved, from the difference and from rounding together. */
  moved: ReadonlyMap<string, number>;
  /** Without a recorded method nobody can say who took part, so everyone is listed. */
  balancing?: LedgerBalancing;
}

/** Who bears a difference, and by how much their results really moved. */
export function DifferenceShares({ rows, moved, balancing }: DifferenceSharesProps) {
  const takers = new Set(
    balancing
      ? balanceFinalLedgerRows(rows, balancing).proportionalAdjustments.map((a) => a.playerId)
      : []
  );
  const all = rows.filter((row) => moved.get(row.playerId));
  const listed = takers.size > 0 ? all.filter((row) => takers.has(row.playerId)) : all;
  const rounded = all
    .filter((row) => !listed.includes(row))
    .map((row) => Math.abs(moved.get(row.playerId)!));
  const limitCents = (Math.floor(Math.max(0, ...rounded) / 100) + 1) * 100;

  return (
    <>
      <ul className="rows mt-1">
        {listed.map(({ playerId, nickname }) => (
          <li key={playerId} className="row flex items-baseline justify-between gap-3 !py-2">
            <span className="break-anywhere min-w-0">{nickname}</span>
            <Result cents={moved.get(playerId)!} />
          </li>
        ))}
      </ul>
      {rounded.length > 0 && (
        <p className="caption mt-1">
          Whole dollars move the other results by less than {formatDollars(limitCents)}.
        </p>
      )}
    </>
  );
}
