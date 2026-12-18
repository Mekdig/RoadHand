import { supabase } from './supabase'

/** The reset email links back here; this marker tells the app to show "Set a new password". */
const MARK = 'reset'

export function resetRedirectUrl() {
  return `${window.location.origin}/?${MARK}=1`
}

/** Read once at startup, before supabase-js tidies up the address bar. */
export function readResetLinkState(): 'none' | 'ok' | 'expired' {
  const url = new URL(window.location.href)
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
  const fromReset = url.searchParams.get(MARK) === '1' || hash.get('type') === 'recovery'
  if (!fromReset) return 'none'
  if (hash.get('error_code') || hash.get('error') || url.searchParams.get('error_code')) return 'expired'
  return 'ok'
}

export function clearResetMarker() {
  const url = new URL(window.location.href)
  url.searchParams.delete(MARK)
  url.searchParams.delete('error')
  url.searchParams.delete('error_code')
  url.searchParams.delete('error_description')
  url.hash = ''
  window.history.replaceState(null, '', url.pathname + url.search)
}

export async function sendResetEmail(email: string) {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: resetRedirectUrl() })
  if (error) throw error
}

export const MIN_PASSWORD = 8
