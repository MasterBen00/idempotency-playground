<script setup lang="ts">
const RULES = [
  {
    code: '201 + Idempotent-Replayed',
    title: 'Same key, same body → replay',
    body: 'The server stores the first response next to the key. Every retry gets that exact response back (even a 402) and nothing executes twice.',
    tone: 'text-cyan',
  },
  {
    code: '422',
    title: 'Same key, different body → reject',
    body: 'A key names one operation. Reusing it for $60 after $50 is a client bug, so the server compares a fingerprint of method, path and canonical body and refuses.',
    tone: 'text-danger',
  },
  {
    code: '409',
    title: 'Key still in flight → conflict',
    body: 'The first request holds a lock on the key until it commits. A concurrent retry is told to back off and try again, instead of running in parallel.',
    tone: 'text-warn',
  },
  {
    code: '24 h',
    title: 'Keys expire',
    body: 'Stored keys are purged after 24 hours (Stripe does the same). Retries happen in seconds or minutes, so a day is plenty, and storage stays bounded.',
    tone: 'text-signal',
  },
  {
    code: '500',
    title: 'Failed before commit → key released',
    body: 'If the server crashes before its transaction commits, nothing happened, so the lock is dropped and the retry runs for real. Abandoned locks also time out after 30 s.',
    tone: 'text-warn',
  },
  {
    code: 'ACID',
    title: 'Charge and stored response commit together',
    body: 'Debit, charge row and saved response are written in one SQLite transaction inside the Durable Object. There is no moment where money moved but the key forgot.',
    tone: 'text-ok',
  },
]
</script>

<template>
  <section aria-labelledby="rules-h">
    <p class="eyebrow">How the server handles a key</p>
    <h2 id="rules-h" class="font-display mt-1 text-2xl font-bold tracking-tight sm:text-3xl">Six rules, all running in this Worker</h2>
    <div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <article v-for="r in RULES" :key="r.title" class="card p-5">
        <p class="font-mono text-sm font-semibold" :class="r.tone">{{ r.code }}</p>
        <h3 class="mt-1 font-display text-base font-bold">{{ r.title }}</h3>
        <p class="mt-2 text-sm leading-relaxed text-muted">{{ r.body }}</p>
      </article>
    </div>
  </section>
</template>
