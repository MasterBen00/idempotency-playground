import { describe, expect, it } from 'vitest'
import {
  IdempotencyManager,
  LockLostError,
  MemoryStore,
  canonicalJson,
  fingerprint,
  isValidKey,
  shortHash,
} from '../worker/lib/idempotency'

const TTL = 24 * 60 * 60 * 1000
const LOCK = 30_000

function setup() {
  let now = 1_700_000_000_000
  const store = new MemoryStore()
  const mgr = new IdempotencyManager(store, { ttlMs: TTL, lockTimeoutMs: LOCK, now: () => now })
  return {
    store,
    mgr,
    advance: (ms: number) => {
      now += ms
    },
  }
}

const fp50 = fingerprint('POST', '/v1/charges', { amount: 5000, currency: 'usd' })
const fp60 = fingerprint('POST', '/v1/charges', { amount: 6000, currency: 'usd' })
const ok = { status: 201, body: { id: 'ch_1', amount: 5000 } }

describe('IdempotencyManager', () => {
  it('lets a new key proceed and locks it as in_flight', () => {
    const { mgr, store } = setup()
    expect(mgr.begin('k1', fp50).kind).toBe('proceed')
    expect(store.get('k1')?.status).toBe('in_flight')
  })

  it('replays the stored response for the same key and same body', () => {
    const { mgr } = setup()
    mgr.begin('k1', fp50)
    mgr.complete('k1', ok)
    expect(mgr.begin('k1', fp50)).toEqual({ kind: 'replay', response: ok })
    // ...and keeps replaying: never executes twice.
    expect(mgr.begin('k1', fp50)).toEqual({ kind: 'replay', response: ok })
  })

  it('replays stored error responses too (a 402 stays a 402)', () => {
    const { mgr } = setup()
    const declined = { status: 402, body: { error: { code: 'insufficient_funds' } } }
    mgr.begin('k1', fp50)
    mgr.complete('k1', declined)
    expect(mgr.begin('k1', fp50)).toEqual({ kind: 'replay', response: declined })
  })

  it('rejects the same key with a different body (→ 422)', () => {
    const { mgr } = setup()
    mgr.begin('k1', fp50)
    mgr.complete('k1', ok)
    expect(mgr.begin('k1', fp60)).toEqual({ kind: 'mismatch' })
  })

  it('reports mismatch before conflict while the first request is still running', () => {
    const { mgr } = setup()
    mgr.begin('k1', fp50)
    expect(mgr.begin('k1', fp60)).toEqual({ kind: 'mismatch' })
  })

  it('rejects a concurrent request while the key is in flight (→ 409)', () => {
    const { mgr } = setup()
    expect(mgr.begin('k1', fp50).kind).toBe('proceed')
    expect(mgr.begin('k1', fp50)).toEqual({ kind: 'conflict' })
    mgr.complete('k1', ok)
    expect(mgr.begin('k1', fp50).kind).toBe('replay')
  })

  it('release() after a failure before commit lets the retry execute', () => {
    const { mgr } = setup()
    mgr.begin('k1', fp50)
    mgr.release('k1')
    expect(mgr.begin('k1', fp50).kind).toBe('proceed')
  })

  it('release() never drops a completed key', () => {
    const { mgr } = setup()
    mgr.begin('k1', fp50)
    mgr.complete('k1', ok)
    mgr.release('k1')
    expect(mgr.begin('k1', fp50).kind).toBe('replay')
  })

  it('takes over an abandoned in-flight lock after the lock timeout', () => {
    const { mgr, advance } = setup()
    mgr.begin('k1', fp50)
    advance(LOCK - 1)
    expect(mgr.begin('k1', fp50).kind).toBe('conflict')
    advance(1)
    expect(mgr.begin('k1', fp50).kind).toBe('proceed')
  })

  it('fences a request whose lock was taken over: it cannot commit or release the new lock', () => {
    const { mgr, advance } = setup()
    const first = mgr.begin('k1', fp50)
    if (first.kind !== 'proceed') throw new Error('expected proceed')
    advance(TTL) // e.g. the session clock is fast-forwarded while the first request is still running
    const second = mgr.begin('k1', fp50)
    if (second.kind !== 'proceed') throw new Error('expected proceed')
    expect(() => mgr.complete('k1', ok, first.lockedAt)).toThrow(LockLostError)
    mgr.release('k1', first.lockedAt)
    expect(mgr.begin('k1', fp50).kind).toBe('conflict') // second still holds the lock
    mgr.complete('k1', ok, second.lockedAt)
    expect(mgr.begin('k1', fp50).kind).toBe('replay')
  })

  it('complete() with a token throws LockLostError if the record vanished', () => {
    const { mgr, store } = setup()
    const r = mgr.begin('k1', fp50)
    if (r.kind !== 'proceed') throw new Error('expected proceed')
    store.delete('k1')
    expect(() => mgr.complete('k1', ok, r.lockedAt)).toThrow(LockLostError)
  })

  it('expires keys after the TTL: same key then executes again', () => {
    const { mgr, advance } = setup()
    mgr.begin('k1', fp50)
    mgr.complete('k1', ok)
    advance(TTL - 1)
    expect(mgr.begin('k1', fp50).kind).toBe('replay')
    advance(1)
    expect(mgr.begin('k1', fp50).kind).toBe('proceed')
  })

  it('an expired key can be reused with a different body', () => {
    const { mgr, advance } = setup()
    mgr.begin('k1', fp50)
    mgr.complete('k1', ok)
    advance(TTL)
    expect(mgr.begin('k1', fp60).kind).toBe('proceed')
  })

  it('purgeExpired() removes only expired records', () => {
    const { mgr, store, advance } = setup()
    mgr.begin('old', fp50)
    mgr.complete('old', ok)
    advance(TTL / 2)
    mgr.begin('new', fp50)
    advance(TTL / 2)
    expect(mgr.purgeExpired()).toBe(1)
    expect([...store.map.keys()]).toEqual(['new'])
  })

  it('keys are independent', () => {
    const { mgr } = setup()
    mgr.begin('a', fp50)
    expect(mgr.begin('b', fp50).kind).toBe('proceed')
  })
})

describe('fingerprints and keys', () => {
  it('canonical JSON ignores key order and undefined fields', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } })).toBe('{"a":{"d":[1,{"x":1,"y":2}]},"b":1}')
    expect(fingerprint('post', '/v1/charges', { currency: 'usd', amount: 5000 })).toBe(fp50)
  })

  it('short hash is stable 8-char hex', () => {
    expect(shortHash(fp50)).toMatch(/^[0-9a-f]{8}$/)
    expect(shortHash(fp50)).toBe(shortHash(fp50))
    expect(shortHash(fp50)).not.toBe(shortHash(fp60))
  })

  it('validates key format', () => {
    expect(isValidKey('order-42_checkout')).toBe(true)
    expect(isValidKey('')).toBe(false)
    expect(isValidKey('has space')).toBe(false)
    expect(isValidKey('x'.repeat(256))).toBe(false)
  })
})
