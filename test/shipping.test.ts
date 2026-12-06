import { describe, expect, it } from 'vitest'
import { simulateShippingCrash } from '../src/lib/shipping'

describe('external shipping crash', () => {
  it('ships twice when the worker crashes before recording the event', () => {
    const run = simulateShippingCrash('naive')
    expect(run.shipments).toBe(2)
    expect(run.outboxDelivered).toBe(false)
    expect(run.events.map(event => event.label)).toContain('Crash before saving event ID')
    expect(run.events.filter(event => event.label === 'Shipment created')).toHaveLength(2)
  })

  it('replays one stable outbox command and fulfills the order only once', () => {
    const run = simulateShippingCrash('outbox')
    expect(run.shipments).toBe(1)
    expect(run.outboxDelivered).toBe(true)
    expect(run.events.filter(event => event.label === 'Send shipment command').map(event => event.detail))
      .toEqual(['ship_order_42', 'ship_order_42'])
    expect(run.events.map(event => event.label)).toContain('Replay existing shipment')
    expect(run.events.at(-1)?.label).toBe('Mark outbox command delivered')
  })
})
