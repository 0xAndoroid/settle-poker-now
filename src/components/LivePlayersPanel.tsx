import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { ConfirmFn } from '@/hooks/useConfirmDialog';
import { useFocusReturn } from '@/hooks/useFocusReturn';
import { errorMessage } from '@/lib/errors';
import { LiveStorageError } from '@/lib/liveStorage';
import {
  hasLivePlayerNameConflict,
  matchesLossOffer,
  sendLossToHostOffer,
  type SendLossToHostOffer,
} from '@/lib/livePlayers';
import { formatDollars } from '@/lib/money';
import type {
  LiveEntry,
  LiveEntryInput,
  LiveGameSnapshot,
  LivePlayerStatus,
  LivePlayerSummary,
} from '@/lib/types';
import { FormError } from './FormControls';
import { Triangle } from './Icons';
import { LiveEntryForm, type LiveEntryMode } from './LiveEntryForm';
import { Reveal } from './Reveal';

/** The one buy-in or cash-out form that is open at the table. */
export interface OpenEntry {
  formId: number;
  mode: LiveEntryMode;
  playerId: string;
  /** The buy-in that a final cash-out closes. */
  finalBuyInId?: string | null;
}

interface LivePlayersPanelProps {
  snapshot: LiveGameSnapshot;
  roundToDollars: boolean;
  entry: OpenEntry | null;
  onOpenEntry: (mode: LiveEntryMode, playerId: string) => void;
  onCloseEntry: () => void;
  onError: (message: string) => void;
  confirm: ConfirmFn;
  onAddPlayer: (name: string, isHost?: boolean) => Promise<void>;
  onUpdatePlayer: (
    playerId: string,
    patch: { name?: string; status?: LivePlayerStatus; isHost?: boolean }
  ) => Promise<void>;
  onAddEntry: (body: LiveEntryInput) => Promise<void>;
  onVoidEntry: (entryId: string, reason?: string | null) => Promise<void>;
}

const TAKEN = 'Someone at the table has that name already.';

export function LivePlayersPanel({
  snapshot,
  roundToDollars,
  entry,
  onOpenEntry,
  onCloseEntry,
  onError,
  confirm,
  onAddPlayer,
  onUpdatePlayer,
  onAddEntry,
  onVoidEntry,
}: LivePlayersPanelProps) {
  const latest = useRef({ snapshot, roundToDollars });
  latest.current = { snapshot, roundToDollars };
  const [name, setName] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [openPlayerId, setOpenPlayerId] = useState<string | null>(null);
  const [sendingLossPlayerId, setSendingLossPlayerId] = useState<string | null>(null);

  const buyInAmounts = useMemo(() => {
    const amounts = new Set<number>();
    for (let i = snapshot.entries.length - 1; i >= 0 && amounts.size < 5; i--) {
      const row = snapshot.entries[i]!;
      if (row.entryType === 'buy_in' && row.voidedAt === null && row.amountCents > 0) {
        amounts.add(row.amountCents);
      }
    }
    return [...amounts].sort((a, b) => a - b);
  }, [snapshot.entries]);

  const addPlayer = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || adding) return;
    if (hasLivePlayerNameConflict(snapshot, trimmed)) return setNameError(TAKEN);
    setNameError(null);
    setAdding(true);
    try {
      await onAddPlayer(trimmed, snapshot.players.length === 0);
      setName('');
      // Players sit down one after the other.
      nameRef.current?.focus();
    } catch (err) {
      setNameError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const rename = async (playerId: string, next: string) => {
    const trimmed = next.trim();
    if (!trimmed) throw new Error('Enter a name.');
    if (hasLivePlayerNameConflict(snapshot, trimmed, playerId)) throw new Error(TAKEN);
    await onUpdatePlayer(playerId, { name: trimmed });
  };

  const sendLossToHost = async (summary: LivePlayerSummary, offer: SendLossToHostOffer) => {
    const payment: LiveEntryInput = {
      playerId: summary.playerId,
      entryType: 'prior_payment',
      amountCents: offer.amountCents,
      toPlayerId: offer.hostPlayerId,
      lossOffer: { gameId: snapshot.game.id, expectedVersion: snapshot.game.version, roundToDollars },
      note: 'full loss sent to host',
    };
    const confirmed = await confirm({
      title: `Did ${summary.name} pay ${offer.hostName}?`,
      confirmLabel: 'Record it',
      body: (
        <p>
          This records {formatDollars(offer.amountCents)} from {summary.name} to {offer.hostName},
          all that {summary.name} still owes. You can undo it later.
        </p>
      ),
    });
    if (!confirmed) return;
    if (
      latest.current.roundToDollars !== roundToDollars ||
      !matchesLossOffer(latest.current.snapshot, payment)
    ) {
      onError('The table has changed. Check the amount and try again.');
      return;
    }
    setSendingLossPlayerId(summary.playerId);
    try {
      await onAddEntry(payment);
    } catch (err) {
      if (!(err instanceof LiveStorageError)) {
        onError(errorMessage(err));
      }
    } finally {
      setSendingLossPlayerId(null);
    }
  };

  return (
    <section className="card" aria-labelledby="players-heading">
      <div className="card-head">
        <h2 id="players-heading">
          Players
          {snapshot.playerSummaries.length > 0 && (
            <span className="num ml-2 text-[0.875rem] font-medium text-muted">
              {snapshot.playerSummaries.length}
            </span>
          )}
        </h2>
      </div>

      <ul className="rows">
        {snapshot.playerSummaries.map((summary) => {
          const { playerId } = summary;
          const offer = sendLossToHostOffer(snapshot, summary, roundToDollars);
          return (
            <LivePlayerRow
              key={playerId}
              summary={summary}
              lastEntry={findLastEntry(snapshot.entries, playerId)}
              playerName={(id) => snapshot.players.find((p) => p.playerId === id)?.name ?? id}
              offer={offer}
              sendingLoss={sendingLossPlayerId === playerId}
              onSendLoss={() => offer && void sendLossToHost(summary, offer)}
              open={openPlayerId === playerId}
              onToggle={() =>
                setOpenPlayerId((current) => (current === playerId ? null : playerId))
              }
              entry={entry?.playerId === playerId ? entry : null}
              buyInAmounts={buyInAmounts}
              onOpenEntry={(mode) => onOpenEntry(mode, playerId)}
              onCloseEntry={onCloseEntry}
              onAddEntry={onAddEntry}
              onRename={(next) => rename(playerId, next)}
              onMakeHost={() => void onUpdatePlayer(playerId, { isHost: true }).catch(() => undefined)}
              onUndo={(entryId) =>
                void onVoidEntry(entryId, 'voided from player panel').catch(() => undefined)
              }
            />
          );
        })}
      </ul>

      <form onSubmit={(event) => void addPlayer(event)} className="mt-2 grid gap-2 pb-1">
        <div className="flex items-center gap-2.5">
          <input
            ref={nameRef}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(null);
            }}
            placeholder="Name"
            aria-label="Name of a new player"
            className="field"
            autoComplete="off"
            aria-invalid={nameError !== null}
          />
          <button type="submit" className="btn" disabled={adding || !name.trim()}>
            Add
          </button>
        </div>
        {nameError && <FormError>{nameError}</FormError>}
      </form>
    </section>
  );
}

