<script setup lang="ts">
import { SCENARIOS, type Scenario } from '../lib/scenarios'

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
        v-for="(s, i) in SCENARIOS"
        :key="s.id"
        class="card flex flex-col p-5 transition-colors"
        :class="{ 'card-glow': activeId === s.id }"
      >
        <p class="font-mono text-[0.7rem] text-faint">0{{ i + 1 }} · {{ s.tag }}</p>
        <h3 class="mt-1.5 font-display text-lg font-bold tracking-tight">{{ s.title }}</h3>
        <p class="mt-2 flex-1 text-sm leading-relaxed text-muted">{{ s.story }}</p>
        <button type="button" class="btn btn-ghost btn-sm mt-4 self-start" :disabled="busy" @click="$emit('run', s)">
          <svg viewBox="0 0 24 24" class="size-3.5" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" /></svg>
          {{ activeId === s.id && busy ? 'Running…' : 'Run scenario' }}
        </button>
      </article>
    </div>
  </section>
</template>
