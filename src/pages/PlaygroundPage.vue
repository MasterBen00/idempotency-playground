<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue'
import { PAY_AMOUNT, type SessionState, type WebhookMode } from '../../shared/api'
import ClientPanel from '../components/ClientPanel.vue'
import LedgerPanel from '../components/LedgerPanel.vue'
import RulesExplainer from '../components/RulesExplainer.vue'
import ScenarioCards from '../components/ScenarioCards.vue'
import SequenceDiagram from '../components/SequenceDiagram.vue'
import WebhookPanel from '../components/WebhookPanel.vue'
import { advanceClock, getState, resetSession } from '../lib/api'
import { money } from '../lib/format'
import { DEFAULT_CONFIG, runPayment, runWebhook, type ClientConfig, type RunView } from '../lib/runner'
import type { Scenario } from '../lib/scenarios'
import { simulateShippingCrash } from '../lib/shipping'

const PAY_LANES: RunView['lanes'] = ['Client', 'API', 'Ledger']
const WEBHOOK_LANES: RunView['lanes'] = ['Provider', 'Consumer', 'Orders DB']
const SHIPPING_LANES: RunView['lanes'] = ['Order worker', 'Orders DB', 'Shipping service']

const cfg = ref<ClientConfig>({ ...DEFAULT_CONFIG })
const state = ref<SessionState | null>(null)
const runs = ref<RunView[]>([])
const busy = ref(false)
const error = ref<string | null>(null)
const active = ref<Scenario | null>(null)
const whMode = ref<WebhookMode>('duplicate')
const whDedupe = ref(false)
const results = ref<HTMLElement | null>(null)

const onState = (s: SessionState) => (state.value = s)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
let viewSeq = 0

function addView(title: string, lanes: RunView['lanes']): RunView {
  const v = reactive<RunView>({ id: `v${++viewSeq}`, title, lanes, events: [], running: true, result: null })
  runs.value.push(v)
  return v
}

async function guard(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await fn()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    for (const r of runs.value) r.running = false
  } finally {
    busy.value = false
  }
}

