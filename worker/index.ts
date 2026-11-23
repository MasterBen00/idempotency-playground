import { Hono } from 'hono'
import {
  ATTEMPT_HEADER,
  DROP_HOLD_MS,
  FAULT_HEADER,
  MAX_AMOUNT,
  MAX_KEY_LENGTH,
  SERVER_FAULTS,
  SESSION_ID_RE,
  type ApiErrorBody,
  type DeliverRequest,
  type ServerFault,
  type WebhookMode,
} from '../shared/api'
import { isValidKey } from './lib/idempotency'
import type { PlaygroundSession } from './playground'
export { PlaygroundSession } from './playground'

type AppEnv = { Bindings: Env }

const WEBHOOK_MODES: readonly WebhookMode[] = ['once', 'duplicate', 'out_of_order']
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function err(type: string, code: string, message: string): ApiErrorBody {
  return { error: { type, code, message } }
}

function session(c: { env: Env; req: { param(name: 'sid'): string } }) {
  const ns = c.env.PLAYGROUND as DurableObjectNamespace<PlaygroundSession>
  return ns.get(ns.idFromName(c.req.param('sid')))
}

const app = new Hono<AppEnv>().basePath('/api')

app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Robots-Tag', 'noindex, nofollow')
})

app.use('/s/:sid/*', async (c, next) => {
  if (!SESSION_ID_RE.test(c.req.param('sid'))) {
    return c.json(err('invalid_request_error', 'bad_session', 'Session id must be 16–64 URL-safe characters.'), 400)
  }
  // Writes are rate limited per IP; polling the state is not.
  if (c.req.method !== 'GET') {
    const ip = c.req.header('cf-connecting-ip') ?? 'local'
    const { success } = await c.env.API_LIMITER.limit({ key: ip })
    if (!success) return c.json(err('rate_limit_error', 'rate_limited', 'Too many requests. Slow down a little.'), 429)
  }
  await next()
})

/** Create a charge. Honours `Idempotency-Key` and the demo-only fault header. */
app.post('/s/:sid/charges', async (c) => {
  const key = c.req.header('idempotency-key') ?? null
  if (key !== null && !isValidKey(key, MAX_KEY_LENGTH)) {
    return c.json(err('invalid_request_error', 'bad_idempotency_key', 'Idempotency-Key must be 1–255 printable ASCII characters.'), 400)
  }

  const faultHeader = c.req.header(FAULT_HEADER)?.toLowerCase() ?? null
  const fault = faultHeader && faultHeader !== 'none' ? (faultHeader as ServerFault) : null
  if (fault && !SERVER_FAULTS.includes(fault)) {
    return c.json(err('invalid_request_error', 'bad_fault', `${FAULT_HEADER} must be one of: ${SERVER_FAULTS.join(', ')}`), 400)
  }

  const body = await c.req.json<{ amount?: unknown; currency?: unknown }>().catch(() => null)
  const amount = body?.amount
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
    // Validation errors are not stored against the key: nothing executed.
    return c.json(err('invalid_request_error', 'bad_amount', `amount must be an integer number of cents, 1–${MAX_AMOUNT}.`), 400)
  }
  if (body?.currency !== undefined && body.currency !== 'usd') {
    return c.json(err('invalid_request_error', 'bad_currency', 'Only currency "usd" is supported.'), 400)
  }

  const attempt = c.req.header(ATTEMPT_HEADER)?.replace(/[^ -~]/g, '').slice(0, 64) || null
  const result = await session(c).charge({ key, amount, fault, attempt })

  if (fault === 'drop-after-commit') {
    // The server has already committed. Hold the response until the client's timeout has fired,
    // which is exactly what a connection dying on the way back looks like from the client.
    await sleep(DROP_HOLD_MS)
    c.header('X-Simulated-Fault', 'drop-after-commit')
  }
  if (key) c.header('Idempotency-Key', key)
  if (result.replayed) c.header('Idempotent-Replayed', 'true')
  c.header('Request-Id', `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`)
  return c.json(result.body as object, result.status as 201)
})

app.get('/s/:sid/state', async (c) => c.json(await session(c).state()))

app.post('/s/:sid/reset', async (c) => c.json(await session(c).reset()))

/** Demo-only: move the session clock forward (max 7 days total) to watch keys expire. */
app.post('/s/:sid/clock/advance', async (c) => {
  const body = await c.req.json<{ ms?: unknown }>().catch(() => null)
  const ms = typeof body?.ms === 'number' && body.ms > 0 && body.ms <= 7 * 86_400_000 ? body.ms : 24 * 3_600_000
  return c.json(await session(c).advanceClock(ms))
})

/** Simulate the provider delivering `payment.succeeded` (and friends) to the merchant's consumer. */
app.post('/s/:sid/webhooks/deliver', async (c) => {
  const body = await c.req.json<Partial<DeliverRequest>>().catch(() => null)
  const mode = (body?.mode ?? 'once') as WebhookMode
  if (!WEBHOOK_MODES.includes(mode)) {
    return c.json(err('invalid_request_error', 'bad_mode', `mode must be one of: ${WEBHOOK_MODES.join(', ')}`), 400)
  }
  const chargeId = typeof body?.chargeId === 'string' && /^ch_[0-9a-f]{16}$/.test(body.chargeId) ? body.chargeId : undefined
  const res = await session(c).deliverWebhook({ mode, dedupe: body?.dedupe === true, chargeId })
  if (!res) return c.json(err('invalid_request_error', 'no_charge', 'Make a payment first; webhooks are sent for an existing charge.'), 409)
  return c.json(res)
})

app.notFound((c) => c.json(err('invalid_request_error', 'not_found', 'Unknown endpoint.'), 404))
app.onError((e, c) => {
  console.error(e)
  return c.json(err('api_error', 'internal', 'Internal error.'), 500)
})

export default app satisfies ExportedHandler<Env>
