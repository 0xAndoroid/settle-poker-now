import { formatTime } from '@/lib/dates';
import {
  describeChange,
  describeCheckpoint,
  describeLiveAudit,
  describeLiveEntry,
  type PlayerName,
} from '@/lib/liveHistory';
import { isPending, type LiveOutboxItem } from '@/lib/liveStorage';
import type { LiveGameSnapshot } from '@/lib/types';
import { ChevronDown } from './Icons';
import { Reveal } from './Reveal';

interface LiveActivityPanelProps {
  snapshot: LiveGameSnapshot;
  playerName: PlayerName;
  outboxItems: LiveOutboxItem[];
  onVoidEntry: (entryId: string, reason?: string | null) => Promise<void>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Line {
  id: string;
  at: number;
  text: string;
  undoneAt?: number | null;
  onUndo?: () => void;
}

export function LiveActivityPanel({
  snapshot,
  playerName,
  outboxItems,
  onVoidEntry,
  open,
  onOpenChange,
}: LiveActivityPanelProps) {
  const waiting = outboxItems.filter(isPending).slice(-5);
  const lines: Line[] = [
    ...snapshot.entries.map((entry) => ({
      id: entry.id,
      at: entry.createdAt,
      text: describeLiveEntry(entry, playerName),
      undoneAt: entry.voidedAt,
      onUndo:
        entry.voidedAt === null && !entry.id.startsWith('pending_')
          ? () => void onVoidEntry(entry.id, 'voided from activity').catch(() => undefined)
          : undefined,
    })),
    ...snapshot.chipCheckpoints.map((checkpoint) => ({
      id: checkpoint.id,
      at: checkpoint.createdAt,
      text: describeCheckpoint(checkpoint),
    })),
    ...snapshot.audit.flatMap((audit) => {
      const text = describeLiveAudit(audit, playerName);
      return text ? [{ id: audit.id, at: audit.createdAt, text }] : [];
    }),
  ].sort((a, b) => b.at - a.at);

  return (
    <section className="card" aria-labelledby="activity-heading">
      <h2 id="activity-heading">
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          className="relative flex min-h-8 w-full items-center justify-between gap-3 text-left after:absolute after:-inset-x-2 after:-inset-y-1.5"
        >
          <span>
            Everything so far
            <span className="num ml-2 text-[0.875rem] font-medium text-muted">{lines.length}</span>
          </span>
          <span
            className={`text-muted-2 transition-transform duration-[var(--d-med)] ease-[var(--spring-soft)] ${open ? 'rotate-180' : ''}`}
          >
            <ChevronDown />
          </span>
        </button>
      </h2>
      <Reveal open={open}>
        <ol className="rows pt-1">
          {waiting.map((item) => (
            <li key={item.clientEventId} className="row flex items-baseline justify-between gap-3">
              <span className="break-anywhere min-w-0">{describeChange(item, playerName)}</span>
              <span className="badge flex-none">Not saved yet</span>
            </li>
          ))}
          {lines.map(({ id, at, text, undoneAt, onUndo }) => (
            <li key={id} className="row flex min-h-[56px] items-center justify-between gap-3">
              <span className="min-w-0">
                <span className={`break-anywhere block ${undoneAt ? 'text-muted' : ''}`}>{text}</span>
                <span className="caption num block">
                  {formatTime(at)}
                  {undoneAt && `, undone ${formatTime(undoneAt)}`}
                </span>
              </span>
              {onUndo && (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Undo: ${text}`}
                  onClick={onUndo}
                >
                  Undo
                </button>
              )}
            </li>
          ))}
        </ol>
      </Reveal>
    </section>
  );
}
