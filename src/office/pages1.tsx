import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { supabase, errorMessage } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { fmtDateTime, inRange, type DateRange } from '../lib/format'
import { openDoc, uploadLoadDoc } from '../lib/docs'
import { emailInvite, inviteLink } from '../lib/invite'
import { GUESS_LABELS, parseRateCon, pdfLines, type RateConGuess } from '../lib/ratecon'
import {
  LOAD_FLOW,
  type Driver,
  type DriverRequest,
  type EmailMessage,
  type Load,
  type LoadDoc,
  type LoadStatus,
} from '../lib/types'
import { Empty, Modal, PageHead, RangeBar } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { PayFields, payDraftFrom, payLabel, payRow, type PayDraft } from './Settlements'
import type { DriverPay } from '../lib/types'
import { ExpiryPill, useComplianceAlerts } from './Compliance'
import { WARN_DAYS, expiryState } from '../lib/compliance'
import { parseRate, saveLoadRate } from '../lib/rates'
import { money } from '../lib/invoicePdf'
import {
  EmailComposer,
  LoadDetail,
  LoadFields,
  RateField,
  LoadTable,
  NewLoadModal,
  cleanDraft,
  emptyDraft,
  useScopedLoads,
  useStatusCounts,
  type LoadDraft,
} from './loads'


const ALL: DateRange = { preset: 'all', from: '', to: '' }

function whose(scope: string | null, isOwner: boolean, nameOf: (id: string) => string, viewAs: string | null) {
  if (viewAs) return `${nameOf(viewAs)}'s`
  return isOwner && !scope ? 'All dispatchers’' : 'Your'
}

