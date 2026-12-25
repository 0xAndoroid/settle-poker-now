import { useState, type FormEvent } from 'react';
import { errorMessage } from '@/lib/errors';
import { centsFromDollarsString, formatDollars } from '@/lib/money';
import { AmountField, FormError, type FieldProblem } from './FormControls';

export type LiveEntryMode = 'buy_in' | 'cash_out';

interface LiveEntryFormProps {
  mode: LiveEntryMode;
  playerName: string;
  recentAmounts: number[];
  onClose: () => void;
  onSubmit: (args: { amountCents: number; isFinal: boolean }) => Promise<void>;
}

export function LiveEntryForm({
  mode,
  playerName,
  recentAmounts,
  onClose,
  onSubmit,
}: LiveEntryFormProps) {
  const [amount, setAmount] = useState('');
  const [isFinal, setIsFinal] = useState(mode !== 'buy_in');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<FieldProblem<'amount'> | null>(null);

  // Picked when the form opens, so the buttons stay where they are while it is used.
  const [chips] = useState(() => {
    const defaults = [2_000, 4_000, 10_000];
    return Array.from(new Set([...recentAmounts, ...defaults]))
      .filter((value) => value > 0)
      .slice(0, 5);
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    let amountCents: number;
    try {
      amountCents = centsFromDollarsString(amount);
      if (mode === 'buy_in' && amountCents <= 0) throw new Error('Enter an amount above zero.');
      if (amountCents < 0) throw new Error('The amount cannot be below zero.');
    } catch (err) {
      return setError({ field: 'amount', message: errorMessage(err) });
    }
    setError(null);
    setSaving(true);
    try {
      await onSubmit({ amountCents, isFinal });
      onClose();
    } catch (err) {
      setError({ message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3 pb-1.5 pt-3">
      <AmountField
        id="entry-amount"
        label={mode === 'buy_in' ? `${playerName} buys in for` : `${playerName} cashes out`}
        value={amount}
        onChange={(value) => {
          setAmount(value);
          setError(null);
        }}
        error={error?.field && error.message}
        autoFocus
      />
      <div className="flex flex-wrap gap-2">
        {chips.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setAmount(formatDollars(value, { symbol: false }));
              setError(null);
            }}
            className="chip num"
          >
            {formatDollars(value)}
          </button>
        ))}
      </div>
      {mode === 'cash_out' && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <span className="check">
            <input
              type="checkbox"
              checked={isFinal}
              onChange={(event) => setIsFinal(event.target.checked)}
            />
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6.8 12.6l3.5 3.5 7-7.8" pathLength={1} />
            </svg>
          </span>
          {playerName} stops playing
        </label>
      )}
      {error && !error.field && <FormError>{error.message}</FormError>}
      <div className="mt-1 grid grid-cols-2 gap-2.5">
        <button type="button" onClick={onClose} className="btn" disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving}>
          Save
        </button>
      </div>
    </form>
  );
}