interface LivePlayerRowProps {
  summary: LivePlayerSummary;
  lastEntry: LiveEntry | null;
  playerName: (id: string) => string;
  offer: SendLossToHostOffer | null;
  sendingLoss: boolean;
  onSendLoss: () => void;
  open: boolean;
  onToggle: () => void;
  entry: OpenEntry | null;
  buyInAmounts: number[];
  onOpenEntry: (mode: LiveEntryMode) => void;
  onCloseEntry: () => void;
  onAddEntry: (body: LiveEntryInput) => Promise<void>;
  onRename: (name: string) => Promise<void>;
  onMakeHost: () => void;
  onUndo: (entryId: string) => void;
}

function LivePlayerRow({
  summary,
  lastEntry,
  playerName,
  offer,
  sendingLoss,
  onSendLoss,
  open,
  onToggle,
  entry,
  buyInAmounts,
  onOpenEntry,
  onCloseEntry,
  onAddEntry,
  onRename,
  onMakeHost,
  onUndo,
}: LivePlayerRowProps) {
  const [renaming, setRenaming] = useState(false);
  // The form closes with what it showed, after `entry` is gone.
  const lastOpened = useRef(entry);
  if (entry) lastOpened.current = entry;
  const shown = lastOpened.current;
  const { name } = summary;
  const rowRef = useRef<HTMLButtonElement>(null);
  const buyInRef = useRef<HTMLButtonElement>(null);
  const cashOutRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  // Someone who is out has no such button any more, only the row.
  useFocusReturn(
    entry !== null,
    () => (shown?.mode === 'cash_out' ? cashOutRef : buyInRef).current ?? rowRef.current
  );
  useFocusReturn(renaming, () => renameRef.current);

  return (
    <li className="row" id={`player-${summary.playerId}`}>
      <div className="row-line flex flex-wrap items-center justify-between gap-2">
        <button
          ref={rowRef}
          type="button"
          className="row-press min-w-0 flex-1 basis-[4.5rem]"
          aria-expanded={open}
          onClick={() => {
            setRenaming(false);
            onToggle();
          }}
        >
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="break-anywhere min-w-0 font-semibold leading-5">{name}</span>
            {summary.isHost && <span className="caption">Host</span>}
          </span>
          <span className="caption num block">{describeMoney(summary, offer !== null)}</span>
        </button>
        {offer ? (
          <button
            type="button"
            onClick={onSendLoss}
            disabled={sendingLoss}
            aria-busy={sendingLoss}
            aria-label={`Record ${formatDollars(offer.amountCents)} paid to host by ${name}`}
            className="btn btn-sm"
          >
            Record {formatDollars(offer.amountCents)}
          </button>
        ) : summary.hasFinalCashout ? (
          <ResultTag summary={summary} />
        ) : summary.status === 'removed' ? (
          <span className="badge">Left</span>
        ) : (
          <span className="flex flex-none gap-1.5">
            <button
              ref={buyInRef}
              type="button"
              className="btn btn-sm"
              aria-label={`Buy in ${name}`}
              onClick={() => onOpenEntry('buy_in')}
            >
              Buy in
            </button>
            <button
              ref={cashOutRef}
              type="button"
              className="btn btn-sm"
              aria-label={`Cash out ${name}`}
              onClick={() => onOpenEntry('cash_out')}
            >
              Cash out
            </button>
          </span>
        )}
      </div>

      <Reveal open={open}>
        {renaming ? (
          <RenameForm name={name} onRename={onRename} onClose={() => setRenaming(false)} />
        ) : (
          <div className="flex flex-wrap gap-2 pb-1 pt-2.5">
            {summary.hasFinalCashout && (
              <button type="button" className="btn btn-sm" onClick={() => onOpenEntry('buy_in')}>
                Buy in again
              </button>
            )}
            <button
              ref={renameRef}
              type="button"
              className="btn btn-sm"
              onClick={() => setRenaming(true)}
            >
              Rename
            </button>
            {!summary.isHost && (
              <button type="button" className="btn btn-sm" onClick={onMakeHost}>
                Make host
              </button>
            )}
            {lastEntry && (
              <button type="button" className="btn btn-sm" onClick={() => onUndo(lastEntry.id)}>
                Undo {describeEntry(lastEntry, playerName)}
              </button>
            )}
          </div>
        )}
      </Reveal>

      <Reveal open={entry !== null}>
        {shown && (
          <LiveEntryForm
            key={shown.formId}
            mode={shown.mode}
            playerName={name}
            buyInAmounts={buyInAmounts}
            onClose={onCloseEntry}
            onSubmit={({ amountCents, isFinal }) =>
              onAddEntry({
                playerId: summary.playerId,
                entryType: shown.mode,
                amountCents,
                isFinal,
                finalBuyInId: isFinal ? shown.finalBuyInId : undefined,
              })
            }
          />
        )}
      </Reveal>
    </li>
  );
}

