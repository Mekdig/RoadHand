import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { supabase, errorMessage } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { isoDate, fmtDate, fmtDateTime, fmtTime, hoursBetween, inRange, toLocalInput, type DateRange } from '../lib/format'
import { downloadCsv, downloadPdf, type Sheet } from '../lib/export'
import {
  NOTIFY_EVENTS,
  type AccessGrant,
  type AuditEntry,
  type Chat,
  type ChatMessage,
  type ClockEditRequest,
  type ClockEntry,
  type Profile,
} from '../lib/types'
import { Empty, Modal, PageHead, RangeBar } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { useScopedLoads } from './loads'

/* ---------------- Chats ---------------- */
export function ChatList({
  me,
  people,
  canCreate,
  readOnly,
}: {
  me: Profile
  people: Profile[]
  canCreate: boolean
  readOnly?: boolean
}) {
  const { rows: chats } = useLive<Chat>(['chats', 'chat_members'], () => supabase.from('chats').select('*').order('name'))
  const [cur, setCur] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const active = chats.find((c) => c.id === cur) ?? chats[0]
  return (
    <div className="chat-layout">
      <div className="card chat-list" style={{ padding: 6 }}>
        {canCreate && !readOnly && (
          <button className="primary" style={{ width: '100%', marginBottom: 6 }} onClick={() => setCreating(true)}>
            + New group chat
          </button>
        )}
        {chats.map((c) => (
          <button key={c.id} className={active?.id === c.id ? 'on' : ''} onClick={() => setCur(c.id)}>
            {c.name}
          </button>
        ))}
        {chats.length === 0 && <p className="muted pad">No chats yet.</p>}
      </div>
      <div>{active ? <ChatRoom chat={active} me={me} people={people} canManage={canCreate && !readOnly} readOnly={readOnly} /> : null}</div>
      {creating && <NewChat people={people} me={me} onClose={() => setCreating(false)} onCreated={setCur} />}
    </div>
  )
}

export function ChatRoom({
  chat,
  me,
  people,
  canManage,
  readOnly,
  placeholder = 'Type a message',
  sendLabel = 'Send',
}: {
  chat: Chat
  me: Profile
  people: Profile[]
  canManage?: boolean
  readOnly?: boolean
  placeholder?: string
  sendLabel?: string
}) {
  const { rows: msgs } = useLive<ChatMessage>(
    ['chat_messages'],
    () => supabase.from('chat_messages').select('*').eq('chat_id', chat.id).order('at').limit(500),
    [chat.id],
  )
  const { rows: members, reload: reloadMembers } = useLive<{ profile_id: string }>(
    ['chat_members'],
    () => supabase.from('chat_members').select('profile_id').eq('chat_id', chat.id),
    [chat.id],
  )
  const [text, setText] = useState('')
  const [add, setAdd] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? 'Unknown'
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [msgs.length])
  const memberIds = new Set(members.map((m) => m.profile_id))

  async function send(e: FormEvent) {
    e.preventDefault()
    const body = text.trim()
    if (!body) return
    setText('')
    const { error } = await supabase.from('chat_messages').insert({ chat_id: chat.id, sender: me.id, body })
    if (error) setErr(errorMessage(error))
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row between">
        <b>{chat.name}</b>
        <span className="muted small-text">{members.length} members</span>
      </div>
      {canManage && (
        <div className="row">
          <select value={add} onChange={(e) => setAdd(e.target.value)} style={{ width: 'auto' }}>
            <option value="">Add a member…</option>
            {people
              .filter((p) => !memberIds.has(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.role})
                </option>
              ))}
          </select>
          <button
            className="small"
            disabled={!add}
            onClick={async () => {
              const { error } = await supabase.from('chat_members').insert({ chat_id: chat.id, profile_id: add })
              if (error) setErr(errorMessage(error))
              setAdd('')
              void reloadMembers()
            }}
          >
            Add
          </button>
        </div>
      )}
      <div className="msgs" ref={box}>
        {msgs.map((m) => (
          <div key={m.id} className={m.sender === me.id ? 'msg me' : 'msg'}>
            <div className="who">
              {name(m.sender)} · {fmtTime(new Date(m.at).toTimeString().slice(0, 5))}
            </div>
            {m.body}
          </div>
        ))}
        {msgs.length === 0 && <p className="muted small-text">No messages yet.</p>}
      </div>
      {err && <p className="error">{err}</p>}
      {!readOnly && memberIds.has(me.id) && (
        <form className="row" onSubmit={send}>
          <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
          <button className="primary">{sendLabel}</button>
        </form>
      )}
    </div>
  )
}

