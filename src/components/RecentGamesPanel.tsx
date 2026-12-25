import { useState } from 'react';
import { useRecentGames } from '@/hooks/useRecentGames';
import { useRowMotion } from '@/hooks/useRowMotion';
import { splitGameLabel } from '@/lib/recentGames';
import { navigate } from '@/lib/routing';
import { Cross } from './Icons';

const SHORT = 5;

interface RecentGamesPanelProps {
  onOpenLedger: (gameId: string) => void;
}

/** Games this browser has opened. */
export function RecentGamesPanel({ onOpenLedger }: RecentGamesPanelProps) {
  const { entries, remove } = useRecentGames();
  const [expanded, setExpanded] = useState(false);
  const listRef = useRowMotion<HTMLUListElement>();
  if (entries.length === 0) return null;

  return (
    <section className="card" aria-labelledby="recent-heading">
      <div className="card-head">
        <h2 id="recent-heading">Recent games</h2>
      </div>
      <ul ref={listRef} className="rows relative">
        {(expanded ? entries : entries.slice(0, SHORT)).map((entry) => {
          const { title, detail } = splitGameLabel(entry.label);
          return (
            <li key={`${entry.kind}:${entry.id}`} data-row={`${entry.kind}:${entry.id}`} className="row !pr-1">
              <button
                type="button"
                onClick={() => {
                  navigate(entry.path);
                  if (entry.kind === 'ledger') onOpenLedger(entry.id);
                }}
                className="row-press grid gap-0.5 pr-12"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="break-anywhere min-w-0 font-semibold">{title}</span>
                  {!entry.missingAt && entry.status === 'active' && (
                    <span className="badge" data-tone="green">
                      Live
                    </span>
                  )}
                </span>
                <span className="caption num">
                  {entry.missingAt ? 'Not found the last time' : detail}
                </span>
              </button>
              <button
                type="button"
                onClick={() => remove(entry.kind, entry.id)}
                className="btn btn-ghost btn-icon !absolute right-0 top-1/2 -mt-[22px]"
                aria-label={`Remove ${title} from recent games`}
              >
                <Cross />
              </button>
            </li>
          );
        })}
      </ul>
      {entries.length > SHORT && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="btn btn-sm mt-2 w-full"
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : `Show ${entries.length - SHORT} more`}
        </button>
      )}
    </section>
  );
}
