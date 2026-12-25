import type { PaymentRail } from '@/lib/types';
import { SelectField } from './FormControls';
import { Reveal } from './Reveal';
import { Segments } from './Segments';
import { Sheet, SheetActions } from './Sheet';

interface Person {
  playerId: string;
  nickname: string;
}

interface PlayerSheetProps {
  open: boolean;
  player: Person;
  /** Everyone still in the plan under their own name. */
  others: ReadonlyArray<Person>;
  /** The player this one is merged into, if any. */
  samePersonAs: string | null;
  paysWith: PaymentRail | null;
  settlesOnlyWith: string | null;
  onSamePersonAs: (playerId: string | null) => void;
  onPaysWith: (rail: PaymentRail | null) => void;
  onSettlesOnlyWith: (playerId: string | null) => void;
  onClose: () => void;
}

const RAILS = [
  { key: 'any', label: 'Any' },
  { key: 'venmo', label: 'Venmo' },
  { key: 'zelle', label: 'Zelle' },
] as const;

/** What “Settles only with” is for, wherever it can be set. */
export const ONE_PERSON_ONLY = 'For someone who wants to pay, or be paid by, one person only.';

/** Everything that can be set about one player. Each choice applies at once. */
export function PlayerSheet({
  open,
  player,
  others,
  samePersonAs,
  paysWith,
  settlesOnlyWith,
  onSamePersonAs,
  onPaysWith,
  onSettlesOnlyWith,
  onClose,
}: PlayerSheetProps) {
  const options = others
    .filter((other) => other.playerId !== player.playerId)
    .map((other) => ({ value: other.playerId, label: other.nickname }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const target = others.find((other) => other.playerId === samePersonAs);
  const counterpart = others.find((other) => other.playerId === settlesOnlyWith);

  return (
    <Sheet open={open} title={player.nickname} onClose={onClose}>
      <div className="pt-1">
        <div className="grid gap-1.5 pb-5">
          <SelectField
            id="same-person"
            label="Same person as"
            value={samePersonAs ?? ''}
            onChange={(value) => onSamePersonAs(value || null)}
            options={options}
            empty="Nobody"
            emptyIsAnswer
          />
          <p className="caption">
            {target
              ? `${player.nickname}’s result is added to ${target.nickname}’s. ${target.nickname}’s settings apply to both.`
              : 'For someone who joined twice. Both results become one.'}
          </p>
        </div>
        <Reveal open={!target}>
          <div className="grid gap-5">
            <div className="grid gap-1.5">
              <span className="label">Pays with</span>
              <Segments
                label="Pays with"
                segments={RAILS}
                value={paysWith ?? 'any'}
                onChange={(key) => onPaysWith(key === 'any' ? null : key)}
              />
            </div>
            <div className="grid gap-1.5">
              <SelectField
                id="settles-with"
                label="Settles only with"
                value={settlesOnlyWith ?? ''}
                onChange={(value) => onSettlesOnlyWith(value || null)}
                options={options}
                empty="Anyone"
                emptyIsAnswer
              />
              <p className="caption">
                {counterpart
                  ? `${counterpart.nickname} takes over ${player.nickname}’s whole result and settles it with everyone else.`
                  : ONE_PERSON_ONLY}
              </p>
            </div>
          </div>
        </Reveal>
      </div>
      <SheetActions>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </SheetActions>
    </Sheet>
  );
}
