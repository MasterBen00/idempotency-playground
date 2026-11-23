<script setup lang="ts">
import { useId } from 'vue'
const gid = `idem-g-${useId()}`
</script>

<template>
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <linearGradient :id="gid" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#7c6cff" />
        <stop offset=".5" stop-color="#5b8cff" />
        <stop offset="1" stop-color="#22d3ee" />
      </linearGradient>
    </defs>
    <rect width="64" height="64" rx="18" :fill="`url(#${gid})`" />
    <path d="M18 22h20a8 8 0 0 1 0 16H22" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" />
    <path d="M27 31l-6 7 6 7" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="44" cy="46" r="4.5" fill="#fff" />
  </svg>
</template>
