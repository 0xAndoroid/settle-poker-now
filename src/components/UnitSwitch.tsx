import type { LedgerUnit } from '@/lib/types';
import { Segments } from './Segments';

const UNITS = [
  { key: 'dollars', label: 'Dollars' },
  { key: 'cents', label: 'Cents' },
] as const;

/** Asked only when the export does not say what its numbers are. */
export function UnitQuestion({
  unit,
  onChange,
}: {
  unit: LedgerUnit;
  onChange: (unit: LedgerUnit) => void;
}) {
  return (
    <div className="my-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-[var(--r-md)] bg-well px-3.5 py-3">
      <p className="font-semibold">Are these dollars or cents?</p>
      <div className="w-full sm:w-52">
        <Segments label="Dollars or cents" segments={UNITS} value={unit} onChange={onChange} />
      </div>
    </div>
  );
}

export function UnitLine({
  unit,
  chosen,
  onChange,
}: {
  unit: LedgerUnit;
  /** The reader decided, not PokerNow. */
  chosen: boolean;
  onChange: (unit: LedgerUnit) => void;
}) {
  return (
    <p className="caption mt-2.5">
      Amounts read as {unit}, {chosen ? 'as you chose' : 'as PokerNow reports'}.{' '}
      <button
        type="button"
        className="link"
        onClick={() => onChange(unit === 'cents' ? 'dollars' : 'cents')}
      >
        Change
      </button>
    </p>
  );
}
