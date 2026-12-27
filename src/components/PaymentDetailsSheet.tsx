import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { PersistedPaymentMethod, PersistedPlayer } from '@/lib/types';
import { FormError, SelectField, TextField, type FieldProblem } from './FormControls';
import { Sheet, SheetActions } from './Sheet';

export interface PaymentDetailsResult {
  player: { playerId: string; nickname: string };
  /** Without leading '@'. `null` clears the handle. */
  venmoUsername: string | null;
  zelleHandle: string | null;
}

export type SavePaymentDetailsOutcome = { ok: true } | { ok: false; error: string };

interface PaymentDetailsSheetProps {
  open: boolean;
  players: ReadonlyArray<PersistedPlayer>;
  paymentMethodsByPlayerId: ReadonlyMap<string, PersistedPaymentMethod>;
  initialPlayerId: string;
  onClose: () => void;
  onSave: (result: PaymentDetailsResult) => Promise<SavePaymentDetailsOutcome>;
}

/** Mount it with a new key per opening: it reads the saved handles once. */
export function PaymentDetailsSheet({
  open,
  players,
  paymentMethodsByPlayerId,
  initialPlayerId,
  onClose,
  onSave,
}: PaymentDetailsSheetProps) {
  const saved = (id: string) => {
    const method = paymentMethodsByPlayerId.get(id);
    return { venmo: method?.venmoUsername ?? '', zelle: method?.zelleHandle ?? '' };
  };
  const [playerId, setPlayerId] = useState(initialPlayerId);
  const [handles, setHandles] = useState(() => saved(initialPlayerId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<FieldProblem<'name' | 'venmo' | 'zelle'> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const player = players.find((p) => p.playerId === playerId);
    if (!player) return setError({ field: 'name', message: 'Choose your name.' });
    const venmo = handles.venmo.trim().replace(/^@+/, '');
    const zelle = handles.zelle.trim();
    if (venmo && !/^[A-Za-z0-9_-]{1,30}$/.test(venmo)) {
      return setError({
        field: 'venmo',
        message: 'A Venmo name has only letters, digits, - and _, and at most 30 of them.',
      });
    }
    if (zelle.length > 128) {
      return setError({ field: 'zelle', message: 'That Zelle address is too long.' });
    }
    setError(null);
    setSaving(true);
    try {
      const outcome = await onSave({
        player: { playerId: player.playerId, nickname: player.nickname },
        venmoUsername: venmo || null,
        zelleHandle: zelle || null,
      });
      if (!mountedRef.current) return;
      if (!outcome.ok) {
        setError({ message: outcome.error });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const change = (key: keyof typeof handles) => (value: string) => {
    setHandles((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  const problemOf = (field: 'name' | 'venmo' | 'zelle') =>
    error?.field === field ? error.message : null;

  return (
    <Sheet open={open} title="How friends pay you" onClose={saving ? () => undefined : onClose}>
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        <p className="text-muted">
          Friends who owe you get a button for each one you fill in. Leave both empty if you like.
        </p>
        <SelectField
          id="pay-me-name"
          label="You are"
          value={playerId}
          onChange={(id) => {
            setPlayerId(id);
            setHandles(saved(id));
            setError(null);
          }}
          options={players
            .map((p) => ({ value: p.playerId, label: p.nickname }))
            .sort((a, b) => a.label.localeCompare(b.label))}
          empty="Choose your name"
          error={problemOf('name')}
          disabled={saving}
        />
        <TextField
          id="pay-me-venmo"
          label="Venmo name"
          placeholder="@your-name"
          value={handles.venmo}
          onChange={change('venmo')}
          error={problemOf('venmo')}
          disabled={saving}
          autoCapitalize="off"
          spellCheck={false}
        />
        <TextField
          id="pay-me-zelle"
          label="Zelle email or phone"
          placeholder="you@example.com"
          value={handles.zelle}
          onChange={change('zelle')}
          error={problemOf('zelle')}
          disabled={saving}
          autoCapitalize="off"
          spellCheck={false}
        />
        {error && !error.field && <FormError>{error.message}</FormError>}
        <SheetActions>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving} aria-busy={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </SheetActions>
      </form>
    </Sheet>
  );
}
