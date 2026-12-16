<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router'
import LogoMark from './components/LogoMark.vue'
import ThemeToggle from './components/ThemeToggle.vue'
</script>

<template>
  <div class="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-4 sm:px-6">
    <header class="flex items-center justify-between gap-3 py-5 sm:py-7">
      <RouterLink to="/" class="group flex min-w-0 items-center gap-2.5" aria-label="Idempotency Playground home">
        <LogoMark class="size-9 shrink-0 transition-transform duration-300 group-hover:-rotate-6" />
        <span class="font-display text-base leading-tight min-[380px]:text-[1.2rem] font-bold tracking-tight sm:text-[1.35rem]">Idempotency Playground</span>
        <span class="chip ml-1 hidden md:inline-flex">fake money · real server</span>
      </RouterLink>
      <ThemeToggle />
    </header>

    <main class="flex-1 pb-16">
      <RouterView v-slot="{ Component }">
        <component :is="Component" />
      </RouterView>
    </main>

    <footer class="flex flex-col items-center justify-between gap-3 border-t border-line py-8 text-sm text-muted sm:flex-row">
      <p>
        Made by
        <a href="https://baniamin.com" class="font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-signal">Baniamin Shams</a>
      </p>
      <p class="eyebrow text-center !tracking-[0.12em]">Vue · Hono · one Durable Object per session</p>
    </footer>
  </div>
</template>