function NewChat({
  people,
  me,
  onClose,
  onCreated,
}: {
  people: Profile[]
  me: Profile
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  async function create(e: FormEvent) {
    e.preventDefault()
    const { data, error } = await supabase
      .from('chats')
      .insert({ org_id: me.org_id, name: name.trim(), created_by: me.id })
      .select('id')
      .single<{ id: string }>()
    if (error) return setErr(errorMessage(error))
    const ids = [...new Set([me.id, ...picked])]
    const m = await supabase.from('chat_members').insert(ids.map((profile_id) => ({ chat_id: data.id, profile_id })))
    if (m.error) return setErr(errorMessage(m.error))
    onCreated(data.id)
    onClose()
  }
  const others = people.filter((p) => p.id !== me.id)
  return (
    <Modal title="New group chat" onClose={onClose}>
      <form className="stack" onSubmit={create}>
        <label>
          Chat name<input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. All drivers" />
        </label>
        <div>
          <div className="row between">
            <span className="muted small-text">Members</span>
            <button type="button" className="link small" onClick={() => setPicked(others.map((p) => p.id))}>
              Select everyone
            </button>
          </div>
          {others.map((p) => (
            <label key={p.id} className="check">
              <input
                type="checkbox"
                checked={picked.includes(p.id)}
                onChange={() => setPicked((x) => (x.includes(p.id) ? x.filter((i) => i !== p.id) : [...x, p.id]))}
              />
              {p.name} <span className="role-pill">{p.role}</span>
            </label>
          ))}
          {others.length === 0 && <p className="muted">Invite dispatchers and drivers first.</p>}
        </div>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Create chat</button>
        </div>
      </form>
    </Modal>
  )
}

export function Chats() {
  const { me, people, isOwner, readOnly } = useOffice()
  return (
    <section className="stack">
      <PageHead title="Chats" sub="Group conversations for your team and drivers." />
      <ChatList me={me} people={people} canCreate={isOwner} readOnly={readOnly} />
    </section>
  )
}

/* ---------------- Time clock ---------------- */
function getPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { timeout: 8000, maximumAge: 60000 },
    )
  })
}
const place = (lat: number | null, lng: number | null, label: string | null) =>
  label || (lat != null && lng != null ? `${lat.toFixed(3)}, ${lng.toFixed(3)}` : '—')

