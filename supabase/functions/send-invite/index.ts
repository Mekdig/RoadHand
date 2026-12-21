// RoadHand: email an invite link (driver or dispatcher) through Resend.
// Runs as the signed-in user: database rules decide which invites they can send.
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  const resendKey = Deno.env.get('RESEND_API_KEY')
  if (!resendKey) return json(500, { error: 'Email sending is not set up yet.' })

  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return json(401, { error: 'Please sign in again.' })
  const key = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? ''
  const db = createClient(Deno.env.get('SUPABASE_URL')!, key, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  })
  const { data: u, error: uErr } = await db.auth.getUser(auth.slice(7))
  if (uErr || !u.user) return json(401, { error: 'Please sign in again.' })

  let input: { invite_id?: string; app_url?: string }
  try { input = await req.json() } catch { return json(400, { error: 'Bad request' }) }

  let app: URL
  try { app = new URL(input.app_url ?? '') } catch { return json(400, { error: 'Bad app address' }) }
  if (app.protocol !== 'https:' && app.protocol !== 'http:') return json(400, { error: 'Bad app address' })

  // Only invites this user may see (owner, or the person who created it)
  const { data: inv } = await db.from('invites')
    .select('id, org_id, email, name, role, access, token, status, expires_at')
    .eq('id', input.invite_id ?? '').maybeSingle()
  if (!inv) return json(404, { error: 'Invite not found' })
  if (inv.status !== 'Pending' || new Date(inv.expires_at) < new Date()) return json(400, { error: 'This invite is no longer active.' })
  if (!EMAIL.test(inv.email)) return json(400, { error: 'The invite email address is not valid.' })

  const [{ data: settings }, { data: org }, { data: me }] = await Promise.all([
    db.from('org_settings').select('inbox_email').eq('org_id', inv.org_id).maybeSingle(),
    db.from('orgs').select('name').eq('id', inv.org_id).maybeSingle(),
    db.from('profiles').select('name').eq('id', u.user.id).maybeSingle(),
  ])
  const from = settings?.inbox_email?.trim().toLowerCase()
  if (!from || !EMAIL.test(from)) return json(400, { error: 'Set the shared dispatch inbox in Settings to email invites.' })

  const carrier = (org?.name ?? 'your carrier').replace(/[\r\n]/g, ' ').slice(0, 80)
  const inviter = (me?.name ?? 'Your team').replace(/[\r\n]/g, ' ').slice(0, 80)
  const link = `${app.origin}${app.pathname}?invite=${inv.token}`
  const expires = new Date(inv.expires_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
  const isDriver = inv.role === 'driver'
  const access: string[] = inv.access ?? []
  const roleName = inv.role === 'staff'
    ? access.map((x: string) => x[0].toUpperCase() + x.slice(1)).join(' + ') || 'team member'
    : inv.role
  const what = isDriver
    ? 'You will use the RoadHand driver app on your phone to see your loads, send documents and message dispatch.'
    : inv.role === 'staff'
      ? `You will work on ${access.includes('accounting') && access.includes('safety') ? 'invoices, factoring, collections and safety compliance' : access.includes('accounting') ? 'invoices, factoring and collections' : 'safety compliance and driver records'} in RoadHand.`
      : 'You will manage loads, drivers, documents and broker emails in RoadHand.'
  const how = isDriver
    ? 'Open the link on your phone and create your account with this email address.'
    : 'Open the link and create your account with this email address.'
  const subject = `${inviter} invited you to ${carrier} on RoadHand`
  const text = `Hi ${inv.name},\n\n${inviter} invited you to join ${carrier} on RoadHand as ${/^[aeiou]/i.test(roleName) ? 'an' : 'a'} ${roleName}.\n${what}\n\n${how}\n${link}\n\nThis link expires ${expires}. If you weren't expecting this, you can ignore it.`
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222;max-width:520px">
<p>Hi ${esc(inv.name)},</p>
<p><b>${esc(inviter)}</b> invited you to join <b>${esc(carrier)}</b> on RoadHand as ${/^[aeiou]/i.test(roleName) ? 'an' : 'a'} <b>${esc(roleName)}</b>.</p>
<p>${esc(what)}</p>
<p>${esc(how)}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#7A1428;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">Create my ${esc(isDriver ? 'driver' : roleName)} account</a></p>
<p style="color:#666;font-size:13px">Or copy this link: ${esc(link)}<br>It expires ${esc(expires)}. If you weren't expecting this, you can ignore it.</p></div>`

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `invite-${inv.id}-${Math.floor(Date.now() / 60000)}` },
    body: JSON.stringify({ from: `${carrier.replace(/["<>]/g, '')} <${from}>`, to: [inv.email], reply_to: from, subject, text, html }),
  })
  if (!res.ok) {
    const out = await res.json().catch(() => ({}))
    return json(502, { error: `Invite email was not sent: ${(out as { message?: string }).message ?? res.status}` })
  }
  return json(200, { ok: true })
})
