import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { addDays, isoDate } from '../lib/format'
import { cityState, money, ownerStatementPdf, saveBlob, settlementPdf, settlementsPdf } from '../lib/invoicePdf'
import {
  PAY_TYPES,
  type Driver,
  type DriverPay,
  type Load,
  type PayType,
  type Settlement,
  type SettlementLine,
  type SettlementStatus,
  type SettlementRun,
  PAY_METHODS,
  type PayMethod,
} from '../lib/types'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { useInvoiceSettings } from './Invoices'

const ADDITIONAL_PAY = ['Detention', 'Layover', 'TONU', 'Bonus', 'Stop pay', 'Breakdown pay']
const REIMBURSEMENTS = ['Lumper', 'Tolls', 'Scale ticket', 'Parking', 'Repair', 'Fuel', 'Trailer wash']
const DEDUCTIONS = ['Fuel advance', 'Cash advance', 'Insurance', 'ELD', 'Escrow', 'Trailer rental', 'Tolls', 'Fuel']

const fmtDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
const period = (s: Settlement) => `${fmtDay(s.period_start)} – ${fmtDay(s.period_end)}`
const round2 = (n: number) => Math.round(n * 100) / 100
/** Lines as they are saved: trimmed text, rounded amounts, fixed key order */
const numOrNull = (v: number | null | undefined) => (v == null || !Number(v) ? null : Number(v))
const normLines = (ls: SettlementLine[]): SettlementLine[] =>
  ls.map((l) =>
    l.kind === 'load'
      ? {
          kind: l.kind,
          load_id: l.load_id,
          description: l.description.trim(),
          pickup_date: l.pickup_date ?? null,
          delivery_date: l.delivery_date ?? null,
          miles: numOrNull(l.miles),
          ...(l.rate != null ? { rate: Number(l.rate) } : {}),
          amount: round2(Number(l.amount) || 0),
        }
      : {
          kind: l.kind,
          description: l.description.trim(),
          ...(l.kind === 'add' && l.nontaxable ? { nontaxable: true } : {}),
          ...(l.kind === 'deduct' && l.share != null && Number(l.share) !== 100
            ? { total: round2(Number(l.total ?? l.amount) || 0), share: Number(l.share) }
            : {}),
          date: l.date || null,
          note: l.note?.trim() || null,
          amount: round2(Number(l.amount) || 0),
        },
  )
/** "L-1011 Detroit, MI → Columbus, OH" -> ["L-1011", ["Detroit, MI", "Columbus, OH"]] */
function splitLoad(d: string): [string, [string, string]] {
  const sp = d.indexOf(' ')
  const no = sp > 0 ? d.slice(0, sp) : d
  const [a, b] = (sp > 0 ? d.slice(sp + 1) : '').split(' → ')
  return [no, [a ?? '', b ?? '']]
}

/** Last full Monday–Sunday week */
function lastWeek() {
  const now = new Date()
  const today = isoDate(now)
  const sinceMonday = (now.getDay() + 6) % 7
  const thisMonday = addDays(today, -sinceMonday)
  return { start: addDays(thisMonday, -7), end: addDays(thisMonday, -1) }
}

export function payLabel(p: { pay_type: PayType; pay_rate: number; dispatch_fee_pct?: number } | undefined) {
  if (!p || !Number(p.pay_rate)) return 'Not set'
  const r = Number(p.pay_rate)
  const fee = Number(p.dispatch_fee_pct) || 0
  return p.pay_type === 'percent'
    ? fee
      ? `${r}% after ${fee}% dispatch fee`
      : `${r}% of load rate`
    : p.pay_type === 'per_mile'
      ? `${money(r)} per loaded mile`
      : `${money(r)} per load`
}

function StlPill({ s }: { s: { status: SettlementStatus; amount_paid?: number | null; net?: number } }) {
  const partly = s.status === 'Issued' && Number(s.amount_paid) > 0
  const cls = s.status === 'Paid' ? 'pill ok' : s.status === 'Issued' ? 'pill warn' : 'pill'
  const label = partly ? 'Partly paid' : s.status === 'Issued' ? 'Issued · unpaid' : s.status
  if (s.status === 'Paid' && Number(s.net) < 0) return <span className="pill">Carried forward</span>
  return <span className={cls}>{label}</span>
}

function useSettlements() {
  const { rows } = useLive<Settlement>(['settlements'], () =>
    supabase.from('settlements').select('*').order('created_at', { ascending: false }),
  )
  return rows
}

function useDriverPay() {
  const { rows } = useLive<DriverPay>(['driver_pay'], () => supabase.from('driver_pay').select('*'))
  return rows
}

function useSettlementPdf() {
  const settings = useInvoiceSettings()
  const { org } = useAuth()
  const { nameOf, drivers } = useOffice()
  return async (s: Settlement, ytd: number) => {
    const name = drivers.find((d) => d.id === s.driver_id)?.name ?? nameOf(s.driver_id)
    saveBlob(await settlementPdf(s, name, settings, org?.name ?? '', ytd), `Settlement ${s.number} ${name}.pdf`)
  }
}

/** Email a settlement PDF to the driver (the address on their driver profile). Returns an error message or null. */
async function emailSettlement(blob: Blob, s: Settlement, toOwner = false): Promise<string | null> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const { error } = await supabase.functions.invoke('send-settlement', {
    body: { settlement_id: s.id, pdf_base64: btoa(bin), to_owner: toOwner, request_id: `${s.id}-${toOwner ? 'owner' : 'driver'}-${Date.now()}` },
  })
  if (!error) return null
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    const j = await ctx.json().catch(() => null)
    if (j?.error) return j.error as string
  }
  return error.message
}

function useEmailSettlement() {
  const settings = useInvoiceSettings()
  const { org } = useAuth()
  return async (s: Settlement, driverName: string, ytd: number) =>
    emailSettlement(await settlementPdf(s, driverName, settings, org?.name ?? '', ytd), s)
}

/** Owner statement PDF (download or email to the truck owner) */
function useOwnerStatement() {
  const settings = useInvoiceSettings()
  const { org } = useAuth()
  const pdf = (s: Settlement, driverName: string, ownerName: string, grossOf: (id: string | undefined) => number | null) =>
    ownerStatementPdf(s, driverName, ownerName, grossOf, settings, org?.name ?? '')
  return {
    download: async (s: Settlement, driverName: string, ownerName: string, grossOf: (id: string | undefined) => number | null) =>
      saveBlob(await pdf(s, driverName, ownerName, grossOf), `Owner statement ${s.number}${s.truck ? ` truck ${s.truck}` : ''}.pdf`),
    email: async (s: Settlement, driverName: string, ownerName: string, grossOf: (id: string | undefined) => number | null) =>
      emailSettlement(await pdf(s, driverName, ownerName, grossOf), s, true),
  }
}

type Filter = 'Open' | 'Paid' | 'Void' | 'All'
type View = { kind: 'run'; id: string } | { kind: 'rules' } | { kind: 'history' }
export type PanelTab = 'driver' | 'owner' | 'history'

const AVATAR_COLORS = ['#7a1428', '#1f7a4d', '#2f5fd0', '#a35a00', '#5b2a86', '#5f5a57', '#0e7c86', '#b03a6b']
const initials = (n: string) =>
  n
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
function Avatar({ name, big }: { name: string; big?: boolean }) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return (
    <span className={big ? 'pw-avatar big' : 'pw-avatar'} style={{ background: AVATAR_COLORS[h % AVATAR_COLORS.length] }} aria-hidden>
      {initials(name) || '?'}
    </span>
  )
}

/** Where a pay period stands: Review (not posted), Paying k/n, Paid */
function runStage(r: SettlementRun, xs: Settlement[]) {
  if (r.status !== 'Posted') return { label: 'Review', cls: 'pill warn' }
  const paid = xs.filter((s) => s.status === 'Paid').length
  if (xs.length > 0 && paid === xs.length) return { label: 'Paid', cls: 'pill ok' }
  return { label: `Paying · ${paid}/${xs.length}`, cls: 'pill burg' }
}

export function Settlements() {
  const { drivers, readOnly } = useOffice()
  const settlements = useSettlements()
  const pay = useDriverPay()
  const runs = useRuns()
  const [view, setView] = useState<View | null>(null)
  const [newRun, setNewRun] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [panelTab, setPanelTab] = useState<PanelTab>('driver')
  const [order, setOrder] = useState<string[]>([])
  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'
  const ofRun = (id: string) => settlements.filter((s) => s.run_id === id && s.status !== 'Void')
  const current: View = view ?? (runs[0] ? { kind: 'run', id: runs[0].id } : { kind: 'history' })
  const run = current.kind === 'run' ? runs.find((r) => r.id === current.id) : undefined
  const open = settlements.find((s) => s.id === openId)
  const openSettlement = (id: string, tab: PanelTab = 'driver', ids: string[] = []) => {
    setPanelTab(tab)
    setOrder(ids)
    setOpenId(id)
  }

  return (
    <div className="pw">
      <aside className="pw-rail" aria-label="Pay periods">
        <div className="pw-rail-title">Pay periods</div>
        {!readOnly && (
          <button className="pw-new" onClick={() => setNewRun(true)}>
            + New pay period
          </button>
        )}
        <div className="pw-runs">
          {runs.map((r) => {
            const xs = ofRun(r.id)
            const st = runStage(r, xs)
            const on = current.kind === 'run' && current.id === r.id
            return (
              <button key={r.id} className={on ? 'pw-run on' : 'pw-run'} onClick={() => setView({ kind: 'run', id: r.id })}>
                <span className="row between">
                  <b>#{r.number}</b>
                  <span className={st.cls}>{st.label}</span>
                </span>
                <span className="row between muted small-text">
                  <span>
                    {fmtDay(r.period_start)} – {fmtDay(r.period_end)}
                  </span>
                  <span>{r.status === 'Posted' ? money(round2(xs.reduce((a, s) => a + Math.max(Number(s.net), 0), 0))) : `${xs.length} drivers`}</span>
                </span>
              </button>
            )
          })}
          {runs.length === 0 && <p className="muted small-text">No pay periods yet.</p>}
        </div>
        <div className="pw-rail-foot">
          <button className={current.kind === 'history' ? 'pw-link on' : 'pw-link'} onClick={() => setView({ kind: 'history' })}>
            ☰ All statements
          </button>
          <button className={current.kind === 'rules' ? 'pw-link on' : 'pw-link'} onClick={() => setView({ kind: 'rules' })}>
            ⚙ Pay rules &amp; deductions
          </button>
        </div>
      </aside>

      <section className="pw-main">
        {run ? (
          <RunView key={run.id} run={run} settlements={ofRun(run.id)} all={settlements} pay={pay} openSettlement={openSettlement} />
        ) : current.kind === 'rules' ? (
          <div className="stack">
            <PageHead title="Pay rules & deductions" sub="How each driver is paid and their recurring deductions." />
            <DriverPaySetup drivers={drivers} pay={pay} />
          </div>
        ) : (
          <History settlements={settlements} pay={pay} openSettlement={openSettlement} onNewRun={() => setNewRun(true)} noRuns={runs.length === 0} />
        )}
      </section>

      {newRun && (
        <NewRun
          runs={runs}
          pay={pay}
          onClose={() => setNewRun(false)}
          onCreated={(id) => {
            setNewRun(false)
            setView({ kind: 'run', id })
          }}
        />
      )}
      {open && (
        <DriverPanel
          key={open.id + open.status}
          s={open}
          all={settlements}
          driverName={driverName(open.driver_id)}
          pay={pay.find((p) => p.driver_id === open.driver_id)}
          tab={panelTab}
          setTab={setPanelTab}
          order={order}
          nameOfSettlement={(id) => driverName(settlements.find((x) => x.id === id)?.driver_id ?? '')}
          onOpen={(id) => setOpenId(id)}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  )
}

/** Every statement, searchable, including single settlements made outside a pay period */
function History({
  settlements,
  pay,
  openSettlement,
  onNewRun,
  noRuns,
}: {
  settlements: Settlement[]
  pay: DriverPay[]
  openSettlement: (id: string, tab?: PanelTab, ids?: string[]) => void
  onNewRun: () => void
  noRuns: boolean
}) {
  const { drivers, readOnly } = useOffice()
  const [filter, setFilter] = useState<Filter>('Open')
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'
  const needle = q.trim().toLowerCase()
  const shown = settlements.filter(
    (s) =>
      (filter === 'All' || (filter === 'Open' ? s.status === 'Draft' || s.status === 'Issued' : s.status === filter)) &&
      (!needle ||
        driverName(s.driver_id).toLowerCase().includes(needle) ||
        (s.truck ?? '').toLowerCase().includes(needle) ||
        s.number.toLowerCase().includes(needle) ||
        s.lines.some((l) => l.description.toLowerCase().includes(needle))),
  )
  const count = (f: Filter) =>
    settlements.filter((s) => f === 'All' || (f === 'Open' ? s.status === 'Draft' || s.status === 'Issued' : s.status === f)).length
  return (
    <div className="stack">
      <PageHead
        title="All statements"
        sub="Every driver statement. Search by driver, truck, statement or load number."
        actions={
          !readOnly && (
            <button className="ghost" onClick={() => setCreating(true)}>
              Single settlement
            </button>
          )
        }
      />
      {noRuns && (
        <div className="card pad row between" style={{ flexWrap: 'wrap' }}>
          <span>
            Pay all your drivers at once: <b>New pay period</b> builds every driver's statement from their delivered loads.
          </span>
          {!readOnly && (
            <button className="primary" onClick={onNewRun}>
              New pay period
            </button>
          )}
        </div>
      )}
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="row pw-chips">
          {(['Open', 'Paid', 'Void', 'All'] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? 'chip on' : 'chip'} onClick={() => setFilter(f)}>
              {f} {count(f)}
            </button>
          ))}
        </div>
        <input aria-label="Search statements" className="pw-search" placeholder="🔍 Search driver, truck or load #" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {shown.length === 0 ? (
        <Empty>{settlements.length === 0 ? 'No statements yet.' : 'Nothing matches.'}</Empty>
      ) : (
        <div className="card table-wrap">
          <table className="pw-table">
            <thead>
              <tr>
                <th>Driver &amp; truck</th>
                <th>Statement</th>
                <th>Pay period</th>
                <th style={{ textAlign: 'right' }}>Net pay</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id} className="click" onClick={() => openSettlement(s.id, 'driver', shown.map((x) => x.id))}>
                  <td>
                    <div className="pw-who">
                      <Avatar name={driverName(s.driver_id)} />
                      <div>
                        <b>{driverName(s.driver_id)}</b>
                        <div className="muted small-text">{s.truck && <span className="pw-truck">{s.truck}</span>}</div>
                      </div>
                    </div>
                  </td>
                  <td>{s.number}</td>
                  <td className="nowrap small-text">{period(s)}</td>
                  <td style={{ textAlign: 'right', color: Number(s.net) < 0 ? 'var(--danger)' : undefined }}>
                    <b>{money(Number(s.net))}</b>
                  </td>
                  <td>
                    <StlPill s={s} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <NewSettlement
          drivers={drivers}
          pay={pay}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            setFilter('Open')
            if (id) openSettlement(id)
          }}
        />
      )}
    </div>
  )
}