export function TimeClock() {
  const { me, isOwner, nameOf, readOnly } = useOffice()
  const { rows: entries } = useLive<ClockEntry>(['clock_entries'], () =>
    supabase.from('clock_entries').select('*').order('in_at', { ascending: false }).limit(500),
  )
  const { rows: edits } = useLive<ClockEditRequest>(['clock_edit_requests'], () =>
    supabase.from('clock_edit_requests').select('*').order('created_at', { ascending: false }).limit(200),
  )
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [fix, setFix] = useState<ClockEntry | null>(null)
  const [range, setRange] = useState<DateRange>({ preset: 'week', from: '', to: '' })
  const mine = entries.filter((e) => e.profile_id === me.id)
  const open = mine.find((e) => !e.out_at)
  const shown = (isOwner ? entries : mine).filter((e) => inRange(isoDate(new Date(e.in_at)), range))
  const pendingFor = (id: string) => edits.find((x) => x.entry_id === id && x.status === 'Pending')

  async function clock(kind: 'in' | 'out') {
    setBusy(true)
    setErr(null)
    const pos = await getPosition()
    const { error } = await supabase.rpc(kind === 'in' ? 'clock_in' : 'clock_out', {
      p_lat: pos?.lat ?? null,
      p_lng: pos?.lng ?? null,
      p_label: null,
    })
    setBusy(false)
    if (error) setErr(errorMessage(error))
  }

  function sheet(): Sheet {
    return {
      name: 'Time clock',
      head: ['Person', 'Clock in', 'In location', 'Clock out', 'Out location', 'Hours'],
      rows: shown.map((e) => [
        nameOf(e.profile_id),
        fmtDateTime(e.in_at),
        place(e.in_lat, e.in_lng, e.in_label),
        e.out_at ? fmtDateTime(e.out_at) : '',
        e.out_at ? place(e.out_lat, e.out_lng, e.out_label) : '',
        hoursBetween(e.in_at, e.out_at)?.toFixed(2) ?? '',
      ]),
    }
  }

  return (
    <section className="stack">
      <PageHead
        title="Time clock"
        sub={isOwner ? 'Dispatcher hours and time-correction requests.' : 'Clock in and out. Times are stamped by the system.'}
        actions={
          <>
            <button className="small" onClick={() => downloadCsv(sheet(), 'time-clock.csv')}>
              Spreadsheet
            </button>
            <button className="small" onClick={() => downloadPdf('Time clock', [sheet()], 'time-clock.pdf')}>
              PDF
            </button>
          </>
        }
      />
      {me.role === 'dispatcher' && !readOnly && (
        <div className="card pad stack">
          <div className="note">
            Your location is recorded only at the moment you clock in or out (if your browser allows it), and only the
            owner can see it.
          </div>
          {open ? (
            <>
              <p>
                Clocked in since <b>{fmtDateTime(open.in_at)}</b>
              </p>
              <button className="primary big" disabled={busy} onClick={() => clock('out')}>
                Clock out
              </button>
            </>
          ) : (
            <button className="primary big" disabled={busy} onClick={() => clock('in')}>
              Clock in
            </button>
          )}
          {err && <p className="error">{err}</p>}
        </div>
      )}

      {isOwner && <EditApprovals edits={edits.filter((x) => x.status === 'Pending')} entries={entries} />}

      <RangeBar value={range} onChange={setRange} hint="by clock-in date" />
      {shown.length === 0 ? (
        <Empty>No time entries in this range.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                {isOwner && <th>Dispatcher</th>}
                <th>Clock in</th>
                {isOwner && <th>In location</th>}
                <th>Clock out</th>
                {isOwner && <th>Out location</th>}
                <th>Hours</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id}>
                  {isOwner && <td>{nameOf(e.profile_id)}</td>}
                  <td className="nowrap">{fmtDateTime(e.in_at)}</td>
                  {isOwner && <td className="small-text">{place(e.in_lat, e.in_lng, e.in_label)}</td>}
                  <td className="nowrap">{e.out_at ? fmtDateTime(e.out_at) : <span className="pill ok">On the clock</span>}</td>
                  {isOwner && <td className="small-text">{e.out_at ? place(e.out_lat, e.out_lng, e.out_label) : ''}</td>}
                  <td>{hoursBetween(e.in_at, e.out_at)?.toFixed(1) ?? '…'}</td>
                  <td className="nowrap">
                    {e.profile_id === me.id &&
                      !readOnly &&
                      (pendingFor(e.id) ? (
                        <span className="pill warn">Correction pending</span>
                      ) : (
                        <button className="small" onClick={() => setFix(e)}>
                          Request correction
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!isOwner && edits.length > 0 && (
        <div className="card pad">
          <h3>My correction requests</h3>
          <ul className="list" style={{ marginTop: 8 }}>
            {edits.map((x) => (
              <li key={x.id} className="row between">
                <span>
                  {x.new_in_at && <>In → {fmtDateTime(x.new_in_at)} </>}
                  {x.new_out_at && <>Out → {fmtDateTime(x.new_out_at)} </>}
                  <span className="muted">· {x.reason}</span>
                  {x.decision_note && <span className="muted"> · Owner: {x.decision_note}</span>}
                </span>
                <span className={x.status === 'Approved' ? 'pill ok' : x.status === 'Denied' ? 'pill' : 'pill warn'}>
                  {x.status}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {fix && <CorrectionForm entry={fix} onClose={() => setFix(null)} />}
    </section>
  )
}

function CorrectionForm({ entry, onClose }: { entry: ClockEntry; onClose: () => void }) {
  const { me } = useOffice()
  const [inAt, setInAt] = useState(toLocalInput(entry.in_at))
  const [outAt, setOutAt] = useState(toLocalInput(entry.out_at))
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    const newIn = inAt && inAt !== toLocalInput(entry.in_at) ? new Date(inAt).toISOString() : null
    const newOut = outAt && outAt !== toLocalInput(entry.out_at) ? new Date(outAt).toISOString() : null
    if (!newIn && !newOut) return setErr('Change the clock-in or clock-out time first.')
    const { error } = await supabase.from('clock_edit_requests').insert({
      org_id: me.org_id,
      entry_id: entry.id,
      requested_by: me.id,
      new_in_at: newIn,
      new_out_at: newOut,
      reason: reason.trim(),
    })
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  return (
    <Modal title="Request a time correction" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">The owner reviews your request. The entry only changes if they approve it.</p>
        <div className="grid2">
          <label>
            Clock in<input type="datetime-local" value={inAt} onChange={(e) => setInAt(e.target.value)} />
          </label>
          <label>
            Clock out<input type="datetime-local" value={outAt} onChange={(e) => setOutAt(e.target.value)} />
          </label>
        </div>
        <label>
          Reason<textarea required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out" />
        </label>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Send request</button>
        </div>
      </form>
    </Modal>
  )
}

function EditApprovals({ edits, entries }: { edits: ClockEditRequest[]; entries: ClockEntry[] }) {
  const { nameOf } = useOffice()
  const [err, setErr] = useState<string | null>(null)
  if (!edits.length) return null
  async function decide(id: string, approve: boolean) {
    const note = approve ? null : prompt('Reason for denying (optional):') || null
    const { error } = await supabase.rpc('decide_clock_edit', { p_request: id, p_approve: approve, p_note: note })
    if (error) setErr(errorMessage(error))
  }
  return (
    <div className="card pad" style={{ borderColor: 'var(--amber)', borderWidth: 2 }}>
      <h3>Time corrections waiting for you</h3>
      {err && <p className="error">{err}</p>}
      <ul className="list" style={{ marginTop: 8 }}>
        {edits.map((x) => {
          const e = entries.find((en) => en.id === x.entry_id)
          return (
            <li key={x.id} className="item card">
              <div>
                <b>{nameOf(x.requested_by)}</b> · {x.reason}
                <div className="meta">
                  {x.new_in_at && (
                    <span>
                      In: {e ? fmtDateTime(e.in_at) : '?'} → <b>{fmtDateTime(x.new_in_at)}</b>
                    </span>
                  )}
                  {x.new_out_at && (
                    <span>
                      Out: {e?.out_at ? fmtDateTime(e.out_at) : 'none'} → <b>{fmtDateTime(x.new_out_at)}</b>
                    </span>
                  )}
                </div>
              </div>
              <div className="row">
                <button className="small primary" onClick={() => decide(x.id, true)}>
                  Approve
                </button>
                <button className="small" onClick={() => decide(x.id, false)}>
                  Deny
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/* ---------------- Shared portal access ---------------- */
export function AccessPanel() {
  const { me, isOwner, dispatchers, nameOf, setViewAs, viewAs } = useOffice()
  const { rows: grants } = useLive<AccessGrant>(['access_grants'], () =>
    supabase.from('access_grants').select('*').order('created_at', { ascending: false }),
  )
  const [err, setErr] = useState<string | null>(null)
  const setStatus = async (id: string, status: AccessGrant['status']) => {
    const { error } = await supabase.from('access_grants').update({ status }).eq('id', id)
    if (error) setErr(errorMessage(error))
  }
  if (isOwner) {
    return (
      <div className="card pad">
        <h2>Portal access between dispatchers</h2>
        <p className="muted small-text">
          A dispatcher can view another's drivers and loads (read-only) after requesting and being approved. You can
          approve, deny or revoke at any time.
        </p>
        {err && <p className="error">{err}</p>}
        {grants.length === 0 ? (
          <p className="muted">No requests yet.</p>
        ) : (
          <ul className="list" style={{ marginTop: 8 }}>
            {grants.map((g) => (
              <li key={g.id} className="row between">
                <span>
                  {nameOf(g.requester)} → {nameOf(g.target)}{' '}
                  <span className={g.status === 'Approved' ? 'pill ok' : g.status === 'Pending' ? 'pill warn' : 'pill'}>
                    {g.status}
                  </span>
                </span>
                <span className="row">
                  {g.status === 'Pending' && (
                    <>
                      <button className="small primary" onClick={() => setStatus(g.id, 'Approved')}>
                        Approve
                      </button>
                      <button className="small" onClick={() => setStatus(g.id, 'Denied')}>
                        Deny
                      </button>
                    </>
                  )}
                  {g.status === 'Approved' && (
                    <button className="small" onClick={() => setStatus(g.id, 'Revoked')}>
                      Revoke
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  const incoming = grants.filter((g) => g.target === me.id && g.status === 'Pending')
  const others = dispatchers.filter((d) => d.id !== me.id)
  return (
    <div className="card pad stack">
      <h2>Portal access</h2>
      {err && <p className="error">{err}</p>}
      <div>
        <h3>Requests to view your portal</h3>
        {incoming.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          incoming.map((g) => (
            <div key={g.id} className="row between" style={{ padding: '6px 0' }}>
              <span>{nameOf(g.requester)} wants to view your drivers and loads (read-only)</span>
              <span className="row">
                <button className="small primary" onClick={() => setStatus(g.id, 'Approved')}>
                  Approve
                </button>
                <button className="small" onClick={() => setStatus(g.id, 'Denied')}>
                  Deny
                </button>
              </span>
            </div>
          ))
        )}
      </div>
      <div>
        <h3>View another dispatcher's portal</h3>
        {others.length === 0 && <p className="muted">No other dispatchers yet.</p>}
        {others.map((u) => {
          const g = grants.find((x) => x.requester === me.id && x.target === u.id && (x.status === 'Pending' || x.status === 'Approved'))
          return (
            <div key={u.id} className="row between" style={{ padding: '6px 0' }}>
              <span>{u.name}</span>
              {!g ? (
                <button
                  className="small"
                  onClick={async () => {
                    const { error } = await supabase
                      .from('access_grants')
                      .insert({ org_id: me.org_id, requester: me.id, target: u.id, status: 'Pending' })
                    if (error) setErr(errorMessage(error))
                  }}
                >
                  Request access
                </button>
              ) : g.status === 'Pending' ? (
                <span className="pill warn">Waiting for approval</span>
              ) : (
                <button className="small primary" disabled={viewAs === u.id} onClick={() => setViewAs(u.id)}>
                  {viewAs === u.id ? 'Viewing' : 'Open portal (view only)'}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ---------------- Reports ---------------- */
export function Reports() {
  const { isOwner, nameOf, driverName } = useOffice()
  const { loads } = useScopedLoads()
  const [range, setRange] = useState<DateRange>({ preset: 'week', from: '', to: '' })
  const [by, setBy] = useState<'dispatcher' | 'driver'>(isOwner ? 'dispatcher' : 'driver')
  const ranged = loads.filter((l) => inRange(l.pickup_date, range))
  const groups = useMemo(() => {
    const m = new Map<string, typeof ranged>()
    ranged.forEach((l) => {
      const key = by === 'driver' ? driverName(l.driver_id) : nameOf(l.dispatcher_id)
      m.set(key, [...(m.get(key) ?? []), l])
    })
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [ranged, by, nameOf, driverName])

  const sheets = (): Sheet[] => [
    {
      name: 'Summary',
      head: [by === 'driver' ? 'Driver' : 'Dispatcher', 'Loads', 'Delivered', 'In progress'],
      rows: groups.map(([k, g]) => [k, g.length, g.filter((l) => l.status === 'Empty').length, g.filter((l) => l.status !== 'Empty').length]),
    },
    {
      name: 'Loads',
      head: ['Load', 'Ref', 'Dispatcher', 'Driver', 'Broker', 'Pickup', 'Delivery', 'Origin', 'Destination', 'Status'],
      rows: ranged.map((l) => [
        l.load_no,
        l.ref,
        nameOf(l.dispatcher_id),
        driverName(l.driver_id),
        l.broker,
        `${l.pickup_date ?? ''} ${l.pickup_time?.slice(0, 5) ?? ''}`.trim(),
        `${l.delivery_date ?? ''} ${l.delivery_time?.slice(0, 5) ?? ''}`.trim(),
        l.origin,
        l.dest,
        l.status,
      ]),
    },
  ]
  const label = range.preset === 'all' ? 'all dates' : range.preset === 'custom' ? `${range.from} to ${range.to}` : range.preset === 'today' ? 'today' : range.preset === 'week' ? 'this week' : 'next week'

  return (
    <section className="stack">
      <PageHead
        title="Reports"
        sub="Loads for any date range, grouped and ready to download."
        actions={
          <>
            <button className="small" onClick={() => downloadCsv(sheets()[1], 'loads-report.csv')}>
              Spreadsheet
            </button>
            <button className="small primary" onClick={() => downloadPdf(`Loads report (${label})`, sheets(), 'loads-report.pdf')}>
              Download PDF
            </button>
          </>
        }
      />
      <div className="row">
        <RangeBar value={range} onChange={setRange} />
        <select value={by} onChange={(e) => setBy(e.target.value as 'dispatcher' | 'driver')} style={{ width: 'auto' }}>
          {isOwner && <option value="dispatcher">Group by dispatcher</option>}
          <option value="driver">Group by driver</option>
        </select>
      </div>
      {groups.length === 0 ? (
        <Empty>No loads in this range.</Empty>
      ) : (
        groups.map(([k, g]) => (
          <div key={k} className="card pad">
            <div className="row between">
              <b>{k}</b>
              <span className="muted small-text">
                {g.length} loads · {g.filter((l) => l.status === 'Empty').length} delivered
              </span>
            </div>
            {g.map((l) => (
              <div key={l.id} className="small-text" style={{ padding: '3px 0' }}>
                {l.load_no} · {fmtDate(l.pickup_date)} → {fmtDate(l.delivery_date)} · {l.broker || '—'} · {l.status}
              </div>
            ))}
          </div>
        ))
      )}
    </section>
  )
}

/* ---------------- Settings ---------------- */
export function Settings() {
  const { isOwner, settings, me, reloadSettings } = useOffice()
  const [cc, setCc] = useState(settings.cc_owner)
  const [inbox, setInbox] = useState(settings.inbox_email ?? '')
  const [events, setEvents] = useState<string[]>(settings.notify_events)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    setCc(settings.cc_owner)
    setInbox(settings.inbox_email ?? '')
    setEvents(settings.notify_events)
  }, [settings])
  async function save(e: FormEvent) {
    e.preventDefault()
    setErr(null)
    const { error } = await supabase.from('org_settings').upsert({
      org_id: me.org_id,
      cc_owner: cc,
      inbox_email: inbox.trim().toLowerCase() || null,
      notify_events: events,
      updated_at: new Date().toISOString(),
    })
    if (error) return setErr(errorMessage(error))
    await reloadSettings()
    setMsg('Settings saved.')
    setTimeout(() => setMsg(null), 2500)
  }
  return (
    <section className="stack">
      <PageHead title="Settings" sub={isOwner ? 'Company-wide settings for your carrier.' : 'Set by your carrier owner.'} />
      <form className="stack" onSubmit={save}>
        <fieldset disabled={!isOwner} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <div className="card pad stack">
            <h2>Broker emails</h2>
            <label className="check">
              <input type="checkbox" checked={cc} onChange={(e) => setCc(e.target.checked)} /> Copy the owner on every
              broker email by default (dispatchers can untick it on a single email)
            </label>
            <label>
              Shared dispatch inbox
              <input type="email" value={inbox} onChange={(e) => setInbox(e.target.value)} placeholder="dispatch@yourcompany.com" />
              <small className="muted">
                The company address broker emails are sent from (its domain must be verified for sending). Each email
                sent from RoadHand also lands in this inbox as a copy, and broker replies go here.
              </small>
            </label>
          </div>
          <div className="card pad stack">
            <h2>Email notifications</h2>
            <p className="muted small-text">Choose which events should email the owner and the load's dispatcher.</p>
            {NOTIFY_EVENTS.map(([key, label]) => (
              <label key={key} className="check">
                <input
                  type="checkbox"
                  checked={events.includes(key)}
                  onChange={() => setEvents((x) => (x.includes(key) ? x.filter((y) => y !== key) : [...x, key]))}
                />
                {label}
              </label>
            ))}
            <div className="note">Your choices are saved now. Emails start sending once an email provider is connected.</div>
          </div>
        </fieldset>
        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}
        {isOwner && (
          <div className="actions">
            <button className="primary">Save settings</button>
          </div>
        )}
      </form>
      <p className="muted small-text">Invoice settings (company details, layout, terms, numbering, factoring) are under Accounting → Invoice settings.</p>
    </section>
  )
}

/* ---------------- Activity ---------------- */
export function Activity() {
  const { nameOf, driverName } = useOffice()
  const [limit, setLimit] = useState(100)
  const { rows } = useLive<AuditEntry>(
    ['audit_log'],
    () => supabase.from('audit_log').select('*').order('at', { ascending: false }).limit(limit),
    [limit],
  )
  const [q, setQ] = useState('')
  const shown = rows.filter((r) => !q || (r.action + nameOf(r.actor)).toLowerCase().includes(q.toLowerCase()))
  return (
    <section className="stack">
      <PageHead title="Activity" sub="Who did what, and when. Actions taken for a driver are marked." />
      <input placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
      {shown.length === 0 ? (
        <Empty>No activity yet.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{fmtDateTime(r.at)}</td>
                  <td>{nameOf(r.actor)}</td>
                  <td>
                    {r.action}
                    {r.on_behalf_of_driver && <span className="pill burg"> for {driverName(r.on_behalf_of_driver)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length >= limit && (
        <button className="small" onClick={() => setLimit(limit + 200)}>
          Show more
        </button>
      )}
    </section>
  )
}

