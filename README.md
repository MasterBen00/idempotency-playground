# Idempotency Playground

**An interactive demo of why idempotency keys matter.** Press "Pay $50" against a real (fake) payments API, inject faults such as dropped responses, slow servers and double clicks, and watch a live sequence diagram of every attempt, retry, replay and failure. Without a key the result is *"Customer charged 3× — $150"*. With a key it is *"Charged once — $50"*.

Everything (Vue SPA and JSON API) ships as **one Cloudflare Worker**. Each playground session is **one SQLite-backed Durable Object**, so the ledger, the idempotency-key store and the webhook consumer behave like the real thing: strongly consistent and transactional.

| Layer    | Tech |
| -------- | ---- |
| Frontend | Vue 3, vue-router, Vite, TypeScript, Tailwind CSS v4, self-hosted fonts (Fontsource) |
| API      | Hono on Cloudflare Workers (`worker/index.ts`) |
| State    | One Durable Object (SQLite) per session (`worker/playground.ts`) |
| Logic    | Pure, unit-tested modules (`worker/lib/idempotency.ts`, `worker/lib/webhooks.ts`, `shared/backoff.ts`) |
| Abuse    | Workers Rate Limiting binding: 120 writes/minute per IP |

## What it demonstrates

**Server side (Stripe-style idempotency):**

| Situation | Response |
| --- | --- |
| New key | Lock the key (`in_flight`), execute, store the response **in the same transaction** as the charge |
| Same key + same body | Replay the stored response with `Idempotent-Replayed: true` (error responses such as 402 are replayed too) |
| Same key + different body | `422 idempotency_key_reused` (fingerprint = method + path + canonical JSON body) |
| Same key while the first request is still running | `409 idempotency_key_in_use` |
| Crash **before** commit | `500`, nothing written, key released, so the retry runs for real |
| Abandoned lock | Taken over after 30 s |
| Key older than 24 h | Purged. The same key then executes as a new request ("Fast-forward 24 h" in the UI shifts the session clock to show this) |

**Client side:** retries (0–5), exponential backoff with equal jitter, a 1.5 s timeout, a "send Idempotency-Key" toggle (one key per checkout, shared by retries and by both clicks of a double click), and per-request fault injection that hits the first N attempts.

**Faults:** `drop-after-commit` (server commits, then holds the response until the client times out), `error-before-commit` (500), `slow` (2.5 s with the key locked), double click (two submits 120 ms apart), and for webhooks: duplicate delivery and out-of-order delivery.

**Guided scenarios:** *The double click*, *The flaky network*, *The impatient retry* and *The duplicate webhook*. Each one runs twice automatically, first without the fix and then with it, and explains the fix.

## API

All routes are per session: `:sid` is a 16–64 character URL-safe id the browser generates and keeps in `localStorage`.

| Method & path | Description |
| --- | --- |
| `POST /api/s/:sid/charges` | Body `{"amount": 5000, "currency": "usd"}` (cents). Optional `Idempotency-Key` header. Demo-only `X-Simulate-Fault: drop-after-commit \| error-before-commit \| slow` and `X-Client-Attempt` (label stored on the charge). |
| `GET /api/s/:sid/state` | Balance, charges, stored keys, in-flight count, webhook deliveries and orders |
| `POST /api/s/:sid/reset` | Wipe the session back to $1,000 |
| `POST /api/s/:sid/webhooks/deliver` | Body `{"mode": "once" \| "duplicate" \| "out_of_order", "dedupe": boolean}`. The provider delivers `payment.succeeded` (event id `evt_…`) for the latest charge to a consumer that either dedupes by event id (and ignores stale events) or does not. |
| `POST /api/s/:sid/clock/advance` | Demo-only: move the session clock forward (default 24 h) |

POST routes are rate limited per IP; `GET /state` is not, because the UI polls it.

```bash
B=http://localhost:5603/api/s/my_test_session_01
curl -i -X POST $B/charges -H 'Content-Type: application/json' -H 'Idempotency-Key: order-42' -d '{"amount":5000}'
curl -i -X POST $B/charges -H 'Content-Type: application/json' -H 'Idempotency-Key: order-42' -d '{"amount":5000}'   # replayed
curl -i -X POST $B/charges -H 'Content-Type: application/json' -H 'Idempotency-Key: order-42' -d '{"amount":6000}'   # 422
```

## Project layout

```
shared/       api.ts (constants + API types), backoff.ts (retry policy)
worker/       index.ts (Hono routes), playground.ts (Durable Object)
worker/lib/   idempotency.ts, webhooks.ts (pure logic, no Workers runtime)
src/          Vue app: pages/, components/, lib/ (api client, retry runner, scenarios)
test/         Vitest unit tests
```

## Develop

```bash
npm install
npm run dev          # Vite + the Worker in workerd, http://localhost:5173
npm test             # vitest: replay, 422, 409, lock timeout, expiry, webhooks, backoff
npm run build        # vue-tsc -b && vite build
npm run cf-typegen   # regenerate worker-configuration.d.ts after editing wrangler.jsonc
```

## Deploy

1. `npx wrangler login`
2. Check that `ratelimits[0].namespace_id` (`4303`) is unique in your account.
3. `npm run deploy` creates the Durable Object class through the `v1` migration. No other resources and no secrets are needed.
4. Optional: uncomment the `routes` entry in `wrangler.jsonc` for `idempotency.baniamin.com` (the zone must be on the same Cloudflare account), then deploy again.

Sessions that sit idle for 48 hours delete themselves (Durable Object alarm).

## Licence

The code is open source under the [MIT licence](LICENSE).
