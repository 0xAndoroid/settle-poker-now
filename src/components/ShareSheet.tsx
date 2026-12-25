import type { LedgerBalancing, LedgerRow } from '@/lib/types';
import { describeDifference, describeSplit } from '@/lib/ledgerBalancing';
import { count, formatDollars } from '@/lib/money';
import { Sheet, SheetActions } from './Sheet';
import { VenmoNoteField } from './VenmoNote';

interface ShareSheetProps {
  open: boolean;
  paymentCount: number;
  totalCents: number;
  /** Buy-ins and cash-outs before the difference was split. */
  rows: LedgerRow[];
  balancing: LedgerBalancing;
  note: string;
  onNoteChange: (note: string) => void;
  onAnswer: (confirmed: boolean) => void;
  onClosed: () => void;
}

/** The last look before the payments are locked and get their own link. */
export function ShareSheet({
  open,
  paymentCount,
  totalCents,
  rows,
  balancing,
  note,
  onNoteChange,
  onAnswer,
  onClosed,
}: ShareSheetProps) {
  const deltaCents = rows.reduce((sum, row) => sum + row.netCents, 0);
  return (
    <Sheet
      open={open}
      title="Get the shared link"
      onClose={() => onAnswer(false)}
      onClosed={onClosed}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          onAnswer(true);
        }}
      >
        <p className="text-muted">
          Your friends see {count(paymentCount, 'payment')}, {formatDollars(totalCents)} in all, and
          tick them off as they pay. The payments can’t change after this.
        </p>
        {deltaCents !== 0 && (
          <p className="text-muted">
            {describeDifference(rows)} {describeSplit(balancing, deltaCents, rows)}
          </p>
        )}
        <VenmoNoteField id="share-note" value={note} onChange={onNoteChange} />
        <SheetActions>
          <button type="button" className="btn" onClick={() => onAnswer(false)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Get the link
          </button>
        </SheetActions>
      </form>
    </Sheet>
  );
}