/** Year-to-date net pay for a driver through a settlement's period end (issued and paid, plus this one) */
function ytdNet(all: Settlement[], s: Settlement) {
  const year = s.period_end.slice(0, 4)
  return round2(
    all
      .filter(
        (x) =>
          x.driver_id === s.driver_id &&
          x.id !== s.id &&
          (x.status === 'Issued' || x.status === 'Paid') &&
          x.period_end.slice(0, 4) === year &&
          x.period_end <= s.period_end,
      )
      .reduce((a, x) => a + Number(x.net), 0) + (s.status === 'Void' ? 0 : Number(s.net)),
  )
}

/** Spreadsheet copy (opens in Excel) */
function settlementCsv(s: Settlement, driverName: string, ytd: number) {
  const q = (v: unknown) => {
    const t = v == null ? '' : String(v)
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  const rows: unknown[][] = [
    ['Settlement', s.number],
    ['Driver', driverName],
    ['Truck', s.truck ?? ''],
    ['Pay period', `${s.period_start} to ${s.period_end}`],
    ['Status', s.status],
    ...(s.pay_due ? [['Pay by', s.pay_due]] : []),
    ...(Number(s.dispatch_fee_pct) ? [['Dispatch fee', `${Number(s.dispatch_fee_pct)}%`]] : []),
    [],
    ['Type', 'Load / item', 'Pickup date', 'Delivery date', 'Date', Number(s.dispatch_fee_pct) ? `Rate after ${Number(s.dispatch_fee_pct)}% dispatch` : 'Rate', 'Loaded miles', 'Notes', 'Amount'],
    ...s.lines.map((l) => [
      l.kind === 'load' ? 'Load' : l.kind === 'add' ? (l.nontaxable ? 'Reimbursement' : 'Additional pay') : 'Deduction',
      l.description.replace(/\s*→\s*/g, ' to '),
      l.pickup_date ?? '',
      l.delivery_date ?? '',
      l.date ?? '',
      l.rate ?? '',
      l.miles ?? '',
      l.note ?? '',
      l.kind === 'deduct' ? -Number(l.amount) : Number(l.amount),
    ]),
    [],
    ['Gross pay', '', '', '', '', '', '', '', Number(s.gross)],
    ['Deductions', '', '', '', '', '', '', '', -Number(s.deductions)],
    ['Net pay', '', '', '', '', '', '', '', Number(s.net)],
    [`Year to date net pay (through ${s.period_end})`, '', '', '', '', '', '', '', ytd],
  ]
  if (s.notes) rows.push([], ['Notes', s.notes])
  const csv = '\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n')
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `Settlement ${s.number} ${driverName}.csv`)
}

