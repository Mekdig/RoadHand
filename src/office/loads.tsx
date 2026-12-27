import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { supabase, errorMessage } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { fmtDate, fmtDateTime, fmtTime, mapsUrl, shortPlace } from '../lib/format'
import { docUrl, openDoc, uploadLoadDoc } from '../lib/docs'
import type { Access } from '../lib/types'
import {
  DOC_LABEL,
  DOC_TYPES,
  LOAD_FLOW,
  type DocType,
  type DriverRequest,
  type EmailMessage,
  type Load,
  type LoadDoc,
  type LoadStatus,
  type StatusHistory,
} from '../lib/types'
import { Empty, Modal, StatusPill } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { ProblemButton } from './Recovery'
import { LoadInvoiceButton } from './Invoices'
import { parseRate, saveLoadRate, useLoadRate } from '../lib/rates'
import { money } from '../lib/invoicePdf'
import { GUESS_LABELS, parseRateCon, pdfLines } from '../lib/ratecon'

/** Loads visible in the current scope (owner: all; dispatcher: own; view-as: that dispatcher's). */
export function useScopedLoads(area?: Access) {
  const { scope: baseScope, scopeFor } = useOffice()
  const scope = area ? scopeFor(area) : baseScope
  const live = useLive<Load>(['loads'], () =>
    supabase.from('loads').select('*').order('pickup_date', { ascending: true, nullsFirst: false }),
  )
  const loads = useMemo(
    () => (scope ? live.rows.filter((l) => l.dispatcher_id === scope) : live.rows),
    [live.rows, scope],
  )
  return { ...live, loads }
}

