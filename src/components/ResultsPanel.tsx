import type { ReactNode } from 'react';
import { useRowMotion } from '@/hooks/useRowMotion';
import { describeInPlay } from '@/lib/chips';
import { cn } from '@/lib/cn';
import { formatDollars } from '@/lib/money';
import type { EffectiveBalance } from '@/lib/types';
import { Result } from './Amount';
import { ChevronRight } from './Icons';

/** Players who sit under someone else's name now. */
export interface MergedPlayer {
  playerId: string;
  nickname: string;
  into: string;
}

interface ResultsPanelProps {
  /** Exact unsettled net sum: negative while money is in play, positive when overdrawn. */
  differenceCents: number;
  balances: EffectiveBalance[];
  /** Players who have not cashed out yet: their result is not known. */
  stillIn?: ReadonlySet<string>;
  /** Settings that apply to a player, as short tags on the row. */
  tagsByPlayer?: ReadonlyMap<string, string[]>;
  merged?: ReadonlyArray<MergedPlayer>;
  /** Makes every row a button. */
  onOpenPlayer?: (playerId: string) => void;
  highlightedPlayerId?: string | null;
  onHighlight?: (playerId: string | null) => void;
  /** A question above the players, or a line under them. */
  above?: ReactNode;
  below?: ReactNode;
}

const NONE: ReadonlySet<string> = new Set();

export function ResultsPanel({
  differenceCents,
  balances,
  stillIn = NONE,
  tagsByPlayer,
  merged = [],
  onOpenPlayer,
  highlightedPlayerId,
  onHighlight,
  above,
  below,
}: ResultsPanelProps) {
  const listRef = useRowMotion<HTMLUListElement>();
  const rest = describeRest(differenceCents, stillIn);
  const isIn = (id: string) => Number(stillIn.has(id));
  const sorted = balances.slice().sort(
    (a, b) =>
      isIn(a.playerId) - isIn(b.playerId) ||
      b.effectiveNetCents - a.effectiveNetCents ||
      a.playerId.localeCompare(b.playerId)
  );

  return (
    <section aria-labelledby="results-heading" className="card">
      <div className="card-head">
        <h2 id="results-heading">
          Results
          <span className="num ml-2 text-[0.875rem] font-medium text-muted">
            {stillIn.size > 0 ? `So far, ${stillIn.size} still playing` : balances.length}
          </span>
        </h2>
      </div>
      {above}
      <ul ref={listRef} className="rows relative">
        {sorted.map((player) => (
          <PlayerRow
            key={player.playerId}
            id={player.playerId}
            name={player.nickname}
            tags={tagsByPlayer?.get(player.playerId)}
            note={
              !stillIn.has(player.playerId) &&
              player.originalNetCents !== player.effectiveNetCents
                ? `${formatDollars(player.originalNetCents, { signed: true })} at the table`
                : undefined
            }
            onOpen={onOpenPlayer}
            lit={highlightedPlayerId === player.playerId}
            onHighlight={onHighlight}
          >
            {stillIn.has(player.playerId) ? (
              <span className="font-semibold text-muted">Still in</span>
            ) : (
              <Result cents={player.effectiveNetCents} />
            )}
          </PlayerRow>
        ))}
        {merged.map((player) => (
          <PlayerRow
            key={player.playerId}
            id={player.playerId}
            name={player.nickname}
            note={`Same person as ${player.into}`}
            onOpen={onOpenPlayer}
            quiet
          />
        ))}
      </ul>
      {rest && <p className="num mt-1.5 text-muted">{rest}</p>}
      {below}
    </section>
  );
}

/** While someone plays, results that do not add up to zero are money on the table. */
function describeRest(differenceCents: number, stillIn: ReadonlySet<string>): string | null {
  if (differenceCents === 0) return null;
  if (stillIn.size > 0) return describeInPlay(-differenceCents).line;
  return `${formatDollars(Math.abs(differenceCents))} ${differenceCents > 0 ? 'missing' : 'left over'}`;
}

interface PlayerRowProps {
  id: string;
  name: string;
  note?: string;
  tags?: string[];
  quiet?: boolean;
  lit?: boolean;
  onOpen?: (playerId: string) => void;
  onHighlight?: (playerId: string | null) => void;
  children?: ReactNode;
}

function PlayerRow({
  id,
  name,
  note,
  tags = [],
  quiet = false,
  lit = false,
  onOpen,
  onHighlight,
  children,
}: PlayerRowProps) {
  const text = (
    <span className="grid min-w-0 gap-1">
      <span className={quiet ? 'break-anywhere text-muted' : 'break-anywhere font-semibold'}>
        {name}
      </span>
      {note && <span className="caption">{note}</span>}
      {tags.length > 0 && (
        <span className="flex flex-wrap gap-1.5 pb-0.5">
          {tags.map((tag) => (
            <span key={tag} className="badge">
              {tag}
            </span>
          ))}
        </span>
      )}
    </span>
  );
  // One line of text shares its baseline with the amount; a taller block is centred.
  const line = cn(
    'flex justify-between gap-3',
    note || tags.length > 0 ? 'items-center' : 'items-baseline py-[3px]'
  );
  return (
    <li
      className="row"
      data-row={id}
      data-lit={lit}
      onPointerEnter={(event) => event.pointerType === 'mouse' && onHighlight?.(id)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && onHighlight?.(null)}
    >
      {onOpen ? (
        <button type="button" className={`row-press ${line}`} onClick={() => onOpen(id)}>
          {text}
          <span className="flex flex-none items-center gap-2">
            {children}
            <span className="-mr-1.5 text-faint">
              <ChevronRight />
            </span>
          </span>
        </button>
      ) : (
        <div className={line}>
          {text}
          <span className="flex-none">{children}</span>
        </div>
      )}
    </li>
  );
}
