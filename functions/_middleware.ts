/**
 * Pages Functions middleware.
 *
 * Runs on every request before static asset serving and route-specific
 * functions, as a chain of two handlers:
 *
 * 1. `recordUncaughtErrors` turns an exception thrown by anything after it
 *    (the handler below and every route) into a JSON 500 with an error id.
 * 2. When the path matches `/g/:id`, we rewrite the SPA's `index.html`
 *    response to inject per-game OG meta tags so chat unfurls (Twitter/X,
 *    iMessage, Telegram, Slack, Discord) show a preview specific to that
 *    game's settlement. Anything else → fall through to default routing.
 */

import { countPeople } from '../src/lib/aliases';
import { count } from '../src/lib/money';
import { projectSettlementPlan } from '../src/lib/persistedProjection';
import { loadGame, type DbGameSnapshot } from './lib/db';
import { recordUncaughtErrors } from './lib/error-log';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

const GAME_PATH = /^\/g\/([0-9a-z]{6,16})\/?$/i;

const injectGameMeta: PagesFunction<Env> = async (ctx) => {
  const url = new URL(ctx.request.url);
  const match = url.pathname.match(GAME_PATH);
  if (!match) {
    return ctx.next();
  }
  const accept = ctx.request.headers.get('Accept') ?? '';
  if (!accept.includes('text/html') && !accept.includes('*/*') && accept !== '') {
    return ctx.next();
  }

  const gameId = match[1]!;
  const snapshot = await loadGame(ctx.env.DB, gameId).catch((err) => {
    console.error(`og meta loadGame failed for ${gameId}`, err);
    return null;
  });

  // The static shell's validators say nothing about the current game revision.
  const headers = new Headers(ctx.request.headers);
  headers.delete('If-None-Match');
  headers.delete('If-Modified-Since');
  const response = await ctx.next(ctx.request, { headers });
  if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) {
    return response;
  }

  const meta = buildMeta(gameId, snapshot, url.origin);
  const page = new HTMLRewriter()
    .on('head', new HeadInjector(meta))
    .on('title', new TitleSetter(meta.title))
    .on('meta[property^="og:"]', new RemoveExistingOg())
    .on('meta[name^="twitter:"]', new RemoveExistingOg())
    .on('meta[name="description"]', new RemoveExistingOg())
    .transform(response);
  page.headers.delete('ETag');
  page.headers.delete('Last-Modified');
  page.headers.set('Cache-Control', 'no-store');
  return page;
};

export const onRequest: PagesFunction<Env>[] = [recordUncaughtErrors, injectGameMeta];


interface PageMeta {
  title: string;
  description: string;
  ogImage: string;
  ogUrl: string;
}

function buildMeta(
  gameId: string,
  snapshot: DbGameSnapshot | null,
  origin: string
): PageMeta {
  const url = `${origin}/g/${gameId}`;
  if (!snapshot) {
    return {
      title: 'settle.andrew.ee · poker night settlement',
      description: 'A persistent settlement plan for a PokerNow game.',
      ogImage: `${origin}/og/${gameId}.png`,
      ogUrl: url,
    };
  }
  const { game, players, payments } = snapshot;
  const { isFullyBalanced, allSettled, settledCount, canonical } = projectSettlementPlan(snapshot);
  const everybody = count(countPeople(players.map((p) => p.playerId), canonical), 'player');
  const payers = count(
    countPeople(payments.flatMap((p) => [p.fromPlayerId, p.toPlayerId]), canonical),
    'player'
  );
  const total = payments.reduce((acc, p) => acc + p.amountCents, 0);
  const totalUsd = `$${(total / 100).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;

  const title = !isFullyBalanced
    ? `Settlement pending · ${everybody}`
    : allSettled
      ? `Settled · ${everybody} · ${totalUsd} moved`
      : `Settlement · ${everybody} · ${count(payments.length, 'payment')}`;

  const description = !isFullyBalanced
    ? 'Settlement pending. The payment plan is incomplete.'
    : allSettled
      ? `All settled. ${totalUsd} moved between ${payers}. settle.andrew.ee`
      : `${settledCount}/${payments.length} payments settled · ${totalUsd} moved · settle.andrew.ee`;

  const ogUrl = `${url}?rev=${game.updatedAt}`;
  const ogImage = `${origin}/og/${game.id}.png?rev=${game.updatedAt}`;

  return { title, description, ogImage, ogUrl };
}


class TitleSetter {
  constructor(private title: string) {}
  text(text: Text) {
    if (text.lastInTextNode) {
      text.replace(this.title);
    } else {
      text.remove();
    }
  }
}

class RemoveExistingOg {
  element(el: Element) {
    el.remove();
  }
}

class HeadInjector {
  constructor(private meta: PageMeta) {}
  element(el: Element) {
    const tags = [
      `<meta name="description" content="${escapeHtml(this.meta.description)}">`,
      `<meta property="og:title" content="${escapeHtml(this.meta.title)}">`,
      `<meta property="og:description" content="${escapeHtml(this.meta.description)}">`,
      `<meta property="og:url" content="${escapeHtml(this.meta.ogUrl)}">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="settle.andrew.ee">`,
      `<meta property="og:image" content="${escapeHtml(this.meta.ogImage)}">`,
      `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="630">`,
      `<meta property="og:image:type" content="image/png">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<meta name="twitter:title" content="${escapeHtml(this.meta.title)}">`,
      `<meta name="twitter:description" content="${escapeHtml(this.meta.description)}">`,
      `<meta name="twitter:image" content="${escapeHtml(this.meta.ogImage)}">`,
    ];
    for (const tag of tags) el.append(tag, { html: true });
  }
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
