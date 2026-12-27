import {
  ApiError,
  parseJsonResponse,
  readErrorBody,
  runWithTimeout,
  unexpectedResponseMessage,
} from './apiClient';
import type {
  LiveSettlementChoice,
  LedgerBalancing,
  LiveChipCheckpointType,
  LiveEntryInput,
  LiveGameSnapshot,
  LivePlayerStatus,
  PersistedGameSnapshot,
} from './types';

const ACTOR_HEADER = 'X-Actor-Label';
const CLIENT_EVENT_HEADER = 'X-Client-Event-Id';

const READ_TIMEOUT_MESSAGE = 'The server took too long to respond.';
const WRITE_TIMEOUT_MESSAGE =
  'The server took too long to respond. Check if it went through before trying again.';
const OUTBOX_TIMEOUT_MESSAGE =
  'The server took too long to respond. Your change is saved on this device and will retry automatically—check the table before re-entering.';

function headers(args: {
  actorLabel?: string | null;
  clientEventId?: string | null;
}): Record<string, string> {
  const out: Record<string, string> = { 'Content-Type': 'application/json' };
  if (args.actorLabel) out[ACTOR_HEADER] = args.actorLabel;
  if (args.clientEventId) out[CLIENT_EVENT_HEADER] = args.clientEventId;
  return out;
}

interface LiveGameResponse {
  game: LiveGameSnapshot;
  liveUrl?: string;
}

export interface CreateLiveGameInput {
  hostName?: string | null;
  totalChipBankCents?: number | null;
  title?: string | null;
  note?: string | null;
  actorLabel?: string | null;
  clientEventId?: string | null;
}

export async function createLiveGameRemote(
  input: CreateLiveGameInput,
  signal?: AbortSignal
): Promise<{ game: LiveGameSnapshot; liveUrl: string | null }> {
  return runWithTimeout(
    async (requestSignal) => {
      const res = await fetch('/api/live-games', {
        method: 'POST',
        signal: requestSignal,
        headers: headers({
          actorLabel: input.actorLabel ?? null,
          clientEventId: input.clientEventId ?? null,
        }),
        body: JSON.stringify({
          hostName: input.hostName ?? null,
          totalChipBankCents: input.totalChipBankCents ?? null,
          title: input.title ?? null,
          note: input.note ?? null,
          clientEventId: input.clientEventId ?? null,
        }),
      });
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      const json = await parseJsonResponse<LiveGameResponse>(res);
      if (!json.game) throw new ApiError(res.status, unexpectedResponseMessage(res.status));
      return { game: json.game, liveUrl: json.liveUrl ?? null };
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

export async function fetchLiveGameRemote(
  gameId: string,
  signal?: AbortSignal
): Promise<LiveGameSnapshot> {
  return runWithTimeout(
    async (requestSignal) => {
      const res = await fetch(`/api/live-games/${encodeURIComponent(gameId)}`, {
        method: 'GET',
        signal: requestSignal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      const json = await parseJsonResponse<LiveGameResponse>(res);
      if (!json.game) throw new ApiError(res.status, unexpectedResponseMessage(res.status));
      return json.game;
    },
    { signal, timeoutMessage: READ_TIMEOUT_MESSAGE }
  );
}

export async function deleteLiveGameRemote(
  gameId: string,
  signal?: AbortSignal
): Promise<void> {
  return runWithTimeout(
    async (requestSignal) => {
      const res = await fetch(`/api/live-games/${encodeURIComponent(gameId)}`, {
        method: 'DELETE',
        signal: requestSignal,
      });
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

export type LiveOutboxRequest =
  | {
      kind: 'set_ledger_balancing';
      body: { ledgerBalancing: LedgerBalancing };
    }
  | {
      kind: 'add_player';
      body: { name: string; isHost?: boolean };
    }
  | {
      kind: 'patch_player';
      playerId: string;
      body: { name?: string; status?: LivePlayerStatus; isHost?: boolean };
    }
  | { kind: 'add_entry'; body: LiveEntryInput }
  | {
      kind: 'void_entry';
      entryId: string;
      body: { voidReason?: string | null };
    }
  | {
      kind: 'chip_checkpoint';
      body: {
        checkpointType: LiveChipCheckpointType;
        amountCents: number;
        note?: string | null;
      };
    };

export async function sendLiveOutboxRequest(
  args: {
    gameId: string;
    clientEventId: string;
    actorLabel: string | null;
    request: LiveOutboxRequest;
  },
  signal?: AbortSignal
): Promise<LiveGameSnapshot> {
  const base = `/api/live-games/${encodeURIComponent(args.gameId)}`;
  const common = {
    clientEventId: args.clientEventId,
    actorLabel: args.actorLabel,
  };

  return runWithTimeout(
    async (requestSignal) => {
      let res: Response;
      if (args.request.kind === 'set_ledger_balancing') {
        res = await fetch(base, {
          method: 'PATCH',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      } else if (args.request.kind === 'add_player') {
        res = await fetch(`${base}/players`, {
          method: 'POST',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      } else if (args.request.kind === 'patch_player') {
        res = await fetch(`${base}/players/${encodeURIComponent(args.request.playerId)}`, {
          method: 'PATCH',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      } else if (args.request.kind === 'add_entry') {
        res = await fetch(`${base}/entries`, {
          method: 'POST',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      } else if (args.request.kind === 'void_entry') {
        res = await fetch(`${base}/entries/${encodeURIComponent(args.request.entryId)}`, {
          method: 'DELETE',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      } else {
        res = await fetch(`${base}/chip-checkpoints`, {
          method: 'POST',
          signal: requestSignal,
          headers: headers(common),
          body: JSON.stringify({ ...args.request.body, clientEventId: args.clientEventId }),
        });
      }

      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      const json = await parseJsonResponse<LiveGameResponse>(res);
      if (!json.game) throw new ApiError(res.status, unexpectedResponseMessage(res.status));
      return json.game;
    },
    { signal, timeoutMessage: OUTBOX_TIMEOUT_MESSAGE }
  );
}

export async function finalizeLiveGameRemote(
  args: Partial<LiveSettlementChoice> & {
    gameId: string;
    clientEventId: string;
    actorLabel: string | null;
  },
  signal?: AbortSignal
): Promise<{ game: PersistedGameSnapshot; redirectPath: string }> {
  return runWithTimeout(
    async (requestSignal) => {
      const res = await fetch(`/api/live-games/${encodeURIComponent(args.gameId)}/finalize`, {
        method: 'POST',
        signal: requestSignal,
        headers: headers({
          actorLabel: args.actorLabel,
          clientEventId: args.clientEventId,
        }),
        body: JSON.stringify({
          clientEventId: args.clientEventId,
          actorLabel: args.actorLabel,
          force: args.force,
          expectedVersion: args.expectedVersion,
          confirmedPayments: args.confirmedPayments,
          roundToDollars: args.roundToDollars,
          isolations: args.isolations,
        }),
      });
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      const json = await parseJsonResponse<{ game: PersistedGameSnapshot; redirectPath: string }>(
        res
      );
      if (!json.game || typeof json.redirectPath !== 'string') {
        throw new ApiError(res.status, unexpectedResponseMessage(res.status));
      }
      return json;
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}