async function showResults() {
  await nextTick()
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  results.value?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

const pay = () =>
  guard(async () => {
    active.value = null
    runs.value = []
    const v = addView(`Pay ${money(PAY_AMOUNT)} · ${cfg.value.sendKey ? 'with Idempotency-Key' : 'no Idempotency-Key'}`, PAY_LANES)
    await runPayment({ ...cfg.value }, v, onState)
  })

const runScenario = (s: Scenario) =>
  guard(async () => {
    active.value = s
    runs.value = []
    void showResults()
    if (s.config) {
      for (const sendKey of [false, true]) {
        cfg.value = { ...s.config, sendKey }
        state.value = await resetSession()
        const v = addView(sendKey ? 'Run 2 · with Idempotency-Key' : 'Run 1 · without Idempotency-Key', PAY_LANES)
        await runPayment({ ...cfg.value }, v, onState)
        if (!sendKey) await sleep(700)
      }
    } else if (s.shippingCrash) {
      for (const mode of ['naive', 'outbox'] as const) {
        const guarded = mode === 'outbox'
        const view = addView(guarded ? 'Run 2 · outbox and stable shipment key' : 'Run 1 · naive shipment', SHIPPING_LANES)
        const run = simulateShippingCrash(mode)
        view.events = run.events
        view.result = {
          tone: guarded ? 'good' : 'bad',
          headline: `${run.shipments} shipment${run.shipments === 1 ? '' : 's'} created`,
          sub: guarded ? 'The retry returned the original shipment.' : 'The same order shipped twice.',
        }
        view.running = false
      }
    } else if (s.webhook) {
      whMode.value = s.webhook
      for (const dedupe of [false, true]) {
        whDedupe.value = dedupe
        state.value = await resetSession()
        const v = addView(dedupe ? 'Run 2 · consumer dedupes by event id' : 'Run 1 · naive consumer', WEBHOOK_LANES)
        await runWebhook(s.webhook, dedupe, v, onState, true)
        if (!dedupe) await sleep(700)
      }
    }
  })

const deliver = () =>
  guard(async () => {
    active.value = null
    runs.value = []
    void showResults()
    const v = addView(`Webhook · ${whMode.value.replace(/_/g, ' ')} · ${whDedupe.value ? 'deduping' : 'naive'} consumer`, WEBHOOK_LANES)
    await runWebhook(whMode.value, whDedupe.value, v, onState, !state.value?.charges.length)
  })

const reset = () =>
  guard(async () => {
    state.value = await resetSession()
    runs.value = []
    active.value = null
  })

const fastForward = () =>
  guard(async () => {
    state.value = await advanceClock(24 * 60 * 60 * 1000)
  })

function downloadTrace() {
  const trace = {
    scenario: active.value?.id ?? null,
    runs: runs.value.map(({ title, lanes, events, result }) => ({ title, lanes, events, result })),
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(trace, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `idempotency-${active.value?.id ?? 'trace'}.json`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

onMounted(() => guard(async () => void (state.value = await getState())))

const emptyView: RunView = { id: 'empty', title: 'Sequence', lanes: PAY_LANES, events: [], running: false, result: null }
</script>

<template>
  <div>
    <section class="rise pt-4 pb-10 sm:pt-8 sm:pb-14">
      <p class="eyebrow">A real fake-payments API, running in a Durable Object</p>
      <h1 class="font-display mt-3 max-w-3xl text-[2.35rem] leading-[1.02] font-extrabold tracking-tight sm:text-6xl">
        Retries are inevitable. <span class="text-gradient">Double charges aren't.</span>
      </h1>
      <p class="mt-5 max-w-2xl text-base text-muted sm:text-lg">
        Networks drop responses after the server has already moved the money. Clients retry. Customers double-click.
        Turn the faults on, press Pay, and watch every attempt hit the ledger. Then send an
        <code class="font-mono text-[0.9em] text-fg">Idempotency-Key</code> and watch the same chaos charge exactly once.
      </p>
    </section>

    <ScenarioCards :busy="busy" :active-id="active?.id ?? null" @run="runScenario" />

    <div class="mt-10 grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div>
        <ClientPanel v-model="cfg" :busy="busy" @pay="pay" />
      </div>

      <div ref="results" class="min-w-0 scroll-mt-4 space-y-5">
        <div v-if="active" class="card rise p-5 sm:p-6">
          <p class="eyebrow">Scenario · {{ active.title }}</p>
          <p class="mt-2 text-sm leading-relaxed">{{ active.story }}</p>
          <div v-if="runs.length === 2 && runs.every(run => run.result)" aria-live="polite" class="mt-4 grid gap-3 sm:grid-cols-2">
            <div v-for="run in runs" :key="run.id" class="rounded-xl border border-line p-3">
              <p class="text-xs text-muted">{{ run.title }}</p>
              <p class="mt-1 font-display text-lg font-bold">{{ run.result?.headline }}</p>
            </div>
          </div>
          <p class="mt-3 rounded-2xl border border-ok/30 bg-ok/5 p-3 text-sm leading-relaxed">
            <span class="font-semibold text-ok">The fix: </span>{{ active.fix }}
          </p>
        </div>

        <p v-if="error" role="alert" class="rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">{{ error }}</p>

        <div v-if="!busy && !error && runs.length && runs.every(run => run.result)" class="flex justify-end">
          <button type="button" class="btn btn-ghost btn-sm" @click="downloadTrace">Download trace JSON</button>
        </div>
        <SequenceDiagram v-for="v in runs" :key="v.id" :view="v" />
        <SequenceDiagram v-if="!runs.length" :view="emptyView" />

        <LedgerPanel :state="state" :busy="busy" @reset="reset" @fast-forward="fastForward" />
      </div>
    </div>

    <WebhookPanel v-model:mode="whMode" v-model:dedupe="whDedupe" class="mt-10" :state="state" :busy="busy" @deliver="deliver" />

    <RulesExplainer class="mt-14" />
  </div>
</template>
