export function money(cents: number): string {
  const v = cents / 100
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: v % 1 ? 2 : 0 })
}

export function secs(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`
}

export function duration(ms: number): string {
  if (ms <= 0) return 'expired'
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  if (h > 0) return `${h}h ${m}m`
  const s = Math.floor((ms % 60_000) / 1000)
  return m > 0 ? `${m}m ${s}s` : `${s}s`
}

export function shortKey(key: string | null): string {
  if (!key) return '—'
  return key.length > 14 ? `${key.slice(0, 12)}…` : key
}
