<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { RunView, TraceEvent } from '../lib/runner'
import { secs } from '../lib/format'
import ResultBanner from './ResultBanner.vue'

const props = defineProps<{ view: RunView }>()
const scroller = ref<HTMLElement | null>(null)

watch(
  () => props.view.events.length,
  async () => {
    await nextTick()
    const el = scroller.value
    if (el && props.view.running) el.scrollTop = el.scrollHeight
  },
)

const pct = (n: number) => `${(n * 100) / 6}%`
const lo = (e: TraceEvent) => Math.min(e.from, e.to)
const hi = (e: TraceEvent) => Math.max(e.from, e.to)
</script>

<template>
  <section class="card p-4 sm:p-5" :aria-busy="view.running">
    <div class="flex items-center justify-between gap-3">
      <h3 class="eyebrow">{{ view.title }}</h3>
      <span v-if="view.running" class="chip text-cyan"><span class="pulse-dot size-1.5 rounded-full bg-cyan"></span>running</span>
      <span v-else class="chip">{{ view.events.length }} events</span>
    </div>

    <ResultBanner v-if="view.result" :result="view.result" class="mt-3" />

    <div class="mt-4 grid grid-cols-3 gap-1 text-center">
      <div v-for="lane in view.lanes" :key="lane" class="rounded-xl border border-line bg-surface-2 px-1 py-2 font-display text-[0.8rem] font-semibold sm:text-sm">
        {{ lane }}
      </div>
    </div>

    <div ref="scroller" class="seq-lifelines scroll-thin relative mt-1 max-h-[32rem] overflow-y-auto pb-3" role="list" :aria-label="`${view.title}: sequence of messages`">
      <p v-if="!view.events.length" class="py-10 text-center text-sm text-faint">Nothing yet. Press Pay or run a scenario.</p>
      <div v-for="e in view.events" :key="e.id" role="listitem" class="relative pt-3" :class="`tone-${e.tone}`">
        <span class="sr-only">{{ view.lanes[e.from] }}{{ e.from === e.to ? '' : ` to ${view.lanes[e.to]}` }}:</span>

        <!-- self note -->
        <template v-if="e.from === e.to">
          <span class="seq-dot" :style="{ left: pct(e.from * 2 + 1), top: 'calc(0.75rem + 0.55rem)' }"></span>
          <div class="pr-1" :style="{ marginLeft: `calc(${pct(e.from * 2 + 1)} + 12px)` }">
            <p class="font-mono text-[0.72rem] leading-snug font-medium" style="color: var(--tone)">
              {{ e.label }} <span class="text-faint">+{{ secs(e.t) }}</span>
            </p>
            <p v-if="e.detail" class="text-[0.72rem] leading-snug text-muted">{{ e.detail }}</p>
          </div>
        </template>

        <!-- arrow -->
        <template v-else>
          <div class="px-1 text-center" :style="{ marginLeft: pct(lo(e) * 2), width: pct((hi(e) - lo(e) + 1) * 2) }">
            <p class="font-mono text-[0.72rem] leading-snug font-medium" style="color: var(--tone)">{{ e.label }}</p>
            <p class="text-[0.7rem] leading-snug text-muted">
              <span v-if="e.detail">{{ e.detail }} · </span><span class="text-faint">+{{ secs(e.t) }}</span>
            </p>
          </div>
          <div class="relative h-3">
            <div
              class="seq-arrow top-1/2 -translate-y-1/2"
              :class="[e.to > e.from ? 'right draw-right' : 'left draw-left', { dashed: e.dashed }]"
              :style="{ left: pct(lo(e) * 2 + 1), width: pct((hi(e) - lo(e)) * 2) }"
            ></div>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>