function NewSettlement({
  drivers,
  pay,
  onClose,
  onCreated,
}: {
  drivers: Driver[]
  pay: DriverPay[]
  onClose: () => void
  onCreated: (id: string | null) => void
}) {
  const wk = lastWeek()
  const active = drivers.filter((d) => d.status === 'Active')
  const [mode, setMode] = useState<'one' | 'many'>('one')
  const [driverId, setDriverId] = useState(active[0]?.id ?? '')
  const [start, setStart] = useState(wk.start)
  const [end, setEnd] = useState(wk.end)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const p = pay.find((x) => x.driver_id === driverId)

  // Delivered loads not on any settlement yet, per driver, up to the end date
  const { rows: delivered } = useLive<Pick<Load, 'id' | 'driver_id' | 'delivery_date' | 'pickup_date'>>(['loads'], () =>
    supabase.from('loads').select('id,driver_id,delivery_date,pickup_date').eq('status', 'Empty'),
  )
  const { rows: taken } = useLive<{ load_id: string }>(['settlement_loads', 'settlements'], () => supabase.from('settlement_loads').select('load_id'))
  const takenSet = new Set(taken.map((t) => t.load_id))
  const unpaid = (id: string) =>
    delivered.filter((l) => l.driver_id === id && !takenSet.has(l.id) && (l.delivery_date ?? l.pickup_date ?? '0000') <= end).length
  const withLoads = active.filter((d) => unpaid(d.id) > 0)
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const chosen = picked ?? new Set(withLoads.map((d) => d.id))

  async function create() {
    if (end < start) return setErr('The end date must be on or after the start date.')
    const ids = mode === 'one' ? [driverId] : active.filter((d) => chosen.has(d.id)).map((d) => d.id)
    if (ids.length === 0 || !ids[0]) return setErr('Pick at least one driver.')
    setBusy(true)
    setErr(null)
    let lastId: string | null = null
    for (let i = 0; i < ids.length; i++) {
      if (ids.length > 1) setProgress(`Creating ${i + 1} of ${ids.length}…`)
      const { data, error } = await supabase.rpc('create_settlement', { p_driver: ids[i], p_start: start, p_end: end })
      if (error) {
        setBusy(false)
        setProgress(null)
        return setErr(`${drivers.find((d) => d.id === ids[i])?.name}: ${errorMessage(error)}${i ? ` (${i} created before this)` : ''}`)
      }
      lastId = (data as Settlement).id
    }
    setBusy(false)
    onCreated(ids.length === 1 ? lastId : null)
  }

  return (
    <Modal title="New settlement" onClose={onClose}>
      <div className="stack">
        <div className="tabs">
          <button className={mode === 'one' ? 'on' : ''} onClick={() => setMode('one')}>
            One driver
          </button>
          <button className={mode === 'many' ? 'on' : ''} onClick={() => setMode('many')}>
            Several drivers
          </button>
        </div>
        <div className="grid2">
          <label>
            Pay period from
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            to
            <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        {mode === 'one' ? (
          <>
            <label>
              Driver
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                {active.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                    {d.truck ? ` · ${d.truck}` : ''} ({unpaid(d.id)} unpaid {unpaid(d.id) === 1 ? 'load' : 'loads'})
                  </option>
                ))}
              </select>
            </label>
            <p className="muted small-text">
              Pay: <b>{payLabel(p)}</b>
              {p?.recurring.length ? ` · ${p.recurring.length} recurring deduction${p.recurring.length === 1 ? '' : 's'}` : ''}
            </p>
            {!Number(p?.pay_rate) && (
              <p className="notice">This driver's pay isn't set up yet, so load amounts start at $0. You can type them in, or set it up under “Driver pay setup” first.</p>
            )}
          </>
        ) : (
          <div className="card table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
            <table>
              <tbody>
                {active.map((d) => {
                  const n = unpaid(d.id)
                  const pp = pay.find((x) => x.driver_id === d.id)
                  return (
                    <tr key={d.id}>
                      <td style={{ width: 28 }}>
                        <input
                          type="checkbox"
                          aria-label={`Include ${d.name}`}
                          style={{ width: 'auto' }}
                          checked={chosen.has(d.id)}
                          onChange={() => {
                            const x = new Set(chosen)
                            if (x.has(d.id)) x.delete(d.id)
                            else x.add(d.id)
                            setPicked(x)
                          }}
                        />
                      </td>
                      <td>
                        <b>{d.name}</b>
                        {d.truck && <span className="muted small-text"> · {d.truck}</span>}
                        <div className="muted small-text">{payLabel(pp)}</div>
                      </td>
                      <td className="nowrap" style={{ textAlign: 'right' }}>
                        {n ? `${n} unpaid ${n === 1 ? 'load' : 'loads'}` : <span className="muted">No unpaid loads</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small-text">
          Adds every delivered load up to the end date that isn't on a settlement yet, including older ones that were missed, plus each driver's
          recurring deductions. You can change anything before you issue it.
        </p>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || (mode === 'one' ? !driverId : chosen.size === 0)} onClick={() => void create()}>
            {busy ? (progress ?? 'Creating…') : mode === 'one' ? 'Create draft' : `Create ${chosen.size} draft${chosen.size === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

/** A collapsible block of a statement: title, count and total in the header */
function Section({ title, count, total, negative, badge, children, startOpen = true }: { title: string; count: number; total: number; negative?: boolean; badge?: string; children: ReactNode; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <div className="pw-sec">
      <button className="pw-sec-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="row" style={{ gap: 8 }}>
          <b>{title}</b>
          <span className="pw-count">{count}</span>
          {badge && <span className="pill burg">{badge}</span>}
        </span>
        <b style={{ color: negative && total ? 'var(--danger)' : undefined }}>
          {negative && total ? `−${money(total)}` : money(total)} {open ? '▾' : '▸'}
        </b>
      </button>
      {open && children}
    </div>
  )
}

/** One driver's statement in a side panel: driver statement, truck owner statement, pay history */
function DriverPanel({
  s,
  all,
  driverName,
  pay,
  tab,
  setTab,
  order,
  nameOfSettlement,
  onOpen,
  onClose,
}: {
  s: Settlement
  all: Settlement[]
  driverName: string
  pay?: DriverPay
  tab: PanelTab
  setTab: (t: PanelTab) => void
  order: string[]
  nameOfSettlement: (id: string) => string
  onOpen: (id: string) => void
  onClose: () => void
}) {
  const showRate = pay?.show_rate ?? true
  const commissionPct = Number(pay?.dispatcher_commission_pct) || 0
  const { readOnly, drivers } = useOffice()
  const makePdf = useSettlementPdf()
  const sendMail = useEmailSettlement()
  const driverEmail = drivers.find((d) => d.id === s.driver_id)?.email
  const hasOwner = !pay?.owner_operator && !!(pay?.truck_owner_name || pay?.truck_owner_email)
  const editable = s.status === 'Draft' && !readOnly
  const [lines, setLines] = useState<SettlementLine[]>(s.lines)
  const [notes, setNotes] = useState(s.notes ?? '')
  const [truck, setTruck] = useState(s.truck ?? '')
  const [start, setStart] = useState(s.period_start)
  const [end, setEnd] = useState(s.period_end)
  const [busy, setBusy] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const pos = order.indexOf(s.id)
  const prevId = pos > 0 ? order[pos - 1] : null
  const nextId = pos >= 0 && pos < order.length - 1 ? order[pos + 1] : null
  const panelTab: PanelTab = tab === 'owner' && !hasOwner ? 'driver' : tab

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // The driver's delivered loads, which ones are already paid, and their rates (office only)
  const { rows: loads } = useLive<Load>(['loads'], () => supabase.from('loads').select('*').eq('driver_id', s.driver_id), [s.driver_id])
  const { rows: taken } = useLive<{ load_id: string; settlement_id: string }>(['settlement_loads', 'settlements'], () =>
    supabase.from('settlement_loads').select('load_id,settlement_id'),
  )
  const loadIds = useMemo(() => [...new Set([...loads.map((l) => l.id), ...s.lines.filter((l) => l.load_id).map((l) => l.load_id!)])], [loads, s.lines])
  const { rows: rates } = useLive<{ load_id: string; rate: number }>(
    ['load_rates'],
    () => supabase.from('load_rates').select('load_id,rate').in('load_id', loadIds.length ? loadIds : ['00000000-0000-0000-0000-000000000000']),
    [loadIds.join(',')],
  )
  /** The broker's full rate (office only, from the load) */
  const rateOf = (l: SettlementLine) => {
    const r = rates.find((x) => x.load_id === l.load_id)
    if (r) return Number(r.rate)
    const fee0 = Number(s.dispatch_fee_pct) || 0
    return l.rate != null && fee0 < 100 ? round2(Number(l.rate) / (1 - fee0 / 100)) : null
  }
  const grossOf = (id: string | undefined) => rateOf({ kind: 'load', load_id: id, description: '', amount: 0, rate: s.lines.find((x) => x.load_id === id)?.rate })
  const onLines = new Set(lines.filter((l) => l.kind === 'load').map((l) => l.load_id))
  const takenElsewhere = new Set(taken.filter((t) => t.settlement_id !== s.id).map((t) => t.load_id))
  const addable = loads.filter((l) => l.status === 'Empty' && !onLines.has(l.id) && !takenElsewhere.has(l.id))

  const loadRows = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'load')
  const extraRows = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'add')
  const addlRows = extraRows.filter(({ l }) => !l.nontaxable)
  const reimbRows = extraRows.filter(({ l }) => l.nontaxable)
  const dedRows = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'deduct')
  const sum = (xs: { l: SettlementLine }[]) => round2(xs.reduce((a, { l }) => a + (Number(l.amount) || 0), 0))
  const gross = round2(sum(loadRows) + sum(extraRows))
  const deductions = sum(dedRows)
  const net = round2(gross - deductions)
  const miles = loadRows.reduce((a, { l }) => a + (Number(l.miles) || 0), 0)
  const fee = Number(s.dispatch_fee_pct) || 0
  const afterFee = (r: number) => round2(r * (1 - fee / 100))
  const loadGross = round2(loadRows.reduce((a, { l }) => a + (rateOf(l) ?? 0), 0))
  const commission = round2((loadGross * commissionPct) / 100)
  const ytd = ytdNet(all, { ...s, net, status: s.status })
  const dirty =
    JSON.stringify(normLines(lines)) !== JSON.stringify(normLines(s.lines)) ||
    (notes.trim() || null) !== (s.notes ?? null) ||
    (truck.trim() || null) !== (s.truck ?? null) ||
    start !== s.period_start ||
    end !== s.period_end

  const perMile = (l: SettlementLine) => round2((Number(l.miles) || 0) * Number(s.pay_rate))
  const patch = (i: number, p: Partial<SettlementLine>) =>
    setLines((xs) =>
      xs.map((l, j) => {
        if (j !== i) return l
        const n = { ...l, ...p }
        // Per-mile drivers: pay follows the miles
        if (p.miles !== undefined && l.kind === 'load' && s.pay_type === 'per_mile') n.amount = perMile(n)
        // Shared expense: the driver pays their % of the total
        if ((p.total !== undefined || p.share !== undefined) && l.kind === 'deduct') {
          const sh = n.share == null ? 100 : Math.min(100, Math.max(0, Number(n.share) || 0))
          n.amount = round2(((Number(n.total) || 0) * sh) / 100)
        }
        return n
      }),
    )
  const remove = (i: number) => setLines((xs) => xs.filter((_, j) => j !== i))
  function addLoad(id: string) {
    const l = loads.find((x) => x.id === id)
    if (!l) return
    const rate = rates.find((x) => x.load_id === id)?.rate
    const amount =
      s.pay_type === 'percent'
        ? round2((afterFee(Number(rate) || 0) * Number(s.pay_rate)) / 100)
        : s.pay_type === 'flat'
          ? Number(s.pay_rate)
          : round2((Number(l.loaded_miles) || 0) * Number(s.pay_rate))
    const load: SettlementLine = {
      kind: 'load',
      load_id: l.id,
      description: `${l.load_no} ${cityState(l.origin)} → ${cityState(l.dest)}`,
      pickup_date: l.pickup_date,
      delivery_date: l.delivery_date,
      miles: l.loaded_miles ?? null,
      ...(showRate && rate != null ? { rate: afterFee(Number(rate)) } : {}),
      amount,
    }
    setLines((xs) => {
      const firstOther = xs.findIndex((x) => x.kind !== 'load')
      const at = firstOther < 0 ? xs.length : firstOther
      return [...xs.slice(0, at), load, ...xs.slice(at)]
    })
  }
  const addLine = (l: SettlementLine) => setLines((xs) => [...xs, l])

  function validate() {
    for (const l of lines) {
      if (!l.description.trim()) return 'Every line needs a description.'
      if (!Number.isFinite(Number(l.amount)) || Number(l.amount) < 0) return 'Amounts must be 0 or more.'
    }
    if (end < start) return 'The end date must be on or after the start date.'
    return null
  }

  const updateFor = (status?: SettlementStatus): Partial<Settlement> => {
    const upd: Partial<Settlement> = { notes: notes.trim() || null }
    if (editable) Object.assign(upd, { period_start: start, period_end: end, truck: truck.trim() || null, lines: normLines(lines) })
    if (status) upd.status = status
    return upd
  }

  async function save(status?: SettlementStatus, done?: string) {
    const v = editable ? validate() : null
    if (v) return setErr(v)
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { error } = await supabase.from('settlements').update(updateFor(status)).eq('id', s.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    if (done) setMsg(done)
  }

  // Changes save on their own a moment after you stop typing, and when the panel closes or moves to another driver
  const canAutosave = !readOnly && s.status !== 'Void'
  const pending = useRef<null | (() => void)>(null)
  const invalid = dirty && editable ? validate() : null
  const flush = canAutosave && dirty && !invalid ? () => void supabase.from('settlements').update(updateFor()).eq('id', s.id).then(() => undefined) : null
  useEffect(() => {
    pending.current = flush
  })
  const sig = JSON.stringify([normLines(lines), notes, truck, start, end])
  useEffect(() => {
    if (!canAutosave || !dirty || invalid) return
    const t = setTimeout(async () => {
      setSaveState('saving')
      const { error } = await supabase.from('settlements').update(updateFor()).eq('id', s.id)
      if (error) {
        setErr(errorMessage(error))
        setSaveState('idle')
      } else setSaveState('saved')
    }, 800)
    return () => clearTimeout(t)
  }, [sig])
  useEffect(() => () => pending.current?.(), [])

  async function del() {
    if (!confirm(`Delete draft ${s.number}? Its loads go back to unpaid.`)) return
    pending.current = null
    const { error } = await supabase.from('settlements').delete().eq('id', s.id)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  const num = (label: string, v: number | null | undefined, on: (n: number | null) => void, width = 80) => (
    <input
      aria-label={label}
      type="number"
      min={0}
      step="any"
      style={{ width, textAlign: 'right' }}
      value={v ?? ''}
      onChange={(e) => on(e.target.value === '' ? null : Number(e.target.value))}
    />
  )

  /** Additional pay, reimbursements and deductions: one line each */
  const itemRows = (rows: { l: SettlementLine; i: number }[], list: 'stl-extra' | 'stl-reimb' | 'stl-ded') =>
    rows.map(({ l, i }) =>
      editable ? (
        <div key={i} className="pw-line edit">
          <div className="pw-line-main">
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input aria-label="Description" style={{ flex: 1, minWidth: 0 }} list={list} maxLength={160} placeholder="Description" value={l.description} onChange={(e) => patch(i, { description: e.target.value })} />
              <input aria-label="Date" type="date" style={{ width: 150, flex: 'none' }} value={l.date ?? ''} onChange={(e) => patch(i, { date: e.target.value || null })} />
            </div>
            <div>
              <input
                aria-label="Notes"
                maxLength={200}
                placeholder={list === 'stl-reimb' ? 'e.g. Receipt #1234' : list === 'stl-extra' ? 'e.g. 4 hrs at receiver' : 'e.g. December insurance'}
                value={l.note ?? ''}
                onChange={(e) => patch(i, { note: e.target.value || null })}
              />
            </div>
          </div>
          <div className="pw-line-nums">
            {list === 'stl-ded' ? (
              <>
                <label>
                  Expense
                  {num(`Expense total for ${l.description || 'line'}`, l.total ?? l.amount, (v) => patch(i, { total: v ?? 0 }), 100)}
                </label>
                <label>
                  Driver %
                  {num(`Driver's share of ${l.description || 'line'} (%)`, l.share ?? 100, (v) => patch(i, { share: v == null ? 100 : v, total: l.total ?? l.amount }), 64)}
                </label>
                <label>
                  Driver pays
                  <b className="pw-amt">{money(Number(l.amount))}</b>
                </label>
              </>
            ) : (
              <label>
                Amount
                {num(`Amount for ${l.description || 'line'}`, l.amount, (n) => patch(i, { amount: n ?? 0 }), 110)}
              </label>
            )}
            <button className="ghost small" aria-label={`Remove ${l.description || 'line'}`} onClick={() => remove(i)}>
              ✕
            </button>
          </div>
        </div>
      ) : (
        <div key={i} className="pw-line">
          <div>
            {l.description}
            {list === 'stl-ded' && l.share != null && Number(l.share) !== 100 && (
              <span className="pill burg" style={{ marginLeft: 6 }}>
                shared {Number(l.share)}/{round2(100 - Number(l.share))}
              </span>
            )}
            <div className="muted small-text">
              {[l.date && fmtDay(l.date), list === 'stl-ded' && l.total != null && Number(l.share ?? 100) !== 100 && `${money(Number(l.total))} total`, l.note].filter(Boolean).join(' · ')}
            </div>
          </div>
          <span style={{ color: list === 'stl-ded' ? 'var(--danger)' : undefined }}>
            {list === 'stl-ded' ? `−${money(Number(l.amount))}` : money(Number(l.amount))}
          </span>
        </div>
      ),
    )
  const chips = (items: { label: string; on?: boolean; add: () => void }[]) =>
    editable && (
      <div className="pw-chips add">
        {items.map((c) => (
          <button key={c.label} className={c.on ? 'chip done' : 'chip dashed'} disabled={c.on} title={c.on ? 'Already on this statement' : undefined} onClick={c.add}>
            {c.on ? '✓' : '+'} {c.label}
          </button>
        ))}
      </div>
    )
  const quick = (names: string[], make: (d: string) => SettlementLine) => [
    ...names.map((d) => ({ label: d, add: () => addLine(make(d)) })),
    { label: 'Other', add: () => addLine(make('')) },
  ]

  async function emailDriver() {
    if (!driverEmail) return setErr(`Add an email for ${driverName} on the Drivers page first.`)
    if (!confirm(`Email settlement ${s.number} to ${driverName} (${driverEmail})?`)) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    const e = await sendMail(s, driverName, ytd)
    setBusy(false)
    if (e) setErr(e)
    else setMsg(`Emailed to ${driverEmail}.`)
  }

  const history = all.filter((x) => x.driver_id === s.driver_id).sort((a, b) => b.period_end.localeCompare(a.period_end))
  const posted = s.status === 'Issued' || s.status === 'Paid'
  const savingNote =
    s.status === 'Void'
      ? 'This statement is void.'
      : readOnly
        ? 'View only.'
        : invalid
          ? `Not saved yet: ${invalid}`
          : saveState === 'saving' || dirty
            ? 'Saving…'
            : s.status === 'Draft'
              ? 'Changes save automatically · the driver sees it once it’s issued or posted'
              : 'Changes save automatically'

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={`Settlement ${s.number} · ${driverName}`}>
        <header className="drawer-head">
          <div className="pw-who">
            <Avatar name={driverName} big />
            <div>
              <h2 style={{ margin: 0 }}>{driverName}</h2>
              <div className="muted small-text">
                {(s.truck || truck) && <span className="pw-truck">{s.truck || truck}</span>} {s.number} · {period(s)} · {pay?.owner_operator ? 'Owner-operator' : payLabel(s)}
                {hasOwner && (
                  <>
                    {' · Truck owner: '}
                    <button className="linklike" onClick={() => setTab('owner')}>
                      {pay?.truck_owner_name || 'truck owner'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <StlPill s={s} />
            {order.length > 1 && (
              <>
                <button className="ghost small" aria-label="Previous driver" disabled={!prevId} onClick={() => prevId && onOpen(prevId)}>
                  ‹
                </button>
                <button className="ghost small" aria-label="Next driver" disabled={!nextId} onClick={() => nextId && onOpen(nextId)}>
                  ›
                </button>
              </>
            )}
            <button className="ghost small" aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        <div className="seg" role="tablist">
          <button role="tab" aria-selected={panelTab === 'driver'} className={panelTab === 'driver' ? 'on' : ''} onClick={() => setTab('driver')}>
            Driver statement
          </button>
          {hasOwner && (
            <button role="tab" aria-selected={panelTab === 'owner'} className={panelTab === 'owner' ? 'on' : ''} onClick={() => setTab('owner')}>
              Truck owner · {pay?.truck_owner_name || 'owner'}
            </button>
          )}
          <button role="tab" aria-selected={panelTab === 'history'} className={panelTab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
            Pay history &amp; YTD
          </button>
        </div>

        <div className="drawer-body">
          {panelTab === 'owner' ? (
            <OwnerBody s={s} driverName={driverName} pay={pay} grossOf={grossOf} openDriver={() => setTab('driver')} />
          ) : panelTab === 'history' ? (
            <div className="stack">
              <div className="pw-cards">
                <div className="pw-card">
                  <span>Year to date net pay</span>
                  <b>{money(ytd)}</b>
                  <small>through {fmtDay(end)}</small>
                </div>
                <div className="pw-card">
                  <span>Statements</span>
                  <b>{history.filter((x) => x.status !== 'Void').length}</b>
                  <small>{history.filter((x) => x.status === 'Paid').length} paid</small>
                </div>
              </div>
              <div className="card table-wrap">
                <table className="pw-table">
                  <thead>
                    <tr>
                      <th>Statement</th>
                      <th>Pay period</th>
                      <th style={{ textAlign: 'right' }}>Net pay</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((x) => (
                      <tr key={x.id} className={x.id === s.id ? 'picked' : 'click'} onClick={() => x.id !== s.id && onOpen(x.id)}>
                        <td>
                          <b>{x.number}</b>
                        </td>
                        <td className="small-text">{period(x)}, {x.period_end.slice(0, 4)}</td>
                        <td style={{ textAlign: 'right' }}>{money(Number(x.net))}</td>
                        <td>
                          <StlPill s={x} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="pw-split">
              <div className="stack" style={{ gap: 12, minWidth: 0 }}>
                <datalist id="stl-extra">
                  {ADDITIONAL_PAY.map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>
                <datalist id="stl-reimb">
                  {REIMBURSEMENTS.map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>
                <datalist id="stl-ded">
                  {DEDUCTIONS.map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>

                {editable && (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <label className="row" style={{ gap: 6, flexDirection: 'row', alignItems: 'center' }}>
                      Truck
                      <input aria-label="Truck" maxLength={40} style={{ width: 90 }} value={truck} onChange={(e) => setTruck(e.target.value)} />
                    </label>
                    <input aria-label="Period start" type="date" value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 'auto' }} />
                    <span>–</span>
                    <input aria-label="Period end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} style={{ width: 'auto' }} />
                  </div>
                )}

                <Section title="Loads" count={loadRows.length} total={sum(loadRows)}>
                  {loadRows.length === 0 && <div className="pw-line muted">No delivered loads on this statement.</div>}
                  {loadRows.map(({ l, i }) => {
                    const [no, route] = splitLoad(l.description)
                    const rate = rateOf(l)
                    return (
                      <div key={i} className="pw-line">
                        <div style={{ minWidth: 0 }}>
                          <b>{no}</b> {route[0]} → {route[1]}
                          <div className="muted small-text">
                            {[
                              l.pickup_date && l.delivery_date ? `${fmtDay(l.pickup_date)} – ${fmtDay(l.delivery_date)}` : l.delivery_date ? fmtDay(l.delivery_date) : '',
                              !editable && l.miles ? `${l.miles} loaded mi` : '',
                              rate != null ? `${fee > 0 ? `rate after ${fee}% dispatch` : 'rate'} ${money(afterFee(rate))}` : '',
                              rate != null && fee > 0 ? `load rate ${money(rate)} (office only)` : '',
                              rate != null && l.rate == null ? 'rate not on driver copy' : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        {editable ? (
                          <div className="pw-line-nums">
                            <label>
                              Miles
                              {num(`Miles for ${no}`, l.miles, (n) => patch(i, { miles: n }))}
                            </label>
                            <label>
                              Pay{s.pay_type === 'percent' && Number(s.pay_rate) ? ` (${Number(s.pay_rate)}%)` : ''}
                              {num(`Amount for ${l.description || 'line'}`, l.amount, (n) => patch(i, { amount: n ?? 0 }), 110)}
                            </label>
                            <button className="ghost small" aria-label={`Remove ${no}`} onClick={() => remove(i)}>
                              ✕
                            </button>
                          </div>
                        ) : (
                          <b>{money(Number(l.amount))}</b>
                        )}
                      </div>
                    )
                  })}
                  {loadRows.length > 0 && (
                    <div className="pw-line muted small-text">
                      <span>
                        {loadRows.length} {loadRows.length === 1 ? 'load' : 'loads'}
                        {miles ? ` · ${miles.toLocaleString()} loaded mi` : ''}
                        {loadGross ? ` · ${money(afterFee(loadGross))} after dispatch` : ''}
                      </span>
                    </div>
                  )}
                  {editable && addable.length > 0 && (
                    <div className="pw-chips add">
                      <select aria-label="Add an unpaid load" className="small" style={{ width: 'auto' }} value="" onChange={(e) => e.target.value && addLoad(e.target.value)}>
                        <option value="">+ Add an unpaid load…</option>
                        {addable.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.load_no} {cityState(l.origin)} → {cityState(l.dest)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </Section>

                {(editable || addlRows.length > 0) && (
                  <Section title="Additional pay" count={addlRows.length} total={sum(addlRows)}>
                    {itemRows(addlRows, 'stl-extra')}
                    {chips(quick(ADDITIONAL_PAY.slice(0, 4), (d) => ({ kind: 'add', description: d, date: end, amount: 0 })))}
                  </Section>
                )}
                {(editable || reimbRows.length > 0) && (
                  <Section title="Reimbursements" count={reimbRows.length} total={sum(reimbRows)} badge="non-taxable">
                    {itemRows(reimbRows, 'stl-reimb')}
                    {chips(quick(REIMBURSEMENTS.slice(0, 4), (d) => ({ kind: 'add', nontaxable: true, description: d, date: end, amount: 0 })))}
                  </Section>
                )}
                <Section title="Expenses & deductions" count={dedRows.length} total={deductions} negative>
                  {dedRows.length === 0 && !editable && <div className="pw-line muted">No deductions.</div>}
                  {itemRows(dedRows, 'stl-ded')}
                  {editable && (
                    <div className="pw-chips add">
                      {(pay?.recurring.length ?? 0) > 0 && <span className="muted small-text">{driverName.split(' ')[0]}'s deductions:</span>}
                      {pay?.recurring.map((r, k) => {
                        const on = dedRows.some(({ l }) => l.description.trim().toLowerCase() === r.description.trim().toLowerCase())
                        return (
                          <button
                            key={k}
                            className={on ? 'chip done' : 'chip dashed'}
                            disabled={on}
                            title={on ? 'Already on this statement' : `Add ${r.description}`}
                            onClick={() => {
                              const sh = r.share ?? 100
                              addLine({ kind: 'deduct', description: r.description, date: end, total: Number(r.amount), share: sh, amount: round2((Number(r.amount) * sh) / 100) })
                            }}
                          >
                            {on ? '✓' : '+'} {r.description} {money(Number(r.amount))}
                            {r.share != null && r.share !== 100 ? ` (${r.share}% driver)` : ''}
                          </button>
                        )
                      })}
                      <button className="chip dashed" onClick={() => addLine({ kind: 'deduct', description: '', date: end, total: 0, share: 100, amount: 0 })}>
                        + Other
                      </button>
                    </div>
                  )}
                </Section>
              </div>

              <div className="pw-summary card">
                {(
                  [
                    ['Load pay', sum(loadRows), false],
                    ['Additional pay', sum(addlRows), false],
                    ['Reimbursements', sum(reimbRows), false],
                    ['Expenses & deductions', deductions, true],
                  ] as [string, number, boolean][]
                ).map(([k, v, neg]) => (
                  <div key={k} className="row between">
                    <span className="muted">{k}</span>
                    <span style={{ color: neg && v ? 'var(--danger)' : undefined }}>{neg && v ? `−${money(v)}` : money(v)}</span>
                  </div>
                ))}
                <div className="pw-net">
                  <span>Net pay{s.truck ? ` · truck ${s.truck}` : ''}</span>
                  <b style={{ color: net < 0 ? 'var(--danger)' : undefined }}>{money(net)}</b>
                  <small className="muted">
                    YTD {money(ytd)}
                    {s.pay_due && s.status !== 'Paid' ? ` · pay by ${fmtDay(s.pay_due)}` : ''}
                  </small>
                  {commissionPct > 0 && loadGross > 0 && (
                    <small className="muted" title="For your records. Not on the driver's copy.">
                      Dispatcher commission ({commissionPct}%) {money(commission)} · office only
                    </small>
                  )}
                </div>
                {net < 0 && (
                  <p className="notice small-text" style={{ margin: 0 }}>
                    Expenses are more than the pay. {posted ? 'Use Carry forward in the pay period to move the balance to the next one.' : 'Check the amounts, or carry part of an expense to the next statement.'}
                  </p>
                )}

                {posted && !dirty && (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="pw-label">Payment</span>
                    <PaymentBox key={`${s.status}-${s.amount_paid}`} s={s} />
                  </div>
                )}

                {s.status !== 'Void' && (
                  <div className="pw-btn2">
                    <button className="ghost" disabled={dirty} title={dirty ? 'Saving…' : undefined} onClick={() => void makePdf(s, ytd).catch((e) => setErr(errorMessage(e)))}>
                      ⤓ PDF
                    </button>
                    {!readOnly && posted ? (
                      <button className="ghost" disabled={busy || dirty} title={driverEmail ? `Send the PDF to ${driverEmail}` : 'Add the driver’s email on the Drivers page first'} onClick={() => void emailDriver()}>
                        ✉ {s.emailed_at ? 'Email again' : 'Email'}
                      </button>
                    ) : (
                      <button className="ghost" disabled={dirty} title={dirty ? 'Saving…' : undefined} onClick={() => settlementCsv(s, driverName, ytd)}>
                        Excel
                      </button>
                    )}
                  </div>
                )}
                {(s.emailed_at || s.owner_emailed_at) && (
                  <small className="muted">
                    {s.emailed_at ? `Emailed ${new Date(s.emailed_at).toLocaleDateString()} to ${s.emailed_to ?? 'driver'}. ` : ''}
                    {s.owner_emailed_at ? `Owner statement emailed ${new Date(s.owner_emailed_at).toLocaleDateString()}.` : ''}
                  </small>
                )}

                <label>
                  Notes for the driver
                  <textarea rows={3} disabled={readOnly || s.status === 'Void'} maxLength={1000} placeholder="e.g. Fuel advance from Dec 3 taken here." value={notes} onChange={(e) => setNotes(e.target.value)} />
                </label>

                {!readOnly && s.status !== 'Void' && (
                  <div className="stack" style={{ gap: 6 }}>
                    {editable && (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() =>
                          confirm(`Issue ${s.number} to ${driverName} now? They'll see it in their app. Net pay ${money(net)}.`) &&
                          void save('Issued', `Issued. ${driverName} can now see it in the driver app.`)
                        }
                      >
                        Issue to driver now
                      </button>
                    )}
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {posted && (
                        <button className="ghost small" disabled={dirty} onClick={() => settlementCsv(s, driverName, ytd)}>
                          Excel
                        </button>
                      )}
                      {s.status === 'Draft' && (
                        <button className="ghost small danger" onClick={() => void del()}>
                          Delete draft
                        </button>
                      )}
                      {s.status === 'Issued' && (
                        <>
                          <button className="ghost small" disabled={busy} onClick={() => void save('Draft', 'Back to draft. The driver no longer sees it until you issue it again.')}>
                            Reopen to edit
                          </button>
                          <button className="ghost small danger" disabled={busy} onClick={() => confirm(`Void ${s.number}? Its loads go back to unpaid.`) && void save('Void', `${s.number} voided.`)}>
                            Void
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
                {err && <p className="error small-text">{err}</p>}
                {msg && <p className="notice small-text">{msg}</p>}
              </div>
            </div>
          )}
        </div>

        <footer className="drawer-foot">
          <span className="muted small-text">{savingNote}</span>
          {nextId && (
            <button className="ghost" onClick={() => onOpen(nextId)}>
              Next driver: {nameOfSettlement(nextId)} ›
            </button>
          )}
        </footer>
      </aside>
    </div>
  )
}

function DriverPaySetup({ drivers, pay }: { drivers: Driver[]; pay: DriverPay[] }) {
  const { readOnly } = useOffice()
  const [editing, setEditing] = useState<Driver | null>(null)
  const sorted = [...drivers].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'Active' ? -1 : 1))
  if (drivers.length === 0) return <Empty>Add drivers first, then set up how each one is paid.</Empty>
  return (
    <div className="stack">
      <p className="muted small-text">
        How each driver is paid, set when the driver is added (Drivers page) or here. New settlements use it automatically. Only the owner and
        Accounting can see it; dispatchers can't.
      </p>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Driver</th>
              <th>Pay</th>
              <th>Dispatcher commission</th>
              <th>Paid within</th>
              <th>Recurring deductions</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((d) => {
              const p = pay.find((x) => x.driver_id === d.id)
              return (
                <tr key={d.id} className={d.status === 'Active' ? '' : 'muted'}>
                  <td>
                    <b>{d.name}</b>
                    {d.status !== 'Active' && <span className="muted small-text"> · inactive</span>}
                  </td>
                  <td>
                    {p && Number(p.pay_rate) ? payLabel(p) : <span className="pill warn">Not set</span>}
                    {p?.owner_operator && <div className="muted small-text">Owner-operator</div>}
                    {p && !p.owner_operator && p.truck_owner_name && <div className="muted small-text">Truck owner: {p.truck_owner_name}</div>}
                  </td>
                  <td>{p && Number(p.dispatcher_commission_pct) ? `${Number(p.dispatcher_commission_pct)}%` : '—'}</td>
                  <td>{p?.pay_terms_days ? `${p.pay_terms_days} days` : '—'}</td>
                  <td className="small-text">
                    {p?.recurring.length ? (
                      p.recurring
                        .map(
                          (r) =>
                            `${r.description} ${money(Number(r.amount))}${r.share != null && r.share !== 100 ? ` (${r.share}% driver)` : ''}${r.auto === false ? ' (click to add)' : ''}`,
                        )
                        .join(', ')
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {!readOnly && (
                      <button className="small" onClick={() => setEditing(d)}>
                        {p ? 'Edit' : 'Set up'}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {editing && <PayEditor driver={editing} current={pay.find((x) => x.driver_id === editing.id)} onClose={() => setEditing(null)} />}
    </div>
  )
}

export interface PayDraft {
  pay_type: PayType
  rate: string
  fee: string
  commission: string
  terms: string
  show_rate: boolean
  owner_operator: boolean
  owner_name: string
  owner_email: string
  rec: { description: string; amount: string; auto: boolean; share: string }[]
}

export function payDraftFrom(p?: DriverPay): PayDraft {
  return {
    pay_type: p?.pay_type ?? 'percent',
    rate: p ? String(Number(p.pay_rate)) : '',
    // New drivers start at the usual 12% dispatch fee; the carrier can change it (e.g. 10%)
    fee: p ? (Number(p.dispatch_fee_pct) ? String(Number(p.dispatch_fee_pct)) : '') : '12',
    commission: p && Number(p.dispatcher_commission_pct) ? String(Number(p.dispatcher_commission_pct)) : '',
    terms: p && p.pay_terms_days ? String(p.pay_terms_days) : '',
    show_rate: p?.show_rate ?? true,
    owner_operator: p?.owner_operator ?? false,
    owner_name: p?.truck_owner_name ?? '',
    owner_email: p?.truck_owner_email ?? '',
    rec: (p?.recurring ?? []).map((r) => ({ description: r.description, amount: String(r.amount), auto: r.auto !== false, share: String(r.share ?? 100) })),
  }
}

/** Check a pay draft; returns the row to save, or an error message */
export function payRow(d: PayDraft): { error: string } | { row: Omit<DriverPay, 'driver_id' | 'org_id' | 'updated_by' | 'updated_at'> } {
  const pct = (t: string) => (t.trim() === '' ? 0 : Number(t))
  const r = Number(d.rate)
  if (d.rate.trim() === '' || !Number.isFinite(r) || r < 0) return { error: 'Enter the pay rate as a number.' }
  if (d.pay_type === 'percent' && r > 100) return { error: 'A percentage can’t be more than 100.' }
  const fee = pct(d.fee)
  const com = pct(d.commission)
  const terms = d.terms.trim() === '' ? 0 : Number(d.terms)
  if (!Number.isFinite(fee) || fee < 0 || fee > 100) return { error: 'Dispatch fee must be between 0 and 100%.' }
  if (!Number.isFinite(com) || com < 0 || com > 100) return { error: 'Dispatcher commission must be between 0 and 100%.' }
  if (!Number.isInteger(terms) || terms < 0 || terms > 365) return { error: 'Pay terms must be a whole number of days (0–365).' }
  const ownerEmail = d.owner_operator ? '' : d.owner_email.trim().toLowerCase()
  if (ownerEmail && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i.test(ownerEmail)) return { error: 'Enter a valid truck owner email.' }
  const recurring = []
  for (const x of d.rec) {
    if (!x.description.trim() && !x.amount.trim()) continue
    const a = Number(x.amount)
    if (!x.description.trim() || !Number.isFinite(a) || a < 0) return { error: 'Each deduction needs a name and an amount.' }
    const sh = x.share.trim() === '' ? 100 : Number(x.share)
    if (!Number.isFinite(sh) || sh < 0 || sh > 100) return { error: 'The driver’s share must be between 0 and 100%.' }
    recurring.push({ description: x.description.trim(), amount: round2(a), auto: x.auto, ...(sh !== 100 ? { share: sh } : {}) })
  }
  return {
    row: {
      pay_type: d.pay_type,
      pay_rate: r,
      dispatch_fee_pct: d.pay_type === 'percent' ? fee : 0,
      dispatcher_commission_pct: com,
      pay_terms_days: terms,
      show_rate: d.show_rate,
      pay_deadhead: false,
      owner_operator: d.owner_operator,
      truck_owner_name: d.owner_operator ? null : d.owner_name.trim().slice(0, 120) || null,
      truck_owner_email: ownerEmail || null,
      recurring,
    },
  }
}

/** Pay settings for one driver: set at onboarding by the owner or Accounting, used on every settlement */
export function PayFields({ value: d, onChange }: { value: PayDraft; onChange: (d: PayDraft) => void }) {
  const set = (p: Partial<PayDraft>) => onChange({ ...d, ...p })
  const unit = PAY_TYPES.find((p) => p.id === d.pay_type)!.unit
  const r = Number(d.rate) || 0
  const fee = Number(d.fee) || 0
  return (
    <div className="stack">
      <div className="grid3">
        <label>
          Pay type
          <select value={d.pay_type} onChange={(e) => set({ pay_type: e.target.value as PayType })}>
            {PAY_TYPES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {d.pay_type === 'percent' ? 'Driver / truck gets (%)' : `Rate (${unit})`}
          <input
            inputMode="decimal"
            placeholder={d.pay_type === 'percent' ? 'e.g. 100 or 30' : d.pay_type === 'per_mile' ? 'e.g. 0.60' : 'e.g. 450'}
            value={d.rate}
            onChange={(e) => set({ rate: e.target.value })}
          />
        </label>
        {d.pay_type === 'percent' && (
          <label>
            Dispatch fee (%)
            <input inputMode="decimal" placeholder="e.g. 12" value={d.fee} onChange={(e) => set({ fee: e.target.value })} />
          </label>
        )}
        <label>
          Dispatcher commission (%)
          <input inputMode="decimal" placeholder="e.g. 5" value={d.commission} onChange={(e) => set({ commission: e.target.value })} />
        </label>
        <label>
          Pay driver within (days)
          <input inputMode="numeric" placeholder="e.g. 7" value={d.terms} onChange={(e) => set({ terms: e.target.value })} />
        </label>
      </div>
      <p className="muted small-text">
        {d.pay_type === 'percent'
          ? `Example: a $2,400 load shows on the settlement as ${money(round2(2400 * (1 - fee / 100)))}` +
            (fee ? ` (after the ${fee}% dispatch fee)` : '') +
            `, and the driver gets ${money(round2(2400 * (1 - fee / 100) * (r / 100)))}.` +
            ' Owner-operators: 100% with the dispatch fee (usually 12%). Company drivers: e.g. 50% with no fee.'
          : d.pay_type === 'per_mile'
            ? 'Pay = loaded miles on the load × this rate.'
            : 'The same amount for every load.'}{' '}
        Dispatcher commission is for your records and never shows on the driver's copy.
      </p>
      <label className="row" style={{ gap: 8, justifyContent: 'flex-start', textAlign: 'left', flexDirection: 'row' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={d.owner_operator} onChange={(e) => set({ owner_operator: e.target.checked })} />
        Owner-operator (paid as the truck: shows under “Truck net pay”)
      </label>
      {!d.owner_operator && (
        <div className="grid2">
          <label>
            Truck owner (if it's someone else's truck)
            <input maxLength={120} placeholder="Leave empty for a company truck" value={d.owner_name} onChange={(e) => set({ owner_name: e.target.value })} />
          </label>
          <label>
            Truck owner email (for owner statements)
            <input type="email" maxLength={200} value={d.owner_email} onChange={(e) => set({ owner_email: e.target.value })} />
          </label>
        </div>
      )}
      <label className="row" style={{ gap: 8, justifyContent: 'flex-start', textAlign: 'left', flexDirection: 'row' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={d.show_rate} onChange={(e) => set({ show_rate: e.target.checked })} />
        Show each load's rate on the driver's statement (usual for owner-operators)
      </label>
      <div>
        <b>Recurring deductions</b>
        <p className="muted small-text">
          E.g. insurance, ELD, prepass, trailer rental. Ticked “Auto” ones are added to every settlement; the others are one click away on the
          settlement page. “% driver” splits a shared expense: 50 means the driver pays half and the truck the rest.
        </p>
      </div>
      <datalist id="pay-ded">
        {DEDUCTIONS.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      {d.rec.map((x, i) => (
        <div key={i} className="row">
          <input
            aria-label="Deduction name"
            list="pay-ded"
            placeholder="Name"
            maxLength={120}
            value={x.description}
            onChange={(e) => set({ rec: d.rec.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)) })}
          />
          <input
            aria-label="Deduction amount"
            inputMode="decimal"
            placeholder="Amount"
            style={{ width: 120 }}
            value={x.amount}
            onChange={(e) => set({ rec: d.rec.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)) })}
          />
          <label className="row nowrap" style={{ gap: 4, flexDirection: 'row' }} title="The driver's share; the truck pays the rest">
            <input
              aria-label={`Driver's share of ${x.description || 'deduction'} (%)`}
              inputMode="decimal"
              style={{ width: 56 }}
              value={x.share}
              onChange={(e) => set({ rec: d.rec.map((y, j) => (j === i ? { ...y, share: e.target.value } : y)) })}
            />
            <span className="small-text">% driver</span>
          </label>
          <label className="row nowrap" style={{ gap: 4, flexDirection: 'row' }} title="Add automatically to every settlement">
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              aria-label={`Add ${x.description || 'deduction'} automatically`}
              checked={x.auto}
              onChange={(e) => set({ rec: d.rec.map((y, j) => (j === i ? { ...y, auto: e.target.checked } : y)) })}
            />
            <span className="small-text">Auto</span>
          </label>
          <button type="button" className="small" aria-label="Remove deduction" onClick={() => set({ rec: d.rec.filter((_, j) => j !== i) })}>
            Remove
          </button>
        </div>
      ))}
      {d.rec.length < 20 && (
        <div>
          <button type="button" className="small" onClick={() => set({ rec: [...d.rec, { description: '', amount: '', auto: true, share: '100' }] })}>
            + Recurring deduction
          </button>
        </div>
      )}
    </div>
  )
}

function PayEditor({ driver, current, onClose }: { driver: Driver; current?: DriverPay; onClose: () => void }) {
  const [draft, setDraft] = useState<PayDraft>(() => payDraftFrom(current))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function save() {
    const res = payRow(draft)
    if ('error' in res) return setErr(res.error)
    setBusy(true)
    setErr(null)
    const { error } = await supabase.from('driver_pay').upsert({ driver_id: driver.id, org_id: driver.org_id, ...res.row })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  return (
    <Modal title={`Pay for ${driver.name}`} onClose={onClose} wide>
      <div className="stack">
        <PayFields value={draft} onChange={setDraft} />
        <p className="muted small-text">Changes apply to new settlements. Ones already created keep their numbers.</p>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

/* ---------------- Pay periods: one numbered batch with every driver's settlement ---------------- */
function useRuns() {
  const { rows } = useLive<SettlementRun>(['settlement_runs'], () =>
    supabase.from('settlement_runs').select('*').order('number', { ascending: false }),
  )
  return rows
}

/** Figures for one settlement as on the carrier's settlement sheet */
function sheetRow(s: Settlement, rateOf: (l: SettlementLine) => number | null, ownerOp: boolean) {
  const loads = s.lines.filter((l) => l.kind === 'load')
  const grossBefore = round2(loads.reduce((a, l) => a + (rateOf(l) ?? 0), 0))
  const fee = Number(s.dispatch_fee_pct) || 0
  const dispatch = round2((grossBefore * fee) / 100)
  const nontax = round2(s.lines.filter((l) => l.kind === 'add' && l.nontaxable).reduce((a, l) => a + Number(l.amount), 0))
  // The truck's part of shared expenses
  const truckExp = round2(
    s.lines.filter((l) => l.kind === 'deduct' && l.total != null).reduce((a, l) => a + (Number(l.total) - Number(l.amount)), 0),
  )
  // Owner-operators are paid as the truck. For company drivers, the truck keeps what's left after the driver's pay.
  const driverNet = ownerOp ? 0 : Number(s.net)
  const truckNet = ownerOp ? Number(s.net) : round2(grossBefore - dispatch - Number(s.gross) - truckExp)
  return {
    loads: loads.length,
    miles: loads.reduce((a, l) => a + (Number(l.miles) || 0), 0),
    grossBefore,
    dispatch,
    // Full operation expenses: the driver's part plus the truck's part of shared ones
    expenses: round2(Number(s.deductions) + (ownerOp ? 0 : truckExp)),
    nontax,
    truckExp,
    driverNet,
    truckNet,
    net: round2(driverNet + truckNet),
  }
}
type SheetRow = ReturnType<typeof sheetRow>
/** Date presets for a new pay period: the most recent finished half-month periods and last week */
function presets() {
  const today = isoDate(new Date())
  const [y, m, d] = today.split('-').map(Number)
  const ym = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}`
  const prev = m === 1 ? [y - 1, 12] : [y, m - 1]
  const firstHalf = d > 14 ? ym(y, m) : ym(prev[0], prev[1])
  const lastDay = (s: string) => isoDate(new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)), 0))
  const secondHalf = ym(prev[0], prev[1])
  return [
    { label: '1st – 14th', start: `${firstHalf}-01`, end: `${firstHalf}-14` },
    { label: '15th – end of month', start: `${secondHalf}-15`, end: lastDay(secondHalf) },
    { label: 'Last week', ...lastWeek() },
  ]
}

function NewRun({ runs, pay, onClose, onCreated }: { runs: SettlementRun[]; pay: DriverPay[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { drivers } = useOffice()
  const settings = useInvoiceSettings()
  const active = drivers.filter((d) => d.status === 'Active')
  // Continue right after the last pay period, same length; otherwise last week
  const last = runs[0]
  const first = (() => {
    if (!last) return lastWeek()
    const start = addDays(last.period_end, 1)
    const len = Math.round((new Date(last.period_end).getTime() - new Date(last.period_start).getTime()) / 86400000)
    // Half-month periods (1–14 / 15–end of month) stay half-month
    const d = Number(last.period_start.slice(8, 10))
    if ((d === 1 || d === 15) && len >= 12 && len <= 16) {
      const [y, m, sd] = start.split('-').map(Number)
      const end = sd === 1 ? `${start.slice(0, 8)}14` : isoDate(new Date(y, m, 0))
      return { start, end }
    }
    return { start, end: addDays(start, len) }
  })()
  const [start, setStart] = useState(first.start)
  const [end, setEnd] = useState(first.end)
  const nextNum = Math.max(Number(settings.next_run_number) || 1, (last?.number ?? 0) + 1)
  const [num, setNum] = useState<string>('')
  const { rows: delivered } = useLive<Pick<Load, 'id' | 'driver_id' | 'delivery_date' | 'pickup_date'>>(['loads'], () =>
    supabase.from('loads').select('id,driver_id,delivery_date,pickup_date').eq('status', 'Empty'),
  )
  const { rows: taken } = useLive<{ load_id: string }>(['settlement_loads', 'settlements'], () => supabase.from('settlement_loads').select('load_id'))
  const takenSet = new Set(taken.map((t) => t.load_id))
  const unpaidOf = (id: string) => delivered.filter((l) => l.driver_id === id && !takenSet.has(l.id) && (l.delivery_date ?? l.pickup_date ?? '0000') <= end)
  const unpaid = (id: string) => unpaidOf(id).length
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const chosen = picked ?? new Set(active.map((d) => d.id))
  const [showDrivers, setShowDrivers] = useState(false)
  const [editPay, setEditPay] = useState<Driver | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const chosenDrivers = active.filter((d) => chosen.has(d.id))
  const loadCount = chosenDrivers.reduce((a, d) => a + unpaid(d.id), 0)
  const older = chosenDrivers.reduce((a, d) => a + unpaidOf(d.id).filter((l) => (l.delivery_date ?? l.pickup_date ?? '9999') < start).length, 0)
  const payOf = (id: string) => pay.find((x) => x.driver_id === id)
  const noPay = chosenDrivers.filter((d) => !Number(payOf(d.id)?.pay_rate))
  const noEmail = chosenDrivers.filter((d) => !d.email)
  const ready = chosenDrivers.filter((d) => Number(payOf(d.id)?.pay_rate) && d.email).length

  async function create() {
    if (end < start) return setErr('The end date must be on or after the start date.')
    if (chosen.size === 0) return setErr('Pick at least one driver.')
    const n = num.trim() === '' ? null : Number(num)
    if (n !== null && (!Number.isInteger(n) || n < 1)) return setErr('The number must be a whole number, 1 or more.')
    setBusy(true)
    setErr(null)
    const { data, error } = await supabase.rpc('create_settlement_run', {
      p_start: start,
      p_end: end,
      p_drivers: chosenDrivers.map((d) => d.id),
      p_number: n,
    })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onCreated((data as SettlementRun).id)
  }

  return (
    <Modal title="New pay period" onClose={onClose} wide>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          Pick the dates and RoadHand builds every driver's statement from their delivered loads. You can review and change everything before posting.
        </p>
        <div className="pw-grid3">
          <label>
            Number
            <input inputMode="numeric" placeholder={`#${nextNum}`} value={num} onChange={(e) => setNum(e.target.value)} />
          </label>
          <label>
            From
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <div className="pw-chips">
          {presets().map((p) => (
            <button
              key={p.label}
              className={start === p.start && end === p.end ? 'chip on' : 'chip'}
              onClick={() => {
                setStart(p.start)
                setEnd(p.end)
              }}
            >
              {p.label}
            </button>
          ))}
          {last && (
            <button className={start === first.start && end === first.end ? 'chip on' : 'chip'} onClick={() => (setStart(first.start), setEnd(first.end))}>
              Next after #{last.number}
            </button>
          )}
        </div>
        <small className="muted">Numbers go in order. Coming from another system? Type its next number (e.g. 46) once.</small>

        <div className="pw-preview">
          <div>
            <span>Drivers</span>
            <b>{chosen.size}</b>
            <button className="linklike small-text" onClick={() => setShowDrivers(!showDrivers)}>
              {chosen.size === active.length ? 'all active' : `of ${active.length} active`} · {showDrivers ? 'done' : 'change'}
            </button>
          </div>
          <div>
            <span>Delivered loads to pay</span>
            <b>{loadCount}</b>
            <small>{older ? `incl. ${older} older, not paid yet` : 'up to the end date'}</small>
          </div>
          <div>
            <span>Recurring deductions</span>
            <b>Auto</b>
            <small>added from each driver's pay rules</small>
          </div>
        </div>

        {showDrivers && (
          <div className="card table-wrap" style={{ maxHeight: 280, overflow: 'auto' }}>
            <div className="row" style={{ padding: 8, gap: 6 }}>
              <button className="small" onClick={() => setPicked(new Set(active.map((d) => d.id)))}>
                All
              </button>
              <button className="small" onClick={() => setPicked(new Set(active.filter((d) => unpaid(d.id) > 0).map((d) => d.id)))}>
                Only with unpaid loads
              </button>
            </div>
            <table>
              <tbody>
                {active.map((d) => {
                  const n = unpaid(d.id)
                  const pp = payOf(d.id)
                  return (
                    <tr key={d.id}>
                      <td style={{ width: 28 }}>
                        <input
                          type="checkbox"
                          aria-label={`Include ${d.name}`}
                          checked={chosen.has(d.id)}
                          onChange={() => {
                            const x = new Set(chosen)
                            if (x.has(d.id)) x.delete(d.id)
                            else x.add(d.id)
                            setPicked(x)
                          }}
                        />
                      </td>
                      <td>{d.truck ?? '—'}</td>
                      <td>
                        <b>{d.name}</b>
                        <div className="muted small-text">
                          {payLabel(pp)}
                          {pp?.owner_operator ? ' · owner-operator' : ''}
                        </div>
                      </td>
                      <td className="nowrap" style={{ textAlign: 'right' }}>
                        {n ? `${n} unpaid ${n === 1 ? 'load' : 'loads'}` : <span className="muted">No unpaid loads</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="card pw-checks">
          {noPay.map((d) => (
            <div key={`p${d.id}`} className="pw-check warn">
              <span>
                ⚠ <b>{d.name}</b> · pay not set up
              </span>
              <button className="small" onClick={() => setEditPay(d)}>
                Set up
              </button>
            </div>
          ))}
          {noEmail.map((d) => (
            <div key={`e${d.id}`} className="pw-check warn">
              <span>
                ⚠ <b>{d.name}</b> · no email (the statement can't be emailed)
              </span>
              <span className="muted small-text">Add it on the Drivers page</span>
            </div>
          ))}
          <div className="pw-check">
            <span className="muted">
              {ready} {ready === 1 ? 'driver' : 'drivers'} ready · recurring deductions are added automatically
            </span>
            <span>✓</span>
          </div>
        </div>

        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || chosen.size === 0} onClick={() => void create()}>
            {busy ? 'Building…' : `Build pay period #${num.trim() || nextNum}`}
          </button>
        </div>
      </div>
      {editPay && <PayEditor driver={editPay} current={payOf(editPay.id)} onClose={() => setEditPay(null)} />}
    </Modal>
  )
}

function RunView({
  run: r,
  settlements: xs,
  all,
  pay,
  openSettlement,
}: {
  run: SettlementRun
  settlements: Settlement[]
  all: Settlement[]
  pay: DriverPay[]
  openSettlement: (id: string, tab?: PanelTab, ids?: string[]) => void
}) {
  const { drivers, readOnly } = useOffice()
  const { org } = useAuth()
  const settings = useInvoiceSettings()
  const [filter, setFilter] = useState<'all' | 'look' | 'owner' | 'company' | 'unpaid'>('all')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState(r.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const loadIds = useMemo(() => xs.flatMap((s) => s.lines.filter((l) => l.kind === 'load').map((l) => l.load_id!)), [xs])
  const { rows: rates } = useLive<{ load_id: string; rate: number }>(
    ['load_rates'],
    () => supabase.from('load_rates').select('load_id,rate').in('load_id', loadIds.length ? loadIds : ['00000000-0000-0000-0000-000000000000']),
    [loadIds.join(',')],
  )
  // Broker's full rate (office only); settlements store the rate after the dispatch fee
  const feeOfLine = (l: SettlementLine) => Number(xs.find((s) => s.lines.includes(l))?.dispatch_fee_pct) || 0
  const rateOf = (l: SettlementLine) => {
    const x = rates.find((y) => y.load_id === l.load_id)
    if (x) return Number(x.rate)
    const f = feeOfLine(l)
    return l.rate != null && f < 100 ? round2(Number(l.rate) / (1 - f / 100)) : null
  }
  const drv = (id: string) => drivers.find((d) => d.id === id)
  const payOf = (id: string) => pay.find((p) => p.driver_id === id)
  const name = (id: string) => drv(id)?.name ?? 'Driver'
  const issuesOf = (s: Settlement) => {
    const out: string[] = []
    if (Number(s.net) < 0) out.push('Expenses are more than pay')
    if (!s.lines.some((l) => l.kind === 'load')) out.push('No loads')
    if (!Number(s.pay_rate)) out.push('Pay not set')
    if (!drv(s.driver_id)?.email) out.push('No email on file')
    return out
  }
  const rows = xs
    .map((s) => ({ s, d: drv(s.driver_id), row: sheetRow(s, rateOf, !!payOf(s.driver_id)?.owner_operator), issues: issuesOf(s) }))
    .sort((a, b) => (a.s.truck ?? a.d?.truck ?? '').localeCompare(b.s.truck ?? b.d?.truck ?? '', undefined, { numeric: true }))
  const tot = (k: keyof SheetRow) => round2(rows.reduce((a, x) => a + Number(x.row[k]), 0))
  const posted = r.status === 'Posted'
  const paidOf = (s: Settlement) => (s.status === 'Paid' ? Math.max(Number(s.amount_paid ?? s.net), 0) : Number(s.amount_paid) || 0)
  const paidTotal = round2(xs.reduce((a, s) => a + paidOf(s), 0))
  const toPay = round2(xs.reduce((a, s) => a + Math.max(Number(s.net), 0), 0))
  const paidCount = xs.filter((s) => s.status === 'Paid').length
  const allPaid = xs.length > 0 && paidCount === xs.length
  const missing = drivers.filter((d) => d.status === 'Active' && !xs.some((s) => s.driver_id === d.id))
  const lookCount = rows.filter((x) => x.issues.length).length
  const ownerOps = rows.filter((x) => payOf(x.s.driver_id)?.owner_operator).length
  const unpaidRows = rows.filter((x) => x.s.status !== 'Paid')

  const needle = q.trim().toLowerCase()
  const shown = rows.filter(({ s, d, issues }) => {
    const p = payOf(s.driver_id)
    if (filter === 'look' && !issues.length) return false
    if (filter === 'owner' && !p?.owner_operator) return false
    if (filter === 'company' && p?.owner_operator) return false
    if (filter === 'unpaid' && s.status === 'Paid') return false
    if (!needle) return true
    return (
      (d?.name ?? '').toLowerCase().includes(needle) ||
      (s.truck ?? d?.truck ?? '').toLowerCase().includes(needle) ||
      (p?.truck_owner_name ?? '').toLowerCase().includes(needle) ||
      s.number.toLowerCase().includes(needle) ||
      s.lines.some((l) => l.description.toLowerCase().includes(needle))
    )
  })
  const ids = shown.map((x) => x.s.id)
  const picked = xs.filter((s) => sel.has(s.id))
  const open = (id: string, tab: PanelTab = 'driver') => openSettlement(id, tab, ids)

  async function act(fn: () => PromiseLike<{ error: unknown }>, done: string) {
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { error } = await fn()
    setBusy(false)
    if (error) setErr(errorMessage(error))
    else setMsg(done)
  }
  const sendMail = useEmailSettlement()
  async function emailDrivers(list: Settlement[]) {
    const ready = list.filter((s) => s.status === 'Issued' || s.status === 'Paid')
    const withEmail = ready.filter((s) => drv(s.driver_id)?.email)
    const noEmail = ready.length - withEmail.length
    if (withEmail.length === 0) return setErr(ready.length ? 'None of these drivers has an email on the Drivers page.' : 'Post the pay period first.')
    if (!confirm(`Email ${withEmail.length} statement${withEmail.length === 1 ? '' : 's'} to the drivers?${noEmail ? ` ${noEmail} driver${noEmail === 1 ? ' has' : 's have'} no email and will be skipped.` : ''}`)) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    const failed: string[] = []
    for (const s of withEmail) {
      const e = await sendMail(s, name(s.driver_id), ytdNet(all, s))
      if (e) failed.push(`${name(s.driver_id)}: ${e}`)
    }
    setBusy(false)
    if (failed.length) setErr(`Not sent: ${failed.join('; ')}`)
    setMsg(`Emailed ${withEmail.length - failed.length} of ${withEmail.length}.${noEmail ? ` ${noEmail} skipped (no email).` : ''}`)
  }
  const owner = useOwnerStatement()
  async function emailOwners() {
    const ready = xs.filter((s) => (s.status === 'Issued' || s.status === 'Paid') && !payOf(s.driver_id)?.owner_operator && payOf(s.driver_id)?.truck_owner_email)
    if (ready.length === 0) return setErr('No hired drivers with a truck owner email in this pay period.')
    if (!confirm(`Email ${ready.length} owner statement${ready.length === 1 ? '' : 's'} to the truck owners?`)) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    const failed: string[] = []
    for (const s of ready) {
      const p = payOf(s.driver_id)!
      const e = await owner.email(s, name(s.driver_id), p.truck_owner_name ?? '', (id) =>
        rateOf({ kind: 'load', load_id: id, description: '', amount: 0, rate: s.lines.find((x) => x.load_id === id)?.rate }),
      )
      if (e) failed.push(`${p.truck_owner_name || name(s.driver_id)}: ${e}`)
    }
    setBusy(false)
    if (failed.length) setErr(`Not sent: ${failed.join('; ')}`)
    setMsg(`Emailed ${ready.length - failed.length} of ${ready.length} owner statements.`)
  }
  /** Mark fully paid, each by its chosen method (ACH unless changed). Statements where expenses are more than pay are skipped. */
  async function markPaid(list: Settlement[]) {
    const ok = list.filter((s) => s.status === 'Issued' && Number(s.net) >= 0)
    if (ok.length === 0) return setErr('Nothing to mark paid.')
    const methods = [...new Set(ok.map((s) => s.pay_method ?? 'ACH'))].join(', ')
    if (!confirm(`Mark ${ok.length} statement${ok.length === 1 ? '' : 's'} paid in full (${methods})?`)) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    for (const s of ok) {
      const { error } = await supabase.from('settlements').update({ status: 'Paid' }).eq('id', s.id)
      if (error) {
        setBusy(false)
        return setErr(`${s.number}: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    setSel(new Set())
    setMsg(`${ok.length} marked paid.`)
  }
  async function issue(list: Settlement[]) {
    const drafts = list.filter((s) => s.status === 'Draft')
    if (drafts.length === 0) return setErr('Only drafts can be issued.')
    if (!confirm(`Issue ${drafts.length} statement${drafts.length === 1 ? '' : 's'} now? Those drivers will see them in their app.`)) return
    setBusy(true)
    setErr(null)
    for (const s of drafts) {
      const { error } = await supabase.from('settlements').update({ status: 'Issued' }).eq('id', s.id)
      if (error) {
        setBusy(false)
        return setErr(`${s.number}: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    setSel(new Set())
    setMsg(`${drafts.length} issued.`)
  }
  /** A driver who owes money: add the balance as a deduction on their next draft, and close this one */
  async function carryForward(s: Settlement) {
    const owed = round2(-Number(s.net))
    const next = all
      .filter((x) => x.driver_id === s.driver_id && x.status === 'Draft' && x.period_start > s.period_end)
      .sort((a, b) => a.period_start.localeCompare(b.period_start))[0]
    setMsg(null)
    if (!next)
      return setErr(`Build the next pay period first. Then Carry forward adds ${name(s.driver_id)}'s ${money(owed)} balance to it as a deduction.`)
    if (!confirm(`Carry ${name(s.driver_id)}'s ${money(owed)} balance to ${next.number} (${period(next)}) as a deduction, and close ${s.number}?`)) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    const line: SettlementLine = { kind: 'deduct', description: `Balance from ${s.number}`, date: next.period_start, note: 'Carried forward', amount: owed }
    const a = await supabase.from('settlements').update({ lines: normLines([...next.lines, line]) }).eq('id', next.id)
    if (a.error) {
      setBusy(false)
      return setErr(errorMessage(a.error))
    }
    const note = `Balance of ${money(owed)} carried to ${next.number}.`
    const b = await supabase
      .from('settlements')
      .update({ status: 'Paid', amount_paid: 0, notes: s.notes ? `${s.notes}\n${note}` : note })
      .eq('id', s.id)
    setBusy(false)
    if (b.error) return setErr(errorMessage(b.error))
    setMsg(`${money(owed)} carried to ${next.number}.`)
  }
  async function pdfOf(list: { s: Settlement }[], file: string) {
    try {
      const items = list.map(({ s }) => ({ st: s, driverName: name(s.driver_id), ytd: ytdNet(all, s) }))
      saveBlob(await settlementsPdf(items, settings, org?.name ?? ''), file)
    } catch (e) {
      setErr(errorMessage(e))
    }
  }
  function csv() {
    const head = ['Truck', 'Driver', 'Owner operator', 'Loads', 'Total miles', 'Gross before fees', 'Dispatch fees', 'Operation expenses', 'Non-taxable', 'Driver net pay', 'Truck net pay', 'Total net pay', 'Status']
    const qq = (v: unknown) => {
      const t = String(v ?? '')
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
    }
    const lines = [
      [`Pay period #${r.number}`, `${r.period_start} to ${r.period_end}`],
      [],
      head,
      ...rows.map(({ s, row }) => [s.truck ?? '', name(s.driver_id), payOf(s.driver_id)?.owner_operator ? 'Yes' : 'No', row.loads, row.miles, row.grossBefore, -row.dispatch, -row.expenses, row.nontax, row.driverNet, row.truckNet, row.net, s.status]),
      ['', 'Total', '', tot('loads'), tot('miles'), tot('grossBefore'), -tot('dispatch'), -tot('expenses'), tot('nontax'), tot('driverNet'), tot('truckNet'), tot('net')],
    ]
    saveBlob(new Blob(['\ufeff' + lines.map((l) => l.map(qq).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `Pay period ${r.number}.csv`)
  }

  // Breakdown: expenses, additional pay and reimbursements grouped by name
  const group = (kind: 'deduct' | 'add' | 'reimb') => {
    const m = new Map<string, { n: number; total: number }>()
    for (const s of xs)
      for (const l of s.lines.filter((x) => (kind === 'reimb' ? x.kind === 'add' && x.nontaxable : kind === 'add' ? x.kind === 'add' && !x.nontaxable : x.kind === 'deduct'))) {
        const k = l.description.trim() || 'Other'
        const g = m.get(k) ?? { n: 0, total: 0 }
        g.n += 1
        g.total = round2(g.total + Number(kind === 'deduct' ? (l.total ?? l.amount) : l.amount))
        m.set(k, g)
      }
    return [...m.entries()].sort((a, b) => b[1].total - a[1].total)
  }
  const groupTable = (title: string, kind: 'deduct' | 'add' | 'reimb') =>
    group(kind).length > 0 && (
      <table className="pw-table">
        <thead>
          <tr>
            <th>{title}</th>
            <th style={{ textAlign: 'right' }}>Records</th>
            <th style={{ textAlign: 'right' }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {group(kind).map(([k, g]) => (
            <tr key={k}>
              <td>{k}</td>
              <td style={{ textAlign: 'right' }}>{g.n}</td>
              <td style={{ textAlign: 'right' }}>{money(g.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )

  // Where this pay period is: 1 Build, 2 Review, 3 Post, 4 Pay, 5 Closed
  const step = !posted ? 2 : allPaid ? 5 : 4
  const steps: [string, string][] = [
    ['Build', 'Loads pulled in'],
    ['Review', !posted ? (lookCount ? `${lookCount} need a look` : 'All look good') : 'Done'],
    ['Post', posted && r.posted_at ? fmtDay(isoDate(new Date(r.posted_at))) : 'Drivers see it'],
    ['Pay', posted ? `${paidCount} of ${xs.length} paid` : 'ACH, Zelle…'],
    ['Closed', allPaid ? 'All paid' : 'All paid'],
  ]
  const issuedPayable = xs.filter((s) => s.status === 'Issued' && Number(s.net) >= 0)
  const drafts = xs.filter((s) => s.status === 'Draft').length

  const primary = readOnly ? null : !posted ? (
    <button
      className="primary"
      disabled={busy || rows.length === 0}
      onClick={() => {
        if (
          confirm(
            `Post pay period #${r.number}? ${drafts} draft statement${drafts === 1 ? '' : 's'} will be issued and the drivers will see them in their app.${lookCount ? ` ${lookCount} still need a look.` : ''}`,
          )
        )
          void act(() => supabase.rpc('post_settlement_run', { p_run: r.id, p_post: true }), `Pay period #${r.number} posted. Drivers can see their statements.`)
      }}
    >
      Post {rows.length} statement{rows.length === 1 ? '' : 's'} →
    </button>
  ) : issuedPayable.length > 0 ? (
    <button className="primary" disabled={busy} onClick={() => void markPaid(issuedPayable)}>
      Mark {issuedPayable.length} paid →
    </button>
  ) : null

  const whoCell = (s: Settlement, issues: string[]) => {
    const p = payOf(s.driver_id)
    const truckNo = s.truck ?? drv(s.driver_id)?.truck
    return (
      <div className="pw-who">
        <Avatar name={name(s.driver_id)} />
        <div style={{ minWidth: 0 }}>
          <button className="linklike pw-name" title="Open the driver's statement" onClick={(e) => (e.stopPropagation(), open(s.id))}>
            {name(s.driver_id)}
          </button>
          <div className="muted small-text">
            {truckNo && <span className="pw-truck">{truckNo}</span>} {p?.owner_operator ? 'Owner-operator' : p?.pay_type === 'percent' ? `Company ${Number(p.pay_rate)}%` : 'Company'}
            {!p?.owner_operator && p?.truck_owner_name && (
              <>
                {' · owner '}
                <button className="linklike" title="Open the truck owner statement" onClick={(e) => (e.stopPropagation(), open(s.id, 'owner'))}>
                  {p.truck_owner_name}
                </button>
              </>
            )}
            {issues.map((x) => (
              <span key={x} className="pw-flag">
                {' · '}
                {x}
              </span>
            ))}
            {s.emailed_at && <span title={`Emailed to ${s.emailed_to}`}> · ✉ emailed</span>}
          </div>
        </div>
      </div>
    )
  }
  const payStatus = (s: Settlement) =>
    s.status === 'Paid' ? (
      Number(s.net) < 0 ? <span className="pill">Carried forward</span> : <span className="pill ok">✓ Paid</span>
    ) : Number(s.net) < 0 ? (
      <span className="pill warn">Owes</span>
    ) : s.status === 'Draft' ? (
      <span className="pill">Draft</span>
    ) : Number(s.amount_paid) > 0 ? (
      <span className="pill burg">Partly paid</span>
    ) : (
      <span className="pill warn">○ Unpaid</span>
    )
  const allChecked = shown.length > 0 && shown.every((x) => sel.has(x.s.id))
  const toggle = (id: string) => {
    const n = new Set(sel)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setSel(n)
  }

  return (
    <div className="stack pw-run-view">
      <div className="row between" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0 }}>Pay period #{r.number}</h1>
          <div className="muted">
            {fmtDay(r.period_start)} – {fmtDay(r.period_end)}, {r.period_end.slice(0, 4)} · {xs.length} {xs.length === 1 ? 'driver' : 'drivers'} · {tot('loads')} delivered loads
            {r.posted_at ? ` · posted ${new Date(r.posted_at).toLocaleDateString()}` : ''}
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <details className="pw-menu">
            <summary className="button ghost">⤓ Export &amp; email ▾</summary>
            <div className="pw-menu-list card" onClick={(e) => ((e.currentTarget.parentElement as HTMLDetailsElement).open = false)}>
              <button onClick={csv} disabled={rows.length === 0}>
                Excel (all drivers)
              </button>
              <button onClick={() => void pdfOf(rows, `Pay period ${r.number} settlements.pdf`)} disabled={rows.length === 0}>
                All statements (PDF)
              </button>
              {!readOnly && posted && (
                <button disabled={busy} onClick={() => void emailDrivers(xs)}>
                  Email all drivers
                </button>
              )}
              {!readOnly && posted && xs.some((s) => !payOf(s.driver_id)?.owner_operator && payOf(s.driver_id)?.truck_owner_email) && (
                <button disabled={busy} onClick={() => void emailOwners()}>
                  Email truck owners
                </button>
              )}
              {!readOnly && posted && (
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => confirm(`Unpost pay period #${r.number}? It goes back to Review. Statements already issued stay issued; reopen one to edit it.`) && void act(() => supabase.rpc('post_settlement_run', { p_run: r.id, p_post: false }), 'Pay period reopened.')}
                >
                  Unpost
                </button>
              )}
            </div>
          </details>
          {primary}
          {!primary && allPaid && <span className="pill ok">Closed · all paid</span>}
        </div>
      </div>

      <ol className="pw-steps" aria-label="Pay period steps">
        {steps.map(([label, sub], i) => {
          const n = i + 1
          const state = n < step || (n === 5 && allPaid) ? 'done' : n === step ? 'now' : ''
          return (
            <li key={label} className={state}>
              <span className="pw-dot">{state === 'done' ? '✓' : n}</span>
              <span>
                <b>{label}</b>
                <small>{sub}</small>
              </span>
            </li>
          )
        })}
      </ol>

      <div className="pw-cards">
        <div className="pw-card">
          <span>Gross revenue</span>
          <b>{money(tot('grossBefore'))}</b>
          <small>
            {tot('loads')} loads{tot('miles') ? ` · ${tot('miles').toLocaleString()} mi` : ''}
          </small>
        </div>
        <div className="pw-card">
          <span>Dispatch fees</span>
          <b>{tot('dispatch') ? `−${money(tot('dispatch'))}` : money(0)}</b>
          <small>office only</small>
        </div>
        <div className="pw-card">
          <span>Expenses &amp; deductions</span>
          <b>{tot('expenses') ? `−${money(tot('expenses'))}` : money(0)}</b>
          <small>{tot('nontax') ? `+${money(tot('nontax'))} reimbursements` : 'fuel, insurance, ELD…'}</small>
        </div>
        <div className="pw-card hero">
          <span>Net to pay</span>
          <b>{money(tot('net'))}</b>
          <small>
            {xs.length} statement{xs.length === 1 ? '' : 's'}
          </small>
        </div>
        <div className="pw-card">
          <span>Paid</span>
          <b>{money(paidTotal)}</b>
          <div className="pw-bar">
            <i style={{ width: `${toPay ? Math.min(100, (paidTotal / toPay) * 100) : 0}%` }} />
          </div>
          <small>{posted ? `${money(round2(Math.max(toPay - paidTotal, 0)))} remaining` : 'starts after posting'}</small>
        </div>
      </div>

      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="pw-chips">
          <button className={filter === 'all' ? 'chip on' : 'chip'} onClick={() => setFilter('all')}>
            All {rows.length}
          </button>
          {posted ? (
            <button className={filter === 'unpaid' ? 'chip on' : 'chip'} onClick={() => setFilter('unpaid')}>
              Not paid {unpaidRows.length}
            </button>
          ) : (
            <button className={filter === 'look' ? 'chip on' : 'chip'} onClick={() => setFilter('look')}>
              ⚠ Needs a look {lookCount}
            </button>
          )}
          <button className={filter === 'owner' ? 'chip on' : 'chip'} onClick={() => setFilter('owner')}>
            Owner-operators {ownerOps}
          </button>
          <button className={filter === 'company' ? 'chip on' : 'chip'} onClick={() => setFilter('company')}>
            Company {rows.length - ownerOps}
          </button>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {!readOnly && !posted && missing.length > 0 && (
            <select
              aria-label="Add a driver"
              className="small"
              style={{ width: 'auto' }}
              value=""
              disabled={busy}
              onChange={(e) => {
                const id = e.target.value
                if (id) void act(() => supabase.rpc('add_to_settlement_run', { p_run: r.id, p_driver: id }), `${name(id)} added.`)
              }}
            >
              <option value="">+ Add a driver…</option>
              {missing.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.truck ? `${d.truck} · ` : ''}
                  {d.name}
                </option>
              ))}
            </select>
          )}
          <input aria-label="Search drivers" className="pw-search" placeholder="🔍 Search driver, truck or load #" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      {err && <p className="error">{err}</p>}
      {msg && <p className="notice">{msg}</p>}

      {rows.length === 0 ? (
        <Empty>No drivers in this pay period yet. Use “+ Add a driver”.</Empty>
      ) : (
        <div className="card table-wrap">
          <table className="pw-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input type="checkbox" aria-label="Select all" checked={allChecked} onChange={() => setSel(allChecked ? new Set() : new Set(ids))} />
                </th>
                <th>Driver &amp; truck</th>
                {posted ? (
                  <>
                    <th style={{ textAlign: 'right' }}>Net pay</th>
                    <th>Payment</th>
                    <th style={{ textAlign: 'right' }}>Remaining</th>
                  </>
                ) : (
                  <>
                    <th style={{ textAlign: 'right' }}>Loads</th>
                    <th style={{ textAlign: 'right' }}>Gross</th>
                    <th style={{ textAlign: 'right' }}>Fees &amp; expenses</th>
                    <th style={{ textAlign: 'right' }}>Net pay</th>
                  </>
                )}
                <th>Status</th>
                <th style={{ width: 20 }}></th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ s, row, issues }) => {
                const split = !payOf(s.driver_id)?.owner_operator && row.truckNet !== 0
                const netCell = (
                  <td style={{ textAlign: 'right' }}>
                    <b style={{ color: row.net < 0 ? 'var(--danger)' : undefined }}>{money(posted ? Number(s.net) : row.net)}</b>
                    {split && !posted && (
                      <div className="muted small-text">
                        driver {money(row.driverNet)} · truck {money(row.truckNet)}
                      </div>
                    )}
                  </td>
                )
                return (
                  <tr key={s.id} className={sel.has(s.id) ? 'click picked' : issues.length && !posted ? 'click flagged' : 'click'} onClick={() => open(s.id)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ${name(s.driver_id)}`} checked={sel.has(s.id)} onChange={() => toggle(s.id)} />
                    </td>
                    <td>{whoCell(s, posted ? issues.filter((x) => x !== 'Pay not set' && x !== 'No loads') : issues)}</td>
                    {posted ? (
                      <>
                        {netCell}
                        <td onClick={(e) => e.stopPropagation()}>
                          {Number(s.net) < 0 && s.status === 'Issued' ? (
                            <div className="stack" style={{ gap: 4 }}>
                              <span className="small-text muted">Nothing to pay · carry the balance to the next pay period?</span>
                              {!readOnly && (
                                <button className="small" disabled={busy} onClick={() => void carryForward(s)}>
                                  Carry forward
                                </button>
                              )}
                            </div>
                          ) : (
                            <PaymentBox key={`${s.id}-${s.status}-${s.amount_paid}`} s={s} compact />
                          )}
                        </td>
                        <td style={{ textAlign: 'right', color: s.status === 'Issued' && Number(s.net) - paidOf(s) > 0.005 ? 'var(--danger)' : undefined }}>
                          {s.status === 'Issued' && Number(s.net) > 0 ? money(round2(Number(s.net) - paidOf(s))) : '—'}
                        </td>
                      </>
                    ) : (
                      <>
                        <td style={{ textAlign: 'right' }}>{row.loads}</td>
                        <td style={{ textAlign: 'right' }}>{money(row.grossBefore)}</td>
                        <td style={{ textAlign: 'right' }} className="muted">
                          {row.grossBefore - row.net ? `−${money(round2(row.grossBefore - row.net))}` : '—'}
                        </td>
                        {netCell}
                      </>
                    )}
                    <td>
                      {posted ? payStatus(s) : s.status !== 'Draft' ? <StlPill s={s} /> : issues.length ? <span className="pill warn">⚠ Needs a look</span> : <span className="pill">Ready</span>}
                    </td>
                    <td className="muted">›</td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td></td>
                <td>
                  <b>
                    {shown.length === rows.length ? `${rows.length} ${rows.length === 1 ? 'driver' : 'drivers'}` : `${shown.length} of ${rows.length} drivers`}
                  </b>
                </td>
                {posted ? (
                  <>
                    <td style={{ textAlign: 'right' }}>
                      <b>{money(toPay)}</b>
                    </td>
                    <td>
                      <b>{money(paidTotal)} paid</b>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <b>{money(round2(Math.max(toPay - paidTotal, 0)))}</b>
                    </td>
                  </>
                ) : (
                  <>
                    <td style={{ textAlign: 'right' }}>
                      <b>{tot('loads')}</b>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <b>{money(tot('grossBefore'))}</b>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <b>−{money(round2(tot('grossBefore') - tot('net')))}</b>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <b>{money(tot('net'))}</b>
                    </td>
                  </>
                )}
                <td colSpan={2}></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <details className="pw-details card">
        <summary>Breakdown &amp; notes</summary>
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap', padding: 12 }}>
          <div className="stack" style={{ minWidth: 260, gap: 6 }}>
            {(
              [
                ['Number of loads', String(tot('loads'))],
                ['Total miles', tot('miles').toLocaleString()],
                ['Gross before fees', money(tot('grossBefore'))],
                ['Dispatch fees', money(tot('dispatch'))],
                ['Gross after fees', money(round2(tot('grossBefore') - tot('dispatch')))],
                ['Reimbursements (non-taxable)', money(tot('nontax'))],
                ['Driver net pay', money(tot('driverNet'))],
                ['Truck net pay', money(tot('truckNet'))],
                ['Total net pay', money(tot('net'))],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="row between">
                <span className="muted">{k}</span>
                <b>{v}</b>
              </div>
            ))}
            <label style={{ marginTop: 8 }}>
              Pay period notes
              <input disabled={readOnly} maxLength={500} placeholder="e.g. Paid by ACH Friday" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            {!readOnly && (notes.trim() || null) !== (r.notes ?? null) && (
              <button className="small" disabled={busy} onClick={() => void act(() => supabase.from('settlement_runs').update({ notes }).eq('id', r.id), 'Notes saved.')}>
                Save notes
              </button>
            )}
          </div>
          <div className="stack" style={{ flex: 1, minWidth: 320, gap: 10 }}>
            {groupTable('Expense', 'deduct') || <span className="muted">No expenses or deductions.</span>}
            {groupTable('Additional pay', 'add')}
            {groupTable('Reimbursements', 'reimb')}
          </div>
        </div>
      </details>

      {sel.size > 0 && (
        <div className="pw-bulk" role="toolbar" aria-label="Selected drivers">
          <b>{sel.size} selected</b>
          <button onClick={() => void pdfOf(rows.filter((x) => sel.has(x.s.id)), `Pay period ${r.number} selected.pdf`)}>⤓ PDF</button>
          {!readOnly && picked.some((s) => s.status !== 'Draft') && (
            <button disabled={busy} onClick={() => void emailDrivers(picked)}>
              ✉ Email
            </button>
          )}
          {!readOnly && picked.some((s) => s.status === 'Draft') && (
            <button className="hot" disabled={busy} onClick={() => void issue(picked)}>
              Issue now
            </button>
          )}
          {!readOnly && picked.some((s) => s.status === 'Issued' && Number(s.net) >= 0) && (
            <button className="hot" disabled={busy} onClick={() => void markPaid(picked)}>
              Mark paid
            </button>
          )}
          <button aria-label="Clear selection" onClick={() => setSel(new Set())}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

/** Record how much was paid and how (ACH by default). Full payment marks the settlement Paid. */
function PaymentBox({ s, compact }: { s: Settlement; compact?: boolean }) {
  const { readOnly } = useOffice()
  const net = Number(s.net)
  const paidSoFar = Number(s.amount_paid) || 0
  const [method, setMethod] = useState<PayMethod>((s.pay_method as PayMethod) ?? 'ACH')
  const [full, setFull] = useState(!(s.status === 'Issued' && paidSoFar > 0))
  const [amount, setAmount] = useState(paidSoFar ? String(paidSoFar) : '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const date = s.paid_on ? fmtDay(s.paid_on) : ''

  if (s.status === 'Draft' || s.status === 'Void') {
    return <span className="muted small-text">{s.status === 'Draft' ? 'Issue or post it first' : '—'}</span>
  }
  async function save(update: Partial<Settlement>) {
    setBusy(true)
    setErr(null)
    const { error } = await supabase.from('settlements').update(update).eq('id', s.id)
    setBusy(false)
    if (error) setErr(errorMessage(error))
  }
  if (s.status === 'Paid') {
    return (
      <div className={compact ? 'small-text' : ''}>
        {net < 0 ? (
          <span className="muted small-text">Balance of {money(-net)} carried forward{date ? ` · ${date}` : ''}</span>
        ) : (
          <>
            <span className="pill ok">Paid in full</span>{' '}
            <span className="muted small-text">
              {money(Number(s.amount_paid ?? net))} · {s.pay_method ?? 'ACH'}
              {date ? ` · ${date}` : ''}
            </span>
          </>
        )}{' '}
        {!readOnly && (
          <button className="small" disabled={busy} onClick={() => confirm('Mark this settlement unpaid again?') && void save({ status: 'Issued' })}>
            Undo
          </button>
        )}
        {err && <div className="error small-text">{err}</div>}
      </div>
    )
  }
  const n = amount.trim() === '' ? 0 : Number(amount)
  const remaining = round2(net - (full ? net : Number.isFinite(n) ? n : 0))
  function record() {
    if (full) return void save({ status: 'Paid', pay_method: method })
    if (!Number.isFinite(n) || n <= 0) return setErr('Enter the amount paid, or tick “Full amount paid”.')
    if (n > net) return setErr('That is more than the net pay.')
    if (round2(n) === round2(net)) return void save({ status: 'Paid', pay_method: method })
    void save({ amount_paid: round2(n), pay_method: method })
  }
  return (
    <div className="stack" style={{ gap: 4 }}>
      {paidSoFar > 0 && (
        <span className="small-text">
          Paid so far <b>{money(paidSoFar)}</b> ({s.pay_method}
          {date ? `, ${date}` : ''})
          {!compact && (
            <>
              {' · '}
              <b style={{ color: 'var(--danger)' }}>{money(round2(net - paidSoFar))} remaining</b>
            </>
          )}
        </span>
      )}
      {!readOnly && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <select aria-label="Payment method" style={{ width: 'auto' }} value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
            {PAY_METHODS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <label className="row nowrap small-text" style={{ gap: 4, flexDirection: 'row' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={full} onChange={(e) => setFull(e.target.checked)} />
            Full amount paid
          </label>
          {!full && (
            <>
              <input aria-label="Paid so far ($)" inputMode="decimal" placeholder="Paid so far" style={{ width: 110 }} value={amount} onChange={(e) => setAmount(e.target.value)} />
              <span className="small-text nowrap">Remaining {money(Math.max(remaining, 0))}</span>
            </>
          )}
          <button className="small primary" disabled={busy} onClick={record}>
            {busy ? 'Saving…' : 'Record payment'}
          </button>
        </div>
      )}
      {err && <div className="error small-text">{err}</div>}
    </div>
  )
}

/** The truck owner's side of a hired driver's settlement */
function OwnerBody({
  s,
  driverName,
  pay,
  grossOf,
  openDriver,
}: {
  s: Settlement
  driverName: string
  pay?: DriverPay
  grossOf: (id: string | undefined) => number | null
  openDriver: () => void
}) {
  const { readOnly } = useOffice()
  const owner = useOwnerStatement()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const fee = Number(s.dispatch_fee_pct) || 0
  const loads = s.lines.filter((l) => l.kind === 'load')
  const gross = round2(loads.reduce((a, l) => a + (grossOf(l.load_id) ?? 0), 0))
  const dispatch = round2((gross * fee) / 100)
  const truckExp = s.lines.filter((l) => l.kind === 'deduct' && l.total != null && Number(l.total) - Number(l.amount) > 0)
  const truckExpTotal = round2(truckExp.reduce((a, l) => a + Number(l.total) - Number(l.amount), 0))
  const net = round2(gross - dispatch - Number(s.gross) - truckExpTotal)
  const ownerName = pay?.truck_owner_name ?? 'Truck owner'
  return (
    <div className="stack">
        <h3 style={{ margin: 0 }}>
          Owner statement · {ownerName}
          {s.truck ? ` · truck ${s.truck}` : ''}
        </h3>
        <span className="muted">
          {period(s)} · driver{' '}
          <button className="linklike" onClick={openDriver}>
            {driverName}
          </button>{' '}
          · {s.number}
          {s.owner_emailed_at ? ` · emailed ${new Date(s.owner_emailed_at).toLocaleDateString()} to ${s.owner_emailed_to}` : ''}
        </span>
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Load</th>
                <th>Delivered</th>
                <th style={{ textAlign: 'right' }}>Rate</th>
                <th style={{ textAlign: 'right' }}>Dispatch ({fee}%)</th>
                <th style={{ textAlign: 'right' }}>After dispatch</th>
              </tr>
            </thead>
            <tbody>
              {loads.map((l, i) => {
                const g = grossOf(l.load_id) ?? 0
                return (
                  <tr key={i}>
                    <td>{l.description}</td>
                    <td className="small-text">{l.delivery_date ? fmtDay(l.delivery_date) : ''}</td>
                    <td style={{ textAlign: 'right' }}>{money(g)}</td>
                    <td style={{ textAlign: 'right' }}>{fee ? `−${money(round2((g * fee) / 100))}` : ''}</td>
                    <td style={{ textAlign: 'right' }}>{money(round2(g - (g * fee) / 100))}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="card pad" style={{ marginLeft: 'auto', minWidth: 300 }}>
          {(
            [
              ['Gross revenue', money(gross)],
              [`Dispatch fee (${fee}%)`, dispatch ? `−${money(dispatch)}` : money(0)],
              [`Driver pay (${driverName})`, `−${money(Number(s.gross))}`],
              ['Truck expenses', truckExpTotal ? `−${money(truckExpTotal)}` : money(0)],
            ] as [string, string][]
          ).map(([k, v]) => (
            <div key={k} className="row between">
              <span className="muted">{k}</span>
              <span>{v}</span>
            </div>
          ))}
          {truckExp.map((l, i) => (
            <div key={i} className="row between muted small-text" style={{ paddingLeft: 12 }}>
              <span>
                {l.description} ({round2(100 - Number(l.share ?? 100))}% of {money(Number(l.total))})
              </span>
              <span>−{money(round2(Number(l.total) - Number(l.amount)))}</span>
            </div>
          ))}
          <div className="row between" style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 6 }}>
            <b>Truck net</b>
            <b style={{ fontSize: 20, color: net < 0 ? 'var(--danger)' : 'var(--burg)' }}>{money(net)}</b>
          </div>
        </div>
        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}
        <div className="actions">
          <button className="ghost" onClick={() => void owner.download(s, driverName, ownerName, grossOf).catch((e) => setErr(errorMessage(e)))}>
            Download PDF
          </button>
          {!readOnly && (s.status === 'Issued' || s.status === 'Paid') && (
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                if (!pay?.truck_owner_email) return setErr(`Add the truck owner's email in ${driverName}'s pay setup first.`)
                if (!confirm(`Email the owner statement to ${ownerName} (${pay.truck_owner_email})?`)) return
                setBusy(true)
                setErr(null)
                const e = await owner.email(s, driverName, ownerName, grossOf)
                setBusy(false)
                if (e) setErr(e)
                else setMsg(`Emailed to ${pay.truck_owner_email}.`)
              }}
            >
              {s.owner_emailed_at ? 'Email truck owner again' : 'Email truck owner'}
            </button>
          )}
        </div>
    </div>
  )
}
