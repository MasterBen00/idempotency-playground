<script setup lang="ts">
import { computed } from 'vue'
import type { SessionState } from '../../shared/api'
import { duration, money, shortKey } from '../lib/format'

const props = defineProps<{ state: SessionState | null; busy: boolean }>()
defineEmits<{ reset: []; fastForward: [] }>()

const debited = computed(() => (props.state ? props.state.startingBalance - props.state.balance : 0))
const attemptLabel = (a: string | null) => (a ? a.replace(/^[^:]*:/, '') : '—')
</script>

<template>
  <section class="card p-5 sm:p-6" aria-labelledby="ledger-h">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="ledger-h" class="font-display text-lg font-bold tracking-tight">Ledger <span class="text-sm font-normal text-muted">(Durable Object)</span></h2>
      <div class="flex gap-2">
        <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" title="Move this session's clock forward 24 hours" @click="$emit('fastForward')">
          Fast-forward 24 h
        </button>
        <button type="button" class="btn btn-danger btn-sm" :disabled="busy" @click="$emit('reset')">Reset</button>
      </div>
    </div>

    <div v-if="!state" class="py-8 text-center text-sm text-faint">Loading…</div>
    <template v-else>
      <div class="mt-4 grid grid-cols-2 gap-3">
        <div class="rounded-[20px] border border-line bg-surface-2 p-4">
          <p class="eyebrow">Balance</p>
          <p class="mt-1 font-display text-2xl font-bold tabular-nums sm:text-3xl">{{ money(state.balance) }}</p>
          <p class="text-xs text-faint">of {{ money(state.startingBalance) }}</p>
        </div>
        <div class="rounded-[20px] border p-4" :class="state.charges.length > 1 ? 'border-danger/40 bg-danger/5' : 'border-line bg-surface-2'">
          <p class="eyebrow">Debited</p>
          <p class="mt-1 font-display text-2xl font-bold tabular-nums sm:text-3xl" :class="{ 'text-danger': state.charges.length > 1 }">{{ money(debited) }}</p>
          <p class="text-xs text-faint">{{ state.charges.length }} charge{{ state.charges.length === 1 ? '' : 's' }}<span v-if="state.inFlight"> · {{ state.inFlight }} in flight</span></p>
        </div>
      </div>

      <h3 class="eyebrow mt-5">Charges</h3>
      <ul class="mt-2 divide-y divide-line rounded-[18px] border border-line">
        <li v-if="!state.charges.length" class="px-4 py-3 text-sm text-faint">No charges.</li>
        <li v-for="c in state.charges" :key="c.id" class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm">
          <span class="font-mono text-[0.8rem]">{{ c.id }}</span>
          <span class="font-semibold tabular-nums">−{{ money(c.amount) }}</span>
          <span class="w-full text-xs text-muted">by {{ attemptLabel(c.attempt) }} · key {{ shortKey(c.idempotency_key) }}</span>
        </li>
      </ul>

      <div class="mt-5 flex items-baseline justify-between gap-3">
        <h3 class="eyebrow">Idempotency keys</h3>
        <span v-if="state.clockOffsetMs" class="chip">clock +{{ Math.round(state.clockOffsetMs / 3_600_000) }} h</span>
      </div>
      <div class="scroll-thin mt-2 overflow-x-auto rounded-[18px] border border-line">
        <table class="w-full min-w-[26rem] text-left text-xs">
          <thead class="text-faint">
            <tr>
              <th class="px-3 py-2 font-medium">Key</th>
              <th class="px-3 py-2 font-medium">State</th>
              <th class="px-3 py-2 font-medium">Fingerprint</th>
              <th class="px-3 py-2 font-medium">Stored</th>
              <th class="px-3 py-2 font-medium">Expires in</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line font-mono">
            <tr v-if="!state.keys.length">
              <td colspan="5" class="px-3 py-3 font-sans text-faint">No keys stored. Requests without a key leave nothing to replay.</td>
            </tr>
            <tr v-for="k in state.keys" :key="k.key">
              <td class="px-3 py-2" :title="k.key">{{ shortKey(k.key) }}</td>
              <td class="px-3 py-2" :class="k.status === 'completed' ? 'text-ok' : 'text-warn'">{{ k.status }}</td>
              <td class="px-3 py-2 text-muted">{{ k.fingerprint }}</td>
              <td class="px-3 py-2">{{ k.responseStatus ?? '—' }}</td>
              <td class="px-3 py-2 text-muted">{{ duration(k.expiresAt - state.now) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mt-2 text-xs text-muted">
        Keys live 24 h. Fast-forward to watch them expire; after that the same key executes again as a new request.
      </p>
    </template>
  </section>
</template>
