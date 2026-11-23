<script setup lang="ts">
import { computed } from 'vue'
import type { SessionState, WebhookMode } from '../../shared/api'

const props = defineProps<{ state: SessionState | null; busy: boolean }>()
const mode = defineModel<WebhookMode>('mode', { required: true })
const dedupe = defineModel<boolean>('dedupe', { required: true })
defineEmits<{ deliver: [] }>()

const MODES: { value: WebhookMode; label: string; help: string }[] = [
  { value: 'once', label: 'Once', help: 'payment.succeeded is delivered a single time.' },
  { value: 'duplicate', label: 'Duplicate', help: 'Your 200 was lost, so the provider redelivers the same event (same id).' },
  { value: 'out_of_order', label: 'Out of order', help: 'payment.succeeded arrives first; an older payment.processing arrives late from a retry queue.' },
]
const help = computed(() => MODES.find((m) => m.value === mode.value)?.help)
const recent = computed(() => (props.state?.webhooks.deliveries ?? []).slice(-6).reverse())
const hasCharge = computed(() => (props.state?.charges.length ?? 0) > 0)
</script>

<template>
  <section class="card p-5 sm:p-6" aria-labelledby="wh-h">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="wh-h" class="font-display text-lg font-bold tracking-tight">Webhooks <span class="text-sm font-normal text-muted">provider → your server</span></h2>
      <span class="chip">at-least-once</span>
    </div>
    <p class="mt-2 text-sm text-muted">
      Idempotency runs both ways. When the provider calls <em>you</em>, it retries until you answer 200, so your handler must be idempotent too.
    </p>

    <div class="mt-5 grid gap-6 lg:grid-cols-2">
      <div>
        <p class="eyebrow">Delivery</p>
        <div class="seg mt-2 grid-cols-3">
          <button v-for="m in MODES" :key="m.value" type="button" :disabled="busy" :aria-pressed="mode === m.value" @click="mode = m.value">{{ m.label }}</button>
        </div>
        <p class="mt-2 min-h-[2.5rem] text-xs leading-relaxed text-muted">{{ help }}</p>

        <div class="mt-3 flex items-start justify-between gap-4 rounded-[20px] border p-4" :class="dedupe ? 'border-ok/40 bg-ok/5' : 'border-line bg-surface-2'">
          <div>
            <p id="dedupe-l" class="font-semibold">Consumer dedupes by event id</p>
            <p class="mt-1 text-xs text-muted">Remembers processed <code class="font-mono">evt_…</code> ids and ignores events older than what it already applied.</p>
          </div>
          <button type="button" role="switch" class="toggle mt-0.5" aria-labelledby="dedupe-l" :aria-checked="dedupe" :disabled="busy" @click="dedupe = !dedupe"></button>
        </div>

        <button type="button" class="btn btn-primary mt-4 w-full" :disabled="busy" @click="$emit('deliver')">
          {{ hasCharge ? 'Deliver payment.succeeded' : 'Pay $50, then deliver webhook' }}
        </button>
      </div>

      <div class="min-w-0">
        <p class="eyebrow">Orders (consumer state)</p>
        <ul class="mt-2 divide-y divide-line rounded-[18px] border border-line">
          <li v-if="!state?.webhooks.orders.length" class="px-4 py-3 text-sm text-faint">No webhooks processed yet.</li>
          <li v-for="o in state?.webhooks.orders" :key="o.chargeId" class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
            <span class="font-mono text-[0.8rem]">{{ o.chargeId }}</span>
            <span class="flex flex-wrap gap-1.5">
              <span class="chip" :class="o.status === 'paid' ? '!text-ok' : '!text-warn'">{{ o.status }}</span>
              <span class="chip" :class="{ '!text-danger': o.shipments > 1 }">{{ o.shipments }} shipped</span>
              <span class="chip" :class="{ '!text-danger': o.emails > 1 }">{{ o.emails }} emails</span>
            </span>
          </li>
        </ul>
        <p class="eyebrow mt-4">Recent deliveries</p>
        <ul class="mt-2 space-y-1.5 text-xs">
          <li v-if="!recent.length" class="text-faint">—</li>
          <li v-for="d in recent" :key="d.n" class="rounded-xl border border-line px-3 py-2">
            <span class="font-mono">{{ d.type }}</span>
            <span class="ml-1 font-mono text-faint">{{ d.eventId }}</span>
            <span
              class="ml-1 font-medium"
              :class="d.outcome === 'processed' ? 'text-signal' : 'text-cyan'"
            >{{ d.outcome.replace('_', ' ') }}</span>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>
