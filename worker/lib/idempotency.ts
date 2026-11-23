/**
 * Stripe-style idempotency keys, as pure logic over a pluggable synchronous store.
 *
 * Lifecycle of a key:
 *   begin()    new key           -> lock it (in_flight) and let the request execute
 *              completed, same body -> replay the stored response
 *              completed, other body -> 422 (key reused with different parameters)
 *              in_flight          -> 409 (a request with this key is still running)
 *              expired            -> forget it and treat as new
 *   complete() store the final response next to the fingerprint (same transaction as the side effect)
 *   release()  the request failed *before* committing anything: drop the lock so a retry can run
 *
 * `proceed` hands back the lock's `lockedAt` as a fencing token. If the lock was taken over while
 * the request ran (lock timeout or key expiry), complete() throws LockLostError so the caller rolls
 * back its side effect instead of committing a second charge next to the new lock holder's.
 *
 * No I/O here, so it is unit-tested without the Workers runtime. The Durable Object backs it
 * with SQLite; the tests back it with a Map.
 */

export interface StoredResponse {
  status: number
  body: unknown
}

export interface IdempotencyRecord {
  key: string
  /** Canonical "METHOD path body" string. Compared exactly, so no hash collisions. */
  fingerprint: string
  status: 'in_flight' | 'completed'
  createdAt: number
  expiresAt: number
  /** When the in-flight lock was taken. */
  lockedAt: number
  response: StoredResponse | null
}

export interface IdempotencyStore {
  get(key: string): IdempotencyRecord | undefined
  put(record: IdempotencyRecord): void
  delete(key: string): void
  /** Optional bulk cleanup; returns how many records were removed. */
  deleteExpired?(now: number): number
}

export type BeginResult =
  | { kind: 'proceed'; lockedAt: number }
  | { kind: 'replay'; response: StoredResponse }
  | { kind: 'mismatch' }
  | { kind: 'conflict' }

export interface IdempotencyOptions {
  ttlMs: number
  lockTimeoutMs: number
  now: () => number
}

/** Thrown by complete() when another request has taken over this key's lock. */
export class LockLostError extends Error {
  constructor(key: string) {
    super(`lost the in-flight lock on idempotency key ${key}`)
    this.name = 'LockLostError'
  }
}

export class IdempotencyManager {
  constructor(
    private readonly store: IdempotencyStore,
    private readonly opts: IdempotencyOptions,
  ) {}

  begin(key: string, fingerprint: string): BeginResult {
    const now = this.opts.now()
    let rec = this.store.get(key)

    if (rec && now >= rec.expiresAt) {
      this.store.delete(key)
      rec = undefined
    }
    // A lock nobody completed or released (crashed worker) must not block the key forever.
    if (rec && rec.status === 'in_flight' && now - rec.lockedAt >= this.opts.lockTimeoutMs) {
      this.store.delete(key)
      rec = undefined
    }

    if (!rec) {
      this.store.put({
        key,
        fingerprint,
        status: 'in_flight',
        createdAt: now,
        expiresAt: now + this.opts.ttlMs,
        lockedAt: now,
        response: null,
      })
      return { kind: 'proceed', lockedAt: now }
    }

    // Parameters are checked first: a different body is a client bug whether or not
    // the original request has finished.
    if (rec.fingerprint !== fingerprint) return { kind: 'mismatch' }
    if (rec.status === 'in_flight' || !rec.response) return { kind: 'conflict' }
    return { kind: 'replay', response: rec.response }
  }

  /** `lockedAt` is the token from begin(); when given, the lock must still be ours. */
  complete(key: string, response: StoredResponse, lockedAt?: number): void {
    const rec = this.store.get(key)
    if (!rec) {
      if (lockedAt !== undefined) throw new LockLostError(key)
      throw new Error(`complete() without begin() for key ${key}`)
    }
    if (lockedAt !== undefined && (rec.status !== 'in_flight' || rec.lockedAt !== lockedAt)) throw new LockLostError(key)
    this.store.put({ ...rec, status: 'completed', response })
  }

  /** Drops an in-flight lock. With `lockedAt`, only if it is still the caller's lock. */
  release(key: string, lockedAt?: number): void {
    const rec = this.store.get(key)
    if (rec && rec.status === 'in_flight' && (lockedAt === undefined || rec.lockedAt === lockedAt)) this.store.delete(key)
  }

  purgeExpired(): number {
    return this.store.deleteExpired?.(this.opts.now()) ?? 0
  }
}

/** Recursively sorts object keys so `{a,b}` and `{b,a}` fingerprint the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
}

export function fingerprint(method: string, path: string, body: unknown): string {
  return `${method.toUpperCase()} ${path} ${canonicalJson(body)}`
}

/** FNV-1a 32-bit, hex. Only for showing a short fingerprint in the UI, never for comparison. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Printable ASCII, 1–255 chars (what Stripe accepts in practice). */
export function isValidKey(key: string, maxLength = 255): boolean {
  return key.length > 0 && key.length <= maxLength && /^[\x21-\x7e]+$/.test(key)
}

/** In-memory store for tests and examples. */
export class MemoryStore implements IdempotencyStore {
  readonly map = new Map<string, IdempotencyRecord>()
  get(key: string) {
    const r = this.map.get(key)
    return r ? structuredClone(r) : undefined
  }
  put(record: IdempotencyRecord) {
    this.map.set(record.key, structuredClone(record))
  }
  delete(key: string) {
    this.map.delete(key)
  }
  deleteExpired(now: number) {
    let n = 0
    for (const [k, r] of this.map) if (now >= r.expiresAt) (this.map.delete(k), n++)
    return n
  }
}