/* ---------------- Status monitor ---------------- */
export function StatusMonitor({ go }: { go: (page: string) => void }) {
  const { isOwner, scope, nameOf, viewAs } = useOffice()
  const { loads } = useScopedLoads()
  const [range, setRange] = useState<DateRange>(ALL)
  const [filter, setFilter] = useState<LoadStatus | 'All'>('All')
  const [open, setOpen] = useState<Load | null>(null)
  const ranged = loads.filter((l) => inRange(l.pickup_date, range))
  const counts = useStatusCounts(ranged)
  const { rows: reqs } = useLive<DriverRequest>(['requests'], () =>
    supabase.from('requests').select('*').eq('status', 'Pending'),
  )
  const loadIds = new Set(loads.map((l) => l.id))
  const pending = reqs.filter((r) => loadIds.has(r.load_id))
  const shown = ranged.filter((l) => filter === 'All' || l.status === filter)
  const alerts = useComplianceAlerts()
  const expiredCount = alerts.filter((a) => expiryState(a.expires) === 'expired').length

  return (
    <section className="stack">
      <PageHead title="Status monitor" sub={`${whose(scope, isOwner, nameOf, viewAs)} loads at a glance`} />
      <RangeBar value={range} onChange={setRange} />
      {alerts.length > 0 && (
        <div className="card pad" style={{ borderColor: expiredCount ? 'var(--danger)' : 'var(--amber)', borderWidth: 2 }}>
          <div className="row between">
            <b>
              {expiredCount > 0 && `${expiredCount} expired`}
              {expiredCount > 0 && alerts.length > expiredCount && ' · '}
              {alerts.length > expiredCount && `${alerts.length - expiredCount} expiring within ${WARN_DAYS} days`}
              <span className="muted" style={{ fontWeight: 400 }}>
                {' '}
                ({alerts.slice(0, 3).map((a) => `${a.what} · ${a.who}`).join(', ')}
                {alerts.length > 3 ? ', …' : ''})
              </span>
            </b>
            <button className="small" onClick={() => go('compliance')}>
              View
            </button>
          </div>
        </div>
      )}
      {pending.length > 0 && (
        <div className="card pad" style={{ borderColor: 'var(--amber)', borderWidth: 2 }}>
          <div className="row between">
            <b>
              {pending.length} accessory request{pending.length > 1 ? 's' : ''} waiting
            </b>
            <button className="small" onClick={() => go('requests')}>
              Review
            </button>
          </div>
        </div>
      )}
      <div className="tiles">
        {LOAD_FLOW.map((s) => (
          <button
            key={s}
            className={`card tile ${filter === s ? 'on' : ''}`}
            onClick={() => setFilter(filter === s ? 'All' : s)}
          >
            <div className="muted small-text">{s}</div>
            <div className="n">{counts[s]}</div>
          </button>
        ))}
      </div>
      <div className="seg">
        {(['All', ...LOAD_FLOW] as const).map((s) => (
          <button key={s} className={filter === s ? 'on' : ''} onClick={() => setFilter(s)}>
            {s}
          </button>
        ))}
      </div>
      <LoadTable loads={shown} onOpen={setOpen} />
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

/* ---------------- Load manager ---------------- */
export function LoadManager() {
  const { readOnly } = useOffice()
  const { loads } = useScopedLoads()
  const [range, setRange] = useState<DateRange>(ALL)
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [open, setOpen] = useState<Load | null>(null)
  const [noOriginals, setNoOriginals] = useState(false)
  const needle = q.trim().toLowerCase()
  const missingOriginals = loads.filter((l) => l.status === 'Empty' && !l.originals_received_at).length
  const shown = loads.filter(
    (l) =>
      inRange(l.pickup_date, range) &&
      (!noOriginals || (l.status === 'Empty' && !l.originals_received_at)) &&
      (!needle ||
        [l.load_no, l.ref, l.broker, l.origin, l.dest, l.commodity].some((x) => x?.toLowerCase().includes(needle))),
  )
  return (
    <section className="stack">
      <PageHead
        title="Load manager"
        sub="Every load with its details, documents, broker emails and history."
        actions={
          !readOnly && (
            <button className="primary" onClick={() => setCreating(true)}>
              + New load
            </button>
          )
        }
      />
      <div className="row">
        <RangeBar value={range} onChange={setRange} />
        <input
          placeholder="Search load #, ref, broker, city…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ maxWidth: 280 }}
        />
        <label className="check">
          <input type="checkbox" checked={noOriginals} onChange={(e) => setNoOriginals(e.target.checked)} />
          Delivered, originals not received ({missingOriginals})
        </label>
      </div>
      <LoadTable loads={shown} onOpen={setOpen} />
      {creating && <NewLoadModal onClose={() => setCreating(false)} onCreated={setOpen} />}
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

/* ---------------- Rate confirmations ---------------- */
export function RateCons() {
  const { me, readOnly } = useOffice()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [draft, setDraft] = useState<LoadDraft>(() => emptyDraft(me.id))
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [created, setCreated] = useState<Load | null>(null)

  const [reading, setReading] = useState<'idle' | 'reading' | 'done' | 'notext'>('idle')
  const [filled, setFilled] = useState<string[]>([])
  const [guessed, setGuessed] = useState<Omit<RateConGuess, 'rate'>>({})
  const [rate, setRate] = useState('')
  const [guessedRate, setGuessedRate] = useState<string | null>(null)
  const rateRef = useRef(rate)
  useEffect(() => {
    rateRef.current = rate
  }, [rate])

  function choose(f: File | null, keepNotice = false) {
    if (preview) URL.revokeObjectURL(preview)
    setFile(f)
    setPreview(f ? URL.createObjectURL(f) : null)
    // Clear values that came from the previous file (unless the user changed them)
    setDraft((d) => {
      const next = { ...d }
      for (const [key, v] of Object.entries(guessed) as [keyof typeof guessed, string][]) if (next[key] === v) next[key] = '' as never
      return next
    })
    setGuessed({})
    setRate((r) => (guessedRate !== null && r === guessedRate ? '' : r))
    setGuessedRate(null)
    setFilled([])
    setReading('idle')
    if (!keepNotice) setCreated(null)
    if (f) void autofill(f)
  }

  async function autofill(f: File) {
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) {
      setReading('notext')
      return
    }
    setReading('reading')
    try {
      const lines = await pdfLines(f)
      if (lines.join(' ').replace(/\s/g, '').length < 40) {
        setReading('notext')
        return
      }
      const { rate: foundRate, ...guess } = parseRateCon(lines)
      const keys = (Object.keys(guess) as (keyof typeof guess)[]).filter((key) => !String(draftRef.current[key] ?? '').trim())
      const applied: typeof guess = {}
      for (const key of keys) applied[key] = guess[key]
      setDraft((d) => ({ ...d, ...applied }))
      setGuessed(applied)
      const labels = keys.map((key) => GUESS_LABELS[key])
      if (foundRate && !rateRef.current.trim()) {
        setRate(foundRate)
        setGuessedRate(foundRate)
        labels.push(GUESS_LABELS.rate)
      }
      setFilled(labels)
      setReading('done')
    } catch {
      setReading('notext')
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault()
    if (!file) return
    if (Number.isNaN(parseRate(rate))) return setErr('The rate must be a number, like 2450 or 2450.00.')
    setBusy(true)
    setErr(null)
    try {
      const { data, error } = await supabase
        .from('loads')
        .insert({ ...cleanDraft(draft), org_id: me.org_id })
        .select()
        .single<Load>()
      if (error) throw error
      await uploadLoadDoc(me.org_id, data.id, 'RC', file, file.name)
      if (rate.trim()) await saveLoadRate(me.org_id, data.id, rate)
      choose(null, true)
      setCreated(data)
      setDraft(emptyDraft(me.id))
      setRate('')
      setGuessedRate(null)
    } catch (e2) {
      setErr(errorMessage(e2))
    }
    setBusy(false)
  }

  if (readOnly) return <Empty>Rate confirmations aren't available while viewing another dispatcher's portal.</Empty>

  return (
    <section className="stack">
      <PageHead
        title="Rate confirmations"
        sub="Upload a broker's rate confirmation, fill in the load details beside it, and create the load in one step."
      />
      {created && (
        <div className="notice">
          Created <b>{created.load_no}</b> with the rate confirmation saved on the load.
        </div>
      )}
      {!file ? (
        <label className="card pad" style={{ cursor: 'pointer', alignItems: 'center', padding: 36 }}>
          <span className="pill burg" style={{ fontSize: 13, padding: '6px 14px' }}>
            Choose a rate confirmation (PDF or photo)
          </span>
          <input type="file" accept=".pdf,image/*" hidden onChange={(e) => choose(e.target.files?.[0] ?? null)} />
        </label>
      ) : (
        <div className="grid2" style={{ alignItems: 'start' }}>
          <div className="card" style={{ overflow: 'hidden', minHeight: 420 }}>
            {file.type.startsWith('image/') ? (
              <img src={preview!} alt="Rate confirmation" style={{ width: '100%' }} />
            ) : (
              <iframe title="Rate confirmation" src={preview!} style={{ width: '100%', height: 620, border: 0 }} />
            )}
          </div>
          <form className="card pad stack" onSubmit={create}>
            <div className="row between">
              <b>{file.name}</b>
              <button type="button" className="small ghost" onClick={() => choose(null)}>
                Change file
              </button>
            </div>
            {reading === 'reading' && <div className="note">Reading the document…</div>}
            {reading === 'done' && filled.length > 0 && (
              <div className="notice">
                Filled in {filled.length} field{filled.length > 1 ? 's' : ''} from the document: {filled.join(', ')}.{' '}
                <b>Check each one against the rate confirmation</b> before creating the load, and fill in anything
                missing.
              </div>
            )}
            {reading === 'done' && filled.length === 0 && (
              <div className="note">Couldn't recognize any fields in this document. Fill them in from the preview.</div>
            )}
            {reading === 'notext' && (
              <div className="note">
                This file has no readable text (it's a scan or a photo), so the details can't be filled in
                automatically. Copy them from the preview.
              </div>
            )}
            <LoadFields value={draft} onChange={setDraft} />
            <div className="grid2">
              <RateField value={rate} onChange={setRate} auto={guessedRate !== null && rate === guessedRate} />
            </div>
            {err && <p className="error">{err}</p>}
            <div className="actions">
              <button className="primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create load'}
              </button>
            </div>
          </form>
        </div>
      )}
      <SavedRateCons />
    </section>
  )
}

/** Every rate confirmation saved on a load, newest first, with the load and its rate. */
function SavedRateCons() {
  const { loads } = useScopedLoads()
  const { rows: docs } = useLive<LoadDoc>(['load_docs'], () =>
    supabase.from('load_docs').select('*').eq('doc_type', 'RC').order('created_at', { ascending: false }).limit(200),
  )
  const { rows: rates } = useLive<{ load_id: string; rate: number }>(['load_rates'], () =>
    supabase.from('load_rates').select('load_id,rate'),
  )
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Load | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const loadOf = (id: string) => loads.find((l) => l.id === id)
  const needle = q.trim().toLowerCase()
  const shown = docs.filter((d) => {
    const l = loadOf(d.load_id)
    return l && (!needle || [l.load_no, l.ref, l.broker, d.filename].some((x) => x?.toLowerCase().includes(needle)))
  })
  if (!docs.length) return null
  return (
    <div className="stack">
      <div className="row between">
        <h3>Saved rate confirmations</h3>
        <input placeholder="Search load #, ref, broker…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260 }} />
      </div>
      {err && <p className="error">{err}</p>}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Load</th>
              <th>Broker</th>
              <th>File</th>
              <th style={{ textAlign: 'right' }}>Rate</th>
              <th>Uploaded</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => {
              const l = loadOf(d.load_id)!
              const r = rates.find((x) => x.load_id === l.id)
              return (
                <tr key={d.id}>
                  <td className="nowrap">
                    <button className="link" onClick={() => setOpen(l)}>
                      <b>{l.load_no}</b>
                    </button>{' '}
                    <span className="muted small-text">{l.ref}</span>
                  </td>
                  <td>{l.broker}</td>
                  <td className="small-text">{d.filename}</td>
                  <td style={{ textAlign: 'right' }}>{r ? money(Number(r.rate)) : <span className="muted">—</span>}</td>
                  <td className="small-text nowrap">{fmtDateTime(d.created_at)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="small" onClick={() => openDoc(d).catch((e) => setErr(errorMessage(e)))}>
                      View
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

/* ---------------- Drivers ---------------- */
interface Invite {
  id: string
  email: string
  token: string
  status: string
  driver_id: string | null
  expires_at: string
}

export function Drivers() {
  const { drivers, scopeFor, readOnly, canEdit, canEditDriver, nameOf, people, isOwner, setActAs, me, has } = useOffice()
  const scope = scopeFor('safety')
  // Pay (incl. dispatch %) is only for the owner and Accounting
  const canPay = has('accounting')
  const { rows: payRows } = useLive<DriverPay>(['driver_pay'], () =>
    canPay ? supabase.from('driver_pay').select('*') : Promise.resolve({ data: [], error: null }),
  [canPay])
  const shown = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  const [edit, setEdit] = useState<Driver | 'new' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const { rows: invites } = useLive<Invite>(['invites'], () =>
    supabase.from('invites').select('id,email,token,status,driver_id,expires_at').eq('role', 'driver').eq('status', 'Pending'),
  )
  const langOf = (d: Driver) => people.find((p) => p.id === d.profile_id)?.lang

  async function invite(d: Driver) {
    setErr(null)
    if (!d.email) return setErr(`Add an email for ${d.name} first (Edit).`)
    const { data, error } = await supabase
      .from('invites')
      .insert({ org_id: d.org_id, email: d.email.trim().toLowerCase(), name: d.name, role: 'driver', driver_id: d.id, invited_by: me.id })
      .select('id, token')
      .single<{ id: string; token: string }>()
    if (error) return setErr(error.code === '23505' ? 'There is already a pending invite for that email.' : errorMessage(error))
    const why = await emailInvite(data.id)
    if (why) {
      setErr(`Invite not emailed (${why}). The link was copied instead; send it by text or email.`)
      await copy(data.token)
    } else setSentTo(d.email)
  }
  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(inviteLink(token))
      setCopied(token)
      setTimeout(() => setCopied(null), 2500)
    } catch {
      prompt('Copy this invite link and send it to the driver:', inviteLink(token))
    }
  }

  return (
    <section className="stack">
      <PageHead
        title="Drivers"
        sub="Your roster. Invite drivers to the RoadHand driver app, or open their view to act for them."
        actions={
          !readOnly &&
          me.role !== 'staff' && (
            <button className="primary" onClick={() => setEdit('new')}>
              + Add driver
            </button>
          )
        }
      />
      {err && <p className="error">{err}</p>}
      {copied && <div className="notice">Invite link copied. Send it to the driver by text or email.</div>}
      {sentTo && <div className="notice">Driver invite emailed to {sentTo}.</div>}
      {shown.length === 0 ? (
        <Empty>No drivers yet.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Truck / trailer</th>
                <th>CDL / medical</th>
                {canPay && <th>Pay</th>}
                {isOwner && <th>Dispatcher</th>}
                <th>App</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => {
                const inv = invites.find((i) => i.driver_id === d.id)
                const editable = canEdit(d.dispatcher_id)
                return (
                  <tr key={d.id}>
                    <td>
                      <b>{d.name}</b>
                      <div className="muted small-text">{d.email}</div>
                    </td>
                    <td className="nowrap">{d.phone}</td>
                    <td className="nowrap">
                      {d.truck || '—'} / {d.trailer || '—'}
                    </td>
                    <td className="nowrap">
                      {d.cdl || d.cdl_state ? `${d.cdl ?? ''} ${d.cdl_state ?? ''}` : '—'}
                      <div className="small-text">
                        {d.cdl_expires ? (
                          <>CDL <ExpiryPill date={d.cdl_expires} /></>
                        ) : (
                          <span className="muted">CDL date missing</span>
                        )}
                      </div>
                      <div className="small-text">
                        {d.medical_expires ? (
                          <>Med <ExpiryPill date={d.medical_expires} /></>
                        ) : (
                          <span className="muted">Medical date missing</span>
                        )}
                      </div>
                    </td>
                    {canPay && (
                      <td className="small-text">
                        {(() => {
                          const p = payRows.find((x) => x.driver_id === d.id)
                          return p && Number(p.pay_rate) ? (
                            <>
                              {payLabel(p)}
                              {p.owner_operator && <div className="muted">Owner-operator</div>}
                            </>
                          ) : (
                            <span className="pill warn">Not set</span>
                          )
                        })()}
                      </td>
                    )}
                    {isOwner && <td>{nameOf(d.dispatcher_id)}</td>}
                    <td className="nowrap">
                      {d.profile_id ? (
                        <span className="pill ok">Joined{langOf(d) && langOf(d) !== 'en' ? ` · ${langOf(d)}` : ''}</span>
                      ) : inv ? (
                        <button className="small" onClick={() => copy(inv.token)}>
                          {copied === inv.token ? 'Copied' : 'Copy invite'}
                        </button>
                      ) : editable ? (
                        <button className="small" onClick={() => invite(d)}>
                          Invite
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <span className={d.status === 'Active' ? 'pill ok' : 'pill'}>{d.status}</span>
                    </td>
                    <td className="nowrap">
                      {canEditDriver(d.dispatcher_id) && !readOnly && (
                        <button className="small" onClick={() => setEdit(d)}>
                          Edit
                        </button>
                      )}{' '}
                      {editable && (
                        <button className="small primary" onClick={() => setActAs(d.id)}>
                          Driver view
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small-text">
        “Driver view” lets you act for one of your drivers during an outage or urgent issue. Every action is recorded
        as done on the driver's behalf.
      </p>
      {edit && <DriverForm driver={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </section>
  )
}

function DriverForm({ driver, onClose }: { driver: Driver | null; onClose: () => void }) {
  const { me, isOwner, dispatchers, has } = useOffice()
  // Pay settings: only the owner and Accounting see or set them
  const canPay = has('accounting')
  const { rows: payRows, loading: payLoading } = useLive<DriverPay>(
    ['driver_pay'],
    () => (canPay && driver ? supabase.from('driver_pay').select('*').eq('driver_id', driver.id) : Promise.resolve({ data: [], error: null })),
    [driver?.id, canPay],
  )
  const [pay, setPay] = useState<PayDraft | null>(null)
  const payValue = pay ?? payDraftFrom(payRows[0])
  const [d, setD] = useState({
    name: driver?.name ?? '',
    phone: driver?.phone ?? '',
    email: driver?.email ?? '',
    truck: driver?.truck ?? '',
    trailer: driver?.trailer ?? '',
    cdl: driver?.cdl ?? '',
    cdl_state: driver?.cdl_state ?? '',
    cdl_expires: driver?.cdl_expires ?? '',
    medical_expires: driver?.medical_expires ?? '',
    dispatcher_id: driver?.dispatcher_id ?? (isOwner ? (dispatchers[0]?.id ?? me.id) : me.id),
    status: driver?.status ?? 'Active',
    notes: driver?.notes ?? '',
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof d) => (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value })
  async function save(e: FormEvent) {
    e.preventDefault()
    const payRes = canPay && (pay || !driver) ? payRow(payValue) : null
    if (payRes && 'error' in payRes && (pay || payValue.rate.trim())) return setErr(`Pay: ${payRes.error}`)
    setBusy(true)
    const row = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : v]))
    if (row.email) row.email = String(row.email).trim().toLowerCase()
    if (row.cdl_state) row.cdl_state = String(row.cdl_state).toUpperCase()
    const res = driver
      ? await supabase.from('drivers').update(row).eq('id', driver.id).select('id').single<{ id: string }>()
      : await supabase.from('drivers').insert({ ...row, org_id: me.org_id }).select('id').single<{ id: string }>()
    if (res.error) {
      setBusy(false)
      return setErr(errorMessage(res.error))
    }
    if (payRes && 'row' in payRes) {
      const { error } = await supabase.from('driver_pay').upsert({ driver_id: res.data.id, org_id: me.org_id, ...payRes.row })
      if (error) {
        setBusy(false)
        return setErr(`Driver saved, but pay wasn't: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    onClose()
  }
  return (
    <Modal title={driver ? `Edit ${driver.name}` : 'Add driver'} onClose={onClose} wide={canPay}>
      <form className="stack" onSubmit={save}>
        <div className="grid2">
          <label>
            Full name<input required value={d.name} onChange={set('name')} />
          </label>
          <label>
            Phone<input type="tel" value={d.phone} onChange={set('phone')} />
          </label>
          <label>
            Email (for the driver app)
            <input type="email" value={d.email} onChange={set('email')} disabled={!!driver?.profile_id} />
          </label>
          <label>
            Truck #<input value={d.truck} onChange={set('truck')} />
          </label>
          <label>
            Trailer #<input value={d.trailer} onChange={set('trailer')} />
          </label>
          <label>
            CDL number<input value={d.cdl} onChange={set('cdl')} />
          </label>
          <label>
            CDL state<input maxLength={2} value={d.cdl_state} onChange={set('cdl_state')} />
          </label>
          <label>
            CDL expires<input type="date" value={d.cdl_expires} onChange={set('cdl_expires')} />
          </label>
          <label>
            Medical card expires<input type="date" value={d.medical_expires} onChange={set('medical_expires')} />
          </label>
          {isOwner && (
            <label>
              Dispatcher
              <select value={d.dispatcher_id} onChange={set('dispatcher_id')}>
                <option value={me.id}>{me.name} (you)</option>
                {dispatchers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Status
            <select value={d.status} onChange={set('status')}>
              <option>Active</option>
              <option>Inactive</option>
            </select>
          </label>
        </div>
        <label>
          Notes<textarea rows={2} value={d.notes} onChange={set('notes')} />
        </label>
        {canPay && (!driver || !payLoading) && (
          <fieldset className="card pad stack" style={{ border: '1px solid var(--line)' }}>
            <legend>
              <b>Pay</b> <span className="muted small-text">· only the owner and Accounting see this</span>
            </legend>
            <p className="muted small-text">Set once at onboarding. Every settlement uses these until you change them.</p>
            <PayFields value={payValue} onChange={setPay} />
          </fieldset>
        )}
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save driver'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ---------------- Document hub ---------------- */
export function DocumentHub() {
  const { driverName, canEdit } = useOffice()
  const { loads } = useScopedLoads()
  const { rows: docs } = useLive<LoadDoc>(['load_docs'], () =>
    supabase.from('load_docs').select('*').order('created_at', { ascending: false }).limit(500),
  )
  const [type, setType] = useState<string>('All')
  const [err, setErr] = useState<string | null>(null)
  const [mail, setMail] = useState<{ load: Load; docIds: string[] } | null>(null)
  const byLoad = new Map(loads.map((l) => [l.id, l]))
  const shown = docs.filter((d) => byLoad.has(d.load_id) && (type === 'All' || d.doc_type === type))
  const groups = new Map<string, LoadDoc[]>()
  shown.forEach((d) => groups.set(d.load_id, [...(groups.get(d.load_id) ?? []), d]))

  return (
    <section className="stack">
      <PageHead title="Document hub" sub="BOLs, PODs, rate confirmations and other files, organized by load." />
      <div className="seg">
        {['All', 'RC', 'BOL', 'POD', 'Other'].map((t) => (
          <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)}>
            {t}
          </button>
        ))}
      </div>
      {err && <p className="error">{err}</p>}
      {groups.size === 0 ? (
        <Empty>No documents yet. Drivers' scans and uploads appear here.</Empty>
      ) : (
        [...groups.entries()].map(([loadId, ds]) => {
          const l = byLoad.get(loadId)!
          return (
            <div key={loadId} className="card pad">
              <div className="row between">
                <b>
                  {l.load_no} · {driverName(l.driver_id)}
                  {l.broker ? <span className="muted"> · {l.broker}</span> : null}
                </b>
                {canEdit(l.dispatcher_id) && l.broker_email && (
                  <button className="small primary" onClick={() => setMail({ load: l, docIds: ds.map((d) => d.id) })}>
                    Send to broker
                  </button>
                )}
              </div>
              <ul className="list" style={{ marginTop: 8 }}>
                {ds.map((d) => (
                  <li key={d.id} className="row between">
                    <span>
                      <span className="pill">{d.doc_type}</span> {d.filename}{' '}
                      <span className="muted small-text">· {fmtDateTime(d.created_at)}</span>
                    </span>
                    <button className="small" onClick={() => openDoc(d).catch((e) => setErr(errorMessage(e)))}>
                      Open
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )
        })
      )}
      {mail && (
        <Modal title={`Email documents · ${mail.load.load_no}`} onClose={() => setMail(null)} wide>
          <MailWithThread
            load={mail.load}
            preset={{
              subject: `Documents · ${mail.load.load_no}${mail.load.ref ? ` (ref ${mail.load.ref})` : ''}`,
              body: `Hello,\n\nPlease find the documents for load ${mail.load.load_no}${mail.load.ref ? ` (ref ${mail.load.ref})` : ''} below.\n\nThank you`,
              docIds: mail.docIds,
            }}
            onDone={() => setMail(null)}
          />
        </Modal>
      )}
    </section>
  )
}

export function MailWithThread({
  load,
  preset,
  onDone,
}: {
  load: Load
  preset?: { subject?: string; body?: string; docIds?: string[] }
  onDone: () => void
}) {
  const { rows: thread, loading } = useLive<EmailMessage>(
    ['email_messages'],
    () => supabase.from('email_messages').select('*').eq('load_id', load.id).order('at'),
    [load.id],
  )
  if (loading) return <p className="muted">Loading…</p>
  return <EmailComposer load={load} thread={thread} preset={preset} onDone={onDone} />
}

/* ---------------- Accessory requests ---------------- */
export function Requests() {
  const { driverName, canEdit, me } = useOffice()
  const { loads } = useScopedLoads()
  const { rows } = useLive<DriverRequest>(['requests'], () =>
    supabase.from('requests').select('*').order('created_at', { ascending: false }).limit(300),
  )
  const [show, setShow] = useState<'Pending' | 'All'>('Pending')
  const [mail, setMail] = useState<{ load: Load; r: DriverRequest } | null>(null)
  const byLoad = new Map(loads.map((l) => [l.id, l]))
  const shown = rows.filter((r) => byLoad.has(r.load_id) && (show === 'All' || r.status === 'Pending'))
  return (
    <section className="stack">
      <PageHead
        title="Accessory requests"
        sub="Detention, layover, lumper and other requests from drivers. A reminder to act and let the broker know."
      />
      <div className="seg">
        {(['Pending', 'All'] as const).map((s) => (
          <button key={s} className={show === s ? 'on' : ''} onClick={() => setShow(s)}>
            {s}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <Empty>{show === 'Pending' ? 'No requests waiting.' : 'No requests yet.'}</Empty>
      ) : (
        <ul className="list">
          {shown.map((r) => {
            const l = byLoad.get(r.load_id)!
            const editable = canEdit(l.dispatcher_id)
            return (
              <li key={r.id} className="card item">
                <div>
                  <span className={r.status === 'Pending' ? 'pill warn' : 'pill ok'}>{r.status}</span> <b>{r.type}</b> ·{' '}
                  {l.load_no}
                  <div className="meta">
                    <span>{driverName(r.by_driver)}</span>
                    <span>{fmtDateTime(r.created_at)}</span>
                    {l.broker && <span>{l.broker}</span>}
                  </div>
                  {r.note && <p>{r.note}</p>}
                </div>
                {editable && (
                  <div className="row">
                    {r.status === 'Pending' && (
                      <button className="small" onClick={() => supabase.from('requests').update({ status: 'Seen' }).eq('id', r.id)}>
                        Mark seen
                      </button>
                    )}
                    {l.broker_email && (
                      <button className="small primary" onClick={() => setMail({ load: l, r })}>
                        Email broker
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {mail && (
        <Modal title={`Email broker · ${mail.load.load_no}`} onClose={() => setMail(null)} wide>
          <MailWithThread
            load={mail.load}
            preset={{
              subject: `${mail.r.type} · ${mail.load.load_no}${mail.load.ref ? ` (ref ${mail.load.ref})` : ''}`,
              body: `Hello,\n\nOur driver ${driverName(mail.r.by_driver)} reported ${mail.r.type.toLowerCase()} on load ${mail.load.load_no}${mail.load.ref ? ` (ref ${mail.load.ref})` : ''}.${mail.r.note ? `\n${mail.r.note}` : ''}\n\nPlease advise.\n\nThank you,\n${me.name}`,
            }}
            onDone={() => setMail(null)}
          />
        </Modal>
      )}
    </section>
  )
}

/* ---------------- Broker inbox ---------------- */
export function BrokerInbox() {
  const { settings, nameOf } = useOffice()
  const { loads } = useScopedLoads()
  const { rows } = useLive<EmailMessage>(['email_messages'], () =>
    supabase.from('email_messages').select('*').order('at', { ascending: false }).limit(1000),
  )
  const [open, setOpen] = useState<Load | null>(null)
  const byLoad = new Map(loads.map((l) => [l.id, l]))
  const threads = useMemo(() => {
    const m = new Map<string, EmailMessage[]>()
    rows.forEach((e) => byLoad.has(e.load_id) && m.set(e.load_id, [...(m.get(e.load_id) ?? []), e]))
    return [...m.entries()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, loads])
  return (
    <section className="stack">
      <PageHead
        title="Broker emails"
        sub={
          settings.inbox_email
            ? `One thread per load. Shared dispatch inbox: ${settings.inbox_email}`
            : 'One email thread per load, visible to the whole team.'
        }
      />
      {threads.length === 0 ? (
        <Empty>No broker emails yet. Open a load and choose “Email broker” to start a thread.</Empty>
      ) : (
        <ul className="list">
          {threads.map(([loadId, msgs]) => {
            const l = byLoad.get(loadId)!
            const last = msgs[0]
            const unread = msgs.filter((m) => m.direction === 'in' && !m.is_read).length
            return (
              <li key={loadId} className="card item" style={{ cursor: 'pointer' }} onClick={() => setOpen(l)}>
                <div className="grow">
                  <div className="row between">
                    <b>
                      {l.load_no} · {l.broker || l.broker_email}
                    </b>
                    <span className="muted small-text">{fmtDateTime(last.at)}</span>
                  </div>
                  <div>{msgs[msgs.length - 1].subject}</div>
                  <div className="muted small-text">
                    {last.direction === 'in' ? 'Broker' : nameOf(last.sent_by)}: {(last.body ?? '').slice(0, 110)}
                  </div>
                </div>
                {unread > 0 && <span className="pill warn">{unread} new</span>}
              </li>
            )
          })}
        </ul>
      )}
      {open && <LoadDetail load={open} initialTab="email" onClose={() => setOpen(null)} />}
    </section>
  )
}

