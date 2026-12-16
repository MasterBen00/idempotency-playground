<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { SCENARIOS, type Scenario } from '../lib/scenarios'

const route = useRoute()
const scenarios = computed(() => {
  const first = SCENARIOS.find(s => s.id === route.query.scenario)
  return first ? [first, ...SCENARIOS.filter(s => s !== first)] : SCENARIOS
})

defineProps<{ busy: boolean; activeId: string | null }>()
defineEmits<{ run: [scenario: Scenario] }>()
</script>

<template>
  <section aria-labelledby="sc-h">
    <div class="flex flex-wrap items-end justify-between gap-2">
      <div>
        <p class="eyebrow">Guided scenarios</p>
        <h2 id="sc-h" class="font-display mt-1 text-2xl font-bold tracking-tight sm:text-3xl">Break it, then fix it</h2>
      </div>
      <p class="max-w-md text-sm text-muted">Compare each failure with its fix. The shipping crash runs as a local simulation.</p>
    </div>
    <div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <article
        v-for="s in scenarios"
        :key="s.id"
        class="card flex flex-col p-5 transition-colors"
        :class="{ 'card-glow': (activeId ?? route.query.scenario) === s.id }"
      >
        <p class="font-mono text-[0.7rem] text-faint">0{{ SCENARIOS.indexOf(s) + 1 }} · {{ s.tag }}</p>
        <h3 class="mt-1.5 font-display text-lg font-bold tracking-tight">{{ s.title }}</h3>
        <p class="mt-2 flex-1 text-sm leading-relaxed text-muted">{{ s.story }}</p>
        <div class="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="$emit('run', s)">
            <svg viewBox="0 0 24 24" class="size-3.5" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" /></svg>
            {{ activeId === s.id && busy ? 'Running…' : 'Run scenario' }}
          </button>
          <RouterLink class="text-sm text-muted underline underline-offset-4 hover:text-fg" :to="{ query: { scenario: s.id } }" :aria-label="'Permalink for ' + s.title">Permalink</RouterLink>
        </div>
      </article>
    </div>
  </section>
</template>
