<script setup lang="ts">
import type { RunResult } from '../lib/runner'
defineProps<{ result: RunResult }>()
</script>

<template>
  <div
    class="rise rounded-[20px] border px-4 py-3.5 sm:px-5"
    :class="{
      'border-danger/40 bg-danger/10': result.tone === 'bad',
      'border-ok/40 bg-ok/10': result.tone === 'good',
      'border-warn/40 bg-warn/10': result.tone === 'neutral',
    }"
    role="status"
  >
    <p
      class="font-display text-xl font-bold tracking-tight sm:text-2xl"
      :class="{ 'text-danger': result.tone === 'bad', 'text-ok': result.tone === 'good', 'text-warn': result.tone === 'neutral' }"
    >
      {{ result.headline }}
    </p>
    <p class="mt-1 text-sm text-muted">{{ result.sub }}</p>
  </div>
</template>
