import { useMemo } from 'react';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { chipVerdict } from '@/lib/chips';
import { cn } from '@/lib/cn';
import {
  DEFAULT_LEDGER_BALANCING,
  describeDifference,
  describeSplit,
} from '@/lib/ledgerBalancing';
import { validateLiveFinalization } from '@/lib/liveProjection';
import { canonicalPayments, computePlan } from '@/lib/settle';
import type {
  IsolationRule,
  LedgerBalancing,
  LiveGameSnapshot,
  LiveSettlementChoice,
} from '@/lib/types';
import { DifferenceCard } from './DifferenceCard';
import { PaymentsPanel } from './PaymentsPanel';
import { ResultsPanel } from './ResultsPanel';

interface LiveFinishPanelProps {
  snapshot: LiveGameSnapshot;
  roundToDollars: boolean;
  onRoundingChange: (enabled: boolean) => void;
  pendingCount: number;
  finishing: boolean;
  /** A buy-in or cash-out is being typed, so its Save is the main button. */
  entryOpen: boolean;
  isolations: IsolationRule[];
  confirm: ConfirmFn;
  onLedgerBalancingChange: (value: LedgerBalancing) => Promise<void>;
  onCashOut: (playerId: string) => void;
  onFixRule: () => void;
  onFinish: (choice: LiveSettlementChoice) => Promise<void>;
}

/** What is left before the game can be finished, and the result so far. */
export function LiveFinishPanel({
  snapshot,
  roundToDollars,
  onRoundingChange,
  pendingCount,
  finishing,
  entryOpen,
  isolations,
  confirm,
  onLedgerBalancingChange,
  onCashOut,
  onFixRule,
  onFinish,
}: LiveFinishPanelProps) {
  const validation = useMemo(
    () => validateLiveFinalization(snapshot, { pendingCount, roundToDollars }),
    [pendingCount, roundToDollars, snapshot]
  );
  const { balances, plan } = useMemo(() => {
    const computed = computePlan(validation.rows, validation.adjustments, isolations);
    const rawNetById = new Map(validation.rawRows.map((row) => [row.playerId, row.netCents]));
    return {
      plan: computed.plan,
      balances: computed.balances.map((balance) => ({
        ...balance,
        originalNetCents: rawNetById.get(balance.playerId) ?? balance.originalNetCents,
      })),
    };
  }, [isolations, validation]);

  const failed = new Map(
    validation.checks
      .filter((check) => check.blocking && !check.ok)
      .map((check) => [check.key, check.detail])
  );
  // Nobody has put money in yet, so there is nothing to finish.
  if (failed.has('activity')) return null;

  const { rawRows, rows, gameComplete } = validation;
  const balancing = snapshot.game.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING;
  const deltaCents = rawRows.reduce((sum, row) => sum + row.netCents, 0);
  const stillIn = snapshot.playerSummaries.filter(
    (summary) => summary.buyInCents > 0 && !summary.hasFinalCashout
  );
  const inIds = new Set(stillIn.map((summary) => summary.playerId));
  const rowIds = new Set(rows.map((row) => row.playerId));
  const strayRule = isolations.some(
    (rule) => !rowIds.has(rule.playerId) || !rowIds.has(rule.counterpartId)
  );
  const chipsOff = failed.has('chip_bank') ? (chipVerdict(snapshot.bankSummary)?.off ?? []) : [];

  const todo = [
    failed.has('active') && 'Someone is finishing this game right now.',
    failed.get('outbox'),
    // Until everyone is out, the money on the table is no difference to settle.
    gameComplete && failed.has('balanced') && 'Choose above who takes the difference.',
    failed.get('prior_payment_targets'),
    failed.get('one_final_cashout'),
    strayRule && 'A “Settles only with” rule names someone who is not in this game.',
    plan.cyclePlayerIds.length > 0 && gameComplete && 'Two “Settles only with” rules contradict each other.',
  ].filter((line) => typeof line === 'string');
  const ready = stillIn.length === 0 && todo.length === 0;

  const finish = async () => {
    if (deltaCents !== 0) {
      const confirmed = await confirm({
        title: 'Finish with a difference?',
        confirmLabel: 'Finish game',
        body: (
          <p>
            {describeDifference(rawRows)} {describeSplit(balancing, deltaCents, rawRows)}
          </p>
        ),
      });
      if (!confirmed) return;
    }
    await onFinish({
      expectedVersion: snapshot.game.version,
      confirmedPayments: canonicalPayments(plan.txns),
      force: chipsOff.length > 0,
      isolations,
      roundToDollars,
    });
  };

  const someoneIsOut = rawRows.some((row) => !inIds.has(row.playerId) && row.buyInCents > 0);

  return (
    <>
      {gameComplete && (
        <DifferenceCard
          rows={rawRows}
          settled={rows}
          value={balancing}
          onChange={onLedgerBalancingChange}
          disabled={finishing}
        />
      )}
      <section aria-labelledby="finish-heading" className="card">
        <div className="card-head">
          <h2 id="finish-heading">
            {stillIn.length > 0
              ? 'Still to cash out'
              : !ready
                ? 'Almost done'
                : deltaCents === 0 && chipsOff.length === 0
                  ? 'Everything adds up'
                  : 'Ready to finish'}
          </h2>
        </div>
        {stillIn.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-2 pb-1">
            {stillIn.map((summary) => (
              <button
                key={summary.playerId}
                type="button"
                className="chip max-w-full"
                onClick={() => onCashOut(summary.playerId)}
              >
                <span className="truncate">{summary.name}</span>
              </button>
            ))}
          </div>
        )}
        {[...todo, ...(gameComplete ? chipsOff.map((line) => `${line}.`) : [])].map((line) => (
          <p key={line} className="mt-1 text-muted">
            {line}
          </p>
        ))}
        {ready && (
          <button
            type="button"
            onClick={() => void finish()}
            disabled={finishing}
            aria-busy={finishing}
            className={cn('btn mt-3 w-full', !entryOpen && 'btn-primary')}
          >
            {finishing ? 'Finishing…' : chipsOff.length > 0 ? 'Finish anyway' : 'Finish game'}
          </button>
        )}
      </section>

      {(gameComplete || someoneIsOut) && (
        <>
          <ResultsPanel
            differenceCents={gameComplete && !failed.has('balanced') ? 0 : deltaCents}
            balances={balances}
            stillIn={inIds}
          />
          {(gameComplete || plan.txns.length > 0) && (
            <PaymentsPanel
              plan={plan}
              balances={balances}
              rounding={{ enabled: roundToDollars, onChange: onRoundingChange }}
              onFixRule={onFixRule}
              note={
                !gameComplete
                  ? 'Not final until everyone has cashed out.'
                  : failed.has('balanced') || plan.cyclePlayerIds.length > 0
                    ? 'These payments will still change.'
                    : undefined
              }
            />
          )}
        </>
      )}
    </>
  );
}
