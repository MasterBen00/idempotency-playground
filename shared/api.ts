/** Constants and API shapes shared by the browser app and the Worker. */

/** Starting balance of the fake customer account, in cents ($1,000.00). */
export const STARTING_BALANCE = 100_000
/** The big button charges $50. */
export const PAY_AMOUNT = 5_000
export const MAX_AMOUNT = 100_000

/** How long a stored idempotency key (and its response) is kept. Stripe uses 24 h. */
export const KEY_TTL_MS = 24 * 60 * 60 * 1000
/** An in-flight lock older than this is considered abandoned (worker crashed mid-request). */
export const LOCK_TIMEOUT_MS = 30_000
export const MAX_KEY_LENGTH = 255

/** The browser client gives up on an attempt after this long. */
export const CLIENT_TIMEOUT_MS = 1_500
/** "slow" fault: the server holds the in-flight lock this long before committing. */
export const SLOW_DELAY_MS = 2_500
/** "drop" fault: the server commits, then holds the response until the client has given up. */
export const DROP_HOLD_MS = 2_500

/** Header the client uses to ask the server to misbehave on purpose. */
export const FAULT_HEADER = 'X-Simulate-Fault'
/** ASCII label ("k3Fp:click 1 #2") stored on the charge so the UI can tell which attempt created it. */
export const ATTEMPT_HEADER = 'X-Client-Attempt'

export const SERVER_FAULTS = ['drop-after-commit', 'error-before-commit', 'slow'] as const
export type ServerFault = (typeof SERVER_FAULTS)[number]

export const SESSION_ID_RE = /^[A-Za-z0-9_-]{16,64}$/

export interface Charge {
  id: string
  object: 'charge'
  amount: number
  currency: 'usd'
  status: 'succeeded'
  created: number
  idempotency_key: string | null
  /** The client attempt label that created it (demo-only metadata). */
  attempt: string | null
}

export interface ApiErrorBody {
  error: { type: string; code: string; message: string }
}

export interface StoredKeyView {
  key: string
  status: 'in_flight' | 'completed'
  /** Short hash of the request fingerprint (method + path + canonical body). */
  fingerprint: string
  createdAt: number
  expiresAt: number
  responseStatus: number | null
}

export type WebhookMode = 'once' | 'duplicate' | 'out_of_order'
export type DeliveryOutcome = 'processed' | 'duplicate_ignored' | 'stale_ignored'

export interface WebhookDelivery {
  n: number
  eventId: string
  type: 'payment.processing' | 'payment.succeeded'
  chargeId: string
  seq: number
  outcome: DeliveryOutcome
  note: string
  at: number
}

export interface OrderView {
  chargeId: string
  status: 'pending' | 'processing' | 'paid'
  shipments: number
  emails: number
}

export interface SessionState {
  balance: number
  startingBalance: number
  charges: Charge[]
  keys: StoredKeyView[]
  /** Charges currently between "lock taken" and "committed" (slow fault). */
  inFlight: number
  /** Session clock (ms). Differs from wall clock after "fast-forward 24 h". */
  now: number
  clockOffsetMs: number
  webhooks: { dedupe: boolean | null; deliveries: WebhookDelivery[]; orders: OrderView[] }
}

export interface DeliverRequest {
  chargeId?: string
  mode: WebhookMode
  dedupe: boolean
}

export interface DeliverResponse {
  deliveries: WebhookDelivery[]
  order: OrderView
}
