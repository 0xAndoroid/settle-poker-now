import type { ReactNode } from 'react';
import { formatDollars } from '@/lib/money';
import type { PersistedGameSnapshot } from '@/lib/types';

/** What was changed before a shared game was made. Nothing changed, no card. */
export function AdjustmentsPanel({ snapshot }: { snapshot: PersistedGameSnapshot }) {
  const { players, aliases, adjustments, isolations } = snapshot;
  const nameById = new Map(players.map((p) => [p.playerId, p.nickname]));
  const name = (id: string) => <b className="font-semibold">{nameById.get(id) ?? id}</b>;
  if (aliases.length + adjustments.length + isolations.length === 0) return null;

  return (
    <section aria-labelledby="adjustments-heading" className="card">
      <div className="card-head">
        <h2 id="adjustments-heading">Adjustments</h2>
      </div>
      <Group title="Same person">
        {aliases.map((alias) => (
          <Line key={alias.playerId}>
            {name(alias.playerId)} is {name(alias.aliasToPlayerId)}
          </Line>
        ))}
      </Group>
      <Group title="Already paid">
        {adjustments.map((adjustment) => (
          <Line key={adjustment.id}>
            {name(adjustment.fromPlayerId)} paid {name(adjustment.toPlayerId)}{' '}
            <span className="num font-semibold">{formatDollars(adjustment.amountCents)}</span>
          </Line>
        ))}
      </Group>
      <Group title="Settles only with">
        {isolations.map((rule) => (
          <Line key={rule.playerId}>
            {name(rule.playerId)} settles only with {name(rule.counterpartId)}
          </Line>
        ))}
      </Group>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <div className="mt-2">
      <h3 className="label">{title}</h3>
      <ul className="rows">{children}</ul>
    </div>
  );
}

function Line({ children }: { children: ReactNode }) {
  return <li className="row break-anywhere">{children}</li>;
}
