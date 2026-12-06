import { CLIENT_TIMEOUT_MS, PAY_AMOUNT, type Charge, type ServerFault, type SessionState, type WebhookMode } from '../../shared/api'
import { backoffDelay, isRetryable } from '../../shared/backoff'
import { deliverWebhook, getState, sendCharge } from './api'
import { money, secs, shortKey } from './format'
import { randomId } from './session'

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'replay' | 'muted'
export type Lane = 0 | 1 | 2

export interface TraceEvent {
  id: number
  /** ms since the run started */
  t: number
  from: Lane
  to: Lane
  label: string
  detail?: string
  tone: Tone
  /** dashed arrow = response */
  dashed?: boolean
}

export interface RunResult {
  tone: 'bad' | 'good' | 'neutral'
  headline: string
  sub: string
}

export interface RunView {
  id: string
  title: string
  lanes: [string, string, string]
  events: TraceEvent[]
  running: boolean
  result: RunResult | null
}

export interface ClientConfig {
  retries: number
  baseMs: number
  jitter: boolean
  sendKey: boolean
  fault: ServerFault | 'none'
  /** The fault hits the first N attempts of each click. */
  faultHits: number
  /** 2 = the double click: two submissions of the same checkout, 120 ms apart. */
  clicks: 1 | 2
}

export const DEFAULT_CONFIG: ClientConfig = {
  retries: 3,
  baseMs: 400,
  jitter: true,
  sendKey: false,
  fault: 'drop-after-commit',
  faultHits: 2,
  clicks: 1,
}

const BACKOFF_CAP_MS = 4_000
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function isCharge(b: unknown): b is Charge {
  return typeof b === 'object' && b !== null && (b as Charge).object === 'charge'
}

const FAULT_LABEL: Record<ServerFault, string> = {
  'drop-after-commit': 'drop after commit',
  'error-before-commit': '500 before commit',
  slow: 'slow server',
}

/**
 * Runs one checkout ("Pay $50") against the real API with the given client policy, emitting a
 * sequence-diagram event for every request, retry, replay and failure. Charges the client never
 * heard about (dropped or slow responses) are discovered by reading the ledger.
 */
