import { useMemo, useState, type FormEvent } from 'react';
import { activeLivePlayers } from '@/lib/livePlayers';
import type { IsolationRule, LiveGameSnapshot } from '@/lib/types';
import { SelectField, type FieldProblem } from './FormControls';
import { ONE_PERSON_ONLY } from './PlayerSheet';

interface LiveRulesPanelProps {
  snapshot: LiveGameSnapshot;
  ids: ReadonlyMap<string, string | null>;
  isolations: IsolationRule[];
  onChange: (rules: IsolationRule[]) => void;
}

/** “Settles only with” at a live table: one player settles through one other. */
export function LiveRulesPanel({ snapshot, ids, isolations, onChange }: LiveRulesPanelProps) {
  const players = useMemo(() => activeLivePlayers(snapshot), [snapshot]);
  const [selectedPlayer, setPlayerId] = useState('');
  const [selectedCounterpart, setCounterpartId] = useState('');
  const [error, setError] = useState<FieldProblem<'player' | 'counterpart'> | null>(null);
  const playerId = ids.get(selectedPlayer) ?? selectedPlayer;
  const counterpartId = ids.get(selectedCounterpart) ?? selectedCounterpart;
  const options = players.map((player) => ({ value: player.playerId, label: player.name }));
  const enough = players.length >= 2;
  const replacesExisting = isolations.some((rule) => rule.playerId === playerId);
  const playerName = (id: string) =>
    players.find((player) => player.playerId === id)?.name ?? id;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!playerId) return setError({ field: 'player', message: 'Choose a player.' });
    if (!counterpartId) return setError({ field: 'counterpart', message: 'Choose a player.' });
    setError(null);
    onChange([
      ...isolations.filter((rule) => rule.playerId !== playerId),
      { playerId, counterpartId },
    ]);
    setPlayerId('');
    setCounterpartId('');
  };

  return (
    <section className="card" id="live-rules" aria-labelledby="rules-heading">
      <div className="card-head">
        <h2 id="rules-heading">Settles only with</h2>
      </div>
      {isolations.length === 0 && (
        <p className="mt-1 text-muted">{ONE_PERSON_ONLY}</p>
      )}
      <p className="caption mt-1">
        Saved on this device only. These rules apply when you finish the game from here.
      </p>
      <ul className="rows mt-1">
        {isolations.map((rule) => (
          <li key={rule.playerId} className="row flex items-center justify-between gap-3">
            <p className="break-anywhere min-w-0">
              <span className="font-semibold">{playerName(rule.playerId)}</span> settles only with{' '}
              <span className="font-semibold">{playerName(rule.counterpartId)}</span>
            </p>
            <button
              type="button"
              className="btn btn-sm"
              aria-label={`Remove the rule of ${playerName(rule.playerId)}`}
              onClick={() => onChange(isolations.filter((r) => r.playerId !== rule.playerId))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {enough && (
        <form onSubmit={submit} className="mt-3 grid gap-3 pb-1">
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <SelectField
              id="live-rule-player"
              label="Player"
              value={playerId}
              onChange={(next) => {
                setPlayerId(next);
                setError(null);
                if (next === counterpartId) setCounterpartId('');
              }}
              options={options}
              empty="Choose a player"
              error={error?.field === 'player' ? error.message : null}
            />
            <SelectField
              id="live-rule-counterpart"
              label="Settles only with"
              value={counterpartId}
              onChange={(next) => {
                setCounterpartId(next);
                setError(null);
              }}
              options={options.filter((option) => option.value !== playerId)}
              empty="Choose a player"
              error={error?.field === 'counterpart' ? error.message : null}
              disabled={!playerId}
            />
          </div>
          <div className="flex justify-end">
            <button type="submit" className="btn flex-1 sm:flex-none">
              {replacesExisting ? 'Change rule' : 'Add rule'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
