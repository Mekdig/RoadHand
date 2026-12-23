import { useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { addDays, fmtTime, isoDate, shortPlace, weekStart } from '../lib/format'
import { money } from '../lib/invoicePdf'
import { daysUntil, expiryRows, expiryState, fmtExpiry, WARN_DAYS } from '../lib/compliance'
import { LOAD_FLOW, type BillOfSale, type DriverRequest, type DriverTimeOff, type Invoice, type Load } from '../lib/types'
import { StatusPill } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { LoadDetail, useScopedLoads } from './loads'
import { isOverdue, useInvoices } from './Invoices'
import { ExpiryPill, useComplianceItems } from './Compliance'
import { ProfitLoss } from './Profit'

type View = 'dispatch' | 'management' | 'accounting' | 'safety'
const VIEW_KEY = 'roadhand.dashboardView'
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const sum = (xs: Invoice[]) => xs.reduce((a, i) => a + Number(i.total), 0)
const localDay = (ts: string) => isoDate(new Date(ts))
const firstName = (n: string) => n.trim().split(/\s+/)[0] || n

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

/* ---------- small building blocks ---------- */
function Tile({ label, value, sub, tone, onClick }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'bad' | 'warn' | 'good'; onClick?: () => void }) {
  const color = tone === 'bad' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : tone === 'good' ? 'var(--ok)' : undefined
  const body = (
    <>
      <div className="muted small-text">{label}</div>
      <div style={{ fontSize: 26, fontWeight: 700, color, lineHeight: 1.2 }}>{value}</div>
      {sub && <div className="muted small-text">{sub}</div>}
    </>
  )
  return onClick ? (
    <button type="button" className="card pad dash-tile" onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="card pad dash-tile">{body}</div>
  )
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="card pad stack dash-panel">
      <div className="row between">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </div>
  )
}

function Delta({ now, before, money: isMoney }: { now: number; before: number; money?: boolean }) {
  if (!before && !now) return <span className="muted">no change</span>
  const diff = now - before
  const txt = isMoney ? money(Math.abs(diff)) : Math.abs(diff)
  return (
    <span style={{ color: diff > 0 ? 'var(--ok)' : diff < 0 ? 'var(--danger)' : undefined }}>
      {diff > 0 ? '▲' : diff < 0 ? '▼' : '•'} {txt} vs last {isMoney ? 'month' : 'week'}
    </span>
  )
}

/** Single-series column chart (one hue), with hover values. */
function Columns({ data, format, highlightLast = true }: { data: { label: string; value: number; sub?: string }[]; format: (n: number) => string; highlightLast?: boolean }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <div className="dash-cols" role="img" aria-label={data.map((d) => `${d.label}: ${format(d.value)}`).join(', ')}>
      {data.map((d, i) => (
        <div key={i} className="dash-col" title={`${d.sub ?? d.label}: ${format(d.value)}`}>
          <span className="dash-col-val">{d.value ? format(d.value) : ''}</span>
          <div className="dash-col-bar" style={{ height: `${Math.max(d.value ? 3 : 0, (d.value / max) * 100)}%`, opacity: !highlightLast || i === data.length - 1 ? 1 : 0.55 }} />
          <span className="dash-col-label">{d.label}</span>
        </div>
      ))}
    </div>
  )
}