export async function runPayment(
  cfg: ClientConfig,
  view: RunView,
  onState: (s: SessionState) => void,
): Promise<void> {
  const runId = randomId(3).replace(/[-_]/g, 'x')
  const key = cfg.sendKey ? `pay_${randomId(9)}` : null
  const t0 = performance.now()
  let seq = 0
  const emit = (e: Omit<TraceEvent, 'id' | 't'>) => view.events.push({ ...e, id: ++seq, t: performance.now() - t0 })
  const seen = new Set<string>()
  const maxAttempts = cfg.retries + 1

  const reconcile = async () => {
    const state = await getState()
    onState(state)
    for (const ch of state.charges) {
      if (!ch.attempt?.startsWith(`${runId}:`) || seen.has(ch.id)) continue
      const duplicate = seen.size > 0
      seen.add(ch.id)
      emit({
        from: 1,
        to: 2,
        tone: duplicate ? 'danger' : 'warn',
        label: `INSERT ${ch.id.slice(0, 10)}… −${money(ch.amount)}`,
        detail: `committed by ${ch.attempt.slice(runId.length + 1)}, but that response never reached the client`,
      })
    }
    return state
  }

  if (key) emit({ from: 0, to: 0, tone: 'muted', label: `checkout opened → Idempotency-Key ${shortKey(key)}`, detail: 'one key per payment, reused by every retry' })
  else emit({ from: 0, to: 0, tone: 'muted', label: 'checkout opened (no Idempotency-Key)', detail: 'every retry looks like a brand-new payment to the server' })

  const click = async (c: number) => {
    if (c > 1) await sleep(120)
    for (let a = 1; a <= maxAttempts; a++) {
      const tag = cfg.clicks > 1 ? `click ${c} · #${a}` : `#${a}`
      const fault = cfg.fault !== 'none' && a <= cfg.faultHits ? cfg.fault : null
      emit({
        from: 0,
        to: 1,
        tone: 'neutral',
        label: `POST /charges ${tag}`,
        detail: [key ? `key ${shortKey(key)}` : 'no key', fault ? `fault: ${FAULT_LABEL[fault]}` : null].filter(Boolean).join(' · '),
      })
      const out = await sendCharge({ amount: PAY_AMOUNT, key, fault, attempt: `${runId}:${cfg.clicks > 1 ? `click ${c} #${a}` : `#${a}`}` })

      let retryable = false
      if (out.kind === 'timeout') {
        emit({ from: 0, to: 0, tone: 'danger', label: `${tag} timed out after ${secs(CLIENT_TIMEOUT_MS)}`, detail: 'did the charge happen? the client cannot know' })
        retryable = true
      } else if (out.kind === 'network') {
        emit({ from: 0, to: 0, tone: 'danger', label: `${tag} network error`, detail: out.message })
        retryable = true
      } else {
        const { status, body, replayed } = out
        if (status === 201 && isCharge(body)) {
          const unseen = !seen.has(body.id)
          const duplicate = unseen && seen.size > 0
          seen.add(body.id)
          if (replayed && unseen) {
            // The original commit happened during an attempt whose response the client never got.
            emit({
              from: 1,
              to: 2,
              tone: 'warn',
              label: `INSERT ${body.id.slice(0, 10)}… −${money(body.amount)}`,
              detail: `committed earlier by ${body.attempt?.replace(/^[^:]*:/, '') ?? 'an earlier attempt'}, after the client had given up`,
            })
          }
          if (replayed) {
            emit({ from: 1, to: 2, tone: 'replay', label: `key found → stored response`, detail: 'no new INSERT, balance untouched' })
            emit({ from: 1, to: 0, tone: 'replay', dashed: true, label: `201 ${body.id.slice(0, 10)}… (replayed)`, detail: 'Idempotent-Replayed: true' })
          } else {
            emit({ from: 1, to: 2, tone: duplicate ? 'danger' : 'ok', label: `INSERT ${body.id.slice(0, 10)}… −${money(body.amount)}`, detail: duplicate ? 'a SECOND charge for the same checkout' : key ? 'charge + stored response in one transaction' : 'committed' })
            emit({ from: 1, to: 0, tone: 'ok', dashed: true, label: `201 Created ${tag}`, detail: `${Math.round(out.ms)} ms` })
          }
        } else {
          const code = 'error' in body ? body.error.code : 'error'
          if (code === 'idempotency_key_in_use') emit({ from: 1, to: 2, tone: 'warn', label: 'key is in flight → reject', detail: 'the first request still holds the lock' })
          if (status === 500) emit({ from: 1, to: 2, tone: 'warn', label: 'crash before commit → rollback', detail: key ? 'nothing written, key released' : 'nothing written' })
          emit({ from: 1, to: 0, tone: status === 409 || status === 500 ? 'warn' : 'danger', dashed: true, label: `${status} ${code}`, detail: tag })
          retryable = isRetryable({ status, code })
        }
      }

      await reconcile()
      if (!retryable) return
      if (a === maxAttempts) {
        emit({ from: 0, to: 0, tone: 'danger', label: `giving up after ${maxAttempts} attempt${maxAttempts > 1 ? 's' : ''}`, detail: 'shows "payment failed" to the customer' })
        return
      }
      const delay = backoffDelay(a, { baseMs: cfg.baseMs, capMs: BACKOFF_CAP_MS, jitter: cfg.jitter })
      emit({ from: 0, to: 0, tone: 'muted', label: `retry in ${delay} ms`, detail: cfg.jitter ? 'exponential backoff + jitter' : 'exponential backoff' })
      await sleep(delay)
    }
  }

  await Promise.all(Array.from({ length: cfg.clicks }, (_, i) => click(i + 1)))

  // Let slow, still-running server work finish so the ledger shows the full truth.
  let state = await reconcile()
  for (let i = 0; i < 20 && state.inFlight > 0; i++) {
    await sleep(250)
    state = await reconcile()
  }

  const ours = state.charges.filter((c) => c.attempt?.startsWith(`${runId}:`))
  const total = ours.reduce((s, c) => s + c.amount, 0)
  view.result =
    ours.length > 1
      ? { tone: 'bad', headline: `Customer charged ${ours.length}× — ${money(total)}`, sub: `One checkout, ${ours.length} ledger entries. Refund and apologise.` }
      : ours.length === 1
        ? { tone: 'good', headline: `Charged once — ${money(total)}`, sub: key ? 'Every retry carried the same key, so the server executed it once.' : 'Lucky: no retry reached the server after a commit.' }
        : { tone: 'neutral', headline: 'Not charged', sub: 'Nothing committed. Safe, but the customer saw an error.' }
  view.running = false
}

/** Pays once (quietly, with a key), then has the provider deliver webhooks for that charge. */
export async function runWebhook(
  mode: WebhookMode,
  dedupe: boolean,
  view: RunView,
  onState: (s: SessionState) => void,
  ensureCharge: boolean,
): Promise<void> {
  const t0 = performance.now()
  let seq = 0
  const emit = (e: Omit<TraceEvent, 'id' | 't'>) => view.events.push({ ...e, id: ++seq, t: performance.now() - t0 })

  if (ensureCharge) {
    const out = await sendCharge({ amount: PAY_AMOUNT, key: `pay_${randomId(9)}`, fault: null, attempt: 'webhook-setup' })
    if (out.kind === 'response' && isCharge(out.body)) {
      emit({ from: 0, to: 0, tone: 'muted', label: `charge ${out.body.id.slice(0, 10)}… succeeded at the provider`, detail: 'now the provider tells the merchant' })
    }
  }

  try {
    const res = await deliverWebhook(mode, dedupe)
    res.deliveries.forEach((d, i) => {
      const redelivery = i > 0 && res.deliveries[i - 1]!.eventId === d.eventId
      emit({
        from: 0,
        to: 1,
        tone: 'neutral',
        label: `POST /webhook ${d.type}`,
        detail: `${d.eventId}${redelivery ? ' · redelivery (same id)' : ''}${mode === 'out_of_order' && i === 1 ? ' · older event, arrived late' : ''}`,
      })
      if (d.outcome === 'processed') {
        const harmful = (d.type === 'payment.succeeded' && /#[2-9]/.test(d.note)) || (d.type === 'payment.processing' && i > 0)
        emit({ from: 1, to: 2, tone: harmful ? 'danger' : 'ok', label: d.type === 'payment.succeeded' ? 'mark paid · ship · email' : 'status = processing', detail: d.note })
      } else {
        emit({ from: 1, to: 1, tone: 'replay', label: d.outcome === 'duplicate_ignored' ? 'seen this event id → skip' : 'stale event → skip', detail: d.note })
      }
      emit({ from: 1, to: 0, tone: 'ok', dashed: true, label: '200 OK', detail: 'ack so the provider stops retrying' })
    })
    const o = res.order
    if (mode === 'out_of_order') {
      view.result =
        o.status === 'paid'
          ? { tone: 'good', headline: 'Order stays "paid"', sub: 'The late "processing" event was older than what was already applied, so it was ignored.' }
          : { tone: 'bad', headline: `Paid order now says "${o.status}"`, sub: 'The money was taken, but a late event rolled the order back. Support ticket incoming.' }
    } else {
      view.result =
        o.shipments > 1
          ? { tone: 'bad', headline: `Order shipped ${o.shipments}× — ${o.emails} receipts sent`, sub: 'The same event was processed twice because the consumer did not remember event ids.' }
          : { tone: 'good', headline: 'Shipped once — 1 receipt', sub: dedupe && mode === 'duplicate' ? 'The redelivery had an id we had already processed, so we acknowledged it and did nothing.' : 'Single delivery, single shipment.' }
    }
  } catch (e) {
    emit({ from: 0, to: 0, tone: 'danger', label: 'delivery failed', detail: e instanceof Error ? e.message : String(e) })
    view.result = { tone: 'neutral', headline: 'No webhook sent', sub: e instanceof Error ? e.message : String(e) }
  }
  onState(await getState())
  view.running = false
}
