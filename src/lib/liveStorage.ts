import type { LiveOutboxRequest } from './liveApiClient';
import type { LiveGameSnapshot } from './types';

export const MAX_OUTBOX_ATTEMPTS = 5;
const BASE_OUTBOX_BACKOFF_MS = 2_000;
const MAX_OUTBOX_BACKOFF_MS = 60_000;

export function outboxBackoffMs(attempts: number): number {
  return Math.min(MAX_OUTBOX_BACKOFF_MS, BASE_OUTBOX_BACKOFF_MS * 2 ** Math.max(0, attempts - 1));
}

export type LiveOutboxStatus = 'pending' | 'syncing' | 'synced' | 'error' | 'failed' | 'rejected';

export interface LiveOutboxItem {
  clientEventId: string;
  gameId: string;
  request: LiveOutboxRequest;
  createdAt: number;
  attempts: number;
  status: LiveOutboxStatus;
  lastError: string | null;
  nextRetryAt?: number | null;
  resolvedId?: string;
}

export function isPending(item: LiveOutboxItem): boolean {
  return item.status !== 'synced' && item.status !== 'rejected';
}

export function isAutoRetryable(item: LiveOutboxItem, now = Date.now()): boolean {
  if (item.status === 'synced' || item.status === 'rejected' || item.status === 'failed') {
    return false;
  }
  if (item.nextRetryAt != null && item.nextRetryAt > now) return false;
  return true;
}

function localIds(item: LiveOutboxItem): string[] {
  return [`pending_${item.clientEventId}`];
}

export function findDependentEventIds(
  items: ReadonlyArray<LiveOutboxItem>,
  rootEventId: string
): string[] {
  const removed = new Set<string>([rootEventId]);
  const removedLocalIds = new Set<string>([`pending_${rootEventId}`]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (removed.has(item.clientEventId)) continue;
      let depends = false;
      mapRequestIds(item.request, (id) => {
        if (removedLocalIds.has(id)) depends = true;
        return id;
      });
      if (depends) {
        removed.add(item.clientEventId);
        for (const id of localIds(item)) removedLocalIds.add(id);
        changed = true;
      }
    }
  }
  return [...removed];
}

export function rejectDependencies(ids: Map<string, string | null>, item: LiveOutboxItem) {
  for (const id of localIds(item)) ids.set(id, null);
}

export function pendingInDependencyOrder(items: ReadonlyArray<LiveOutboxItem>): LiveOutboxItem[] {
  const pending = items.filter(isPending);
  if (pending.length < 2) return pending;

  // IndexedDB breaks timestamp ties by UUID, so an undo can precede its target.
  const sources = new Map<string, LiveOutboxItem>();
  for (const item of pending) {
    for (const id of localIds(item)) sources.set(id, item);
  }
  const ordered: LiveOutboxItem[] = [];
  const visited = new Set<LiveOutboxItem>();
  const visit = (item: LiveOutboxItem) => {
    if (visited.has(item)) return;
    visited.add(item);
    mapRequestIds(item.request, (id) => {
      const source = sources.get(id);
      if (source) visit(source);
      return id;
    });
    ordered.push(item);
  };
  pending.forEach(visit);
  return ordered;
}

export function resolvedIds(
  items: ReadonlyArray<LiveOutboxItem>,
  snapshot?: LiveGameSnapshot | null
): Map<string, string | null> {
  const ids = new Map<string, string | null>();
  for (const item of items) {
    if (item.status === 'rejected') rejectDependencies(ids, item);
    else if (item.resolvedId) ids.set(`pending_${item.clientEventId}`, item.resolvedId);
  }
  if (!snapshot) return ids;
  for (const event of snapshot.audit) {
    if (event.action !== 'add_player' && event.action !== 'set_host') continue;
    const payload = event.payload;
    if (event.clientEventId && payload && typeof payload === 'object' &&
        'playerId' in payload && typeof payload.playerId === 'string') {
      ids.set(`pending_${event.clientEventId}`, payload.playerId);
    }
  }
  for (const player of snapshot.players) {
    if (player.clientEventId) ids.set(`pending_${player.clientEventId}`, player.playerId);
  }
  for (const entry of snapshot.entries) {
    ids.set(`pending_${entry.clientEventId}`, entry.id);
  }
  return ids;
}

export function resolveOutboxRequest(
  request: LiveOutboxRequest,
  ids: ReadonlyMap<string, string | null>
): { request: LiveOutboxRequest; state: 'pending' | 'rejected' | 'ready' } {
  let pending = false;
  let rejected = false;
  const resolved = mapRequestIds(request, (id) => {
    if (!id.startsWith('pending_')) return id;
    const target = ids.get(id);
    if (target === null) rejected = true;
    if (target === undefined) pending = true;
    return target ?? id;
  });
  return { request: resolved, state: rejected ? 'rejected' : pending ? 'pending' : 'ready' };
}

