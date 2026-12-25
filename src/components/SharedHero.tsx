import { useRef } from 'react';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import type { PushToast } from '@/hooks/useToast';
import { countPeople } from '@/lib/aliases';
import { formatDay } from '@/lib/dates';
import { count, formatDollars } from '@/lib/money';
import type { PersistedSettlementPlan } from '@/lib/persistedProjection';
import type { PersistedGameSnapshot } from '@/lib/types';
import { Amount } from './Amount';
import { Hero } from './Hero';
import { Tick } from './Icons';
import { ShareButtons } from './ShareButtons';

export interface Reader {
  /** The name this reader picked. */
  nickname: string;
  /** The player whose payments are theirs, after merging. */
  playerId: string;
}

interface SharedHeroProps {
  snapshot: PersistedGameSnapshot;
  plan: PersistedSettlementPlan;
  reader: Reader | null;
  shareUrl: string;
  /** The last refresh failed; what is shown may be old. */
  stale: boolean;
  /** `null` brings the names back. */
  onPickReader: (player: { playerId: string; nickname: string } | null) => void;
  onOpenPaymentDetails: () => void;
  pushToast: PushToast;
}

/** Answers the one question a friend opens the link with: what do I owe? */
export function SharedHero({
  snapshot,
  plan,
  reader,
  shareUrl,
  stale,
  onPickReader,
  onOpenPaymentDetails,
  pushToast,
}: SharedHeroProps) {
  const { game, players, payments } = snapshot;
  const total = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  const paid = payments.reduce(
    (sum, payment) => sum + (payment.completedAt === null ? 0 : payment.amountCents),
    0
  );
  const everybody = countPeople(players.map((player) => player.playerId), plan.canonical);
  const payers = countPeople(
    payments.flatMap((payment) => [payment.fromPlayerId, payment.toPlayerId]),
    plan.canonical
  );
  const done = plan.allSettled || (plan.isFullyBalanced && payments.length === 0);
  const mine = reader && !done ? readerSummary(plan, snapshot, reader) : null;
  const namesRef = useRef<HTMLDivElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  useFocusReturn(mine === null, () => changeRef.current);
  useFocusReturn(mine !== null, () => namesRef.current?.querySelector('button'));

  return (
    <Hero
      label={[
        formatDay(game.startedAt ?? game.createdAt),
        count(everybody, 'player'),
        ...(game.finalizedAt ? [`shared ${formatDay(game.finalizedAt)}`] : []),
      ].join(', ')}
      corner={stale && <span className="badge">Not updating. Trying again…</span>}
      title={
        done ? (
          <span className="flex items-center gap-3">
            <span className="dot-icon !h-11 !w-11">
              <Tick size={26} />
            </span>
            {payments.length > 0 ? 'All settled' : 'All even'}
          </span>
        ) : mine ? (
          mine.title
        ) : !plan.isFullyBalanced ? (
          'Not complete yet'
        ) : (
          <>
            <Amount cents={total - paid} className="!font-bold" /> <small>left to pay</small>
          </>
        )
      }
      long={
        !done &&
        (mine
          ? typeof mine.title === 'string'
          : !plan.isFullyBalanced || total - paid >= 10_000_00)
      }
      sub={
        done
          ? payments.length > 0
            ? `${formatDollars(total)} moved between ${count(payers, 'player')}`
            : 'Nobody owes anything.'
          : mine
            ? (
                <>
                  You are {reader!.nickname}.{' '}
                  <button
                    ref={changeRef}
                    type="button"
                    className="link"
                    onClick={() => onPickReader(null)}
                  >
                    Change<span className="sr-only"> who you are</span>
                  </button>
                  {mine.note && <span className="block">{mine.note}</span>}
                </>
              )
            : !plan.isFullyBalanced
              ? 'The listed payments do not settle everyone. Check the results with the group.'
              : undefined
      }
    >
      {!done && plan.isFullyBalanced && (
        <div className="grid gap-1.5">
          <div className="bar" aria-hidden="true">
            <i style={{ '--share': `${(paid / total) * 100}%` }} />
          </div>
          <p className="caption num">
            {mine && 'Everyone: '}
            {formatDollars(paid)} of {formatDollars(total)} paid
          </p>
        </div>
      )}
      {!done && !reader && (
        <div role="group" aria-labelledby="who-heading">
          <p id="who-heading" className="font-semibold">
            Which one are you?
          </p>
          <div ref={namesRef} className="chip-strip mt-1">
            {players
              .slice()
              .sort((a, b) => a.nickname.localeCompare(b.nickname))
              .map(({ playerId, nickname }) => (
                <button
                  key={playerId}
                  type="button"
                  className="chip"
                  onClick={() => onPickReader({ playerId, nickname })}
                >
                  <span className="truncate">{nickname}</span>
                </button>
              ))}
          </div>
        </div>
      )}
      <ShareButtons
        url={shareUrl}
        title="Who pays whom"
        primary={!done}
        pushToast={pushToast}
      />
      {!done && reader && (
        <button type="button" className="btn min-w-0" onClick={onOpenPaymentDetails}>
          <span className="truncate">How friends pay you</span>
        </button>
      )}
    </Hero>
  );
}

function readerSummary(
  plan: PersistedSettlementPlan,
  snapshot: PersistedGameSnapshot,
  { playerId }: Reader
) {
  const owner = (id: string) => plan.canonical.get(id) ?? id;
  const pay = { cents: 0, count: 0 };
  const get = { cents: 0, count: 0 };
  let involved = false;
  for (const payment of snapshot.payments) {
    const pays = owner(payment.fromPlayerId) === playerId;
    const gets = owner(payment.toPlayerId) === playerId;
    if (!pays && !gets) continue;
    involved = true;
    if (payment.completedAt !== null || plan.ambiguousPaymentIds.has(payment.id)) continue;
    const side = pays ? pay : get;
    side.cents += payment.amountCents;
    side.count += 1;
  }
  const pending = plan.pendingPlayerIds.has(playerId);
  if (pay.count === 0 && get.count === 0) {
    if (pending) {
      return {
        title: 'Still open',
        note: 'Your part of the plan is not complete. Check with the group before you pay.',
      };
    }
    return involved
      ? { title: 'You are done', note: 'All your payments are ticked off.' }
      : { title: 'You are even', note: 'Nothing to pay and nothing to get.' };
  }
  const main = pay.count > 0 ? pay : get;
  return {
    title: (
      <>
        You {main === pay ? 'pay' : 'get'} <Amount cents={main.cents} className="!font-bold" />
      </>
    ),
    note: [
      main.count > 1 ? `In ${main.count} payments.` : '',
      main === pay && get.count > 0 ? `You also get ${formatDollars(get.cents)}.` : '',
      pending ? 'The plan is not complete, so this can change.' : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}
