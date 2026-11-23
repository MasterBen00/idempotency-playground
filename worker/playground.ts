import { DurableObject } from 'cloudflare:workers'
import {
  KEY_TTL_MS,
  LOCK_TIMEOUT_MS,
  SLOW_DELAY_MS,
  STARTING_BALANCE,
  type ApiErrorBody,
  type Charge,
  type DeliverRequest,
  type DeliverResponse,
  type ServerFault,
  type SessionState,
  type WebhookDelivery,
} from '../shared/api'
import {
  IdempotencyManager,
  LockLostError,
  fingerprint,
  shortHash,
  type IdempotencyRecord,
  type IdempotencyStore,
} from './lib/idempotency'
import { consume, deliveryPlan, emptyConsumer, type ConsumerState } from './lib/webhooks'

/** Idle sessions wipe themselves after this long. */
const SESSION_IDLE_MS = 48 * 60 * 60 * 1000
const MAX_CLOCK_OFFSET_MS = 7 * 24 * 60 * 60 * 1000

export interface ChargeInput {
  key: string | null
  amount: number
  fault: ServerFault | null
  attempt: string | null
}

export interface ChargeResult {
  status: number
  /** Concrete (serializable) type so it survives the RPC boundary with full typing. */
  body: Charge | ApiErrorBody
  replayed: boolean
}

type KeyRow = {
  key: string
  fingerprint: string
  status: string
  created_at: number
  expires_at: number
  locked_at: number
  response_status: number | null
  response_body: string | null
}

type ChargeRow = {
  id: string
  amount: number
  created: number
  idem_key: string | null
  attempt: string | null
}

type DeliveryRow = {
  n: number
  event_id: string
  type: string
  charge_id: string
  seq: number
  outcome: string
  note: string
  at: number
}

/** IdempotencyStore on the Durable Object's SQLite database (synchronous API). */
class SqlKeyStore implements IdempotencyStore {
  constructor(private readonly sql: SqlStorage) {}

  get(key: string): IdempotencyRecord | undefined {
    const row = this.sql.exec<KeyRow>('SELECT * FROM idem_keys WHERE key = ?', key).toArray()[0]
    if (!row) return undefined
    return {
      key: row.key,
      fingerprint: row.fingerprint,
      status: row.status === 'completed' ? 'completed' : 'in_flight',
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lockedAt: row.locked_at,
      response:
        row.response_status === null ? null : { status: row.response_status, body: JSON.parse(row.response_body ?? 'null') },
    }
  }

