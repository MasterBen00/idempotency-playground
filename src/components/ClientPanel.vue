<script setup lang="ts">
import { computed } from 'vue'
import { CLIENT_TIMEOUT_MS, DROP_HOLD_MS, PAY_AMOUNT, SLOW_DELAY_MS } from '../../shared/api'
import { money, secs } from '../lib/format'
import type { ClientConfig } from '../lib/runner'

const cfg = defineModel<ClientConfig>({ required: true })
defineProps<{ busy: boolean }>()
defineEmits<{ pay: [] }>()

const FAULTS: { value: ClientConfig['fault']; label: string; help: string }[] = [
  { value: 'none', label: 'None', help: 'A healthy network and server.' },
  {
    value: 'drop-after-commit',
    label: 'Drop after commit',
    help: `The server commits the charge, then the connection dies (response held ${secs(DROP_HOLD_MS)}). The client sees a timeout and cannot know money moved.`,
  },
  {
    value: 'error-before-commit',
    label: '500 before commit',
    help: 'The server crashes before its transaction commits. Nothing is charged and the key is released, so a retry is safe even without a key.',
  },
  {
    value: 'slow',
    label: 'Slow server',
    help: `The server takes ${secs(SLOW_DELAY_MS)}. The client gives up at ${secs(CLIENT_TIMEOUT_MS)} and retries while the first request is still running.`,
  },
]
function pickFault(f: ClientConfig['fault']) {
  cfg.value.fault = f
  if (f !== 'none' && cfg.value.faultHits < 1) cfg.value.faultHits = 1
}
const faultHelp = computed(() => FAULTS.find((f) => f.value === cfg.value.fault)?.help)
</script>

<template>
  <section class="card card-glow p-5 sm:p-6" aria-labelledby="client-h">
    <div class="flex items-center justify-between gap-3">
      <h2 id="client-h" class="font-display text-lg font-bold tracking-tight">Client</h2>
      <span class="chip">timeout {{ secs(CLIENT_TIMEOUT_MS) }}</span>
    </div>

    <!-- key toggle -->
    <div class="mt-5 flex items-start justify-between gap-4 rounded-[20px] border p-4" :class="cfg.sendKey ? 'border-ok/40 bg-ok/5' : 'border-line bg-surface-2'">
      <div>
        <p id="key-l" class="font-semibold">Send <code class="font-mono text-[0.85em]">Idempotency-Key</code></p>
        <p class="mt-1 text-xs text-muted">One random key per checkout, reused on every retry and every click.</p>
      </div>
      <button type="button" role="switch" class="toggle mt-0.5" aria-labelledby="key-l" :aria-checked="cfg.sendKey" :disabled="busy" @click="cfg.sendKey = !cfg.sendKey"></button>
    </div>

    <!-- retry policy -->
    <fieldset class="mt-5" :disabled="busy">
      <legend class="eyebrow">Retry policy</legend>
      <label class="mt-3 flex items-center justify-between text-sm">
        <span>Retries</span><span class="font-mono text-muted">{{ cfg.retries }}</span>
      </label>
      <input v-model.number="cfg.retries" type="range" min="0" max="5" class="range mt-1" aria-label="Number of retries" />

      <p class="mt-3 text-sm">Backoff base</p>
      <div class="seg mt-1.5 grid-cols-3">
        <button v-for="ms in [200, 400, 800]" :key="ms" type="button" :aria-pressed="cfg.baseMs === ms" @click="cfg.baseMs = ms">{{ ms }} ms</button>
      </div>

      <div class="mt-3 flex items-center justify-between gap-3">
        <span id="jitter-l" class="text-sm">Jitter <span class="text-xs text-muted">(randomise half the delay)</span></span>
        <button type="button" role="switch" class="toggle" aria-labelledby="jitter-l" :aria-checked="cfg.jitter" @click="cfg.jitter = !cfg.jitter"></button>
      </div>
      <div class="mt-3 flex items-center justify-between gap-3">
        <span id="dbl-l" class="text-sm">Double click <span class="text-xs text-muted">(2 submits, 120 ms apart)</span></span>
        <button type="button" role="switch" class="toggle" aria-labelledby="dbl-l" :aria-checked="cfg.clicks === 2" @click="cfg.clicks = cfg.clicks === 2 ? 1 : 2"></button>
      </div>
    </fieldset>

    <!-- faults -->
    <fieldset class="mt-5" :disabled="busy">
      <legend class="eyebrow">Fault injection</legend>
      <div class="seg mt-3 grid-cols-2">
        <button v-for="f in FAULTS" :key="f.value" type="button" :aria-pressed="cfg.fault === f.value" @click="pickFault(f.value)">{{ f.label }}</button>
      </div>
      <p class="mt-2 min-h-[3.2rem] text-xs leading-relaxed text-muted">{{ faultHelp }}</p>
      <p class="mt-2 text-sm" :class="{ 'opacity-50': cfg.fault === 'none' }">Hits the first</p>
      <div class="seg mt-1.5 grid-cols-3">
        <button
          v-for="n in [1, 2, 3]"
          :key="n"
          type="button"
          :disabled="cfg.fault === 'none'"
          :aria-pressed="cfg.fault !== 'none' && cfg.faultHits === n"
          @click="cfg.faultHits = n"
        >
          {{ n }} attempt{{ n > 1 ? 's' : '' }}
        </button>
      </div>
    </fieldset>

    <button type="button" class="btn btn-primary mt-6 w-full !py-5 font-display !text-xl" :disabled="busy" @click="$emit('pay')">
      {{ busy ? 'Paying…' : `Pay ${money(PAY_AMOUNT)}` }}
    </button>
  </section>
</template>
