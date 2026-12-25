import type { ReactNode } from 'react';
import { useRowMotion } from '@/hooks/useRowMotion';
import type { PushToast } from '@/hooks/useToast';
import { orderPaymentsBySenderTotal } from '@/lib/paymentOrdering';
import type { PersistedSettlementPlan } from '@/lib/persistedProjection';
import type {
  EffectiveBalance,
  PersistedPaymentMethod,
  SettlementPlan,
  SettlementTxn,
} from '@/lib/types';
import { PaymentRow, type PaymentCompletion } from './PaymentRow';

/** What only a shared game has: payments with ids that people tick off. */
export interface SharedPayments {
  ids: ReadonlyArray<string>;
  completionById: ReadonlyMap<string, PaymentCompletion>;
  onToggle: (paymentId: string, next: boolean) => void | Promise<void>;
  methodsByPlayerId: ReadonlyMap<string, PersistedPaymentMethod>;
  gameNote: string | null;
  /** The reader, once a name is picked. */
  currentPlayerId: string | null;
  pushToast: PushToast;
}

interface PaymentsPanelProps {
  plan: SettlementPlan | PersistedSettlementPlan;
  balances: EffectiveBalance[];
  shared?: SharedPayments;
  /** Whole-dollar switch; only where the plan is still being worked out. */
  rounding?: { enabled: boolean; onChange: (enabled: boolean) => void };
  /** Opens the settings of a player whose rule contradicts another. */
  onFixRule?: (playerId: string) => void;
  onHighlight?: (playerId: string | null) => void;
  /** Why the listed payments are not the last word. */
  note?: string;
  below?: ReactNode;
}

interface Item {
  key: string;
  txn: SettlementTxn;
  paymentId?: string;
  group: 'open' | 'mine' | 'others' | 'paid';
}

const GROUPS: { key: Item['group']; title: string | null }[] = [
  { key: 'mine', title: 'Your payments' },
  { key: 'others', title: 'Other payments' },
  { key: 'open', title: null },
  { key: 'paid', title: 'Paid' },
];

export function PaymentsPanel({
  plan,
  balances,
  shared,
  rounding,
  onFixRule,
  onHighlight,
  note,
  below,
}: PaymentsPanelProps) {
  const listRef = useRowMotion<HTMLUListElement>();
  const nameById = new Map(balances.map((b) => [b.playerId, b.nickname]));
  const name = (id: string) => nameById.get(id) ?? id;
  const saved = 'pendingPlayerIds' in plan ? plan : null;
  const owner = (id: string) => saved?.canonical.get(id) ?? id;
  const me = shared?.currentPlayerId ?? null;
  const incomplete = plan.cyclePlayerIds.length > 0 || (saved !== null && !saved.isFullyBalanced);

  const seen = new Map<string, number>();
  const items = orderPaymentsBySenderTotal(plan.txns).map(({ payment, originalIndex }): Item => {
    const paymentId = shared?.ids[originalIndex];
    const completion = paymentId ? shared?.completionById.get(paymentId) : undefined;
    const pair = `${payment.fromId}>${payment.toId}`;
    const nth = seen.get(pair) ?? 0;
    seen.set(pair, nth + 1);
    const isMine = me !== null && (owner(payment.fromId) === me || owner(payment.toId) === me);
    return {
      key: paymentId ?? `${pair}#${nth}`,
      txn: payment,
      paymentId,
      group:
        completion && completion.completedAt !== null
          ? 'paid'
          : me === null
            ? 'open'
            : isMine
              ? 'mine'
              : 'others',
    };
  });
  const groups = GROUPS.map((group) => ({
    ...group,
    items: items.filter((item) => item.group === group.key),
  })).filter((group) => group.items.length > 0);
  const paidCount = items.filter((item) => item.group === 'paid').length;

  return (
    <section
      aria-labelledby="payments-heading"
      className="card"
      style={{ viewTransitionName: 'payments' }}
    >
      <div className="card-head">
        <h2 id="payments-heading">
          Payments
          {items.length > 0 && (
            <span className="num ml-2 text-[0.875rem] font-medium text-muted">
              {!shared
                ? items.length
                : incomplete
                  ? `${paidCount} paid`
                  : `${paidCount} of ${items.length} paid`}
            </span>
          )}
        </h2>
        {rounding && (
          <label className="-my-2 flex cursor-pointer select-none items-center gap-2.5 py-2">
            <span className="label whitespace-nowrap">Whole dollars</span>
            <input
              type="checkbox"
              role="switch"
              checked={rounding.enabled}
              onChange={(event) => rounding.onChange(event.target.checked)}
              className="switch"
            />
          </label>
        )}
      </div>

      {note && items.length > 0 && <p className="mt-1 text-muted">{note}</p>}
      <Warnings plan={plan} saved={saved} name={name} locked={!!shared} onFixRule={onFixRule} />

      {items.length === 0 ? (
        <p className="py-3 text-muted">
          {incomplete || note ? 'The plan is not complete yet.' : 'No payments needed. Everybody is even.'}
        </p>
      ) : (
        <ul ref={listRef} className="rows relative mt-1">
          {/* One flat list: a payment that changes its group stays the same row. */}
          {groups.flatMap((group) => [
            group.title && (
              <li
                key={`title-${group.key}`}
                role="presentation"
                data-row={`title-${group.key}`}
                className="px-3 pb-1 pt-3 first:pt-1"
              >
                <h3 className="label">{group.title}</h3>
              </li>
            ),
            ...group.items.map(({ key, txn, paymentId }) => (
              <PaymentRow
                key={key}
                rowKey={key}
                fromName={name(txn.fromId)}
                toName={name(txn.toId)}
                amountCents={txn.amountCents}
                forced={txn.forced}
                mine={me !== null && owner(txn.fromId) === me}
                completion={paymentId ? shared!.completionById.get(paymentId) : undefined}
                onToggle={
                  paymentId ? (next: boolean) => shared!.onToggle(paymentId, next) : undefined
                }
                // Nobody can say who should get a payment between two names of one player.
                recipientMethod={
                  paymentId && !saved?.ambiguousPaymentIds.has(paymentId)
                    ? shared!.methodsByPlayerId.get(txn.toId)
                    : null
                }
                gameNote={shared?.gameNote}
                pushToast={shared?.pushToast}
                onHover={onHighlight && ((on) => onHighlight(on ? txn.fromId : null))}
              />
            )),
          ])}
        </ul>
      )}
      {below}
    </section>
  );
}