function RenameForm({
  name,
  onRename,
  onClose,
}: {
  name: string;
  onRename: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onRename(value);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-2.5 pb-1.5 pt-2.5">
      <input
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        className="field"
        aria-label={`New name for ${name}`}
        aria-invalid={error !== null}
        autoComplete="off"
        autoFocus
      />
      {error && <FormError>{error}</FormError>}
      <div className="grid grid-cols-2 gap-2.5">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="btn" disabled={saving} aria-busy={saving}>
          Rename
        </button>
      </div>
    </form>
  );
}

function ResultTag({ summary }: { summary: LivePlayerSummary }) {
  const net = summary.netCents;
  if (summary.status === 'busted') {
    return (
      <span className="badge delta flex-none" data-tone="red">
        Busted
      </span>
    );
  }
  if (net === 0) return <span className="badge delta flex-none">Even</span>;
  return (
    <span className="badge delta flex-none" data-tone={net > 0 ? 'green' : 'red'}>
      <Triangle down={net < 0} />
      {formatDollars(net, { signed: true })}
    </span>
  );
}

/**
 * `showResult` puts the result here when a button stands where its tag would be.
 * A winner can still be offered a loss button when prior credits exceed their winnings.
 */
function describeMoney(summary: LivePlayerSummary, showResult: boolean): string {
  const net = summary.netCents;
  const parts = [
    summary.buyInCents > 0 ? `In for ${formatDollars(summary.buyInCents)}` : 'No buy-in yet',
    showResult
      ? summary.status === 'busted'
        ? 'busted'
        : net < 0
          ? `lost ${formatDollars(-net)}`
          : net > 0
            ? `won ${formatDollars(net)}`
            : 'even'
      : summary.cashOutCents > 0
        ? `out with ${formatDollars(summary.cashOutCents)}`
        : '',
    summary.priorPaymentCents > 0 ? `paid ${formatDollars(summary.priorPaymentCents)}` : '',
    summary.priorReceivedCents > 0 ? `got ${formatDollars(summary.priorReceivedCents)}` : '',
  ];
  return parts.filter(Boolean).join(', ');
}

function describeEntry(entry: LiveEntry, playerName: (id: string) => string): string {
  const amount = formatDollars(entry.amountCents);
  if (entry.entryType === 'buy_in') return `${amount} buy-in`;
  if (entry.entryType === 'cash_out') return `${amount} cash-out`;
  return `${amount} paid to ${playerName(entry.toPlayerId ?? '')}`;
}

function findLastEntry(entries: ReadonlyArray<LiveEntry>, playerId: string): LiveEntry | null {
  return (
    entries
      .filter((entry) => entry.playerId === playerId && entry.voidedAt === null)
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  );
}
