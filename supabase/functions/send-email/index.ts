// RoadHand: send a broker email for a load through Resend.
// The Resend key lives only in the RESEND_API_KEY secret, never in the browser.
// Every check runs as the signed-in user, so database rules (RLS) decide what they may send.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i
const MAX_ATTACH_BYTES = 20 * 1024 * 1024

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

  let input: {
    load_id?: string; to?: string; cc_owner?: boolean; subject?: string; body?: string
    doc_ids?: string[]; request_id?: string
  }
  try { input = await req.json() } catch { return json(400, { error: 'Bad request' }) }

  const to = (input.to ?? '').trim()
  const subject = (input.subject ?? '').trim()
  const body = input.body ?? ''
  const docIds = Array.isArray(input.doc_ids) ? input.doc_ids.slice(0, 10) : []
  if (!input.load_id) return json(400, { error: 'Missing load' })
  if (!EMAIL.test(to)) return json(400, { error: 'Please enter one valid "To" email address.' })
  if (!subject || subject.length > 300) return json(400, { error: 'Subject is required (300 characters max).' })
  if (body.length > 50000) return json(400, { error: 'Message is too long.' })

  // The load must be visible to this user, and they must be allowed to edit it
  const { data: load } = await db.from('loads').select('id, org_id, load_no, dispatcher_id').eq('id', input.load_id).maybeSingle()
  if (!load) return json(404, { error: 'Load not found' })
  const { data: canSend } = await db.rpc('can_bill', { d: load.dispatcher_id })
  if (canSend !== true) return json(403, { error: 'Only the load\'s dispatcher, the owner or accounting can email about this load.' })

  const [{ data: settings }, { data: org }, { data: me }, { data: owner }] = await Promise.all([
    db.from('org_settings').select('inbox_email').eq('org_id', load.org_id).maybeSingle(),
    db.from('orgs').select('name').eq('id', load.org_id).maybeSingle(),
    db.from('profiles').select('id, name, role').eq('id', userData.user.id).maybeSingle(),
    db.from('profiles').select('email').eq('org_id', load.org_id).eq('role', 'owner').limit(1).maybeSingle(),
  ])
  const inbox = settings?.inbox_email?.trim().toLowerCase()
  if (!inbox || !EMAIL.test(inbox)) {
    return json(400, { error: 'Set the shared dispatch inbox (for example dispatch@yourcompany.com) in Settings first.' })
  }

  // Attach the chosen load documents (read with the user's own permissions)
  const attachments: { filename: string; content: string }[] = []
  const names: string[] = []
  if (docIds.length) {
    const { data: docs } = await db.from('load_docs').select('id, filename, storage_path').eq('load_id', load.id).in('id', docIds)
    let total = 0
    for (const d of docs ?? []) {
      const { data: file, error } = await db.storage.from('documents').download(d.storage_path)
      if (error || !file) return json(400, { error: `Could not attach ${d.filename}.` })
      total += file.size
      if (total > MAX_ATTACH_BYTES) return json(400, { error: 'Attachments are over 20 MB. Pick fewer documents.' })
      attachments.push({ filename: d.filename, content: encodeBase64(new Uint8Array(await file.arrayBuffer())) })
      names.push(d.filename)
    }
  }

  const fromName = (org?.name ?? 'Dispatch').replace(/["<>\r\n]/g, '').slice(0, 80)
  const cc = input.cc_owner && owner?.email && owner.email.toLowerCase() !== to.toLowerCase() ? [owner.email] : undefined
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
      cc,
      bcc: [inbox], // keeps a copy in the shared Gmail inbox
      reply_to: inbox, // broker replies land in the shared inbox
      subject,
      text: body,
      attachments: attachments.length ? attachments : undefined,
    }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (out as { message?: string }).message ?? `Email service error (${res.status})`
    return json(502, { error: `Email was not sent: ${msg}` })
  }

  // Save it on the load's thread (database rules check permission again)
  const { error: logErr } = await db.from('email_messages').insert({
    org_id: load.org_id,
    load_id: load.id,
    direction: 'out',
    from_addr: inbox,
    to_addr: to,
    cc_owner: !!cc,
    subject,
    body,
    attachments: names,
    sent_by: me?.id ?? userData.user.id,
    is_read: true,
    gmail_message_id: (out as { id?: string }).id ?? null, // Resend message id
  })
  return json(200, { ok: true, id: (out as { id?: string }).id, logged: !logErr })
})
