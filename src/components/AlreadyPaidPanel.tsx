import { useRef, useState, type FormEvent } from 'react';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import { useRowMotion } from '@/hooks/useRowMotion';
import { errorMessage } from '@/lib/errors';
import { centsFromDollarsString, formatDollars } from '@/lib/money';
import { AmountField, FormError, SelectField, type FieldProblem } from './FormControls';
import { Plus } from './Icons';
import { Reveal } from './Reveal';

export interface RecordedPayment {
  id: string;
  fromName: string;
  toName: string;
  amountCents: number;
  /** Absent while the payment is still being saved. */
  onUndo?: () => void;
}

interface AlreadyPaidPanelProps {
  players: ReadonlyArray<{ playerId: string; nickname: string }>;
  payments: ReadonlyArray<RecordedPayment>;
  onAdd: (payment: { fromId: string; toId: string; amountCents: number }) => void | Promise<void>;
  /** Shows the form at all times instead of behind the Add button. */
  formStaysOpen?: boolean;
  /** Ids that a player picked in the form has by now. */
  currentId?: (id: string) => string;
}

/** Money that changed hands before the plan: what is recorded, and a form for more. */
export function AlreadyPaidPanel({
  players,
  payments,
  onAdd,
  formStaysOpen = false,
  currentId = (id) => id,
}: AlreadyPaidPanelProps) {
  const listRef = useRowMotion<HTMLUListElement>();
  const [open, setOpen] = useState(formStaysOpen);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<FieldProblem<'from' | 'to' | 'amount'> | null>(null);
  const [saving, setSaving] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  useFocusReturn(open, () => addRef.current);
  // A button loses the keyboard while it is busy.
  useFocusReturn(saving, () => submitRef.current);
  const fromId = currentId(from);
  const toId = currentId(to);
  const enough = players.length >= 2;
  const options = players
    .map((player) => ({ value: player.playerId, label: player.nickname }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!fromId) return setError({ field: 'from', message: 'Choose who paid.' });
    if (!toId) return setError({ field: 'to', message: 'Choose who got the money.' });
    if (fromId === toId) return setError({ field: 'to', message: 'Choose someone else.' });
    let amountCents: number;
    try {
      amountCents = centsFromDollarsString(amount);
    } catch (err) {
      return setError({ field: 'amount', message: errorMessage(err) });
    }
    if (amountCents <= 0) {
      return setError({ field: 'amount', message: 'Enter an amount above zero.' });
    }
    setError(null);
    setSaving(true);
    try {
      await onAdd({ fromId, toId, amountCents });
      setFrom('');
      setTo('');
      setAmount('');
      setOpen(formStaysOpen);
    } catch (err) {
      setError({ message: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const change = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };

  const problemOf = (field: 'from' | 'to' | 'amount') =>
    error?.field === field ? error.message : null;

  return (
    <section aria-labelledby="already-paid-heading" className="card">
      <div className="card-head">
        <h2 id="already-paid-heading">Already paid</h2>
        {!formStaysOpen && !open && (
          <button
            ref={addRef}
            type="button"
            className="btn btn-sm"
            onClick={() => setOpen(true)}
          >
            <Plus />
            Add
          </button>
        )}
      </div>
      {payments.length === 0 && (
        <p className="mt-1 text-muted">
          {enough
            ? 'Money that changed hands before. The payments take it into account.'
            : 'Add at least two players to record a payment between them.'}
        </p>
      )}
      <ul ref={listRef} className="rows relative mt-1">
        {payments.map((payment) => (
          <li key={payment.id} data-row={payment.id} className="row">
            <div className="flex min-h-[36px] items-center justify-between gap-3">
              <p className="break-anywhere min-w-0">
                <span className="font-semibold">{payment.fromName}</span> paid{' '}
                <span className="font-semibold">{payment.toName}</span>{' '}
                <span className="num whitespace-nowrap font-semibold">
                  {formatDollars(payment.amountCents)}
                </span>
              </p>
              {payment.onUndo && (
                <button type="button" className="btn btn-sm" onClick={payment.onUndo}>
                  Undo
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <Reveal open={open && enough}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-3 pb-1 pt-3">
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <SelectField
              id="paid-from"
              label="Who paid"
              value={fromId}
              onChange={change(setFrom)}
              options={options}
              empty="Choose a player"
              error={problemOf('from')}
              autoFocus={!formStaysOpen}
            />
            <SelectField
              id="paid-to"
              label="Who got the money"
              value={toId}
              onChange={change(setTo)}
              options={options}
              empty="Choose a player"
              error={problemOf('to')}
            />
          </div>
          <AmountField
            id="paid-amount"
            label="Amount"
            value={amount}
            onChange={change(setAmount)}
            error={problemOf('amount')}
          />
          {error && !error.field && <FormError>{error.message}</FormError>}
          <div className="mt-1 flex justify-end gap-2.5">
            {!formStaysOpen && (
              <button
                type="button"
                className="btn btn-ghost flex-1 sm:flex-none"
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
            )}
            <button
              ref={submitRef}
              type="submit"
              className="btn flex-1 sm:flex-none"
              aria-busy={saving}
              disabled={saving}
            >
              Add payment
            </button>
          </div>
        </form>
      </Reveal>
    </section>
  );
}