export function LoadTable({ loads, onOpen }: { loads: Load[]; onOpen: (l: Load) => void }) {
  const { driverName, nameOf, isOwner, canEdit } = useOffice()
  const [err, setErr] = useState<string | null>(null)
  if (!loads.length) return <Empty>No loads in this view.</Empty>
  return (
    <div className="card table-wrap">
      {err && <p className="error pad">{err}</p>}
      <table>
        <thead>
          <tr>
            <th>Load</th>
            <th>Driver</th>
            {isOwner && <th>Dispatcher</th>}
            <th>Pickup</th>
            <th>Delivery</th>
            <th>Route</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {loads.map((l) => (
            <tr key={l.id} className="click" onClick={() => onOpen(l)}>
              <td className="nowrap">
                <b>{l.load_no}</b>
                <div className="muted small-text">{l.ref || l.broker}</div>
                {l.status === 'Empty' && !l.originals_received_at && (
                  <span className="pill warn" title="Paper BOL/POD not received yet">
                    Originals missing
                  </span>
                )}
              </td>
              <td>
                {driverName(l.driver_id)}
                {l.trouble && l.status !== 'Empty' && (
                  <span className="td-tag red" style={{ marginLeft: 6 }} title={l.trouble_note ?? undefined}>
                    🛠 {l.trouble}
                  </span>
                )}
              </td>
              {isOwner && <td>{nameOf(l.dispatcher_id)}</td>}
              <td className="nowrap">
                {fmtDate(l.pickup_date)} {fmtTime(l.pickup_time)}
              </td>
              <td className="nowrap">
                {fmtDate(l.delivery_date)} {fmtTime(l.delivery_time)}
              </td>
              <td className="small-text">
                {shortPlace(l.origin)} → {shortPlace(l.dest)}
              </td>
              <td onClick={(e) => e.stopPropagation()}>
                {canEdit(l.dispatcher_id) ? (
                  <select
                    aria-label={`Status of ${l.load_no}`}
                    value={l.status}
                    style={{ width: 'auto' }}
                    onChange={async (e) => {
                      setErr(null)
                      const { error } = await supabase.rpc('set_load_status', {
                        p_load: l.id,
                        p_status: e.target.value,
                      })
                      if (error) setErr(errorMessage(error))
                    }}
                  >
                    {LOAD_FLOW.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                ) : (
                  <StatusPill status={l.status} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type LoadDraft = Omit<Load, 'id' | 'org_id' | 'status' | 'created_at' | 'originals_received_at' | 'originals_received_by'>

export function emptyDraft(dispatcherId: string): LoadDraft {
  return {
    load_no: '',
    ref: '',
    broker: '',
    broker_email: '',
    driver_id: '',
    dispatcher_id: dispatcherId,
    origin: '',
    dest: '',
    pickup_date: '',
    pickup_time: '',
    delivery_date: '',
    delivery_time: '',
    dock: '',
    commodity: '',
    weight: '',
    loaded_miles: null,
  }
}

/** Convert '' to null for optional columns */
export function cleanDraft(d: LoadDraft) {
  const out: Record<string, string | number | null> = {}
  for (const [k, v] of Object.entries(d)) out[k] = typeof v === 'string' && v.trim() === '' ? null : (v as string | number | null)
  out.load_no = d.load_no?.trim() ?? ''
  return out
}

export function LoadFields({ value, onChange }: { value: LoadDraft; onChange: (d: LoadDraft) => void }) {
  const { isOwner, dispatchers, drivers, me } = useOffice()
  const set = (k: keyof LoadDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value })
  const dispatcherOptions = isOwner ? [me, ...dispatchers] : [me]
  const driverOptions = drivers.filter(
    (d) => d.status === 'Active' && (isOwner ? d.dispatcher_id === value.dispatcher_id || !value.dispatcher_id : d.dispatcher_id === me.id),
  )
  return (
    <div className="stack">
      <div className="grid3">
        <label>
          Load #<input value={value.load_no} onChange={set('load_no')} placeholder="Auto" />
        </label>
        <label>
          Reference #<input value={value.ref ?? ''} onChange={set('ref')} />
        </label>
        <label>
          Broker<input value={value.broker ?? ''} onChange={set('broker')} />
        </label>
        <label>
          Broker email
          <input type="email" value={value.broker_email ?? ''} onChange={set('broker_email')} />
        </label>
      </div>
      <div className="grid2">
        <label>
          Pickup address<input required value={value.origin} onChange={set('origin')} placeholder="Street, city, state ZIP" />
        </label>
        <label>
          Delivery address<input required value={value.dest} onChange={set('dest')} placeholder="Street, city, state ZIP" />
        </label>
      </div>
      <div className="grid3">
        <label>
          Pickup date<input type="date" value={value.pickup_date ?? ''} onChange={set('pickup_date')} />
        </label>
        <label>
          Pickup time<input type="time" value={value.pickup_time?.slice(0, 5) ?? ''} onChange={set('pickup_time')} />
        </label>
        <label>
          Delivery date<input type="date" value={value.delivery_date ?? ''} onChange={set('delivery_date')} />
        </label>
        <label>
          Delivery time
          <input type="time" value={value.delivery_time?.slice(0, 5) ?? ''} onChange={set('delivery_time')} />
        </label>
        <label>
          Commodity<input value={value.commodity ?? ''} onChange={set('commodity')} />
        </label>
        <label>
          Weight (lbs)<input value={value.weight ?? ''} onChange={set('weight')} />
        </label>
        <label>
          Loaded miles
          <input
            type="number"
            min={0}
            max={20000}
            value={value.loaded_miles ?? ''}
            onChange={(e) => onChange({ ...value, loaded_miles: e.target.value === '' ? null : Math.round(Number(e.target.value)) })}
          />
        </label>
      </div>
      <label>
        Dock instructions<textarea rows={2} value={value.dock ?? ''} onChange={set('dock')} />
      </label>
      <div className="grid2">
        {isOwner && (
          <label>
            Dispatcher
            <select required value={value.dispatcher_id} onChange={(e) => onChange({ ...value, dispatcher_id: e.target.value, driver_id: '' })}>
              {dispatcherOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.id === me.id ? ' (you)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Driver
          <select required value={value.driver_id} onChange={set('driver_id')}>
            <option value="">— Choose a driver —</option>
            {driverOptions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {d.truck ? ` · ${d.truck}` : ''}
              </option>
            ))}
          </select>
          {driverOptions.length === 0 && <small className="muted">Add a driver on the Drivers page first.</small>}
        </label>
      </div>
    </div>
  )
}

/** Rate input shared by the load forms. Only the office ever sees the rate. */
export function RateField({ value, onChange, auto }: { value: string; onChange: (v: string) => void; auto?: boolean }) {
  const bad = Number.isNaN(parseRate(value))
  return (
    <div className="stack" style={{ gap: 4 }}>
      <label>
        Rate ($)
        <input
          inputMode="decimal"
          placeholder="e.g. 2450.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={bad || undefined}
          aria-describedby="rate-help"
        />
      </label>
      <small id="rate-help" className={bad ? 'error' : 'muted'}>
        {bad ? 'Enter a number, like 2450 or 2450.00.' : auto ? 'Read from the rate confirmation. ' : ''}
        {!bad && 'Only the office sees the rate. New invoices start with it.'}
      </small>
    </div>
  )
}

export function NewLoadModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (l: Load) => void }) {
  const { me } = useOffice()
  const [draft, setDraft] = useState<LoadDraft>(() => emptyDraft(me.id))
  const [rate, setRate] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [rc, setRc] = useState<File | null>(null)
  const [reading, setReading] = useState<'idle' | 'reading' | 'done' | 'notext'>('idle')
  const [filled, setFilled] = useState<string[]>([])
  const [autoRate, setAutoRate] = useState<string | null>(null)

  /** Read a rate confirmation PDF and fill in whatever is still empty. */
  async function chooseRc(f: File | null) {
    setRc(f)
    setFilled([])
    setReading('idle')
    if (!f) return
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) return setReading('notext')
    setReading('reading')
    try {
      const lines = await pdfLines(f)
      if (lines.join(' ').replace(/\s/g, '').length < 40) return setReading('notext')
      const { rate: foundRate, ...guess } = parseRateCon(lines)
      const labels: string[] = []
      const next = { ...draft }
      for (const [k, v] of Object.entries(guess) as [keyof typeof guess, string][]) {
        if (v && !String(next[k] ?? '').trim()) {
          next[k] = v as never
          labels.push(GUESS_LABELS[k])
        }
      }
      setDraft(next)
      if (foundRate && !rate.trim()) {
        setRate(foundRate)
        setAutoRate(foundRate)
        labels.push(GUESS_LABELS.rate)
      }
      setFilled(labels)
      setReading('done')
    } catch {
      setReading('notext')
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (Number.isNaN(parseRate(rate))) return setErr('The rate must be a number, like 2450 or 2450.00.')
    setBusy(true)
    setErr(null)
    const { data, error } = await supabase
      .from('loads')
      .insert({ ...cleanDraft(draft), org_id: me.org_id })
      .select()
      .single<Load>()
    if (error) {
      setBusy(false)
      return setErr(errorMessage(error))
    }
    try {
      if (rc) await uploadLoadDoc(me.org_id, data.id, 'RC', rc, rc.name)
      if (rate.trim()) await saveLoadRate(me.org_id, data.id, rate)
    } catch (e2) {
      setBusy(false)
      return setErr(`Load ${data.load_no} was created, but ${rc ? 'the rate confirmation or rate' : 'the rate'} wasn't saved: ${errorMessage(e2)}. Open the load to add it.`)
    }
    setBusy(false)
    onCreated?.(data)
    onClose()
  }
  return (
    <Modal title="New load" onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="card pad stack" style={{ gap: 6 }}>
          {!rc ? (
            <label style={{ cursor: 'pointer' }}>
              <span className="pill burg" style={{ fontSize: 13, padding: '6px 14px' }}>
                Upload rate confirmation (optional)
              </span>
              <span className="muted small-text"> Fills in the form for you and saves the PDF on the load.</span>
              <input type="file" accept=".pdf,image/*" hidden onChange={(e) => void chooseRc(e.target.files?.[0] ?? null)} />
            </label>
          ) : (
            <div className="row between">
              <span>
                Rate confirmation: <b>{rc.name}</b>
              </span>
              <button type="button" className="small ghost" onClick={() => void chooseRc(null)}>
                Remove
              </button>
            </div>
          )}
          {reading === 'reading' && <div className="note">Reading the rate confirmation…</div>}
          {reading === 'done' && filled.length > 0 && (
            <div className="notice">
              Filled in {filled.length} field{filled.length > 1 ? 's' : ''}: {filled.join(', ')}. <b>Check each one</b> against
              the rate confirmation before creating the load.
            </div>
          )}
          {reading === 'done' && filled.length === 0 && (
            <div className="note">Couldn't recognize any fields in this document. Fill them in yourself; the file is still saved on the load.</div>
          )}
          {reading === 'notext' && (
            <div className="note">This file is a scan or photo, so it can't be read automatically. Fill in the form; the file is still saved on the load.</div>
          )}
        </div>
        <LoadFields value={draft} onChange={setDraft} />
        <div className="grid2">
          <RateField value={rate} onChange={setRate} auto={autoRate !== null && rate === autoRate} />
        </div>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || reading === 'reading'}>
            {busy ? 'Creating…' : 'Create load'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

type DetailTab = 'details' | 'docs' | 'email' | 'requests'

export function LoadDetail({ load, onClose, initialTab = 'details' }: { load: Load; onClose: () => void; initialTab?: DetailTab }) {
  const { canEdit, driverName, nameOf, isOwner } = useOffice()
  const editable = canEdit(load.dispatcher_id)
  const [tab, setTab] = useState<DetailTab>(initialTab)
  const [editing, setEditing] = useState(false)

  const { rows: current } = useLive<Load>(['loads'], () => supabase.from('loads').select('*').eq('id', load.id), [load.id])
  const l = current[0] ?? load

  return (
    <Modal title={`${l.load_no}${l.ref ? ' · ' + l.ref : ''}`} onClose={onClose} wide>
      <div className="row between">
        <div className="row">
          <StatusPill status={l.status} />
          <span className="muted">
            {driverName(l.driver_id)}
            {isOwner ? ` · dispatcher ${nameOf(l.dispatcher_id)}` : ''}
          </span>
        </div>
        <div className="row">
          {editable && <ProblemButton load={l} />}
          <LoadInvoiceButton load={l} />
          {editable && !editing && (
            <button className="small" onClick={() => setEditing(true)}>
              Edit load
            </button>
          )}
        </div>
      </div>
      <div className="tabs">
        {(
          [
            ['details', 'Details'],
            ['docs', 'Documents'],
            ['email', 'Broker email'],
            ['requests', 'Requests'],
          ] as [DetailTab, string][]
        ).map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'details' &&
        (editing ? <EditLoad load={l} onDone={() => setEditing(false)} /> : <LoadDetails load={l} />)}
      {tab === 'docs' && <LoadDocs load={l} editable={editable} />}
      {tab === 'email' && <EmailThread load={l} editable={editable} />}
      {tab === 'requests' && <LoadRequests load={l} editable={editable} />}
    </Modal>
  )
}

function Originals({ load: l }: { load: Load }) {
  const { nameOf, canEdit, readOnly } = useOffice()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const editable = !readOnly && canEdit(l.dispatcher_id)
  async function toggle(received: boolean) {
    setBusy(true)
    setErr(null)
    const { error } = await supabase
      .from('loads')
      .update({ originals_received_at: received ? new Date().toISOString() : null })
      .eq('id', l.id)
    setBusy(false)
    if (error) setErr(errorMessage(error))
  }
  return (
    <span>
      {editable ? (
        <label className="check" style={{ display: 'inline-flex' }}>
          <input type="checkbox" disabled={busy} checked={!!l.originals_received_at} onChange={(e) => void toggle(e.target.checked)} />
          {l.originals_received_at ? 'Received' : 'Not received yet'}
        </label>
      ) : l.originals_received_at ? (
        'Received'
      ) : (
        'Not received yet'
      )}
      {l.originals_received_at && (
        <div className="muted small-text">
          {fmtDateTime(l.originals_received_at)} · {nameOf(l.originals_received_by)}
        </div>
      )}
      {err && <div className="error">{err}</div>}
    </span>
  )
}

function LoadDetails({ load: l }: { load: Load }) {
  const { nameOf, driverName } = useOffice()
  const rate = useLoadRate(l.id)
  const { rows: history } = useLive<StatusHistory>(
    ['load_status_history', 'loads'],
    () => supabase.from('load_status_history').select('*').eq('load_id', l.id).order('at', { ascending: false }),
    [l.id],
  )
  return (
    <div className="grid2">
      <div className="kv">
        <span>Broker</span>
        <span>
          {l.broker || '—'}
          {l.broker_email ? ` · ${l.broker_email}` : ''}
        </span>
        <span>Pickup</span>
        <span>
          <a href={mapsUrl(l.origin)} target="_blank" rel="noopener noreferrer">
            {l.origin}
          </a>
          <br />
          {fmtDate(l.pickup_date)} {fmtTime(l.pickup_time)}
        </span>
        <span>Delivery</span>
        <span>
          <a href={mapsUrl(l.dest)} target="_blank" rel="noopener noreferrer">
            {l.dest}
          </a>
          <br />
          {fmtDate(l.delivery_date)} {fmtTime(l.delivery_time)}
        </span>
        <span>Dock</span>
        <span>{l.dock || '—'}</span>
        <span>Cargo</span>
        <span>
          {[l.commodity, l.weight && `${l.weight} lbs`, l.loaded_miles != null && `${l.loaded_miles} loaded mi`].filter(Boolean).join(', ') || '—'}
        </span>
        <span>Rate</span>
        <span>{rate == null ? <span className="muted">Not set (Edit load to add it)</span> : <b>{money(rate)}</b>}</span>
        <span>Originals</span>
        <Originals load={l} />
      </div>
      <div>
        <h3 style={{ marginBottom: 8 }}>Status history</h3>
        <ul className="timeline">
          {history.map((h) => (
            <li key={h.id}>
              <b>{h.status}</b>{' '}
              <span className="muted">
                · {fmtDateTime(h.at)} · {nameOf(h.changed_by)}
                {h.on_behalf_of_driver ? ` for ${driverName(h.on_behalf_of_driver)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function EditLoad({ load, onDone }: { load: Load; onDone: () => void }) {
  const [draft, setDraft] = useState<LoadDraft>(() => {
    const { id: _id, org_id: _o, status: _s, created_at: _c, originals_received_at: _ra, originals_received_by: _rb, ...rest } = load
    void _id; void _o; void _s; void _c; void _ra; void _rb
    return { ...rest, ref: rest.ref ?? '', broker: rest.broker ?? '', broker_email: rest.broker_email ?? '' }
  })
  const savedRate = useLoadRate(load.id)
  const [rate, setRate] = useState('')
  const [rateTouched, setRateTouched] = useState(false)
  useEffect(() => {
    if (!rateTouched) setRate(savedRate == null ? '' : savedRate.toFixed(2))
  }, [savedRate, rateTouched])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    if (Number.isNaN(parseRate(rate))) return setErr('The rate must be a number, like 2450 or 2450.00.')
    setBusy(true)
    const { error } = await supabase.from('loads').update(cleanDraft(draft)).eq('id', load.id)
    if (error) {
      setBusy(false)
      return setErr(errorMessage(error))
    }
    try {
      if (rate.trim() !== (savedRate == null ? '' : savedRate.toFixed(2))) await saveLoadRate(load.org_id, load.id, rate)
    } catch (e2) {
      setBusy(false)
      return setErr(errorMessage(e2))
    }
    setBusy(false)
    onDone()
  }
  async function remove() {
    if (!confirm(`Delete ${load.load_no}? Its documents, emails and requests are deleted too. This can't be undone.`)) return
    const { error } = await supabase.from('loads').delete().eq('id', load.id)
    if (error) setErr(errorMessage(error))
  }
  return (
    <form className="stack" onSubmit={save}>
      <LoadFields value={draft} onChange={setDraft} />
      <div className="grid2">
        <RateField
          value={rate}
          onChange={(v) => {
            setRateTouched(true)
            setRate(v)
          }}
        />
      </div>
      {err && <p className="error">{err}</p>}
      <div className="actions">
        <button type="button" className="ghost danger" onClick={remove}>
          Delete load
        </button>
        <span className="grow" />
        <button type="button" className="ghost" onClick={onDone}>
          Cancel
        </button>
        <button className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  )
}

function LoadDocs({ load, editable }: { load: Load; editable: boolean }) {
  const { nameOf } = useOffice()
  const { rows: docs } = useLive<LoadDoc>(
    ['load_docs'],
    () => supabase.from('load_docs').select('*').eq('load_id', load.id).order('created_at', { ascending: false }),
    [load.id],
  )
  const [type, setType] = useState<DocType>('BOL')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function upload(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    setErr(null)
    try {
      for (const f of Array.from(files)) await uploadLoadDoc(load.org_id, load.id, type, f, f.name)
    } catch (e) {
      setErr(errorMessage(e))
    }
    setBusy(false)
  }
  return (
    <div className="stack">
      {editable && (
        <div className="row">
          <select value={type} onChange={(e) => setType(e.target.value as DocType)} style={{ width: 'auto' }}>
            {DOC_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOC_LABEL[t]}
              </option>
            ))}
          </select>
          <label className="check" style={{ cursor: 'pointer' }}>
            <span className="pill burg">{busy ? 'Uploading…' : '+ Upload file'}</span>
            <input
              type="file"
              accept=".pdf,image/*"
              multiple
              hidden
              disabled={busy}
              onChange={(e) => {
                void upload(e.target.files)
                e.target.value = ''
              }}
            />
          </label>
        </div>
      )}
      {err && <p className="error">{err}</p>}
      {docs.length === 0 ? (
        <p className="muted">No documents yet.</p>
      ) : (
        <ul className="list">
          {docs.map((d) => (
            <li key={d.id} className="card item">
              <div>
                <b>{d.filename}</b>
                <div className="meta">
                  <span className="pill">{d.doc_type}</span>
                  <span>{fmtDateTime(d.created_at)}</span>
                  <span>{nameOf(d.uploaded_by)}</span>
                </div>
              </div>
              <button className="small" onClick={() => openDoc(d).catch((e) => setErr(errorMessage(e)))}>
                Open
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function LoadRequests({ load, editable }: { load: Load; editable: boolean }) {
  const { driverName } = useOffice()
  const { rows } = useLive<DriverRequest>(
    ['requests'],
    () => supabase.from('requests').select('*').eq('load_id', load.id).order('created_at', { ascending: false }),
    [load.id],
  )
  if (!rows.length) return <p className="muted">No requests from the driver on this load.</p>
  return (
    <ul className="list">
      {rows.map((r) => (
        <li key={r.id} className="card item">
          <div>
            <span className={r.status === 'Pending' ? 'pill warn' : 'pill ok'}>{r.status}</span> <b>{r.type}</b>
            <div className="meta">
              <span>{driverName(r.by_driver)}</span>
              <span>{fmtDateTime(r.created_at)}</span>
            </div>
            {r.note && <p>{r.note}</p>}
          </div>
          {editable && r.status === 'Pending' && (
            <button className="small" onClick={() => supabase.from('requests').update({ status: 'Seen' }).eq('id', r.id)}>
              Mark seen
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

export function EmailThread({ load, editable }: { load: Load; editable: boolean }) {
  const { nameOf } = useOffice()
  const { rows: emails } = useLive<EmailMessage>(
    ['email_messages'],
    () => supabase.from('email_messages').select('*').eq('load_id', load.id).order('at', { ascending: true }),
    [load.id],
  )
  const [compose, setCompose] = useState<'out' | 'in' | null>(null)
  useEffect(() => {
    if (!editable) return
    const unread = emails.filter((e) => e.direction === 'in' && !e.is_read).map((e) => e.id)
    if (unread.length) void supabase.from('email_messages').update({ is_read: true }).in('id', unread)
  }, [emails, editable])

  return (
    <div className="stack">
      {emails.length === 0 && <p className="muted">No emails with the broker on this load yet.</p>}
      {emails.map((m) => (
        <div key={m.id} className={m.direction === 'in' ? 'card email in' : 'card email'}>
          <div className="row between">
            <span>
              {m.direction === 'in' ? <span className="pill burg">Broker reply</span> : <b>{nameOf(m.sent_by)}</b>}{' '}
              → {m.to_addr || '—'}
              {m.cc_owner ? ' (cc owner)' : ''}
            </span>
            <span className="muted small-text">{fmtDateTime(m.at)}</span>
          </div>
          <b>{m.subject}</b>
          <pre>{m.body}</pre>
          {m.attachments?.length > 0 && <div className="muted small-text">📎 {m.attachments.join(', ')}</div>}
        </div>
      ))}
      {editable && !compose && (
        <div className="row">
          <button className="primary" onClick={() => setCompose('out')}>
            {emails.length ? 'Reply to broker' : 'Email broker'}
          </button>
          <button onClick={() => setCompose('in')}>Log a broker reply</button>
        </div>
      )}
      {compose === 'out' && <EmailComposer load={load} thread={emails} onDone={() => setCompose(null)} />}
      {compose === 'in' && <LogReply load={load} thread={emails} onDone={() => setCompose(null)} />}
    </div>
  )
}

export function EmailComposer({
  load,
  thread,
  onDone,
  preset,
}: {
  load: Load
  thread: EmailMessage[]
  onDone: () => void
  preset?: { subject?: string; body?: string; docIds?: string[] }
}) {
  const { me, isOwner, settings, people } = useOffice()
  const owner = people.find((p) => p.role === 'owner')
  const firstSubject = thread.find((m) => m.subject)?.subject?.replace(/^Re:\s*/i, '')
  const [to, setTo] = useState(load.broker_email ?? '')
  const [cc, setCc] = useState(!isOwner && settings.cc_owner)
  const [subject, setSubject] = useState(
    firstSubject ? `Re: ${firstSubject}` : (preset?.subject ?? `Load ${load.load_no}${load.ref ? ` (ref ${load.ref})` : ''}`),
  )
  const [body, setBody] = useState(preset?.body ?? `Hello,\n\n\n\nThank you,\n${me.name}`)
  const { rows: docs } = useLive<LoadDoc>(['load_docs'], () => supabase.from('load_docs').select('*').eq('load_id', load.id), [load.id])
  const [picked, setPicked] = useState<string[]>(preset?.docIds ?? [])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const [requestId] = useState(() => crypto.randomUUID())
  const canSendDirect = !!settings.inbox_email

  async function send(e: FormEvent) {
    e.preventDefault()
    if (!canSendDirect) return openInMailApp()
    setBusy(true)
    setErr(null)
    try {
      const { data, error } = await supabase.functions.invoke('send-email', {
        body: { load_id: load.id, to: to.trim(), cc_owner: cc, subject, body, doc_ids: picked, request_id: requestId },
      })
      if (error) {
        let msg = error.message
        const ctx = (error as { context?: Response }).context
        if (ctx && typeof ctx.json === 'function') {
          const j = await ctx.json().catch(() => null)
          if (j?.error) msg = j.error
        }
        throw new Error(msg)
      }
      if (data && data.logged === false) {
        // Sent, but the copy on the load failed to save: record it so the team still sees it
        await supabase.from('email_messages').insert({
          org_id: load.org_id, load_id: load.id, direction: 'out', from_addr: settings.inbox_email, to_addr: to,
          cc_owner: cc, subject, body, attachments: docs.filter((d) => picked.includes(d.id)).map((d) => d.filename),
          sent_by: me.id, is_read: true,
        })
      }
      onDone()
    } catch (e2) {
      setErr(errorMessage(e2))
    }
    setBusy(false)
  }

  async function openInMailApp() {
    setBusy(true)
    setErr(null)
    try {
      const chosen = docs.filter((d) => picked.includes(d.id))
      // Files can't be attached through a mail link, so include secure download links (valid 7 days)
      const links = await Promise.all(chosen.map(async (d) => `${d.filename}: ${await docUrl(d, 60 * 60 * 24 * 7)}`))
      const fullBody = links.length ? `${body}\n\nDocuments (links valid for 7 days):\n${links.join('\n')}` : body
      const { error } = await supabase.from('email_messages').insert({
        org_id: load.org_id,
        load_id: load.id,
        direction: 'out',
        from_addr: settings.inbox_email || me.email,
        to_addr: to,
        cc_owner: cc,
        subject,
        body,
        attachments: chosen.map((d) => d.filename),
        sent_by: me.id,
        is_read: true,
      })
      if (error) throw error
      const params = new URLSearchParams()
      if (cc && owner?.email) params.set('cc', owner.email)
      params.set('subject', subject)
      params.set('body', fullBody)
      window.location.href = `mailto:${encodeURIComponent(to)}?${params.toString().replace(/\+/g, '%20')}`
      onDone()
    } catch (e2) {
      setErr(errorMessage(e2))
    }
    setBusy(false)
  }

  return (
    <form className="card pad stack" onSubmit={send}>
      <div className="note">
        {canSendDirect ? (
          <>
            Sends from <b>{settings.inbox_email}</b> with documents attached. A copy goes to that inbox, broker replies arrive
            there, and the message is saved on this load for the whole team.
          </>
        ) : (
          <>
            Opens your email app with this message ready to send. To send straight from RoadHand, the owner sets the shared
            dispatch inbox in Settings. A copy is saved on this load so the whole team sees the thread.
          </>
        )}
      </div>
      <label>
        To<input type="email" required value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      {!isOwner && owner && (
        <label className="check">
          <input type="checkbox" checked={cc} onChange={(e) => setCc(e.target.checked)} /> CC {owner.name} ({owner.email})
        </label>
      )}
      <label>
        Subject<input required value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label>
        Message<textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      {docs.length > 0 && (
        <div>
          <div className="muted small-text">{canSendDirect ? 'Attach documents' : 'Include documents (as secure links)'}</div>
          {docs.map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox"
                checked={picked.includes(d.id)}
                onChange={() => setPicked((p) => (p.includes(d.id) ? p.filter((x) => x !== d.id) : [...p, d.id]))}
              />
              {d.doc_type} · {d.filename}
            </label>
          ))}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      <div className="actions">
        <button type="button" className="ghost" onClick={onDone}>
          Cancel
        </button>
        {canSendDirect && (
          <button type="button" className="ghost" disabled={busy} onClick={openInMailApp}>
            Open in email app instead
          </button>
        )}
        <button className="primary" disabled={busy}>
          {busy ? (canSendDirect ? 'Sending…' : 'Preparing…') : canSendDirect ? 'Send email' : 'Open in email app'}
        </button>
      </div>
    </form>
  )
}

function LogReply({ load, thread, onDone }: { load: Load; thread: EmailMessage[]; onDone: () => void }) {
  const { me } = useOffice()
  const firstSubject = thread.find((m) => m.subject)?.subject?.replace(/^Re:\s*/i, '')
  const [subject, setSubject] = useState(firstSubject ? `Re: ${firstSubject}` : '')
  const [body, setBody] = useState('')
  const [err, setErr] = useState<string | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    const { error } = await supabase.from('email_messages').insert({
      org_id: load.org_id,
      load_id: load.id,
      direction: 'in',
      from_addr: load.broker_email,
      to_addr: me.email,
      subject,
      body,
      is_read: true,
    })
    if (error) return setErr(errorMessage(error))
    onDone()
  }
  return (
    <form className="card pad stack" onSubmit={save}>
      <div className="note">Paste the broker's reply so the whole team can see it on this load.</div>
      <label>
        Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </label>
      <label>
        Reply<textarea required rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      {err && <p className="error">{err}</p>}
      <div className="actions">
        <button type="button" className="ghost" onClick={onDone}>
          Cancel
        </button>
        <button className="primary">Save reply</button>
      </div>
    </form>
  )
}

/** Tiles + filter used on the status monitor */
export function useStatusCounts(loads: Load[]) {
  return useMemo(() => {
    const c = Object.fromEntries(LOAD_FLOW.map((s) => [s, 0])) as Record<LoadStatus, number>
    loads.forEach((l) => (c[l.status] += 1))
    return c
  }, [loads])
}
