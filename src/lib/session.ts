import { SESSION_ID_RE } from '../../shared/api'

const STORAGE_KEY = 'idem-session'

/** URL-safe random id with `bytes` bytes of entropy. */
export function randomId(bytes = 16): string {
  let s = ''
  for (const b of crypto.getRandomValues(new Uint8Array(bytes))) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

let cached: string | null = null

/** The playground session (one Durable Object). Created client-side, remembered when storage allows. */
export function sessionId(): string {
  if (cached) return cached
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && SESSION_ID_RE.test(saved)) return (cached = saved)
  } catch {
    /* storage blocked: fall through to a per-tab session */
  }
  cached = randomId(16)
  try {
    localStorage.setItem(STORAGE_KEY, cached)
  } catch {
    /* private mode */
  }
  return cached
}
