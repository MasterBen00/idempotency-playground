/**
 * Exponential backoff with "equal jitter": half the exponential delay is fixed, the other
 * half is random. Jitter spreads retries from many clients so they don't stampede together.
 * `attempt` is the attempt that just failed (1-based); `random` is injectable for tests.
 */
export function backoffDelay(
  attempt: number,
  opts: { baseMs: number; capMs: number; jitter: boolean },
  random: () => number = Math.random,
): number {
  const exp = Math.min(opts.capMs, opts.baseMs * 2 ** Math.max(0, attempt - 1))
  if (!opts.jitter) return Math.round(exp)
  return Math.round(exp / 2 + random() * (exp / 2))
}

/** Retry transient HTTP failures and conflicts where the same payment can still complete. */
export function isRetryable(outcome: { status?: number; code?: string; timedOut?: boolean; networkError?: boolean }): boolean {
  if (outcome.timedOut || outcome.networkError) return true
  const s = outcome.status ?? 0
  if (s === 409) return outcome.code === 'idempotency_key_in_use' || outcome.code === 'idempotency_lock_lost'
  return s === 429 || s >= 500
}