/** Horizontal bar list: label, value, bar (one hue). */
function Bars({ rows, format }: { rows: { label: string; value: number; sub?: string }[]; format: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (!rows.length) return <p className="muted small-text">Nothing yet.</p>
  return (
    <div className="stack" style={{ gap: 8 }}>
      {rows.map((r) => (
        <div key={r.label} title={`${r.label}: ${format(r.value)}`}>
          <div className="row between small-text">
            <span>
              {r.label} {r.sub && <span className="muted">· {r.sub}</span>}
            </span>
            <b>{format(r.value)}</b>
          </div>
          <div className="dash-track">
            <div className="dash-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- page ---------- */
export function Dashboard({ go }: { go: (page: string) => void }) {
  const { me, isOwner, has } = useOffice()
  const office = me.role === 'owner' || me.role === 'dispatcher'
  const views = (
    [
      ['dispatch', 'Dispatch', office],
      ['management', 'Management', isOwner],
      ['accounting', 'Accounting', office || has('accounting')],
      ['safety', 'Safety', office || has('safety')],
    ] as [View, string, boolean][]
  )
    .filter((v) => v[2])
    .map(([k, label]) => [k, label] as [View, string])
  const [view, setViewState] = useState<View>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY) as View | null
      if (v && views.some(([k]) => k === v)) return v
    } catch {
      /* storage unavailable */
    }
    return isOwner ? 'management' : office ? 'dispatch' : has('accounting') ? 'accounting' : 'safety'
  })
  const setView = (v: View) => {
    setViewState(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* ignore */
    }
  }
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })

  return (
    <section className="stack">
      <div className="dash-hero">
        <div>
          <div className="muted small-text">{today}</div>
          <h1 style={{ margin: '2px 0 0' }}>
            {greeting()}, {firstName(me.name)}
          </h1>
        </div>
        <div className="dash-switch" role="tablist" aria-label="Dashboard view">
          {views.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {view === 'dispatch' && views.some(([k]) => k === 'dispatch') && <DispatchView go={go} />}
      {view === 'management' && isOwner && <ManagementView go={go} />}
      {view === 'accounting' && views.some(([k]) => k === 'accounting') && <AccountingView go={go} />}
      {view === 'safety' && views.some(([k]) => k === 'safety') && <SafetyView go={go} />}
    </section>
  )
}

/* ---------- Dispatch ---------- */
function DispatchView({ go }: { go: (page: string) => void }) {
  const { drivers, scope, driverName } = useOffice()
  const { loads } = useScopedLoads()
  const [open, setOpen] = useState<Load | null>(null)
  const { rows: reqs } = useLive<DriverRequest>(['requests'], () => supabase.from('requests').select('*').eq('status', 'Pending'))
  const { rows: mail } = useLive<{ id: string; load_id: string }>(['email_messages'], () =>
    supabase.from('email_messages').select('id,load_id').eq('direction', 'in').eq('is_read', false),
  )
  const { rows: timeOff } = useLive<DriverTimeOff>(['driver_time_off'], () => supabase.from('driver_time_off').select('*'))
  const { rows: invoices } = useInvoices()
  const t = isoDate(new Date())
  const tm = addDays(t, 1)
  const ids = new Set(loads.map((l) => l.id))
  const active = loads.filter((l) => l.status !== 'Empty')
  const pickups = loads.filter((l) => l.pickup_date === t)
  const deliveries = loads.filter((l) => l.delivery_date === t)
  const myReqs = reqs.filter((r) => ids.has(r.load_id))
  const myMail = mail.filter((m) => ids.has(m.load_id))
  const invoiced = new Set(invoices.filter((i) => i.status !== 'Void').map((i) => i.load_id))
  const noOriginals = loads.filter((l) => l.status === 'Empty' && !l.originals_received_at)
  const notInvoiced = loads.filter((l) => l.status === 'Empty' && !invoiced.has(l.id))
  const myDrivers = drivers.filter((d) => d.status === 'Active' && (!scope || d.dispatcher_id === scope))
  const offToday = new Set(timeOff.filter((o) => o.start_date <= t && o.end_date >= t).map((o) => o.driver_id))

  const stops = loads
    .flatMap((l) => [
      ...(l.pickup_date === t || l.pickup_date === tm ? [{ l, kind: 'Pickup', day: l.pickup_date!, time: l.pickup_time, place: l.origin }] : []),
      ...(l.delivery_date === t || l.delivery_date === tm ? [{ l, kind: 'Delivery', day: l.delivery_date!, time: l.delivery_time, place: l.dest }] : []),
    ])
    .sort((a, b) => (a.day + (a.time ?? '99')).localeCompare(b.day + (b.time ?? '99')))

  const todo = [
    myReqs.length && { n: myReqs.length, text: 'accessory request(s) waiting', page: 'requests' },
    myMail.length && { n: myMail.length, text: 'unread broker email(s)', page: 'inbox' },
    notInvoiced.length && { n: notInvoiced.length, text: 'delivered load(s) not invoiced', page: 'invoices' },
    noOriginals.length && { n: noOriginals.length, text: 'delivered load(s) missing originals', page: 'loads' },
  ].filter(Boolean) as { n: number; text: string; page: string }[]

  return (
    <div className="stack">
      <div className="dash-tiles">
        <Tile label="Pickups today" value={pickups.length} sub={`${loads.filter((l) => l.pickup_date === tm).length} tomorrow`} />
        <Tile label="Deliveries today" value={deliveries.length} sub={`${loads.filter((l) => l.delivery_date === tm).length} tomorrow`} />
        <Tile label="Loads on the road" value={active.length} sub={`${myDrivers.length} active drivers`} />
        <Tile label="Needs attention" value={todo.reduce((a, x) => a + x.n, 0)} tone={todo.length ? 'warn' : 'good'} sub={todo.length ? 'see the list below' : 'all clear'} />
      </div>

      <Panel title="Load pipeline" action={<button className="small" onClick={() => go('loads')}>Load manager</button>}>
        <div className="dash-pipe">
          {LOAD_FLOW.map((s) => {
            const xs = loads.filter((l) => l.status === s && (s !== 'Empty' || l.delivery_date === t || l.delivery_date === addDays(t, -1)))
            return (
              <div key={s} className="dash-pipe-col">
                <div className="row between">
                  <StatusPill status={s} />
                  <b>{xs.length}</b>
                </div>
                {xs.slice(0, 4).map((l) => (
                  <button key={l.id} className="dash-chip" onClick={() => setOpen(l)}>
                    <b>{l.load_no}</b>
                    <span className="muted"> {driverName(l.driver_id)}</span>
                  </button>
                ))}
                {xs.length > 4 && <span className="muted small-text">+{xs.length - 4} more</span>}
              </div>
            )
          })}
        </div>
        <p className="muted small-text">"Empty" shows loads delivered today or yesterday.</p>
      </Panel>

      <div className="dash-grid">
        <Panel title="Today and tomorrow">
          {stops.length === 0 ? (
            <p className="muted small-text">No pickups or deliveries scheduled.</p>
          ) : (
            <ol className="dash-timeline">
              {stops.slice(0, 12).map((s, i) => (
                <li key={i} className={s.kind === 'Pickup' ? 'pu' : 'del'}>
                  <button className="link" onClick={() => setOpen(s.l)}>
                    <b>{s.day === t ? 'Today' : 'Tomorrow'} {s.time ? fmtTime(s.time) : ''}</b> · {s.kind} · {shortPlace(s.place)}
                  </button>
                  <div className="muted small-text">
                    {s.l.load_no} · {driverName(s.l.driver_id)}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel title="To do">
          {todo.length === 0 ? (
            <p className="muted small-text">Nothing waiting. Nice work.</p>
          ) : (
            todo.map((x) => (
              <button key={x.page} className="dash-todo" onClick={() => go(x.page)}>
                <span className="badge" style={{ marginInlineStart: 0 }}>{x.n}</span> {x.text}
              </button>
            ))
          )}
        </Panel>
      </div>

      <Panel title="Driver board" action={<button className="small" onClick={() => go('schedule')}>Schedule</button>}>
        <div className="dash-drivers">
          {myDrivers.map((d) => {
            const cur = active.filter((l) => l.driver_id === d.id).sort((a, b) => (a.pickup_date ?? '').localeCompare(b.pickup_date ?? ''))[0]
            const off = offToday.has(d.id)
            return (
              <div key={d.id} className="dash-driver">
                <div className="row between">
                  <b>{d.name}</b>
                  {off ? <span className="pill">Off today</span> : cur ? <StatusPill status={cur.status} /> : <span className="pill ok">Available</span>}
                </div>
                <div className="muted small-text">{[d.truck && `Truck ${d.truck}`, d.trailer && `Trailer ${d.trailer}`].filter(Boolean).join(' · ') || ' '}</div>
                {cur ? (
                  <button className="link small-text" onClick={() => setOpen(cur)}>
                    {cur.load_no}: {shortPlace(cur.origin)} → {shortPlace(cur.dest)}
                  </button>
                ) : (
                  <span className="small-text muted">{off ? 'Not dispatchable today' : 'No active load'}</span>
                )}
              </div>
            )
          })}
          {myDrivers.length === 0 && <p className="muted small-text">No active drivers.</p>}
        </div>
      </Panel>
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

/* ---------- Management ---------- */
const MGMT_KEY = 'roadhand.managementTab'
function ManagementView({ go }: { go: (page: string) => void }) {
  const [tab, setTab] = useState<'overview' | 'pnl'>(() => {
    try {
      return localStorage.getItem(MGMT_KEY) === 'pnl' ? 'pnl' : 'overview'
    } catch {
      return 'overview'
    }
  })
  const pick = (t: 'overview' | 'pnl') => {
    setTab(t)
    try {
      localStorage.setItem(MGMT_KEY, t)
    } catch {
      /* private mode */
    }
  }
  return (
    <div className="stack">
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="seg" style={{ margin: 0 }} role="tablist">
          <button role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : ''} onClick={() => pick('overview')}>
            Overview
          </button>
          <button role="tab" aria-selected={tab === 'pnl'} className={tab === 'pnl' ? 'on' : ''} onClick={() => pick('pnl')}>
            Profit &amp; loss
          </button>
        </div>
        {tab === 'pnl' && (
          <button className="small ghost" onClick={() => go('expenses')}>
            Company expenses →
          </button>
        )}
      </div>
      {tab === 'pnl' ? <ProfitLoss /> : <ManagementOverview go={go} />}
    </div>
  )
}

function ManagementOverview({ go }: { go: (page: string) => void }) {
  const { dispatchers, people, drivers, nameOf } = useOffice()
  const { loads } = useScopedLoads()
  const { rows: invoices } = useInvoices()
  const { rows: rates } = useLive<{ load_id: string; rate: number }>(['load_rates'], () => supabase.from('load_rates').select('load_id,rate'))
  const { rows: clock } = useLive<{ id: string; profile_id: string; out_at: string | null }>(['clock_entries'], () =>
    supabase.from('clock_entries').select('id,profile_id,out_at').is('out_at', null),
  )
  const { rows: items } = useComplianceItems()
  const t = isoDate(new Date())
  const wk = weekStart(t)
  const lastWk = addDays(wk, -7)
  const month = t.slice(0, 7)
  const lastMonth = isoDate(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)).slice(0, 7)
  const rateOf = new Map(rates.map((r) => [r.load_id, Number(r.rate)]))
  const loadsThisWeek = loads.filter((l) => l.pickup_date && l.pickup_date >= wk && l.pickup_date <= addDays(wk, 6))
  const loadsLastWeek = loads.filter((l) => l.pickup_date && l.pickup_date >= lastWk && l.pickup_date < wk)
  const live = invoices.filter((i) => i.status !== 'Void' && i.status !== 'Draft')
  const billedMonth = live.filter((i) => i.issue_date.startsWith(month))
  const billedLast = live.filter((i) => i.issue_date.startsWith(lastMonth))
  const unpaid = invoices.filter((i) => i.status === 'Sent')
  const overdue = unpaid.filter(isOverdue)
  const monthLoads = loads.filter((l) => (l.pickup_date ?? '').startsWith(month))
  const monthRates = monthLoads.map((l) => rateOf.get(l.id)).filter((x): x is number => x != null)
  const avgRate = monthRates.length ? monthRates.reduce((a, b) => a + b, 0) / monthRates.length : 0

  const weeks = Array.from({ length: 8 }, (_, i) => addDays(wk, -7 * (7 - i)))
  const weekly = weeks.map((w) => ({
    label: new Date(w + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    sub: `Week of ${new Date(w + 'T00:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`,
    value: loads.filter((l) => l.pickup_date && l.pickup_date >= w && l.pickup_date <= addDays(w, 6)).reduce((a, l) => a + (rateOf.get(l.id) ?? 0), 0),
  }))
  const team = [...dispatchers, ...people.filter((p) => p.role === 'owner')]
  const board = team
    .map((p) => {
      const xs = monthLoads.filter((l) => l.dispatcher_id === p.id)
      return { label: p.name, value: xs.reduce((a, l) => a + (rateOf.get(l.id) ?? 0), 0), sub: `${xs.length} load${xs.length === 1 ? '' : 's'}` }
    })
    .filter((r) => r.value > 0 || r.sub !== '0 loads')
    .sort((a, b) => b.value - a.value)
  const activeDrivers = drivers.filter((d) => d.status === 'Active')
  const busy = new Set(loads.filter((l) => l.status !== 'Empty').map((l) => l.driver_id))
  const compliance = expiryRows(drivers, items)
  const expired = compliance.filter((r) => expiryState(r.expires) === 'expired').length
  const soon = compliance.filter((r) => expiryState(r.expires) === 'soon').length

  return (
    <div className="stack">
      <div className="dash-tiles">
        <Tile label="Loads this week" value={loadsThisWeek.length} sub={<Delta now={loadsThisWeek.length} before={loadsLastWeek.length} />} onClick={() => go('loads')} />
        <Tile label="Billed this month" value={money(sum(billedMonth))} sub={<Delta now={sum(billedMonth)} before={sum(billedLast)} money />} onClick={() => go('invoices')} />
        <Tile label="Average rate per load" value={avgRate ? money(avgRate) : '—'} sub={`${monthRates.length} loads with a rate this month`} />
        <Tile label="Unpaid invoices" value={money(sum(unpaid))} sub={`${money(sum(overdue))} overdue`} tone={overdue.length ? 'bad' : undefined} onClick={() => go('collections')} />
      </div>
      <div className="dash-grid">
        <Panel title="Gross by week (load rates, by pickup date)">
          <Columns data={weekly} format={(n) => (n >= 1000 ? `$${(n / 1000).toFixed(1)}k` : money(n))} />
        </Panel>
        <Panel title="Dispatchers this month" action={<span className="muted small-text">by gross</span>}>
          <Bars rows={board} format={money} />
        </Panel>
      </div>
      <div className="dash-tiles">
        <Tile label="Drivers on a load" value={`${activeDrivers.filter((d) => busy.has(d.id)).length} / ${activeDrivers.length}`} sub="active drivers" onClick={() => go('schedule')} />
        <Tile label="Compliance" value={expired ? `${expired} expired` : soon ? `${soon} due soon` : 'All good'} tone={expired ? 'bad' : soon ? 'warn' : 'good'} sub={`${compliance.length} dates tracked`} onClick={() => go('compliance')} />
        <Tile label="Clocked in now" value={clock.length} sub={clock.map((c) => firstName(nameOf(c.profile_id))).join(', ') || 'nobody'} onClick={() => go('clock')} />
        <Tile label="Ready to invoice" value={loads.filter((l) => l.status === 'Empty' && !invoices.some((i) => i.load_id === l.id && i.status !== 'Void')).length} sub="delivered, no invoice" onClick={() => go('invoices')} />
      </div>
    </div>
  )
}

/* ---------- Accounting ---------- */
const AGING: [string, (d: number) => boolean, number][] = [
  ['Not due', (d) => d <= 0, 0.25],
  ['1–30', (d) => d >= 1 && d <= 30, 0.45],
  ['31–60', (d) => d >= 31 && d <= 60, 0.65],
  ['61–90', (d) => d >= 61 && d <= 90, 0.82],
  ['90+', (d) => d > 90, 1],
]

function AccountingView({ go }: { go: (page: string) => void }) {
  const { loads } = useScopedLoads('accounting')
  const { rows: all } = useInvoices()
  const { rows: bills } = useLive<BillOfSale>(['bills_of_sale'], () => supabase.from('bills_of_sale').select('*').order('created_at', { ascending: false }))
  const ids = new Set(loads.map((l) => l.id))
  const invoices = all.filter((i) => ids.has(i.load_id))
  const t = isoDate(new Date())
  const month = t.slice(0, 7)
  const invoiced = new Set(invoices.filter((i) => i.status !== 'Void').map((i) => i.load_id))
  const ready = loads.filter((l) => l.status === 'Empty' && !invoiced.has(l.id))
  const drafts = invoices.filter((i) => i.status === 'Draft')
  const unpaid = invoices.filter((i) => i.status === 'Sent')
  const overdue = unpaid.filter(isOverdue)
  const toFactor = unpaid.filter((i) => !i.bill_of_sale_id)
  const paidMonth = invoices.filter((i) => i.status === 'Paid' && i.paid_at && localDay(i.paid_at).startsWith(month))
  const late = (i: Invoice) => -daysUntil(i.due_date)
  const aging = AGING.map(([label, test, shade]) => ({ label, shade, value: sum(unpaid.filter((i) => test(late(i)))) }))
  const agingTotal = aging.reduce((a, b) => a + b.value, 0)
  const byBroker = new Map<string, number>()
  for (const i of unpaid) byBroker.set(i.bill_to_name || 'No broker name', (byBroker.get(i.bill_to_name || 'No broker name') ?? 0) + Number(i.total))
  const owed = [...byBroker.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 6)
  const recent = invoices.filter((i) => i.status === 'Paid' && i.paid_at).sort((a, b) => (b.paid_at ?? '').localeCompare(a.paid_at ?? '')).slice(0, 5)

  return (
    <div className="stack">
      <div className="dash-tiles">
        <Tile label="Ready to invoice" value={ready.length} sub={`${drafts.length} draft invoice${drafts.length === 1 ? '' : 's'}`} tone={ready.length ? 'warn' : undefined} onClick={() => go('invoices')} />
        <Tile label="Unpaid" value={money(sum(unpaid))} sub={plural(unpaid.length, 'invoice')} onClick={() => go('collections')} />
        <Tile label="Overdue" value={money(sum(overdue))} sub={plural(overdue.length, 'invoice')} tone={overdue.length ? 'bad' : 'good'} onClick={() => go('collections')} />
        <Tile label="Ready to factor" value={money(sum(toFactor))} sub={`${plural(toFactor.length, 'invoice')} · ${bills.length} bill${bills.length === 1 ? '' : 's'} of sale so far`} onClick={() => go('factoring')} />
        <Tile label="Paid this month" value={money(sum(paidMonth))} sub={plural(paidMonth.length, 'invoice')} tone="good" />
      </div>
      <Panel title="Unpaid by age" action={<button className="small" onClick={() => go('collections')}>Collections</button>}>
        {agingTotal === 0 ? (
          <p className="muted small-text">No unpaid invoices.</p>
        ) : (
          <>
            <div className="dash-aging" role="img" aria-label={aging.map((a) => `${a.label}: ${money(a.value)}`).join(', ')}>
              {aging.filter((a) => a.value > 0).map((a) => (
                <div key={a.label} title={`${a.label}${a.label === 'Not due' ? '' : ' days late'}: ${money(a.value)}`} style={{ flex: a.value, opacity: a.shade }} />
              ))}
            </div>
            <div className="dash-aging-legend">
              {aging.map((a) => (
                <div key={a.label}>
                  <span className="dash-swatch" style={{ opacity: a.shade }} />
                  <span className="muted small-text">{a.label}{a.label === 'Not due' ? '' : ' days late'}</span>
                  <b className="small-text">{money(a.value)}</b>
                </div>
              ))}
            </div>
          </>
        )}
      </Panel>
      <div className="dash-grid">
        <Panel title="Who owes the most">
          <Bars rows={owed} format={money} />
        </Panel>
        <Panel title="Recent payments">
          {recent.length === 0 ? (
            <p className="muted small-text">No payments recorded yet.</p>
          ) : (
            recent.map((i) => (
              <div key={i.id} className="row between small-text">
                <span>
                  <b>{i.number}</b> · {i.bill_to_name}
                </span>
                <span>
                  {money(Number(i.total))} <span className="muted">· {new Date(i.paid_at!).toLocaleDateString()}</span>
                </span>
              </div>
            ))
          )}
        </Panel>
      </div>
    </div>
  )
}

/* ---------- Safety ---------- */
function SafetyView({ go }: { go: (page: string) => void }) {
  const { drivers, scopeFor } = useOffice()
  const scope = scopeFor('safety')
  const { rows: items } = useComplianceItems()
  const { rows: timeOff } = useLive<DriverTimeOff>(['driver_time_off'], () => supabase.from('driver_time_off').select('*'))
  const mine = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  const active = mine.filter((d) => d.status === 'Active')
  const rows = expiryRows(mine, items)
  const expired = rows.filter((r) => expiryState(r.expires) === 'expired')
  const soon = rows.filter((r) => expiryState(r.expires) === 'soon')
  const next90 = rows.filter((r) => {
    const n = daysUntil(r.expires)
    return n >= 0 && n <= 90
  })
  const missing = active.filter((d) => !d.cdl_expires || !d.medical_expires)
  const t = isoDate(new Date())
  const off = timeOff.filter((o) => o.start_date <= addDays(t, 7) && o.end_date >= t && mine.some((d) => d.id === o.driver_id))
  const driverOf = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'
  const months = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(new Date().getFullYear(), new Date().getMonth() + i, 1)
    const key = isoDate(d).slice(0, 7)
    return { label: d.toLocaleDateString(undefined, { month: 'short' }), sub: d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }), value: rows.filter((r) => r.expires.startsWith(key) && daysUntil(r.expires) >= 0).length }
  })

  return (
    <div className="stack">
      <div className="dash-tiles">
        <Tile label="Expired" value={expired.length} tone={expired.length ? 'bad' : 'good'} sub="CDL, medical, plates, insurance…" onClick={() => go('compliance')} />
        <Tile label={`Due in ${WARN_DAYS} days`} value={soon.length} tone={soon.length ? 'warn' : 'good'} sub="renew before they lapse" onClick={() => go('compliance')} />
        <Tile label="Missing driver dates" value={missing.length} tone={missing.length ? 'warn' : 'good'} sub={missing.length ? missing.map((d) => firstName(d.name)).join(', ') : 'every driver has CDL and medical dates'} onClick={() => go('drivers')} />
        <Tile label="Active drivers" value={active.length} sub={`${off.length} with time off in the next 7 days`} onClick={() => go('schedule')} />
      </div>
      <div className="dash-grid">
        <Panel title="Fix first" action={<button className="small" onClick={() => go('compliance')}>Compliance</button>}>
          {expired.length + soon.length === 0 ? (
            <p className="muted small-text">Nothing expired or due in the next {WARN_DAYS} days.</p>
          ) : (
            [...expired, ...soon].slice(0, 8).map((r) => (
              <div key={r.key} className="row between small-text">
                <span>
                  <b>{r.what}</b> · {r.who}
                </span>
                <ExpiryPill date={r.expires} />
              </div>
            ))
          )}
        </Panel>
        <Panel title="Expirations coming up (next 3 months)">
          <Columns data={months} format={(n) => String(n)} highlightLast={false} />
          <p className="muted small-text">{next90.length} renewal{next90.length === 1 ? '' : 's'} in the next 90 days{next90[0] ? `, next: ${next90[0].what} for ${next90[0].who} on ${fmtExpiry(next90[0].expires)}` : ''}.</p>
        </Panel>
      </div>
      <Panel title="Time off this week">
        {off.length === 0 ? (
          <p className="muted small-text">No time off booked for the next 7 days.</p>
        ) : (
          off.map((o) => (
            <div key={o.id} className="row between small-text">
              <span>
                <b>{driverOf(o.driver_id)}</b> · {o.kind}
              </span>
              <span className="muted">
                {fmtExpiry(o.start_date)} – {fmtExpiry(o.end_date)}
              </span>
            </div>
          ))
        )}
      </Panel>
      <p className="muted small-text">Hours of service and live truck locations will appear here once Nexus ELD is connected.</p>
    </div>
  )
}
