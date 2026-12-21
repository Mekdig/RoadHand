// RoadHand: email a driver their settlement (pay statement PDF), or the truck owner their owner statement,
// through Resend. The recipient is always the saved email (driver profile, or truck owner in the driver's
// pay setup), never one typed in the browser.
// Every check runs as the signed-in user, so database rules (RLS) decide what they may read.
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i
const MAX_PDF_B64 = 7_000_000 // about 5 MB
const clean = (s: string, n: number) => s.replace(/[\r\n]+/g, ' ').replace(/["<>]/g, '').trim().slice(0, n)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })

  const resendKey = Deno.env.get('RESEND_API_KEY')
  if (!resendKey) return json(500, { error: 'Email sending is not set up yet (RESEND_API_KEY secret is missing).' })

  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return json(401, { error: 'Please sign in again.' })
  const key = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? ''
  const db = createClient(Deno.env.get('SUPABASE_URL')!, key, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  })
  const { data: userData, error: userErr } = await db.auth.getUser(auth.slice(7))
  if (userErr || !userData.user) return json(401, { error: 'Please sign in again.' })

  let input: { settlement_id?: string; pdf_base64?: string; message?: string; request_id?: string; to_owner?: boolean }
  try { input = await req.json() } catch { return json(400, { error: 'Bad request' }) }
  const pdf = input.pdf_base64 ?? ''
  const message = (input.message ?? '').slice(0, 5000)
  if (!input.settlement_id) return json(400, { error: 'Missing settlement' })
  if (!pdf.startsWith('JVBER') || pdf.length > MAX_PDF_B64) return json(400, { error: 'The settlement PDF is missing or too large.' })

  const { data: ok } = await db.rpc('has_access', { a: 'accounting' })
  if (ok !== true) return json(403, { error: 'Only the owner and Accounting can email settlements.' })

  const { data: st } = await db
    .from('settlements')
    .select('id, org_id, driver_id, number, status, period_start, period_end, net, truck')
    .eq('id', input.settlement_id)
    .maybeSingle()
  if (!st) return json(404, { error: 'Settlement not found' })
  if (st.status !== 'Issued' && st.status !== 'Paid') return json(400, { error: 'Issue the settlement before emailing it.' })

  const { data: driver } = await db.from('drivers').select('name, email').eq('id', st.driver_id).maybeSingle()
  const toOwner = input.to_owner === true
  let to = (driver?.email ?? '').trim().toLowerCase()
  let ownerName = ''
  if (toOwner) {
    const { data: pay } = await db.from('driver_pay').select('truck_owner_name, truck_owner_email').eq('driver_id', st.driver_id).maybeSingle()
    to = (pay?.truck_owner_email ?? '').trim().toLowerCase()
    ownerName = pay?.truck_owner_name ?? ''
    if (!EMAIL.test(to)) return json(400, { error: `Add the truck owner's email in ${driver?.name ?? 'the driver'}'s pay setup first.` })
  } else if (!EMAIL.test(to)) {
    return json(400, { error: `Add an email for ${driver?.name ?? 'this driver'} on the Drivers page first.` })
  }

  const [{ data: settings }, { data: org }] = await Promise.all([
    db.from('org_settings').select('inbox_email').eq('org_id', st.org_id).maybeSingle(),
    db.from('orgs').select('name').eq('id', st.org_id).maybeSingle(),
  ])
  const inbox = settings?.inbox_email?.trim().toLowerCase()
  if (!inbox || !EMAIL.test(inbox)) {
    return json(400, { error: 'Set the shared company inbox (for example dispatch@yourcompany.com) in Settings first.' })
  }

  const fromName = clean(org?.name ?? 'Accounting', 80)
  const day = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  }
  const period = `${day(st.period_start)} – ${day(st.period_end)}`
  const money = (n: number) => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  const truck = st.truck ? ` · truck ${clean(st.truck, 40)}` : ''
  const subject = toOwner ? `Owner statement ${st.number}${truck} · ${period}` : `Your settlement ${st.number} · ${period}`
  const text = toOwner
    ? `Hello ${clean(ownerName, 80)},\n\n` +
      `Your owner statement${truck} for ${period} (driver ${clean(driver?.name ?? '', 80)}) is attached.\n` +
      (message.trim() ? `\n${message.trim()}\n` : '') +
      `\nThank you,\n${fromName} Accounting`
    : `Hello ${clean(driver?.name ?? '', 80)},\n\n` +
      `Your settlement ${st.number} for ${period} is attached. Net pay: ${money(st.net)}.\n` +
      (message.trim() ? `\n${message.trim()}\n` : '') +
      `\nYou can also see it in the RoadHand driver app under Pay.\n\nThank you,\n${fromName} Accounting`

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json',
      ...(input.request_id ? { 'Idempotency-Key': String(input.request_id).slice(0, 100) } : {}),
    },
    body: JSON.stringify({
      from: `${fromName} <${inbox}>`,
      to: [to],
      bcc: [inbox], // a copy for the office
      reply_to: inbox,
      subject,
      text,
      attachments: [{ filename: `${toOwner ? 'Owner statement' : 'Settlement'} ${clean(st.number, 30)}.pdf`, content: pdf }],
    }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (out as { message?: string }).message ?? `Email service error (${res.status})`
    return json(502, { error: `Email was not sent: ${msg}` })
  }

  const now = new Date().toISOString()
  await db.from('settlements').update(toOwner ? { owner_emailed_at: now, owner_emailed_to: to } : { emailed_at: now, emailed_to: to }).eq('id', st.id)
  await db.from('audit_log').insert({
    org_id: st.org_id,
    actor: userData.user.id,
    action: `Emailed ${toOwner ? 'owner statement' : 'settlement'} ${st.number} to ${to}`,
  })
  return json(200, { ok: true, to })
})
