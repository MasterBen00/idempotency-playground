import type { DeliveryOutcome, OrderView, WebhookMode } from '../../shared/api'

/**
 * A tiny merchant-side webhook consumer. Providers deliver "at least once" and
 * in no guaranteed order, so a correct consumer must:
 *   1. dedupe by event id (a redelivered event is the *same* event), and
 *   2. ignore events older than what it has already applied for that object.
 * The naive consumer does neither, so it ships twice and can move a paid order back to "processing".
 */

export type EventType = 'payment.processing' | 'payment.succeeded'

export interface WebhookEvent {
  id: string
  type: EventType
  chargeId: string
  /** Monotonic per object (providers expose `created`, or a version field). */
  seq: number
}

export interface ConsumerState {
  processed: string[]
  orders: Record<string, OrderView & { lastSeq: number }>
}

export const emptyConsumer = (): ConsumerState => ({ processed: [], orders: {} })

const SEQ: Record<EventType, number> = { 'payment.processing': 1, 'payment.succeeded': 2 }

export function eventFor(chargeId: string, type: EventType): WebhookEvent {
  // Deterministic id: a redelivery carries the same id, which is what makes dedupe possible.
  const suffix = type === 'payment.succeeded' ? 'succ' : 'proc'
  return { id: `evt_${chargeId.replace(/^ch_/, '')}_${suffix}`, type, chargeId, seq: SEQ[type] }
}

/** The sequence of deliveries a provider makes in each mode. */
export function deliveryPlan(chargeId: string, mode: WebhookMode): WebhookEvent[] {
  const ok = eventFor(chargeId, 'payment.succeeded')
  switch (mode) {
    case 'once':
      return [ok]
    case 'duplicate':
      // Our 200 got lost / timed out at the provider, so it retries the same event.
      return [ok, ok]
    case 'out_of_order':
      // The older "processing" event was delayed in a retry queue and arrives last.
      return [ok, eventFor(chargeId, 'payment.processing')]
  }
}

export function consume(
  state: ConsumerState,
  event: WebhookEvent,
  dedupe: boolean,
): { state: ConsumerState; outcome: DeliveryOutcome; note: string } {
  const next: ConsumerState = structuredClone(state)
  const order = (next.orders[event.chargeId] ??= {
    chargeId: event.chargeId,
    status: 'pending',
    shipments: 0,
    emails: 0,
    lastSeq: 0,
  })

  if (dedupe) {
    if (next.processed.includes(event.id)) {
      return { state: next, outcome: 'duplicate_ignored', note: `already processed ${event.id} → 200, no side effects` }
    }
    next.processed.push(event.id)
    if (event.seq <= order.lastSeq) {
      return { state: next, outcome: 'stale_ignored', note: `older than applied state (seq ${event.seq} ≤ ${order.lastSeq}) → ignored` }
    }
  }

  order.lastSeq = Math.max(order.lastSeq, event.seq)
  if (event.type === 'payment.succeeded') {
    order.status = 'paid'
    order.shipments++
    order.emails++
    return { state: next, outcome: 'processed', note: `order marked paid, shipment #${order.shipments} created, receipt email #${order.emails} sent` }
  }
  order.status = 'processing'
  return { state: next, outcome: 'processed', note: 'order status set to "processing"' }
}
