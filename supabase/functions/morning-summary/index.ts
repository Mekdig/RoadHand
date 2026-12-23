// RoadHand: the morning "Today" email — who needs a load, who is on route, who delivers today.
// Two ways in:
//  - pg_cron calls it every hour with the private x-cron-secret header; it emails everyone whose chosen hour it is
//    (in their time zone) and who hasn't had today's email yet.
//  - a signed-in owner or dispatcher calls it with { "test": true } to get the email right now.
// Owners see all drivers; dispatchers only their own. The email goes only to the person's own sign-in email.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { buildToday, localNow, type TodayBoard, type TodayItem } from '../_shared/today.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const clean = (s: string, n: number) => s.replace(/[\r\n]+/g, ' ').replace(/["<>]/g, '').trim().slice(0, n)

interface Person {
  id: string
  org_id: string
  role: string
  name: string
  email: string | null
  tz: string
}

async function boardFor(admin: SupabaseClient, p: Person) {
  const now = localNow(p.tz)
  let dq = admin.from('drivers').select('id,name,truck,status,dispatcher_id').eq('org_id', p.org_id).eq('status', 'Active')
  if (p.role !== 'owner') dq = dq.eq('dispatcher_id', p.id)
  const { data: drivers } = await dq
  const ids = (drivers ?? []).map((d) => d.id)
  if (ids.length === 0) return { board: { needs: [], route: [], delivering: [], off: [] } as TodayBoard, now }
  const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)
  const [{ data: loads }, { data: off }] = await Promise.all([
    admin
      .from('loads')
      .select('id,load_no,driver_id,status,origin,dest,pickup_date,pickup_time,delivery_date,delivery_time')
      .in('driver_id', ids)
      .or(`status.neq.Empty,delivery_date.gte.${since}`),
    admin.from('driver_time_off').select('driver_id,start_date,end_date,kind').in('driver_id', ids).gte('end_date', now.date),
  ])
  return { board: buildToday(drivers ?? [], loads ?? [], off ?? [], now.date, now.minutes), now }
}

const COLORS: Record<string, [string, string]> = {
  red: ['#b42318', '#fde8e6'],
  amber: ['#a65a00', '#fdf1e0'],
  blue: ['#2f5fd0', '#e9effc'],
  green: ['#1f7a4d', '#e6f4ec'],
  gray: ['#6d6467', '#f3eef0'],
}
function section(title: string, dot: string, items: TodayItem[], empty: string) {
  const rows = items.length
    ? items
        .map((i) => {
          const [fg, bg] = COLORS[i.tone]
          return `<tr><td style="padding:9px 0;border-top:1px solid #eee5e8;font:14px/1.35 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1d1a1b">
            <b>${esc(i.driver.name)}</b>${i.driver.truck ? ` <span style="font-size:11px;font-weight:700;border:1px solid #e8e0e2;background:#f8f4f5;border-radius:5px;padding:0 5px">${esc(i.driver.truck)}</span>` : ''}
            <div style="color:#6d6467;font-size:13px">${esc(i.where)} · ${esc(i.note)}</div></td>
            <td align="right" style="padding:9px 0;border-top:1px solid #eee5e8;white-space:nowrap"><span style="font:700 11px -apple-system,Segoe UI,Arial,sans-serif;color:${fg};background:${bg};border-radius:7px;padding:3px 8px">${esc(i.tag)}</span></td></tr>`
        })
        .join('')
    : `<tr><td style="padding:9px 0;border-top:1px solid #eee5e8;color:#6d6467;font:13px -apple-system,Segoe UI,Arial,sans-serif">${esc(empty)}</td></tr>`
  return `<tr><td colspan="2" style="padding:18px 0 4px;font:700 15px -apple-system,Segoe UI,Arial,sans-serif;color:#1d1a1b">
    <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${dot};margin-right:6px"></span>${esc(title)}
    <span style="font-size:12px;color:#6d6467;font-weight:600">&nbsp;${items.length}</span></td></tr>${rows}`
}

