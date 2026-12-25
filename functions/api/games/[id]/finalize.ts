/**
 * POST /api/games/:id/finalize
 *
 * Locks a game. Idempotent — re-finalizing returns 200 with the
 * current snapshot. Audit trail records who locked + when.
 *
 * Header: X-Actor-Label (optional, audit only).
 */

import { finalizeGame, loadGameRow } from '../../../lib/db';
import {
  OPTIONS_NO_CONTENT,
  errorResponse,
  jsonResponse,
  mapMutationError,
  readActorLabel,
  readJsonBody,
} from '../../../lib/responses';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

export const onRequestOptions: PagesFunction<Env> = async () => OPTIONS_NO_CONTENT;

export const onRequestPost: PagesFunction<Env> = async (ctx) => {
  const gameId = (ctx.params.id as string).trim();
  if (!gameId) return errorResponse(400, 'Missing game id.');

  let confirmedPayments: unknown;
  if (ctx.request.body) {
    const parsed = await readJsonBody<{ confirmedPayments?: unknown }>(ctx.request);
    if (!parsed.ok) return parsed.response;
    if (!parsed.body || typeof parsed.body !== 'object' || Array.isArray(parsed.body)) {
      return errorResponse(400, 'Expected a finalization request.');
    }
    confirmedPayments = parsed.body.confirmedPayments;
  }
  const game = await loadGameRow(ctx.env.DB, gameId);
  if (!game) return errorResponse(404, 'There is no game at this link.');

  try {
    const updated = await finalizeGame(ctx.env.DB, {
      gameId,
      confirmedPayments,
      actorLabel: readActorLabel(ctx.request),
      expectedUpdatedAt: Number(ctx.request.headers.get('X-Game-Updated-At') ?? game.updatedAt),
    });
    return jsonResponse({ game: updated }, { status: 200 });
  } catch (err) {
    const mapped = mapMutationError(err);
    if (mapped) return mapped;
    throw err;
  }
};
