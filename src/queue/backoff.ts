/**
 * Exponential backoff with a cap, shared by job retries and webhook
 * redelivery: 5s, 10s, 20s, 40s, ... capped at 10 minutes.
 */
export function backoffMs(attempt: number, baseMs = 5000, capMs = 600_000): number {
  if (attempt < 1) return baseMs;
  return Math.min(baseMs * 2 ** (attempt - 1), capMs);
}

export const MAX_JOB_ATTEMPTS = 5;
export const MAX_WEBHOOK_ATTEMPTS = 6;
