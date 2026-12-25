import { useRef, useState, type FormEvent } from 'react';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import { DEFAULT_PAYMENT_NOTE } from '@/lib/paymentLinks';
import { TextField } from './FormControls';

export function VenmoNoteField(props: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return <TextField label="Venmo note" placeholder={DEFAULT_PAYMENT_NOTE} maxLength={80} {...props} />;
}

interface VenmoNoteProps {
  note: string | null;
  /** Resolves to false when the note was not saved. */
  onSave: (next: string | null) => Promise<boolean>;
}

/** The note that Venmo payments of a shared game carry, with a way to change it. */
export function VenmoNote({ note, onSave }: VenmoNoteProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  useFocusReturn(draft !== null, () => editRef.current);

  if (draft === null) {
    return (
      <p className="mt-3 flex items-center justify-between gap-3">
        <span className="break-anywhere min-w-0 text-muted">
          Venmo note: <span className="text-text">{note?.trim() || DEFAULT_PAYMENT_NOTE}</span>
        </span>
        <button
          ref={editRef}
          type="button"
          className="btn btn-sm"
          onClick={() => setDraft(note ?? '')}
        >
          Edit<span className="sr-only"> the Venmo note</span>
        </button>
      </p>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    // What was typed stays in the field when it could not be saved.
    if (await onSave(draft.trim() || null)) setDraft(null);
    setSaving(false);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-3 grid gap-3">
      <VenmoNoteField id="venmo-note" value={draft} onChange={setDraft} autoFocus />
      <div className="flex justify-end gap-2.5">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => setDraft(null)}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-sm" disabled={saving} aria-busy={saving}>
          Save
        </button>
      </div>
    </form>
  );
}
