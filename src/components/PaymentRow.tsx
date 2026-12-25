import { useState } from 'react';
import type { PushToast } from '@/hooks/useToast';
import { copyText } from '@/lib/clipboard';
import { composeVenmoPayUrl, detectMobilePlatform, formatZelleHandle } from '@/lib/paymentLinks';
import type { PersistedPaymentMethod } from '@/lib/types';
import { Amount } from './Amount';
import { VenmoMark, ZelleMark } from './Icons';

const VENMO_PLATFORM = detectMobilePlatform();

export interface PaymentCompletion {
  completedAt: number | null;
  completedBy: string | null;
}

interface PaymentRowProps {
  rowKey: string;
  fromName: string;
  toName: string;
  amountCents: number;
  /** Set by someone's “settles only with” rule. */
  forced?: boolean;
  /** This reader is the one who pays. */
  mine?: boolean;
  completion?: PaymentCompletion;
  onToggle?: (next: boolean) => void | Promise<void>;
  recipientMethod?: PersistedPaymentMethod | null;
  gameNote?: string | null;
  pushToast?: PushToast;
  lit?: boolean;
  onHover?: (hovering: boolean) => void;
}

export function PaymentRow({
  rowKey,
  fromName,
  toName,
  amountCents,
  forced = false,
  mine = false,
  completion,
  onToggle,
  recipientMethod = null,
  gameNote = null,
  pushToast,
  lit = false,
  onHover,
}: PaymentRowProps) {
  const paid = completion !== undefined && completion.completedAt !== null;
  // The check is drawn when this reader ticks it, not when a paid row appears.
  const [ticked, setTicked] = useState(false);

  const payWithVenmo = () => {
    if (!recipientMethod?.venmoUsername) return;
    try {
      const url = composeVenmoPayUrl({
        recipientUsername: recipientMethod.venmoUsername,
        amountCents,
        note: gameNote,
        platform: VENMO_PLATFORM,
      });
      if (VENMO_PLATFORM === 'mobile') {
        // Custom-scheme `venmo://...` URLs don't survive `window.open`
        // reliably on iOS Safari; assigning location is the canonical path.
        window.location.href = url;
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      pushToast?.((err as Error).message, 'error');
    }
  };

  const copyZelle = async () => {
    if (!recipientMethod?.zelleHandle) return;
    const copied = await copyText(formatZelleHandle(recipientMethod.zelleHandle));
    if (copied) pushToast?.('Zelle address copied. Paste it in your bank app.');
    else pushToast?.('The Zelle address could not be copied.', 'error');
  };

  const methods = paid
    ? []
    : [
        ...(recipientMethod?.venmoUsername
          ? [{ name: 'Pay with Venmo', mark: <VenmoMark />, act: payWithVenmo }]
          : []),
        ...(recipientMethod?.zelleHandle
          ? [{ name: 'Copy Zelle', mark: <ZelleMark />, act: copyZelle }]
          : []),
      ];

  return (
    <li
      className="row"
      data-row={rowKey}
      data-lit={lit}
      onPointerEnter={(event) => event.pointerType === 'mouse' && onHover?.(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && onHover?.(false)}
    >
      <div className="flex items-baseline gap-3">
        {onToggle && (
          // The touch area is the row's height and the space up to the names.
          <label className="-my-2.5 -ml-3 -mr-3 flex cursor-pointer self-stretch px-3 py-2.5">
            <span className="check mt-[9px]" data-draw={ticked ? '' : undefined}>
              <input
                type="checkbox"
                checked={paid}
                onChange={(event) => {
                  setTicked(event.target.checked);
                  void onToggle(event.target.checked);
                }}
                aria-label={`${fromName} paid ${toName}`}
              />
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6.8 12.6l3.5 3.5 7-7.8" pathLength={1} />
              </svg>
            </span>
          </label>
        )}

        <div className={`min-w-0 flex-1 ${paid ? 'text-muted' : ''}`}>
          <p className="break-anywhere font-semibold leading-5">{fromName}</p>
          <p className="break-anywhere">
            <span className="text-muted">pays</span> <span className="font-semibold">{toName}</span>
          </p>
          {forced && !paid && <span className="badge mt-1">Set by a rule</span>}
          {paid && <p className="caption">{paidLine(completion)}</p>}
        </div>

        {/* On a wide row the amount and its icons stand level with the tick, beside the two names. */}
        <div className="flex flex-none flex-col items-end gap-1.5 sm:h-[2.625rem] sm:flex-row-reverse sm:items-center sm:gap-3 sm:self-start">
          <Amount
            cents={amountCents}
            className={`text-[1.0625rem] sm:min-w-[4.5rem] sm:text-right ${paid ? 'text-muted' : ''}`}
          />
          {!mine && methods.length > 0 && (
            <span className="flex gap-1.5">
              {methods.map(({ name, mark, act }) => (
                <button
                  key={name}
                  type="button"
                  className="btn btn-sm btn-icon"
                  aria-label={`${name}: ${fromName} to ${toName}`}
                  onClick={act}
                >
                  {mark}
                </button>
              ))}
            </span>
          )}
        </div>
      </div>

      {mine && methods.length > 0 && (
        <div className={`mt-2.5 flex flex-wrap gap-2 pb-1 ${onToggle ? 'sm:pl-9' : ''}`}>
          {methods.map(({ name, mark, act }) => (
            <button key={name} type="button" className="btn btn-sm flex-1 sm:flex-none" onClick={act}>
              {mark}
              {name}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

function paidLine({ completedAt, completedBy }: PaymentCompletion): string {
  const when = formatTimeAgo(completedAt!);
  return completedBy ? `Marked by ${completedBy}, ${when}` : `Paid ${when}`;
}

function formatTimeAgo(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 60_000) return 'just now';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} min ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} h ago`;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
