import { useMemo, useState } from 'react';
import { LedgerPanel } from './LedgerPanel';
import { SettlementPanel } from './SettlementPanel';
import { LedgerBalancingSelector } from './LedgerBalancingSelector';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { validateLiveFinalization } from '@/lib/liveProjection';
import { DEFAULT_LEDGER_BALANCING, formatImbalanceConfirmation } from '@/lib/ledgerBalancing';
import { formatDollars } from '@/lib/money';
import { canonicalPayments, computePlan } from '@/lib/settle';
import { cn } from '@/lib/cn';
import type { IsolationRule, LedgerBalancing, LiveFinalizationCheck, LiveGameSnapshot, LiveSettlementChoice } from '@/lib/types';

interface LiveFinalizePanelProps {
  snapshot: LiveGameSnapshot;
  roundToDollars: boolean;
  onRoundingChange: (enabled: boolean) => void;
  pendingCount: number;
  finalizing: boolean;
  isolations: IsolationRule[];
  confirm: ConfirmFn;
  onLedgerBalancingChange: (value: LedgerBalancing) => Promise<void>;
  onFinalize: (choice: LiveSettlementChoice) => Promise<void>;
}

export function LiveFinalizePanel({
  snapshot,
  roundToDollars,
  onRoundingChange,
  pendingCount,
  finalizing,
  isolations,
  confirm,
  onLedgerBalancingChange,
  onFinalize,
}: LiveFinalizePanelProps) {
  const [force, setForce] = useState(false);
  const validation = useMemo(
    () => validateLiveFinalization(snapshot, { pendingCount, force, roundToDollars }),
    [force, pendingCount, roundToDollars, snapshot]
  );
  const preview = useMemo(() => {
    const rows = validation.rows;
    const rawRows = validation.rawRows;
    const adjustments = validation.adjustments;
    const validIds = new Set(rows.map((row) => row.playerId));
    const missingRule = isolations.some((rule) =>
      !validIds.has(rule.playerId) || !validIds.has(rule.counterpartId) || rule.playerId === rule.counterpartId
    );
    const { balances, plan } = computePlan(rows, adjustments, isolations);
    const rawNetByPlayer = new Map(rawRows.map((row) => [row.playerId, row.netCents]));
    const displayBalances = balances.map((balance) => ({
      ...balance,
      originalNetCents: rawNetByPlayer.get(balance.playerId) ?? balance.originalNetCents,
    }));
    return { rows, balances: displayBalances, missingRule, plan };
  }, [isolations, validation]);

  const chipCheck = validation.checks.find((check) => check.key === 'chip_bank');
  const canForceChip = chipCheck && !chipCheck.ok;
  const hasIsolationCycle = preview.plan.cyclePlayerIds.length > 0;
  const blockedCount = validation.checks.filter((check) => check.blocking && !check.ok).length;
  const { missingRule } = preview;
  const canFinalize = !finalizing && validation.ok && !hasIsolationCycle && !missingRule;
  const imbalanceMessage = formatImbalanceConfirmation(
    validation.rawRows.reduce((acc, row) => acc + row.netCents, 0),
    snapshot.game.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING,
    validation.rawRows
  );

  const handleFinalize = async () => {
    if (imbalanceMessage) {
      const confirmed = await confirm({
        title: 'Finalize with imbalance?',
        confirmLabel: 'continue',
        body: (
          <div className="space-y-3">
            <p>{imbalanceMessage}</p>
            {validation.proportionalAdjustments.map((adjustment) => (
              <p key={adjustment.playerId}>
                {validation.rawRows.find((row) => row.playerId === adjustment.playerId)?.nickname}: {formatDollars(adjustment.amountCents, { signed: true })}
              </p>
            ))}
            <p>The final ledger will include the per-player corrections shown in the preview.</p>
          </div>
        ),
      });
      if (!confirmed) return;
    }
    void onFinalize({
      expectedVersion: snapshot.game.version,
      confirmedPayments: canonicalPayments(preview.plan.txns),
      force,
      isolations,
      roundToDollars,
    });
  };

  return (
    <section className="space-y-5" aria-label="Finalize live game">
      {validation.checks.find((check) => check.key === 'final_cashouts')?.ok && (
        <LedgerBalancingSelector
          rows={validation.rawRows}
          value={snapshot.game.ledgerBalancing ?? DEFAULT_LEDGER_BALANCING}
          onChange={onLedgerBalancingChange}
          disabled={finalizing}
        />
      )}
      <div className="card kc-blue">
        <div className="card-header">
          <span className="ticker-label-strong">finalize</span>
          {!canFinalize && !finalizing && (
            <span className="pill pill-warn">
              {hasIsolationCycle
                ? 'cycle'
                : missingRule
                  ? 'check isolation rules'
                  : `${blockedCount} check${blockedCount === 1 ? '' : 's'} to fix`}
            </span>
          )}
        </div>
        <div className="px-4 pt-4 pb-3 border-b border-line">
          <button
            type="button"
            onClick={() => void handleFinalize()}
            disabled={!canFinalize}
            className="btn btn-fill w-full h-12 text-[14px] tracking-[0.02em]"
            aria-label="Finalize the game and mint the shareable settlement"
          >
            {finalizing ? 'finalizing…' : 'finalize game ›'}
          </button>
          <p className="mt-2 text-[11.5px] text-fg-mute leading-snug text-center">
            {canFinalize
              ? 'locks the ledger and mints the shareable payment list'
              : missingRule
                ? 'Both players in each isolation rule must be in the final ledger.'
                : 'clears once every check below passes'}
          </p>
        </div>
        <div className="divide-y divide-line">
          {validation.checks.map((check) => (
            <div key={check.key} className="px-4 py-3 flex items-start gap-3">
              <span className={cn('pill', checkPillClass(check))}>{checkPillLabel(check)}</span>
              <div>
                <p className="text-[13px] font-semibold">{check.label}</p>
                {check.detail && <p className="text-[12px] text-fg-dim mt-1">{check.detail}</p>}
              </div>
            </div>
          ))}
        </div>
        {canForceChip && (
          <label className="border-t border-line bg-warn/5 px-4 py-3 flex items-center gap-2 text-[13px] text-fg-dim">
            <input
              type="checkbox"
              checked={force}
              onChange={(event) => setForce(event.target.checked)}
              className="checkbox-poker"
            />
            finalize with the latest chip discrepancy
          </label>
        )}
      </div>

      {preview.rows.length > 0 && (
        <>
          <LedgerPanel
            rows={preview.rows}
            effectiveBalances={preview.balances}
            unit="cents"
            unitWasInferred={false}
            hasUserOverride={false}
          />
          <SettlementPanel
            plan={preview.plan}
            balances={preview.balances}
            rounding={{ enabled: roundToDollars, onChange: onRoundingChange }}
          />
        </>
      )}
    </section>
  );
}

function checkPillClass(check: LiveFinalizationCheck): string {
  if (!check.ok) return 'pill-loss';
  return check.warn ? 'pill-warn' : 'pill-gain';
}

function checkPillLabel(check: LiveFinalizationCheck): string {
  if (!check.ok) return 'fix';
  return check.warn ? 'warn' : 'ok';
}