function Warnings({
  plan,
  saved,
  name,
  locked,
  onFixRule,
}: {
  plan: SettlementPlan;
  saved: PersistedSettlementPlan | null;
  name: (id: string) => string;
  /** A shared link shows the rules but cannot change them. */
  locked: boolean;
  onFixRule?: (playerId: string) => void;
}) {
  const { cyclePlayerIds, paymentPreferenceStatus: preferences } = plan;
  const circle = cyclePlayerIds.map(name);
  return (
    <>
      {saved && (saved.unresolvedAliasIds.size > 0 || saved.ambiguousPaymentIds.size > 0) && (
        <Warning>
          {saved.unresolvedAliasIds.size > 0
            ? `It is not clear who is the same person: ${listNames(Array.from(saved.unresolvedAliasIds, name))}.`
            : 'One payment is between two names of the same player.'}{' '}
          Check who already paid before you send money.
        </Warning>
      )}
      {circle.length > 0 && (
        <Warning
          action={
            onFixRule && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onFixRule(cyclePlayerIds[0]!)}
              >
                Change
              </button>
            )
          }
        >
          {circle.length === 2
            ? `${listNames(circle)} are each set to settle only with the other.`
            : `${listNames(circle)} are set to settle only with each other in a circle.`}{' '}
          {locked
            ? 'This link cannot change that. Check with the group before you pay.'
            : 'Change one of them.'}
        </Warning>
      )}
      {preferences.isolationConflict && (
        <Warning>
          One player settles only with someone who uses a different payment app. Agree on how to pay.
        </Warning>
      )}
      {preferences.reason === 'unbalanced' && (
        <Warning>
          Some players only use Venmo and others only Zelle, and nobody uses both. These payments
          ignore that.
        </Warning>
      )}
    </>
  );
}

export function Warning({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="alert"
      className="my-2 flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-well px-3.5 py-3"
    >
      <p className="flex min-w-0 gap-2.5">
        <span className="mt-[7px] h-2 w-2 flex-none rounded-full bg-[var(--orange-mark)]" />
        <span className="break-anywhere min-w-0">{children}</span>
      </p>
      {action}
    </div>
  );
}

function listNames(names: ReadonlyArray<string>): string {
  return new Intl.ListFormat('en-US').format(names);
}
