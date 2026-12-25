import { useState, type FormEvent } from 'react';
import { useRecentGames } from '@/hooks/useRecentGames';
import { cn } from '@/lib/cn';
import { EXAMPLE_PAYMENT_COUNT, EXAMPLE_PAYMENTS } from '@/lib/example';
import { extractGameId } from '@/lib/pokernow';
import { OPTIMAL_PARTITION_LIMIT } from '@/lib/settle';
import { Amount } from './Amount';
import { FormError } from './FormControls';
import { ChevronRight } from './Icons';
import { Page } from './Page';
import { RecentGamesPanel } from './RecentGamesPanel';

interface StartPageProps {
  link: string;
  onLinkChange: (link: string) => void;
  onOpenGame: (gameId: string) => void;
  loading: boolean;
  onStartLiveTable: () => void;
  startingLive: boolean;
}

const STEPS = [
  { title: 'Paste', body: 'The link of your PokerNow game. The results come in by themselves.' },
  {
    title: 'Adjust',
    body: 'Someone joined twice, or already paid in cash? Say so, and the payments change.',
  },
  { title: 'Share', body: 'Send one link. Everyone sees what they owe and ticks it off.' },
];

export function StartPage({
  link,
  onLinkChange,
  onOpenGame,
  loading,
  onStartLiveTable,
  startingLive,
}: StartPageProps) {
  const [wrong, setWrong] = useState(false);
  const busy = loading || startingLive;
  // Beside the hero the lists grow with the games, and the steps go where there is room.
  const played = useRecentGames().entries.length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const gameId = extractGameId(link);
    if (gameId) onOpenGame(gameId);
    else setWrong(true);
  };

  return (
    <Page>
      <div className="grid grid-cols-1 items-start gap-3 wide:grid-cols-2 wide:grid-rows-[auto_1fr] wide:gap-4">
        <section className={cn('hero', !played && 'wide:row-span-2')}>
          <h1 className="title !text-[clamp(1.875rem,9.5cqi,2.75rem)]">
            Settle the night in the fewest payments
          </h1>
          <p className="mt-2.5 text-[1rem] leading-6 text-muted">
            Paste a PokerNow link and see who pays whom.
          </p>
          <form onSubmit={submit} className="mt-5 grid gap-2.5" noValidate>
            <input
              id="game-url"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={link}
              onChange={(event) => {
                onLinkChange(event.target.value);
                setWrong(false);
              }}
              placeholder="pokernow.club/games/…"
              readOnly={busy}
              className="field"
              aria-label="PokerNow link"
              aria-invalid={wrong}
              aria-describedby={wrong ? 'game-url-error' : undefined}
            />
            {wrong && (
              <div id="game-url-error">
                <FormError>
                  That is not a PokerNow game link. A PokerNow link looks like
                  pokernow.club/games/…
                </FormError>
              </div>
            )}
            <button
              type="submit"
              disabled={busy || !link.trim()}
              aria-busy={loading}
              className="btn btn-primary"
            >
              {loading ? 'Loading the game…' : 'Settle this game'}
            </button>
          </form>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
            <p className="text-muted">Playing with real chips?</p>
            <button
              type="button"
              onClick={onStartLiveTable}
              disabled={busy}
              aria-busy={startingLive}
              className="btn btn-sm"
            >
              {startingLive ? 'Starting…' : 'Start a live table'}
            </button>
          </div>
        </section>

        <div className={cn('stack wide:col-start-2 wide:row-start-1', played && 'wide:row-span-2')}>
          <RecentGamesPanel onOpenLedger={onOpenGame} />
          <section aria-labelledby="example-heading" className="card">
            <div className="card-head">
              <h2 id="example-heading">Example</h2>
              <span className="label">
                {EXAMPLE_PAYMENTS.length} of {EXAMPLE_PAYMENT_COUNT} payments
              </span>
            </div>
            <ul className="rows">
              {EXAMPLE_PAYMENTS.map(({ from, to, cents }) => (
                <li key={`${from}>${to}`} className="row flex items-baseline justify-between gap-3">
                  <p>
                    <span className="font-semibold">{from}</span>{' '}
                    <span className="text-muted">pays</span>{' '}
                    <span className="font-semibold">{to}</span>
                  </p>
                  <Amount cents={cents} />
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenGame('demo')}
              className="btn btn-sm mt-2 w-full"
            >
              Open the example
              <ChevronRight />
            </button>
          </section>
        </div>

        <section aria-labelledby="steps-heading" className={cn('card', played ? 'wide:col-start-1' : 'wide:col-start-2')}>
          <h2 id="steps-heading" className="sr-only">
            How it works
          </h2>
          <ol className="grid gap-4 py-1 sm:grid-cols-3 sm:gap-6 wide:grid-cols-1 wide:gap-4">
            {STEPS.map(({ title, body }, i) => (
              <li key={title} className="flex gap-3">
                <span className="figure grid h-8 w-8 flex-none place-items-center rounded-full bg-well">
                  {i + 1}
                </span>
                <span>
                  <h3 className="mt-1.5">{title}</h3>
                  <p className="mt-0.5 text-muted">{body}</p>
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <p className="caption px-5">
        The fewest payments possible, exact for up to {OPTIMAL_PARTITION_LIMIT} players. Version{' '}
        {__APP_VERSION__.split('.').slice(0, 2).join('.')}.
      </p>
    </Page>
  );
}
