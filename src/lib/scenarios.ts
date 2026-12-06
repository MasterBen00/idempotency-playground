import type { WebhookMode } from '../../shared/api'
import type { ClientConfig } from './runner'

export interface Scenario {
  id: string
  title: string
  tag: string
  story: string
  fix: string
  /** Payment scenarios run twice: without, then with an Idempotency-Key. */
  config?: Omit<ClientConfig, 'sendKey'>
  /** Webhook scenarios run twice: naive consumer, then deduping consumer. */
  webhook?: WebhookMode
  /** Local simulation of a crash between an external shipment and the local database write. */
  shippingCrash?: true
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'double-click',
    title: 'The double click',
    tag: '2 submits, 120 ms apart',
    story:
      'The button gives no feedback, so the customer clicks "Pay" twice. Two identical requests for one checkout reach the server 120 ms apart.',
    fix: 'Create the key when the checkout loads, not per click. Both submits carry it, so the second one receives the first one’s 201, replayed. (Had the first still been running, it would get 409 and retry.)',
    config: { retries: 2, baseMs: 400, jitter: true, fault: 'none', faultHits: 0, clicks: 2 },
  },
  {
    id: 'flaky-network',
    title: 'The flaky network',
    tag: 'commit, then timeout · ×2',
    story:
      'The server charges the card, but the connection dies on the way back. The client sees a timeout, cannot tell whether money moved, and retries. Twice.',
    fix: 'Send the same Idempotency-Key on every retry. The server finds the stored result and replays it, so retry #3 returns the original charge instead of a new one.',
    config: { retries: 3, baseMs: 300, jitter: true, fault: 'drop-after-commit', faultHits: 2, clicks: 1 },
  },
  {
    id: 'impatient-retry',
    title: 'The impatient retry',
    tag: 'retry while in flight',
    story:
      'The server is slow today (2.5 s). The client times out at 1.5 s and retries while the first request is still running. Both finish.',
    fix: 'With a key, the server holds a lock while the first request runs: retries get 409 "in use" until it commits, then the stored response is replayed.',
    config: { retries: 4, baseMs: 400, jitter: true, fault: 'slow', faultHits: 1, clicks: 1 },
  },
  {
    id: 'duplicate-webhook',
    title: 'The duplicate webhook',
    tag: 'at-least-once delivery',
    story:
      'Your 200 to the provider got lost, so it delivers payment.succeeded again. Same event, second delivery. The naive handler ships the order twice.',
    fix: 'Webhooks are at-least-once. Record each processed event id (in the same transaction as the side effect) and acknowledge repeats without acting.',
    webhook: 'duplicate',
  },
  {
    id: 'shipping-crash',
    title: 'The shipping crash',
    tag: 'external side effect',
    story: 'The shipping service creates a shipment, but the worker crashes before saving the event ID. The retry sends a second shipment.',
    fix: 'Commit the event ID and an outbox command together. Retry that command with the same shipment key, so the shipping service can return the original result.',
    shippingCrash: true,
  },
]
