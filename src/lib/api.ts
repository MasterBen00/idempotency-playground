import {
  ATTEMPT_HEADER,
  CLIENT_TIMEOUT_MS,
  FAULT_HEADER,
  type ApiErrorBody,
  type Charge,
  type DeliverResponse,
  type ServerFault,
  type SessionState,
  type WebhookMode,
} from '../../shared/api'
import { sessionId } from './session'

const base = () => `/api/s/${sessionId()}`

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

async function json<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & Partial<ApiErrorBody>
  if (!res.ok) throw new ApiError(res.status, data.error?.code ?? 'error', data.error?.message ?? `HTTP ${res.status}`)
  return data
}

export const getState = async () => json<SessionState>(await fetch(`${base()}/state`))
export const resetSession = async () => json<SessionState>(await fetch(`${base()}/reset`, { method: 'POST' }))
export const advanceClock = async (ms: number) =>
  json<SessionState>(
    await fetch(`${base()}/clock/advance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ms }) }),
  )
export const deliverWebhook = async (mode: WebhookMode, dedupe: boolean) =>
  json<DeliverResponse>(
    await fetch(`${base()}/webhooks/deliver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, dedupe }),
    }),
  )

export type ChargeOutcome =
  | { kind: 'response'; status: number; body: Charge | ApiErrorBody; replayed: boolean; ms: number }
  | { kind: 'timeout'; ms: number }
  | { kind: 'network'; ms: number; message: string }

/** One HTTP attempt with a client-side timeout, like any real payments SDK. */
export async function sendCharge(opts: {
  amount: number
  key: string | null
  fault: ServerFault | null
  attempt: string
}): Promise<ChargeOutcome> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', [ATTEMPT_HEADER]: opts.attempt }
  if (opts.key) headers['Idempotency-Key'] = opts.key
  if (opts.fault) headers[FAULT_HEADER] = opts.fault
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), CLIENT_TIMEOUT_MS)
  const t0 = performance.now()
  try {
    const res = await fetch(`${base()}/charges`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount: opts.amount, currency: 'usd' }),
      signal: ctrl.signal,
    })
    const body = (await res.json()) as Charge | ApiErrorBody
    return { kind: 'response', status: res.status, body, replayed: res.headers.get('Idempotent-Replayed') === 'true', ms: performance.now() - t0 }
  } catch (e) {
    const ms = performance.now() - t0
    if (ctrl.signal.aborted) return { kind: 'timeout', ms }
    return { kind: 'network', ms, message: e instanceof Error ? e.message : String(e) }
  } finally {
    clearTimeout(timer)
  }
}
