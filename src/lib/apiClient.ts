import type {
  ConfirmedPayment,
  LedgerBalancing,
  LedgerUnit,
  PaymentPreference,
  PersistedGameSnapshot,
  UnitProvenance,
} from './types';

const ACTOR_HEADER = 'X-Actor-Label';
export const REQUEST_TIMEOUT_MS = 15_000;

const READ_TIMEOUT_MESSAGE = 'The server took too long to respond.';
const WRITE_TIMEOUT_MESSAGE =
  'The server took too long to respond. Check if it went through before trying again.';

const HTML_LIKE = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<title\b|<[a-z][a-z0-9-]*[\s>])/i;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class RequestTimeoutError extends Error {
  constructor(message = READ_TIMEOUT_MESSAGE) {
    super(message);
    this.name = 'RequestTimeoutError';
  }
}

export function unexpectedResponseMessage(status: number): string {
  return `The server returned an unexpected response (HTTP ${status}). Nothing was lost—try again in a moment.`;
}

export async function runWithTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    timeoutMessage?: string;
  } = {}
): Promise<T> {
  const {
    signal: callerSignal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    timeoutMessage = READ_TIMEOUT_MESSAGE,
  } = options;
  const ctrl = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => ctrl.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      ctrl.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  try {
    return await run(ctrl.signal);
  } catch (err) {
    if (timedOut) throw new RequestTimeoutError(timeoutMessage);
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function readErrorBody(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  const trimmed = body.trim();
  if (trimmed) {
    try {
      const json = JSON.parse(trimmed) as { error?: unknown };
      if (typeof json?.error === 'string') {
        const message = json.error.trim();
        if (message && !HTML_LIKE.test(message)) return message;
      }
    } catch {
      // Non-JSON error bodies (e.g. Cloudflare HTML pages) fall through to a plain message.
    }
  }
  return unexpectedResponseMessage(res.status);
}

export async function parseJsonResponse<T extends object>(res: Response): Promise<T> {
  const body = await res.text().catch(() => '');
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiError(res.status, unexpectedResponseMessage(res.status));
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(res.status, unexpectedResponseMessage(res.status));
  }
}

async function fetchGameJson(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options: { signal?: AbortSignal; timeoutMessage: string }
): Promise<PersistedGameSnapshot> {
  return runWithTimeout(
    async (signal) => {
      const res = await fetch(url, { ...init, signal });
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      const json = await parseJsonResponse<GameResponse>(res);
      if (!json.game) throw new ApiError(res.status, unexpectedResponseMessage(res.status));
      return json.game;
    },
    options
  );
}

function actorHeaders(actorLabel: string | null): Record<string, string> {
  if (!actorLabel) return {};
  return { [ACTOR_HEADER]: actorLabel };
}

interface GameResponse {
  game: PersistedGameSnapshot;
  id?: string;
}

export interface CreateFinalizedGameInput {
  pokernowUrl: string;
  unitOverride?: LedgerUnit | null;
  unitProvenance?: UnitProvenance;
  confirmedPayments?: ConfirmedPayment[];
  actorLabel?: string | null;
  adjustments: ReadonlyArray<{
    fromPlayerId: string;
    toPlayerId: string;
    amountCents: number;
  }>;
  isolations: ReadonlyArray<{ playerId: string; counterpartId: string }>;
  aliases: ReadonlyArray<{ playerId: string; aliasToPlayerId: string }>;
  paymentPreferences: ReadonlyArray<PaymentPreference>;
  /** Round the persisted ledger + payments to whole dollars (defaults on). */
  roundToDollars?: boolean;
  ledgerBalancing?: LedgerBalancing;
  /**
   * Free-text per-game note (Venmo deep-link `note=` param). Optional —
   * the UI falls back to "dinner" when null/empty.
   */
  note?: string | null;
}

export async function createFinalizedGame(
  input: CreateFinalizedGameInput,
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    '/api/games',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...actorHeaders(input.actorLabel ?? null),
      },
      body: JSON.stringify({
        pokernowUrl: input.pokernowUrl,
        unitOverride: input.unitOverride,
        unitProvenance: input.unitProvenance,
        confirmedPayments: input.confirmedPayments,
        actorLabel: input.actorLabel ?? null,
        finalize: true,
        adjustments: input.adjustments,
        isolations: input.isolations,
        aliases: input.aliases,
        paymentPreferences: input.paymentPreferences,
        roundToDollars: input.roundToDollars !== false,
        ledgerBalancing: input.ledgerBalancing,
        note: input.note ?? null,
      }),
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

export async function fetchPersistentGame(
  id: string,
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    `/api/games/${encodeURIComponent(id)}`,
    {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    },
    { signal, timeoutMessage: READ_TIMEOUT_MESSAGE }
  );
}

export async function setPaymentCompleted(
  args: {
    gameId: string;
    paymentId: string;
    completed: boolean;
    actorLabel: string | null;
  },
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    `/api/games/${encodeURIComponent(args.gameId)}/payments/${encodeURIComponent(args.paymentId)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...actorHeaders(args.actorLabel),
      },
      body: JSON.stringify({ completed: args.completed }),
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

/**
 * Finalize a legacy (pre-finalize-on-create) persistent game. New games
 * are minted in finalized state; this exists for the demo + any other
 * unfinalized D1 records.
 */
export async function finalizeGameRemote(
  args: {
    gameId: string;
    actorLabel: string | null;
    expectedUpdatedAt?: number;
    confirmedPayments?: ConfirmedPayment[];
  },
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    `/api/games/${encodeURIComponent(args.gameId)}/finalize`,
    {
      method: 'POST',
      headers: {
        ...actorHeaders(args.actorLabel),
        ...(args.expectedUpdatedAt === undefined
          ? {}
          : { 'X-Game-Updated-At': String(args.expectedUpdatedAt) }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirmedPayments: args.confirmedPayments }),
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

export interface PaymentMethodInput {
  gameId: string;
  playerId: string;
  /** Without leading '@'. Pass `null` to clear. */
  venmoUsername: string | null;
  /**
   * Free-text Zelle handle — email, US phone, or whatever the
   * recipient's bank app accepts. Pass `null` to clear.
   */
  zelleHandle: string | null;
  actorLabel: string | null;
}

/**
 * Patch the per-game note (Venmo deep-link `note=` param). Allowed even
 * when the game is finalized — purely a UX setting, not game state.
 */
export async function setGameNoteRemote(
  args: { gameId: string; note: string | null; actorLabel: string | null },
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    `/api/games/${encodeURIComponent(args.gameId)}/note`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...actorHeaders(args.actorLabel),
      },
      body: JSON.stringify({ note: args.note }),
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}

export async function setPaymentMethodsRemote(
  args: PaymentMethodInput,
  signal?: AbortSignal
): Promise<PersistedGameSnapshot> {
  return fetchGameJson(
    `/api/games/${encodeURIComponent(args.gameId)}/players/${encodeURIComponent(args.playerId)}/payment-methods`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...actorHeaders(args.actorLabel),
      },
      body: JSON.stringify({
        venmoUsername: args.venmoUsername,
        zelleHandle: args.zelleHandle,
      }),
    },
    { signal, timeoutMessage: WRITE_TIMEOUT_MESSAGE }
  );
}
