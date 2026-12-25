import { useRef, useState, type FormEvent } from 'react';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import { chipVerdict, describeBankIssue, describeExpected } from '@/lib/chips';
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
  /** Takes the host straight to the log to undo a mistyped cash-out. */
  onOpenLog: () => void;
}

const LABEL: Record<LiveChipCheckpointType, string> = {
  verify_table_count: 'Chips counted on the table',
  verify_bank_count: 'Chips counted in the box',
  set_bank_total: 'All chips you own',
};

/** One question: are all the chips there? */
export function ChipBankPanel({ snapshot, onAddCheckpoint, onOpenLog }: ChipBankPanelProps) {
  const bank = snapshot.bankSummary;
  const hasTotal = bank.totalChipBankCents !== null;
  const issue = describeBankIssue(bank);
  const overdrawn = issue?.kind === 'overdrawn';
  const overTotal = issue?.kind === 'over_total';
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
  const latestAt = (type: LiveChipCheckpointType) =>
    snapshot.chipCheckpoints.reduce(
      (latest, checkpoint) =>
        checkpoint.checkpointType === type ? Math.max(latest, checkpoint.createdAt) : latest,
      0
    );
  const tableCountedAt = latestAt('verify_table_count');
  const bankCountedAt = latestAt('verify_bank_count');
  const lastCount = Math.max(tableCountedAt, bankCountedAt);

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

  const hasCounts = bank.latestTableCountCents !== null || bank.latestBankCountCents !== null;
  const showRows = overdrawn ? hasCounts : Boolean(verdict || hasTotal);
  const hasAlert = Boolean(issue || (verdict && verdict.off.length > 0));
  const heading =
    verdict && verdict.off.length > 0
      ? verdict.off.join('. ')
      : issue
        ? issue.heading
        : 'Chips match';
  const boxExpected =
    overTotal
      ? bank.expectedBankOnHandCents!
      : (bank.latestBankExpectedCents ?? bank.expectedBankOnHandCents!);
  const action: { label: string; mode: LiveChipCheckpointType } = overTotal
    ? { label: 'Update “All chips”', mode: 'set_bank_total' }
    : {
        label: verdict ? 'Count again' : overdrawn ? 'Count chips' : 'Count the chips on the table',
        mode: 'verify_table_count',
      };

  const openForm = () => {
    setMode(action.mode);
    setError(null);
    setOpen(true);
  };

  const closeForm = () => {
    setAmount('');
    setError(null);
    setOpen(false);
  };

  return (
    <section className="card" aria-labelledby="chips-heading">
      {issue || verdict ? (
        <div className="flex items-start gap-3 py-0.5">
          <span className="dot-icon mt-px" data-tone={hasAlert ? 'red' : undefined}>
            {hasAlert ? <Bang /> : <Tick />}
          </span>
          <div className="min-w-0">
            <h2 id="chips-heading" className="num">
              {heading}
            </h2>
            {!issue && lastCount > 0 && <p className="caption">Counted at {formatTime(lastCount)}</p>}
          </div>
        </div>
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
      {issue && <p className="mt-2 text-muted">{issue.detail}</p>}
      {showRows && (
        <div className="rows mt-1">
          {(!overdrawn || bank.latestTableCountCents !== null) && (
            <Pile
              name="On the table"
              counted={bank.latestTableCountCents}
              caption={
                overdrawn
                  ? tableCountedAt
                    ? `Counted at ${formatTime(tableCountedAt)}`
                    : 'Last count'
                  : describeExpected(
                      'table',
                      bank.latestTableExpectedCents ?? bank.chipsInPlayCents,
                      bank.totalChipBankCents,
                      bank.latestTableCountCents !== null
                    )
              }
            />
          )}
          {overdrawn
            ? bank.latestBankCountCents !== null && (
                <Pile
                  name="In the box"
                  counted={bank.latestBankCountCents}
                  caption={
                    bankCountedAt ? `Counted at ${formatTime(bankCountedAt)}` : 'Last count'
                  }
                />
              )
            : hasTotal && (
                <Pile
                  name="In the box"
                  counted={bank.latestBankCountCents}
                  caption={describeExpected(
                    'box',
                    boxExpected,
                    bank.totalChipBankCents,
                    bank.latestBankCountCents !== null
                  )}
                />
              )}
        </div>
      )}
      <Reveal open={!open}>
        <div className="mt-3 flex flex-wrap gap-2.5">
          {overdrawn && (
            <button type="button" className="btn flex-1 sm:flex-none" onClick={onOpenLog}>
              Open the log
            </button>
          )}
          <button
            ref={countRef}
            type="button"
            className={overdrawn ? 'btn flex-1 sm:flex-none' : 'btn w-full sm:w-auto'}
            onClick={openForm}
          >
            {action.label}
          </button>
        </div>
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
              onClick={closeForm}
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
  caption,
}: {
  name: string;
  counted: number | null;
  caption: string;
}) {
  return (
    <div className="row flex items-center justify-between gap-3">
      <span className="font-semibold">{name}</span>
      <span className="text-right">
        <span className={counted === null ? 'text-muted' : 'figure'}>
          {counted === null ? 'Not counted' : formatDollars(counted)}
        </span>
        <span className="caption num block">{caption}</span>
      </span>
    </div>
  );
}
