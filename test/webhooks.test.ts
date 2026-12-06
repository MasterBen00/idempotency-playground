import { describe, expect, it } from 'vitest'
import { consume, deliveryPlan, emptyConsumer, type ConsumerState } from '../worker/lib/webhooks'
import { backoffDelay, isRetryable } from '../shared/backoff'
import type { WebhookMode } from '../shared/api'

function run(mode: WebhookMode, dedupe: boolean) {
  let state: ConsumerState = emptyConsumer()
  const outcomes: string[] = []
  for (const ev of deliveryPlan('ch_0123456789abcdef', mode)) {
    const r = consume(state, ev, dedupe)
    state = r.state
    outcomes.push(r.outcome)
  }
  return { order: state.orders['ch_0123456789abcdef']!, outcomes }
}

describe('webhook consumer', () => {
  it('redeliveries carry the same event id', () => {
    const [a, b] = deliveryPlan('ch_x', 'duplicate')
    expect(a!.id).toBe(b!.id)
  })

  it('naive consumer ships twice on a duplicate delivery', () => {
    const { order, outcomes } = run('duplicate', false)
    expect(order.shipments).toBe(2)
    expect(order.emails).toBe(2)
    expect(outcomes).toEqual(['processed', 'processed'])
  })

  it('deduping consumer ships once on a duplicate delivery', () => {
    const { order, outcomes } = run('duplicate', true)
    expect(order.shipments).toBe(1)
    expect(outcomes).toEqual(['processed', 'duplicate_ignored'])
  })

  it('naive consumer regresses a paid order when events arrive out of order', () => {
    expect(run('out_of_order', false).order.status).toBe('processing')
  })

  it('safe consumer ignores the stale event', () => {
    const { order, outcomes } = run('out_of_order', true)
    expect(order.status).toBe('paid')
    expect(outcomes).toEqual(['processed', 'stale_ignored'])
  })

  it('does not mutate the input state', () => {
    const s = emptyConsumer()
    consume(s, deliveryPlan('ch_x', 'once')[0]!, true)
    expect(s).toEqual(emptyConsumer())
  })
})

describe('client retry policy', () => {
  const opts = { baseMs: 400, capMs: 5000, jitter: false }
  it('doubles per attempt and caps', () => {
    expect([1, 2, 3, 4, 5, 6].map((a) => backoffDelay(a, opts))).toEqual([400, 800, 1600, 3200, 5000, 5000])
  })
  it('equal jitter stays within [d/2, d]', () => {
    expect(backoffDelay(2, { ...opts, jitter: true }, () => 0)).toBe(400)
    expect(backoffDelay(2, { ...opts, jitter: true }, () => 0.999999)).toBe(800)
  })
  it('retries temporary errors without restarting a payment after a session reset', () => {
    expect(isRetryable({ timedOut: true })).toBe(true)
    expect([429, 500, 503].every((status) => isRetryable({ status }))).toBe(true)
    expect(isRetryable({ status: 409, code: 'idempotency_key_in_use' })).toBe(true)
    expect(isRetryable({ status: 409, code: 'idempotency_lock_lost' })).toBe(true)
    expect(isRetryable({ status: 409, code: 'session_reset' })).toBe(false)
    expect([400, 402, 409, 422].some((status) => isRetryable({ status }))).toBe(false)
  })
})