function mapRequestIds(
  request: LiveOutboxRequest,
  resolve: (id: string) => string
): LiveOutboxRequest {
  const targets = <T extends { playerId: string; toPlayerId?: string | null; finalBuyInId?: string | null }>(body: T) => ({
    ...body,
    playerId: resolve(body.playerId),
    finalBuyInId: body.finalBuyInId ? resolve(body.finalBuyInId) : body.finalBuyInId,
    toPlayerId: body.toPlayerId ? resolve(body.toPlayerId) : body.toPlayerId,
  });
  switch (request.kind) {
    case 'patch_player':
      return { ...request, playerId: resolve(request.playerId) };
    case 'void_entry':
      return { ...request, entryId: resolve(request.entryId) };
    case 'add_entry':
      return { ...request, body: targets(request.body) };
    case 'set_ledger_balancing': {
      const { ledgerBalancing } = request.body;
      if (ledgerBalancing.method !== 'player') return request;
      return {
        kind: request.kind,
        body: { ledgerBalancing: { method: 'player', playerId: resolve(ledgerBalancing.playerId) } },
      };
    }
    default:
      return request;
  }
}

interface SnapshotRecord {
  gameId: string;
  snapshot: LiveGameSnapshot;
  updatedAt: number;
}

const DB_NAME = 'settle-live-game';
const DB_VERSION = 1;
const SNAPSHOT_STORE = 'liveSnapshots';
const OUTBOX_STORE = 'liveOutbox';

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error('IndexedDB is not available.'));
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'gameId' });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, {
          keyPath: 'clientEventId',
        });
        store.createIndex('gameId', 'gameId', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open IndexedDB.'));
  });
}

async function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const req = fn(store);
    let result: T | undefined;
    if (req) {
      req.onsuccess = () => {
        result = req.result;
      };
      req.onerror = () => reject(req.error);
    }
    transaction.oncomplete = () => {
      db.close();
      resolve(result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
  });
}

export async function getCachedLiveSnapshot(
  gameId: string
): Promise<LiveGameSnapshot | null> {
  if (!hasIndexedDb()) return null;
  const record = await tx<SnapshotRecord | undefined>(
    SNAPSHOT_STORE,
    'readonly',
    (store) => store.get(gameId)
  );
  return record?.snapshot ?? null;
}

export async function putCachedLiveSnapshot(
  snapshot: LiveGameSnapshot
): Promise<void> {
  if (!hasIndexedDb()) return;
  await tx<IDBValidKey>(SNAPSHOT_STORE, 'readwrite', (store) =>
    store.put({
      gameId: snapshot.game.id,
      snapshot,
      updatedAt: Date.now(),
    })
  );
}

export async function deleteCachedLiveSnapshot(gameId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  await tx<undefined>(SNAPSHOT_STORE, 'readwrite', (store) => store.delete(gameId));
}

export async function listLiveOutboxItems(
  gameId: string
): Promise<LiveOutboxItem[]> {
  if (!hasIndexedDb()) return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(OUTBOX_STORE, 'readonly');
    const store = transaction.objectStore(OUTBOX_STORE);
    const index = store.index('gameId');
    const req = index.getAll(gameId);
    req.onsuccess = () => {
      const rows = (req.result as LiveOutboxItem[]).sort(
        (a, b) => a.createdAt - b.createdAt
      );
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
    transaction.oncomplete = () => db.close();
    transaction.onerror = () => {
      db.close();
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
  });
}

export async function putLiveOutboxItem(item: LiveOutboxItem): Promise<void> {
  if (!hasIndexedDb()) return;
  await tx<IDBValidKey>(OUTBOX_STORE, 'readwrite', (store) => store.put(item));
}

export async function updateLiveOutboxItem(
  clientEventId: string,
  patch: Partial<Omit<LiveOutboxItem, 'clientEventId'>>
): Promise<void> {
  if (!hasIndexedDb()) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(OUTBOX_STORE, 'readwrite');
    const store = transaction.objectStore(OUTBOX_STORE);
    const getReq = store.get(clientEventId);
    getReq.onsuccess = () => {
      const existing = getReq.result as LiveOutboxItem | undefined;
      if (!existing) return;
      store.put({ ...existing, ...patch });
    };
    getReq.onerror = () => reject(getReq.error);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
  });
}

export async function deleteLiveOutboxItemsByIds(
  clientEventIds: ReadonlyArray<string>
): Promise<void> {
  if (!hasIndexedDb() || clientEventIds.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(OUTBOX_STORE, 'readwrite');
    const store = transaction.objectStore(OUTBOX_STORE);
    for (const id of clientEventIds) {
      store.delete(id);
    }
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
  });
}

export async function deleteLiveOutboxItems(gameId: string): Promise<void> {
  if (!hasIndexedDb()) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(OUTBOX_STORE, 'readwrite');
    const store = transaction.objectStore(OUTBOX_STORE);
    const index = store.index('gameId');
    const req = index.openCursor(IDBKeyRange.only(gameId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
  });
}

export async function clearLiveGameLocalState(gameId: string): Promise<void> {
  await Promise.all([deleteCachedLiveSnapshot(gameId), deleteLiveOutboxItems(gameId)]);
}

export function newClientEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ce_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}
