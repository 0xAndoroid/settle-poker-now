import { useId, useState, type FormEvent } from 'react';
import { errorMessage } from '@/lib/errors';
import { centsFromDollarsString, formatDollars } from '@/lib/money';
import { AmountField, FormError, type FieldProblem } from './FormControls';

export type LiveEntryMode = 'buy_in' | 'cash_out';

interface LiveEntryFormProps {
  mode: LiveEntryMode;
  playerName: string;
  buyInAmounts: number[];
  onClose: () => void;
  onSubmit: (args: { amountCents: number; isFinal: boolean }) => Promise<void>;
}

export function LiveEntryForm({
  mode,
  playerName,
  buyInAmounts,
  onClose,
  onSubmit,
}: LiveEntryFormProps) {
  const amountId = useId();
  const [amount, setAmount] = useState('');
  const [isFinal, setIsFinal] = useState(mode !== 'buy_in');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<FieldProblem<'amount'> | null>(null);

  const shortcuts = mode === 'cash_out' ? [0] : buyInAmounts;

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
        id={amountId}
        label={mode === 'buy_in' ? `${playerName} buys in for` : `${playerName} cashes out`}
        value={amount}
        onChange={(value) => {
          setAmount(value);
          setError(null);
        }}
        error={error?.field && error.message}
        disabled={saving}
        autoFocus
      >
        {shortcuts.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {shortcuts.map((value) => (
              <button
                key={value}
                type="button"
                disabled={saving}
                onClick={() => {
                  setAmount(formatDollars(value, { symbol: false }));
                  if (mode === 'cash_out') setIsFinal(true);
                  setError(null);
                }}
                className="chip num"
              >
                {mode === 'cash_out' && 'Busted · '}
                {formatDollars(value)}
              </button>
            ))}
          </div>
        )}
      </AmountField>
      {mode === 'cash_out' && (
        <label
          className={`flex min-h-11 items-center gap-3 ${saving ? 'cursor-default opacity-[0.45]' : 'cursor-pointer'}`}
        >
          <span className="check">
            <input
              type="checkbox"
              disabled={saving}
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
