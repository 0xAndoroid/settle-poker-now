import { useState } from 'react';
import { formatDay, formatTime } from '@/lib/dates';
import { describeEntry } from '@/lib/history';
import type { PersistedGameSnapshot } from '@/lib/types';

const SHORT = 6;

/** Who did what to a shared game, newest first. */
export function HistoryPanel({ snapshot }: { snapshot: PersistedGameSnapshot }) {
  const [expanded, setExpanded] = useState(false);
  const lines = snapshot.audit.flatMap((entry) => {
    const sentence = describeEntry(entry, snapshot);
    return sentence ? [{ id: entry.id, at: entry.createdAt, sentence }] : [];
  });
  const days = new Map<string, typeof lines>();
  for (const line of expanded ? lines : lines.slice(0, SHORT)) {
    const day = formatDay(line.at);
    days.set(day, [...(days.get(day) ?? []), line]);
  }

  return (
    <section aria-labelledby="history-heading" className="card">
      <div className="card-head">
        <h2 id="history-heading">History</h2>
      </div>
      {lines.length === 0 && <p className="mt-1 text-muted">Nothing has happened yet.</p>}
      {[...days].map(([day, entries]) => (
        <div key={day} className="mt-1 [&+&]:mt-4">
          <h3 className="label">{day}</h3>
          <ul className="rows">
            {entries.map(({ id, at, sentence }) => (
              <li key={id} className="row flex items-baseline justify-between gap-4">
                <span className="break-anywhere min-w-0">{sentence}</span>
                <span className="caption num flex-none">{formatTime(at)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {lines.length > SHORT && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="btn btn-sm mt-3 w-full"
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : `Show ${lines.length - SHORT} more`}
        </button>
      )}
    </section>
  );
}
