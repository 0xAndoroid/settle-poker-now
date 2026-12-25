import { useRef, useState, type FormEvent } from 'react';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import { chipVerdict } from '@/lib/chips';
import { formatTime } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { centsFromDollarsString, formatDollars } from '@/lib/money';
import type { LiveChipCheckpointType, LiveGameSnapshot } from '@/lib/types';
import { AmountField, FormError, type FieldProblem } from './FormControls';
import { Bang, Tick } from './Icons';
import { Reveal } from './Reveal';
import { Segments } from './Segments';

interface ChipBankPanelProps {
  snapshot: LiveGameSnapshot;
  onAddCheckpoint: (body: {
    checkpointType: LiveChipCheckpointType;
    amountCents: number;
  }) => Promise<void>;
}

const LABEL: Record<LiveChipCheckpointType, string> = {
  verify_table_count: 'Chips counted on the table',
  verify_bank_count: 'Chips counted in the box',
  set_bank_total: 'All chips you own',
};

/** One question: are all the chips there? */
export function ChipBankPanel({ snapshot, onAddCheckpoint }: ChipBankPanelProps) {
  const bank = snapshot.bankSummary;
  const hasTotal = bank.totalChipBankCents !== null;
  const [open, setOpen] = useState(false);
  const [chosen, setMode] = useState<LiveChipCheckpointType>('verify_table_count');
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<FieldProblem<'amount'> | null>(null);
  const countRef = useRef<HTMLButtonElement>(null);
  useFocusReturn(open, () => countRef.current);
  // What is left in the box can only be checked against a total.
  const mode = chosen === 'verify_bank_count' && !hasTotal ? 'verify_table_count' : chosen;
  const verdict = chipVerdict(bank);
  const lastCount = snapshot.chipCheckpoints.reduce(
    (latest, checkpoint) =>
      checkpoint.checkpointType === 'set_bank_total'
        ? latest
        : Math.max(latest, checkpoint.createdAt),
    0
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    let amountCents: number;
    try {
      if (!amount.trim()) throw new Error('Enter how much you counted.');
      amountCents = centsFromDollarsString(amount);
      if (amountCents < 0) throw new Error('The amount cannot be below zero.');
    } catch (err) {
      return setError({ field: 'amount', message: errorMessage(err) });
    }
    setError(null);
    setSaving(true);
    try {
      await onAddCheckpoint({ checkpointType: mode, amountCents });
      setAmount('');
      setOpen(false);
    } catch (err) {
      setError({ message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card" aria-labelledby="chips-heading">
      {verdict ? (
        <>
          <div className="flex items-start gap-3 py-0.5">
            <span className="dot-icon mt-px" data-tone={verdict.off.length > 0 ? 'red' : undefined}>
              {verdict.off.length > 0 ? <Bang /> : <Tick />}
            </span>
            <div className="min-w-0">
              <h2 id="chips-heading">
                {verdict.off.length > 0 ? verdict.off.join('. ') : 'Chips match'}
              </h2>
              <p className="caption">Counted at {formatTime(lastCount)}</p>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="card-head">
            <h2 id="chips-heading">Chips</h2>
          </div>
          <p className="mt-1 text-muted">
            Count the chips on the table to see if they match the buy-ins.
          </p>
        </>
      )}
      {(verdict || hasTotal) && (
        <div className="rows mt-1">
          <Pile
            name="On the table"
            counted={bank.latestTableCountCents}
            expected={bank.latestTableExpectedCents ?? bank.chipsInPlayCents}
          />
          {hasTotal && (
            <Pile
              name="In the box"
              counted={bank.latestBankCountCents}
              expected={bank.latestBankExpectedCents ?? bank.expectedBankOnHandCents!}
            />
          )}
        </div>
      )}
      <Reveal open={!open}>
        <button
          ref={countRef}
          type="button"
          className="btn mt-3 w-full sm:w-auto"
          onClick={() => setOpen(true)}
        >
          {verdict ? 'Count again' : 'Count the chips on the table'}
        </button>
      </Reveal>
      <Reveal open={open}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-3 pb-1 pt-3">
          <Segments
            label="What did you count?"
            segments={[
              { key: 'verify_table_count', label: 'Table' },
              ...(hasTotal ? [{ key: 'verify_bank_count', label: 'Box' } as const] : []),
              { key: 'set_bank_total', label: 'All chips' },
            ]}
            value={mode}
            onChange={setMode}
          />
          <AmountField
            id="chip-amount"
            label={LABEL[mode]}
            value={amount}
            onChange={(value) => {
              setAmount(value);
              setError(null);
            }}
            error={error?.field && error.message}
            autoFocus
          />
          {mode === 'set_bank_total' && (
            <p className="caption">
              With the total set, you can also check what is left in the box.
              {hasTotal && ` It is ${formatDollars(bank.totalChipBankCents!)} now.`}
            </p>
          )}
          {error && !error.field && <FormError>{error.message}</FormError>}
          <div className="mt-1 flex justify-end gap-2.5">
            <button
              type="button"
              className="btn btn-ghost flex-1 sm:flex-none"
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn flex-1 sm:flex-none"
              disabled={saving}
              aria-busy={saving}
            >
              Save
            </button>
          </div>
        </form>
      </Reveal>
    </section>
  );
}

function Pile({
  name,
  counted,
  expected,
}: {
  name: string;
  counted: number | null;
  expected: number;
}) {
  return (
    <div className="row flex items-center justify-between gap-3">
      <span className="font-semibold">{name}</span>
      <span className="text-right">
        <span className={counted === null ? 'text-muted' : 'figure'}>
          {counted === null ? 'Not counted' : formatDollars(counted)}
        </span>
        <span className="caption num block">{formatDollars(expected)} expected</span>
      </span>
    </div>
  );
}