function emailFor(p: Person, board: TodayBoard, date: string, orgName: string) {
  const day = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const subject = `Today: ${board.needs.length} need a load · ${board.route.length} on route · ${board.delivering.length} delivering`
  const line = (i: TodayItem) => `- ${i.driver.name}${i.driver.truck ? ` (${i.driver.truck})` : ''}: ${i.where} · ${i.note} [${i.tag}]`
  const block = (t: string, xs: TodayItem[]) => `${t} (${xs.length})\n${xs.length ? xs.map(line).join('\n') : '- none'}\n`
  const text =
    `${orgName} · ${day}\n\n` +
    block('NEEDS A LOAD', board.needs) + '\n' +
    block('ON ROUTE', board.route) + '\n' +
    block('DELIVERING TODAY', board.delivering) +
    (board.off.length ? '\n' + block('HOME TIME', board.off) : '') +
    `\n${p.role === 'owner' ? 'All drivers.' : 'Your drivers.'} Change or stop this email on the Today page in RoadHand.`
  const chip = (n: number, label: string, fg: string, bg: string) =>
    `<td style="padding:0 6px 0 0"><div style="background:${bg};color:${fg};border-radius:12px;padding:10px 12px;font:700 12px -apple-system,Segoe UI,Arial,sans-serif"><div style="font-size:24px;line-height:1">${n}</div>${label}</div></td>`
  const html = `<!doctype html><html><body style="margin:0;background:#f6f1f3;padding:20px 10px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:22px 22px 18px">
  <tr><td colspan="2" style="font:600 12px -apple-system,Segoe UI,Arial,sans-serif;color:#6d6467">${esc(orgName)} · ${esc(day)}</td></tr>
  <tr><td colspan="2" style="font:800 26px -apple-system,Segoe UI,Arial,sans-serif;color:#1d1a1b;padding:2px 0 12px">Today</td></tr>
  <tr><td colspan="2"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
    ${chip(board.needs.length, 'Need a load', '#b42318', '#fde8e6')}${chip(board.route.length, 'On route', '#2f5fd0', '#e9effc')}${chip(board.delivering.length, 'Delivering', '#a65a00', '#fdf1e0')}
  </tr></table></td></tr>
  ${section('Needs a load', '#b42318', board.needs, 'Everyone has a load.')}
  ${section('On route', '#2f5fd0', board.route, 'Nobody on route.')}
  ${section('Delivering today', '#a65a00', board.delivering, 'No deliveries today.')}
  ${board.off.length ? section('Home time', '#9a9196', board.off, '') : ''}
  <tr><td colspan="2" style="padding-top:18px;font:12px -apple-system,Segoe UI,Arial,sans-serif;color:#8a8086">${p.role === 'owner' ? 'All drivers.' : 'Your drivers.'} Change or stop this email on the Today page in RoadHand.</td></tr>
  </table></body></html>`
  return { subject, text, html }
}

async function sendTo(admin: SupabaseClient, resendKey: string, p: Person) {
  if (!p.email || !EMAIL.test(p.email)) return `No email on ${p.name}'s profile.`
  const [{ data: settings }, { data: org }] = await Promise.all([
    admin.from('org_settings').select('inbox_email').eq('org_id', p.org_id).maybeSingle(),
    admin.from('orgs').select('name').eq('id', p.org_id).maybeSingle(),
  ])
  const inbox = settings?.inbox_email?.trim().toLowerCase()
  if (!inbox || !EMAIL.test(inbox)) return 'Set the shared company inbox in Settings first.'
  const { board, now } = await boardFor(admin, p)
  const orgName = clean(org?.name ?? 'RoadHand', 80)
  const mail = emailFor(p, board, now.date, orgName)
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `today-${p.id}-${now.date}-${now.hour}` },
    body: JSON.stringify({ from: `${orgName} RoadHand <${inbox}>`, to: [p.email], subject: mail.subject, text: mail.text, html: mail.html }),
  })
  if (!res.ok) {
    const out = (await res.json().catch(() => ({}))) as { message?: string }
    return `Email was not sent: ${out.message ?? res.status}`
  }
  return null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  const resendKey = Deno.env.get('RESEND_API_KEY')
  if (!resendKey) return json(500, { error: 'Email sending is not set up yet (RESEND_API_KEY secret is missing).' })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  // 1) Hourly run from pg_cron
  const secret = req.headers.get('x-cron-secret')
  if (secret) {
    const { data: ok } = await admin.rpc('cron_secret_ok', { p: secret })
    if (ok !== true) return json(401, { error: 'Not allowed' })
    const { data: prefs } = await admin.from('notification_prefs').select('profile_id,org_id,send_hour,tz,last_sent_on').eq('morning_email', true)
    const results: string[] = []
    for (const pr of prefs ?? []) {
      const now = localNow(pr.tz)
      if (now.hour !== pr.send_hour || pr.last_sent_on === now.date) continue
      const { data: prof } = await admin.from('profiles').select('id,org_id,role,name,email').eq('id', pr.profile_id).maybeSingle()
      if (!prof || prof.org_id !== pr.org_id || (prof.role !== 'owner' && prof.role !== 'dispatcher')) continue
      // Mark first, so a slow or repeated run never sends twice
      await admin.from('notification_prefs').update({ last_sent_on: now.date }).eq('profile_id', pr.profile_id)
      const email = prof.email ?? (await admin.auth.admin.getUserById(prof.id)).data.user?.email ?? null
      const err = await sendTo(admin, resendKey, { ...prof, email, tz: pr.tz })
      results.push(err ? `${prof.id}: ${err}` : `${prof.id}: sent`)
    }
    return json(200, { ok: true, results })
  }

  // 2) "Send me a test" from the app
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return json(401, { error: 'Please sign in again.' })
  const { data: u, error: ue } = await admin.auth.getUser(auth.slice(7))
  if (ue || !u.user) return json(401, { error: 'Please sign in again.' })
  const { data: prof } = await admin.from('profiles').select('id,org_id,role,name,email').eq('id', u.user.id).maybeSingle()
  if (!prof || (prof.role !== 'owner' && prof.role !== 'dispatcher')) return json(403, { error: 'Only the owner and dispatchers get the morning summary.' })
  const { data: pr } = await admin.from('notification_prefs').select('tz').eq('profile_id', prof.id).maybeSingle()
  const err = await sendTo(admin, resendKey, { ...prof, email: prof.email ?? u.user.email ?? null, tz: pr?.tz ?? 'America/Chicago' })
  if (err) return json(400, { error: err })
  return json(200, { ok: true, to: prof.email ?? u.user.email })
})
