import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

if (!url || !key) {
  throw new Error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY. Copy .env.example to .env.local and fill them in.',
  )
}

/** Fired after this browser changes data, so screens refresh even if the live connection drops. */
export const DATA_CHANGED = 'roadhand:data-changed'

const trackedFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init)
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (method !== 'GET' && method !== 'HEAD' && res.ok && /\/(rest|storage|functions)\/v1\//.test(href)) {
    setTimeout(() => window.dispatchEvent(new Event(DATA_CHANGED)), 0)
  }
  return res
}

export const supabase = createClient(url, key, { global: { fetch: trackedFetch } })

/** Turn a Supabase/Postgres error into a sentence we can show the user. */
export function errorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message)
  }
  return 'Something went wrong.'
}
