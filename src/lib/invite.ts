import { supabase } from './supabase'

const KEY = 'roadhand.inviteToken'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface InviteInfo {
  carrier_name: string
  invitee_name: string
  email: string
  role: string
  access?: string[] | null
  status: 'Pending' | 'Accepted' | 'Revoked'
  expired: boolean
}

/**
 * Read ?invite=<token> from the URL (and remove it from the address bar), falling back
 * to the token remembered from an earlier visit, e.g. before an email-confirmation round trip.
 */
export function captureInviteToken(): string | null {
  const url = new URL(window.location.href)
  const fromUrl = url.searchParams.get('invite')
  if (fromUrl && UUID_RE.test(fromUrl)) {
    try {
      localStorage.setItem(KEY, fromUrl)
    } catch {
      /* storage unavailable; the URL value still works for this visit */
    }
    url.searchParams.delete('invite')
    window.history.replaceState(null, '', url.toString())
    return fromUrl
  }
  try {
    const saved = localStorage.getItem(KEY)
    return saved && UUID_RE.test(saved) ? saved : null
  } catch {
    return null
  }
}

export function clearInviteToken() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

export function inviteLink(token: string) {
  return `${window.location.origin}${window.location.pathname}?invite=${token}`
}

export async function fetchInvite(token: string): Promise<InviteInfo | null> {
  const { data, error } = await supabase.rpc('get_invite', { p_token: token })
  if (error || !data || (Array.isArray(data) && data.length === 0)) return null
  return (Array.isArray(data) ? data[0] : data) as InviteInfo
}

/** Email an invite link through RoadHand. Returns null when sent, or a reason it couldn't be. */
export async function emailInvite(inviteId: string): Promise<string | null> {
  const { error } = await supabase.functions.invoke('send-invite', {
    body: { invite_id: inviteId, app_url: `${window.location.origin}${window.location.pathname}` },
  })
  if (!error) return null
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    const j = await ctx.json().catch(() => null)
    if (j?.error) return j.error as string
  }
  return error.message
}
