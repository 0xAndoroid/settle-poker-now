import { ApiError, RequestTimeoutError } from './apiClient';

/** fetch() rejects with a TypeError when no answer came back at all. */
export function isConnectionError(err: unknown): boolean {
  return err instanceof TypeError;
}

export function isTimeoutError(err: unknown): boolean {
  return err instanceof RequestTimeoutError;
}

export function connectionProblem(): string {
  return navigator.onLine ? 'The connection failed.' : 'You are offline.';
}

export function errorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  if (isConnectionError(err)) return connectionProblem();
  if (err instanceof Error) return err.message;
  return fallback;
}

export function errorStatus(err: unknown): number | null {
  return err instanceof ApiError ? err.status : null;
}
