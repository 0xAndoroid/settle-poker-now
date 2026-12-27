import {
  balanceFinalLedgerRows,
  describeDifference,
  describeSplit,
} from '@/lib/ledgerBalancing';
import type { LedgerBalancing, LedgerRow } from '@/lib/types';
import { DifferenceShares } from './DifferenceShares';
import { FormError, SelectField } from './FormControls';
import { Segments } from './Segments';

interface DifferenceCardProps {
  /** The results as they were counted. */
  rows: LedgerRow[];
  /** The same players with the difference shared out, in the rounding of the plan. */
  settled: ReadonlyArray<LedgerRow>;
  value: LedgerBalancing;
  onChange: (value: LedgerBalancing) => void | Promise<void>;
  disabled?: boolean;
}

const METHODS = [
  { key: 'winnings', label: 'By result' },
  { key: 'cashout', label: 'By cash-out' },
  { key: 'player', label: 'One player' },
] as const;

/** Shown when buy-ins and cash-outs differ: what happened, and who bears it. */
export function DifferenceCard({
  rows,
  settled,
  value,
  onChange,
  disabled = false,
}: DifferenceCardProps) {
  const deltaCents = rows.reduce((sum, row) => sum + row.netCents, 0);
  if (deltaCents === 0) return null;
  const taken = balanceFinalLedgerRows(rows, value).proportionalAdjustments.length > 0;
  const netById = new Map(rows.map((row) => [row.playerId, row.netCents]));
  const moved = new Map(
    settled.map((row) => [row.playerId, row.netCents - (netById.get(row.playerId) ?? 0)])
  );
  const chosen = value.method === 'player' && rows.some((row) => row.playerId === value.playerId);

  return (
    <section aria-labelledby="difference-heading" className="card grid gap-3">
      <div>
        <div className="card-head">
          <h2 id="difference-heading">
            {deltaCents > 0 ? 'Some money is missing' : 'Some money is left over'}
          </h2>
        </div>
        <p>{describeDifference(rows)} Who takes the difference?</p>
      </div>
      <Segments
        label="Who takes the difference"
        segments={METHODS}
        value={value.method}
        disabled={disabled}
        onChange={(method) =>
          void Promise.resolve(
            onChange(method === 'player' ? { method, playerId: rows[0]!.playerId } : { method })
          ).catch(() => undefined)
        }
      />
      {value.method === 'player' && (
        <SelectField
          id="difference-player"
          label="Player"
          value={chosen ? value.playerId : ''}
          onChange={(playerId) => {
            if (playerId) {
              void Promise.resolve(onChange({ method: 'player', playerId })).catch(() => undefined);
            }
          }}
          options={rows.map((row) => ({ value: row.playerId, label: row.nickname }))}
          empty="Choose a player"
          error={taken ? null : 'Choose a player who is in this game.'}
          disabled={disabled}
        />
      )}
      {!taken && value.method !== 'player' && (
        <FormError>Nobody has a cash-out to split it by. Choose another way.</FormError>
      )}
      {taken && (
        <div>
          <p className="caption">{describeSplit(value, deltaCents, rows)}</p>
          <DifferenceShares rows={rows} moved={moved} balancing={value} />
        </div>
      )}
    </section>
  );
}