  put(r: IdempotencyRecord): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO idem_keys (key, fingerprint, status, created_at, expires_at, locked_at, response_status, response_body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      r.key,
      r.fingerprint,
      r.status,
      r.createdAt,
      r.expiresAt,
      r.lockedAt,
      r.response?.status ?? null,
      r.response ? JSON.stringify(r.response.body) : null,
    )
  }

  delete(key: string): void {
    this.sql.exec('DELETE FROM idem_keys WHERE key = ?', key)
  }

  deleteExpired(now: number): number {
    return this.sql.exec('DELETE FROM idem_keys WHERE expires_at <= ?', now).rowsWritten
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function apiError(type: string, code: string, message: string): ApiErrorBody {
  return { error: { type, code, message } }
}

/**
 * One instance per playground session: a fake payments provider with a ledger, an
 * idempotency-key store and a merchant-side webhook consumer.
 *
 * Durable Objects run one request at a time *except* while awaiting non-storage I/O
 * (here: the deliberate `sleep` of the "slow" fault). That is exactly the window in which a
 * real server has a request in flight, so concurrent retries genuinely race the lock.
 */
export class PlaygroundSession extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private readonly idem: IdempotencyManager
  private inFlight = 0
  /** Bumped on reset so a slow request that started before the reset doesn't commit after it. */
  private generation = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS charges (
        id TEXT PRIMARY KEY, amount INTEGER NOT NULL, created INTEGER NOT NULL,
        idem_key TEXT, attempt TEXT
      );
      CREATE TABLE IF NOT EXISTS idem_keys (
        key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, locked_at INTEGER NOT NULL,
        response_status INTEGER, response_body TEXT
      );
      CREATE TABLE IF NOT EXISTS webhook_log (
        n INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, type TEXT NOT NULL,
        charge_id TEXT NOT NULL, seq INTEGER NOT NULL, outcome TEXT NOT NULL, note TEXT NOT NULL, at INTEGER NOT NULL
      );
    `)
    this.idem = new IdempotencyManager(new SqlKeyStore(this.sql), {
      ttlMs: KEY_TTL_MS,
      lockTimeoutMs: LOCK_TIMEOUT_MS,
      now: () => this.now(),
    })
  }

  // ---- RPC -------------------------------------------------------------------

  async charge(input: ChargeInput): Promise<ChargeResult> {
    this.touch()
    const { key, amount, fault } = input
    const fp = fingerprint('POST', '/v1/charges', { amount, currency: 'usd' })
    /** Fencing token for our lock on `key` (see IdempotencyManager). */
    let lock: number | undefined

    if (key) {
      const begun = this.idem.begin(key, fp)
      if (begun.kind === 'proceed') lock = begun.lockedAt
      if (begun.kind === 'replay') {
        return { status: begun.response.status, body: begun.response.body as Charge | ApiErrorBody, replayed: true }
      }
      if (begun.kind === 'mismatch') {
        return {
          status: 422,
          replayed: false,
          body: apiError(
            'idempotency_error',
            'idempotency_key_reused',
            'This Idempotency-Key was already used with different request parameters. Use a new key for a new payment.',
          ),
        }
      }
      if (begun.kind === 'conflict') {
        return {
          status: 409,
          replayed: false,
          body: apiError(
            'idempotency_error',
            'idempotency_key_in_use',
            'A request with this Idempotency-Key is still being processed. Retry after a short delay.',
          ),
        }
      }
    }

    if (fault === 'error-before-commit') {
      // Nothing was written, so the key is released and a retry is safe to execute for real.
      if (key) this.idem.release(key, lock)
      return {
        status: 500,
        replayed: false,
        body: apiError('api_error', 'simulated_crash_before_commit', 'Simulated crash before the transaction committed. Nothing was charged.'),
      }
    }

    const gen = this.generation
    this.inFlight++
    try {
      if (fault === 'slow') await sleep(SLOW_DELAY_MS)
      if (gen !== this.generation) {
        return { status: 409, replayed: false, body: apiError('invalid_request_error', 'session_reset', 'The playground was reset while this request was in flight.') }
      }
      // Side effect + stored response in ONE transaction: either both happen or neither does.
      return this.ctx.storage.transactionSync((): ChargeResult => {
        const balance = this.balance()
        let res: { status: number; body: Charge | ApiErrorBody }
        if (amount > balance) {
          res = { status: 402, body: apiError('card_error', 'insufficient_funds', 'The account has insufficient funds for this charge.') }
        } else {
          const charge: Charge = {
            id: `ch_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
            object: 'charge',
            amount,
            currency: 'usd',
            status: 'succeeded',
            created: this.now(),
            idempotency_key: key,
            attempt: input.attempt,
          }
          this.sql.exec(
            'INSERT INTO charges (id, amount, created, idem_key, attempt) VALUES (?, ?, ?, ?, ?)',
            charge.id,
            charge.amount,
            charge.created,
            charge.idempotency_key,
            charge.attempt,
          )
          this.setMeta('balance', String(balance - amount))
          res = { status: 201, body: charge }
        }
        // Throws LockLostError (rolling back the INSERT) if a retry took the key over meanwhile.
        if (key) this.idem.complete(key, res, lock)
        return { ...res, replayed: false }
      })
    } catch (err) {
      if (key) this.idem.release(key, lock)
      if (err instanceof LockLostError) {
        return {
          status: 409,
          replayed: false,
          body: apiError(
            'idempotency_error',
            'idempotency_lock_lost',
            'The lock on this Idempotency-Key expired before this request committed, so it was rolled back. Nothing was charged; retry to get the stored result.',
          ),
        }
      }
      throw err
    } finally {
      this.inFlight--
    }
  }

  async state(): Promise<SessionState> {
    this.idem.purgeExpired()
    const charges = this.sql
      .exec<ChargeRow>('SELECT * FROM charges ORDER BY created, rowid')
      .toArray()
      .map(
        (r): Charge => ({
          id: r.id,
          object: 'charge',
          amount: r.amount,
          currency: 'usd',
          status: 'succeeded',
          created: r.created,
          idempotency_key: r.idem_key,
          attempt: r.attempt,
        }),
      )
    const keys = this.sql
      .exec<KeyRow>('SELECT * FROM idem_keys ORDER BY created_at')
      .toArray()
      .map((r) => ({
        key: r.key,
        status: r.status === 'completed' ? ('completed' as const) : ('in_flight' as const),
        fingerprint: shortHash(r.fingerprint),
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        responseStatus: r.response_status,
      }))
    const consumer = this.consumer()
    const dedupe = this.getMeta('dedupe')
    return {
      balance: this.balance(),
      startingBalance: STARTING_BALANCE,
      charges,
      keys,
      inFlight: this.inFlight,
      now: this.now(),
      clockOffsetMs: this.clockOffset(),
      webhooks: {
        dedupe: dedupe === null ? null : dedupe === '1',
        deliveries: this.deliveries(),
        orders: Object.values(consumer.orders).map(({ lastSeq: _lastSeq, ...o }) => o),
      },
    }
  }

  async reset(): Promise<SessionState> {
    this.generation++
    this.touch()
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM charges')
      this.sql.exec('DELETE FROM idem_keys')
      this.sql.exec('DELETE FROM webhook_log')
      this.sql.exec('DELETE FROM meta')
    })
    return this.state()
  }

  /** "Fast-forward" the session clock so key expiry can be demonstrated without waiting a day. */
  async advanceClock(ms: number): Promise<SessionState> {
    this.touch()
    this.setMeta('clock_offset', String(Math.min(MAX_CLOCK_OFFSET_MS, this.clockOffset() + ms)))
    return this.state()
  }

  /** The provider delivers webhooks for a charge to the merchant's consumer. */
  async deliverWebhook(req: DeliverRequest): Promise<DeliverResponse | null> {
    this.touch()
    const row = req.chargeId
      ? this.sql.exec<ChargeRow>('SELECT * FROM charges WHERE id = ?', req.chargeId).toArray()[0]
      : this.sql.exec<ChargeRow>('SELECT * FROM charges ORDER BY created DESC, rowid DESC LIMIT 1').toArray()[0]
    if (!row) return null

    let consumer = this.consumer()
    const out: WebhookDelivery[] = []
    this.ctx.storage.transactionSync(() => {
      for (const event of deliveryPlan(row.id, req.mode)) {
        const r = consume(consumer, event, req.dedupe)
        consumer = r.state
        const at = this.now()
        const n = this.sql
          .exec<{ n: number }>(
            'INSERT INTO webhook_log (event_id, type, charge_id, seq, outcome, note, at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING n',
            event.id,
            event.type,
            event.chargeId,
            event.seq,
            r.outcome,
            r.note,
            at,
          )
          .one().n
        out.push({ n, eventId: event.id, type: event.type, chargeId: event.chargeId, seq: event.seq, outcome: r.outcome, note: r.note, at })
      }
      this.setMeta('consumer', JSON.stringify(consumer))
      this.setMeta('dedupe', req.dedupe ? '1' : '0')
    })
    const { lastSeq: _lastSeq, ...order } = consumer.orders[row.id]!
    return { deliveries: out, order }
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  // ---- helpers ---------------------------------------------------------------

  private now(): number {
    return Date.now() + this.clockOffset()
  }

  private clockOffset(): number {
    return Number(this.getMeta('clock_offset') ?? 0)
  }

  private balance(): number {
    return Number(this.getMeta('balance') ?? STARTING_BALANCE)
  }

  private consumer(): ConsumerState {
    const raw = this.getMeta('consumer')
    return raw ? (JSON.parse(raw) as ConsumerState) : emptyConsumer()
  }

  private deliveries(): WebhookDelivery[] {
    return this.sql
      .exec<DeliveryRow>('SELECT * FROM webhook_log ORDER BY n DESC LIMIT 50')
      .toArray()
      .reverse()
      .map((r) => ({
        n: r.n,
        eventId: r.event_id,
        type: r.type as WebhookDelivery['type'],
        chargeId: r.charge_id,
        seq: r.seq,
        outcome: r.outcome as WebhookDelivery['outcome'],
        note: r.note,
        at: r.at,
      }))
  }

  private getMeta(k: string): string | null {
    return this.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', k).toArray()[0]?.v ?? null
  }

  private setMeta(k: string, v: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, v)
  }

  /** Push the idle-cleanup alarm forward. */
  private touch(): void {
    void this.ctx.storage.setAlarm(Date.now() + SESSION_IDLE_MS)
  }
}
