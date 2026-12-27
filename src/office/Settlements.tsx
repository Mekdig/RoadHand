import { useMemo, useState } from 'react'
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

function StlPill({ s }: { s: { status: SettlementStatus; amount_paid?: number | null } }) {
  const partly = s.status === 'Issued' && Number(s.amount_paid) > 0
  const cls = s.status === 'Paid' ? 'pill ok' : s.status === 'Issued' ? 'pill warn' : 'pill'
  const label = partly ? 'Partly paid' : s.status === 'Issued' ? 'Issued · unpaid' : s.status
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

export function Settlements() {
  const { drivers, readOnly } = useOffice()
  const settlements = useSettlements()
  const pay = useDriverPay()
  const makePdf = useSettlementPdf()
  const [tab, setTab] = useState<'periods' | 'statements' | 'pay'>('periods')
  const [newRun, setNewRun] = useState(false)
  const [filter, setFilter] = useState<Filter>('Open')
  const [driverFilter, setDriverFilter] = useState('')
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'

  const shown = settlements.filter(
    (s) =>
      (filter === 'All' || (filter === 'Open' ? s.status === 'Draft' || s.status === 'Issued' : s.status === filter)) &&
      (!driverFilter || s.driver_id === driverFilter),
  )
  const count = (f: Filter) =>
    settlements.filter((s) => f === 'All' || (f === 'Open' ? s.status === 'Draft' || s.status === 'Issued' : s.status === f)).length
  const drafts = settlements.filter((s) => s.status === 'Draft')
  const unpaid = settlements.filter((s) => s.status === 'Issued')
  const [ym] = useState(() => isoDate(new Date()).slice(0, 7))
  const paidMonth = settlements.filter((s) => s.status === 'Paid' && s.paid_at && isoDate(new Date(s.paid_at)).slice(0, 7) === ym)
  const total = (xs: Settlement[]) => xs.reduce((a, s) => a + Number(s.net), 0)
  const open = settlements.find((s) => s.id === openId)

  return (
    <div className="stack">
      <PageHead
        title="Driver settlements"
        sub="Pay statements built from each driver's delivered loads, plus additional pay, reimbursements and deductions."
        actions={
          !readOnly &&
          tab !== 'pay' &&
          (tab === 'periods' ? (
            <button className="primary" onClick={() => setNewRun(true)}>
              New pay period
            </button>
          ) : (
            <button className="primary" onClick={() => setCreating(true)}>
              New settlement
            </button>
          ))
        }
      />
      <div className="tabs">
        <button className={tab === 'periods' ? 'on' : ''} onClick={() => setTab('periods')}>
          Pay periods
        </button>
        <button className={tab === 'statements' ? 'on' : ''} onClick={() => setTab('statements')}>
          All settlements
        </button>
        <button className={tab === 'pay' ? 'on' : ''} onClick={() => setTab('pay')}>
          Driver pay setup
        </button>
      </div>

      {tab === 'periods' ? (
        <PayPeriods settlements={settlements} pay={pay} newRun={newRun} setNewRun={setNewRun} openSettlement={setOpenId} />
      ) : tab === 'pay' ? (
        <DriverPaySetup drivers={drivers} pay={pay} />
      ) : (
        <>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div className="card pad" style={{ minWidth: 190 }}>
              <div className="muted small-text">Drafts to review ({drafts.length})</div>
              <b style={{ fontSize: 22 }}>{money(total(drafts))}</b>
            </div>
            <div className="card pad" style={{ minWidth: 190 }}>
              <div className="muted small-text">Issued, not paid yet ({unpaid.length})</div>
              <b style={{ fontSize: 22 }}>{money(total(unpaid))}</b>
            </div>
            <div className="card pad" style={{ minWidth: 190 }}>
              <div className="muted small-text">Paid this month ({paidMonth.length})</div>
              <b style={{ fontSize: 22 }}>{money(total(paidMonth))}</b>
            </div>
          </div>

          <div className="row between" style={{ flexWrap: 'wrap' }}>
            <div className="row">
              {(['Open', 'Paid', 'Void', 'All'] as Filter[]).map((f) => (
                <button key={f} className={filter === f ? 'small primary' : 'small'} onClick={() => setFilter(f)}>
                  {f} ({count(f)})
                </button>
              ))}
            </div>
            <select aria-label="Driver" style={{ width: 'auto' }} value={driverFilter} onChange={(e) => setDriverFilter(e.target.value)}>
              <option value="">All drivers</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          {err && <p className="error">{err}</p>}

          {shown.length === 0 ? (
            <Empty>
              {settlements.length === 0
                ? 'No settlements yet. Set up each driver’s pay under “Driver pay setup”, then click New settlement.'
                : 'Nothing here.'}
            </Empty>
          ) : (
            <div className="card table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Driver</th>
                    <th>Truck</th>
                    <th>Pay period</th>
                    <th>Loads</th>
                    <th style={{ textAlign: 'right' }}>Gross</th>
                    <th style={{ textAlign: 'right' }}>Deductions</th>
                    <th style={{ textAlign: 'right' }}>Net pay</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <tr key={s.id} className="click" onClick={() => setOpenId(s.id)}>
                      <td>
                        <b>{s.number}</b>
                      </td>
                      <td>{driverName(s.driver_id)}</td>
                      <td>{s.truck ?? ''}</td>
                      <td className="nowrap small-text">{period(s)}</td>
                      <td>{s.lines.filter((l) => l.kind === 'load').length}</td>
                      <td style={{ textAlign: 'right' }}>{money(Number(s.gross))}</td>
                      <td style={{ textAlign: 'right' }} className="muted">
                        {Number(s.deductions) ? `−${money(Number(s.deductions))}` : '—'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <b>{money(Number(s.net))}</b>
                      </td>
                      <td>
                        <StlPill s={s} />
                        {s.paid_at && <div className="muted small-text">{new Date(s.paid_at).toLocaleDateString()}</div>}
                      </td>
                      <td className="nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                        <button className="small" onClick={() => setOpenId(s.id)}>
                          {s.status === 'Draft' && !readOnly ? 'Edit' : 'View'}
                        </button>{' '}
                        {s.status !== 'Void' && (
                          <button className="small" onClick={() => void makePdf(s, ytdNet(settlements, s)).catch((e) => setErr(errorMessage(e)))}>
                            PDF
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {creating && (
        <NewSettlement
          drivers={drivers}
          pay={pay}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            setTab('statements')
            setFilter('Open')
            setOpenId(id)
          }}
        />
      )}
      {open && (
        <SettlementEditor
          key={open.id + open.status}
          s={open}
          all={settlements}
          driverName={driverName(open.driver_id)}
          pay={pay.find((p) => p.driver_id === open.driver_id)}
          onClose={() => setOpenId(null)}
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

function SettlementEditor({
  s,
  all,
  driverName,
  pay,
  onClose,
}: {
  s: Settlement
  all: Settlement[]
  driverName: string
  pay?: DriverPay
  onClose: () => void
}) {
  const showRate = pay?.show_rate ?? true
  const commissionPct = Number(pay?.dispatcher_commission_pct) || 0
  const { readOnly, drivers } = useOffice()
  const makePdf = useSettlementPdf()
  const sendMail = useEmailSettlement()
  const owner = useOwnerStatement()
  const driverEmail = drivers.find((d) => d.id === s.driver_id)?.email
  const hasOwner = !pay?.owner_operator && !!(pay?.truck_owner_name || pay?.truck_owner_email)
  const editable = s.status === 'Draft' && !readOnly
  const [lines, setLines] = useState<SettlementLine[]>(s.lines)
  const [notes, setNotes] = useState(s.notes ?? '')
  const [truck, setTruck] = useState(s.truck ?? '')
  const [start, setStart] = useState(s.period_start)
  const [end, setEnd] = useState(s.period_end)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  // The driver's delivered loads, which ones are already paid, and their rates (office only)
  const { rows: loads } = useLive<Load>(['loads'], () => supabase.from('loads').select('*').eq('driver_id', s.driver_id), [s.driver_id])
  const { rows: taken } = useLive<{ load_id: string; settlement_id: string }>(['settlement_loads', 'settlements'], () =>
    supabase.from('settlement_loads').select('load_id,settlement_id'),
  )
  const loadIds = useMemo(() => loads.map((l) => l.id), [loads])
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

  function validate() {
    for (const l of lines) {
      if (!l.description.trim()) return 'Every line needs a description.'
      if (!Number.isFinite(Number(l.amount)) || Number(l.amount) < 0) return 'Amounts must be 0 or more.'
    }
    if (end < start) return 'The end date must be on or after the start date.'
    return null
  }

  async function save(status?: SettlementStatus, done?: string) {
    const v = editable ? validate() : null
    if (v) return setErr(v)
    setBusy(true)
    setErr(null)
    setMsg(null)
    const upd: Partial<Settlement> = { notes: notes.trim() || null }
    if (editable) Object.assign(upd, { period_start: start, period_end: end, truck: truck.trim() || null, lines: normLines(lines) })
    if (status) upd.status = status
    const { error } = await supabase.from('settlements').update(upd).eq('id', s.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    setMsg(done ?? 'Saved.')
  }

  async function del() {
    if (!confirm(`Delete draft ${s.number}? Its loads go back to unpaid.`)) return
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
  const amountCell = (l: SettlementLine, i: number) =>
    editable ? num(`Amount for ${l.description || 'line'}`, l.amount, (n) => patch(i, { amount: n ?? 0 }), 110) : money(Number(l.amount))

  const itemTable = (rows: { l: SettlementLine; i: number }[], list: string, empty: string) => (
    <div className="card table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: 150 }}>Date</th>
            <th>Description</th>
            <th>Notes</th>
            {list === 'stl-ded' && <th style={{ textAlign: 'right' }}>Expense</th>}
            {list === 'stl-ded' && <th style={{ textAlign: 'right' }}>Driver %</th>}
            <th style={{ textAlign: 'right' }}>{list === 'stl-ded' ? 'Driver pays' : 'Amount'}</th>
            {editable && <th></th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="muted">
                {empty}
              </td>
            </tr>
          )}
          {rows.map(({ l, i }) => (
            <tr key={i}>
              <td>
                {editable ? (
                  <input aria-label="Date" type="date" value={l.date ?? ''} onChange={(e) => patch(i, { date: e.target.value || null })} />
                ) : l.date ? (
                  fmtDay(l.date)
                ) : (
                  ''
                )}
              </td>
              <td>
                {editable ? (
                  <input aria-label="Description" list={list} maxLength={160} value={l.description} onChange={(e) => patch(i, { description: e.target.value })} />
                ) : (
                  l.description
                )}
              </td>
              <td>
                {editable ? (
                  <input aria-label="Notes" maxLength={200} placeholder={list === 'stl-reimb' ? 'e.g. Receipt #1234' : list === 'stl-extra' ? 'e.g. 4 hrs at receiver' : 'e.g. December insurance'} value={l.note ?? ''} onChange={(e) => patch(i, { note: e.target.value || null })} />
                ) : (
                  <span className="small-text">{l.note}</span>
                )}
              </td>
              {list === 'stl-ded' && (
                <td style={{ textAlign: 'right' }}>
                  {editable
                    ? num(`Expense total for ${l.description || 'line'}`, l.total ?? l.amount, (v) => patch(i, { total: v ?? 0 }), 100)
                    : money(Number(l.total ?? l.amount))}
                </td>
              )}
              {list === 'stl-ded' && (
                <td style={{ textAlign: 'right' }}>
                  {editable
                    ? num(`Driver's share of ${l.description || 'line'} (%)`, l.share ?? 100, (v) => patch(i, { share: v == null ? 100 : v, total: l.total ?? l.amount }), 60)
                    : `${Number(l.share ?? 100)}%`}
                </td>
              )}
              <td style={{ textAlign: 'right' }}>{list === 'stl-ded' ? money(Number(l.amount)) : amountCell(l, i)}</td>
              {editable && (
                <td style={{ textAlign: 'right' }}>
                  <button className="small" aria-label={`Remove ${l.description || 'line'}`} onClick={() => remove(i)}>
                    Remove
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <Modal title={`Settlement ${s.number} · ${driverName}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between" style={{ flexWrap: 'wrap' }}>
          <div className="row">
            <StlPill s={s} />
            <span className="muted small-text">
              {payLabel(s)}
              {s.issued_at ? ` · issued ${new Date(s.issued_at).toLocaleDateString()}` : ''}
              {s.paid_at ? ` · paid ${new Date(s.paid_at).toLocaleDateString()}` : ''}
              {s.pay_due && s.status !== 'Paid' ? ` · pay by ${fmtDay(s.pay_due)}` : ''}
              {s.emailed_at ? ` · emailed ${new Date(s.emailed_at).toLocaleDateString()}` : ''}
              {s.owner_emailed_at ? ` · owner statement emailed ${new Date(s.owner_emailed_at).toLocaleDateString()}` : ''}
            </span>
          </div>
          {editable ? (
            <div className="row">
              <label className="row" style={{ gap: 6 }}>
                Truck
                <input aria-label="Truck" maxLength={40} style={{ width: 90 }} value={truck} onChange={(e) => setTruck(e.target.value)} />
              </label>
              <input aria-label="Period start" type="date" value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 'auto' }} />
              <span>–</span>
              <input aria-label="Period end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} style={{ width: 'auto' }} />
            </div>
          ) : (
            <span className="muted">
              {s.truck ? `Truck ${s.truck} · ` : ''}
              {period(s)}
            </span>
          )}
        </div>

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

        <h3>Loads</h3>
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Load</th>
                <th>Pickup</th>
                <th>Delivery</th>
                <th style={{ textAlign: 'right' }}>{fee > 0 ? `Rate after ${fee}% dispatch` : 'Rate'}</th>
                <th style={{ textAlign: 'right' }}>Loaded miles</th>
                <th style={{ textAlign: 'right' }}>Pay{s.pay_type === 'percent' && Number(s.pay_rate) ? ` (${Number(s.pay_rate)}%)` : ''}</th>
                {editable && <th></th>}
              </tr>
            </thead>
            <tbody>
              {loadRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    No delivered loads on this settlement.
                  </td>
                </tr>
              )}
              {loadRows.map(({ l, i }) => {
                const [no, route] = splitLoad(l.description)
                const rate = rateOf(l)
                return (
                  <tr key={i}>
                    <td>
                      <b>{no}</b>
                    </td>
                    <td className="small-text">
                      {l.pickup_date && <b>{fmtDay(l.pickup_date)}</b>}
                      <div>{route[0]}</div>
                    </td>
                    <td className="small-text">
                      {l.delivery_date && <b>{fmtDay(l.delivery_date)}</b>}
                      <div>{route[1]}</div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {rate != null ? money(afterFee(rate)) : '—'}
                      {rate != null && fee > 0 && <div className="muted small-text">load rate {money(rate)} · office only</div>}
                      {rate != null && l.rate == null && <div className="muted small-text">not on driver copy</div>}
                    </td>
                    <td style={{ textAlign: 'right' }}>{editable ? num(`Miles for ${no}`, l.miles, (n) => patch(i, { miles: n })) : (l.miles ?? '')}</td>
                    <td style={{ textAlign: 'right' }}>{amountCell(l, i)}</td>
                    {editable && (
                      <td style={{ textAlign: 'right' }}>
                        <button className="small" aria-label={`Remove ${no}`} onClick={() => remove(i)}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
            {loadRows.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={3}>
                    <b>
                      {loadRows.length} {loadRows.length === 1 ? 'load' : 'loads'}
                    </b>
                  </td>
                  <td style={{ textAlign: 'right' }}>{loadGross ? <b>{money(afterFee(loadGross))}</b> : ''}</td>
                  <td style={{ textAlign: 'right' }}>
                    <b>{miles || ''}</b>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <b>{money(sum(loadRows))}</b>
                  </td>
                  {editable && <td></td>}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {editable && addable.length > 0 && (
          <div>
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

        {(editable || addlRows.length > 0) && (
          <>
            <h3>Additional pay</h3>
            {itemTable(addlRows, 'stl-extra', 'None. Add detention, layover, TONU or a bonus here.')}
            {editable && (
              <div>
                <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'add', description: '', date: end, amount: 0 }])}>
                  + Additional pay
                </button>
              </div>
            )}
          </>
        )}

        {(editable || reimbRows.length > 0) && (
          <>
            <h3>
              Reimbursements <span className="muted small-text">(non-taxable: money the driver paid out of pocket)</span>
            </h3>
            {itemTable(reimbRows, 'stl-reimb', 'None. Add lumper, tolls, scale tickets or repairs the driver paid for.')}
            {editable && (
              <div>
                <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'add', nontaxable: true, description: '', date: end, amount: 0 }])}>
                  + Reimbursement
                </button>
              </div>
            )}
          </>
        )}

        <h3>Expenses &amp; deductions</h3>
        {editable && (pay?.recurring.length ?? 0) > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <span className="muted small-text">{driverName}'s deductions:</span>
            {pay!.recurring.map((r, k) => {
              const on = dedRows.some(({ l }) => l.description.trim().toLowerCase() === r.description.trim().toLowerCase())
              return (
                <button
                  key={k}
                  className="small"
                  disabled={on}
                  title={on ? 'Already on this settlement' : `Add ${r.description}`}
                  onClick={() => {
                    const sh = r.share ?? 100
                    setLines((xs) => [
                      ...xs,
                      { kind: 'deduct', description: r.description, date: end, total: Number(r.amount), share: sh, amount: round2((Number(r.amount) * sh) / 100) },
                    ])
                  }}
                >
                  {on ? '✓' : '+'} {r.description} {money(Number(r.amount))}
                  {r.share != null && r.share !== 100 ? ` (${r.share}% driver)` : ''}
                </button>
              )
            })}
          </div>
        )}
        {itemTable(dedRows, 'stl-ded', 'No deductions.')}
        {editable && (
          <div>
            <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'deduct', description: '', date: end, total: 0, share: 100, amount: 0 }])}>
              + Expense or deduction
            </button>
          </div>
        )}

        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <label style={{ flex: 1, minWidth: 260 }}>
            Settlement notes (shown on the driver's copy)
            <textarea rows={4} disabled={readOnly || s.status === 'Void'} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <div className="card pad" style={{ minWidth: 300 }}>
            <div className="row between">
              <span className="muted">Load pay</span>
              <span>{money(sum(loadRows))}</span>
            </div>
            {addlRows.length > 0 && (
              <div className="row between">
                <span className="muted">Additional pay</span>
                <span>{money(sum(addlRows))}</span>
              </div>
            )}
            {reimbRows.length > 0 && (
              <div className="row between">
                <span className="muted">Reimbursements</span>
                <span>{money(sum(reimbRows))}</span>
              </div>
            )}
            <div className="row between">
              <span className="muted">Gross pay</span>
              <span>{money(gross)}</span>
            </div>
            <div className="row between">
              <span className="muted">Expenses &amp; deductions</span>
              <span>−{money(deductions)}</span>
            </div>
            <div className="row between" style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 6 }}>
              <b>Net pay{s.truck ? ` · truck ${s.truck}` : ''}</b>
              <b style={{ fontSize: 20, color: net < 0 ? 'var(--danger)' : undefined }}>{money(net)}</b>
            </div>
            <div className="row between muted small-text" style={{ marginTop: 6 }}>
              <span>Year to date net pay (through {fmtDay(end)})</span>
              <b>{money(ytd)}</b>
            </div>
            {s.pay_due && (
              <div className="row between muted small-text">
                <span>Pay by</span>
                <b>{fmtDay(s.pay_due)}</b>
              </div>
            )}
            {commissionPct > 0 && loadGross > 0 && (
              <div className="row between muted small-text" title="For your records. Not on the driver's copy.">
                <span>Dispatcher commission ({commissionPct}%) · office only</span>
                <b>{money(commission)}</b>
              </div>
            )}
          </div>
        </div>
        {net < 0 && <p className="notice">Expenses are more than the pay. Check the amounts, or carry part of an expense to the next settlement.</p>}

        {(s.status === 'Issued' || s.status === 'Paid') && !dirty && (
          <div className="card pad stack" style={{ gap: 6 }}>
            <b>Payment</b>
            <PaymentBox key={`${s.status}-${s.amount_paid}`} s={s} />
          </div>
        )}

        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}

        <div className="actions" style={{ flexWrap: 'wrap' }}>
          {s.status !== 'Void' && (
            <>
              <button className="ghost" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => settlementCsv(s, driverName, ytd)}>
                Excel
              </button>
              <button className="ghost" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => void makePdf(s, ytd).catch((e) => setErr(errorMessage(e)))}>
                Download PDF
              </button>
            </>
          )}
          {!readOnly && (s.status === 'Issued' || s.status === 'Paid') && (
            <button
              className="ghost"
              disabled={busy || dirty}
              title={driverEmail ? `Send the PDF to ${driverEmail}` : 'Add the driver’s email on the Drivers page first'}
              onClick={async () => {
                if (!driverEmail) return setErr(`Add an email for ${driverName} on the Drivers page first.`)
                if (!confirm(`Email settlement ${s.number} to ${driverName} (${driverEmail})?`)) return
                setBusy(true)
                setErr(null)
                setMsg(null)
                const e = await sendMail(s, driverName, ytd)
                setBusy(false)
                if (e) setErr(e)
                else setMsg(`Emailed to ${driverEmail}.`)
              }}
            >
              {s.emailed_at ? 'Email driver again' : 'Email driver'}
            </button>
          )}
          {hasOwner && s.status !== 'Void' && (
            <button
              className="ghost"
              disabled={dirty}
              title={`Owner statement for ${pay?.truck_owner_name || 'the truck owner'}`}
              onClick={() => void owner.download(s, driverName, pay?.truck_owner_name ?? '', (id) => rateOf({ kind: 'load', load_id: id, description: '', amount: 0, rate: s.lines.find((x) => x.load_id === id)?.rate })).catch((e) => setErr(errorMessage(e)))}
            >
              Owner statement PDF
            </button>
          )}
          {!readOnly && hasOwner && (s.status === 'Issued' || s.status === 'Paid') && (
            <button
              className="ghost"
              disabled={busy || dirty}
              onClick={async () => {
                if (!pay?.truck_owner_email) return setErr(`Add the truck owner's email in ${driverName}'s pay setup first.`)
                if (!confirm(`Email the owner statement to ${pay.truck_owner_name || 'the truck owner'} (${pay.truck_owner_email})?`)) return
                setBusy(true)
                setErr(null)
                setMsg(null)
                const e = await owner.email(s, driverName, pay.truck_owner_name ?? '', (id) =>
                  rateOf({ kind: 'load', load_id: id, description: '', amount: 0, rate: s.lines.find((x) => x.load_id === id)?.rate }),
                )
                setBusy(false)
                if (e) setErr(e)
                else setMsg(`Owner statement emailed to ${pay.truck_owner_email}.`)
              }}
            >
              {s.owner_emailed_at ? 'Email truck owner again' : 'Email truck owner'}
            </button>
          )}
          {!readOnly && s.status === 'Draft' && (
            <button className="ghost danger" onClick={() => void del()}>
              Delete draft
            </button>
          )}
          {!readOnly && s.status === 'Issued' && (
            <>
              <button className="ghost danger" disabled={busy} onClick={() => confirm(`Void ${s.number}? Its loads go back to unpaid.`) && void save('Void', `${s.number} voided.`)}>
                Void
              </button>
              <button className="ghost" disabled={busy} onClick={() => void save('Draft', 'Back to draft. The driver no longer sees it until you issue it again.')}>
                Reopen to edit
              </button>
            </>
          )}
          {!readOnly && s.status === 'Paid' && (
            <button className="ghost" disabled={busy} onClick={() => void save('Issued', 'Marked unpaid.')}>
              Undo paid
            </button>
          )}
          {!readOnly && s.status !== 'Void' && (dirty || s.status === 'Draft') && (
            <button className={s.status === 'Draft' ? 'ghost' : 'primary'} disabled={busy || !dirty} onClick={() => void save()}>
              {s.status === 'Draft' ? 'Save draft' : 'Save notes'}
            </button>
          )}
          {editable && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                confirm(`Issue ${s.number} to ${driverName}? They'll see it in their app. Net pay ${money(net)}.`) &&
                void save('Issued', `Issued. ${driverName} can now see it in the driver app.`)
              }
            >
              Issue to driver
            </button>
          )}
          {!readOnly && s.status === 'Issued' && !dirty && (
            <button className="primary" disabled={busy} onClick={() => void save('Paid', `${s.number} marked paid.`)}>
              Mark paid
            </button>
          )}
        </div>
      </div>
    </Modal>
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

function PayPeriods({
  settlements,
  pay,
  newRun,
  setNewRun,
  openSettlement,
}: {
  settlements: Settlement[]
  pay: DriverPay[]
  newRun: boolean
  setNewRun: (v: boolean) => void
  openSettlement: (id: string) => void
}) {
  const runs = useRuns()
  const [openRun, setOpenRun] = useState<string | null>(null)
  const ofRun = (id: string) => settlements.filter((s) => s.run_id === id && s.status !== 'Void')
  const run = runs.find((r) => r.id === openRun)
  if (run) return <RunView run={run} settlements={ofRun(run.id)} all={settlements} pay={pay} onBack={() => setOpenRun(null)} openSettlement={openSettlement} />
  return (
    <div className="stack">
      {runs.length === 0 ? (
        <Empty>
          No pay periods yet. Click <b>New pay period</b>: pick the dates and drivers, and RoadHand builds every driver's settlement from
          their delivered loads.
        </Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>From</th>
                <th>To</th>
                <th>Drivers</th>
                <th style={{ textAlign: 'right' }}>Gross pay</th>
                <th style={{ textAlign: 'right' }}>Expenses</th>
                <th style={{ textAlign: 'right' }}>Net pay</th>
                <th>Posted</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const xs = ofRun(r.id)
                const sum = (k: 'gross' | 'deductions' | 'net') => xs.reduce((a, s) => a + Number(s[k]), 0)
                return (
                  <tr key={r.id} className="click" onClick={() => setOpenRun(r.id)}>
                    <td>
                      <b>{r.number}</b>
                    </td>
                    <td>{fmtDay(r.period_start)}</td>
                    <td>{fmtDay(r.period_end)}</td>
                    <td>{xs.length}</td>
                    <td style={{ textAlign: 'right' }}>{money(sum('gross'))}</td>
                    <td style={{ textAlign: 'right' }}>{money(sum('deductions'))}</td>
                    <td style={{ textAlign: 'right' }}>
                      <b>{money(sum('net'))}</b>
                    </td>
                    <td>
                      {r.status === 'Posted' ? <span className="pill ok">Posted</span> : <span className="pill warn">Open</span>}
                      {r.notes && <div className="muted small-text">{r.notes}</div>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {newRun && (
        <NewRun
          runs={runs}
          pay={pay}
          onClose={() => setNewRun(false)}
          onCreated={(id) => {
            setNewRun(false)
            setOpenRun(id)
          }}
        />
      )}
    </div>
  )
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
  const unpaid = (id: string) => delivered.filter((l) => l.driver_id === id && !takenSet.has(l.id) && (l.delivery_date ?? l.pickup_date ?? '0000') <= end).length
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const chosen = picked ?? new Set(active.map((d) => d.id))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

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
      p_drivers: active.filter((d) => chosen.has(d.id)).map((d) => d.id),
      p_number: n,
    })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onCreated((data as SettlementRun).id)
  }

  return (
    <Modal title="New pay period" onClose={onClose} wide>
      <div className="stack">
        <div className="grid3">
          <div className="stack" style={{ gap: 4 }}>
            <label>
              Pay period #
              <input inputMode="numeric" placeholder={String(nextNum)} value={num} onChange={(e) => setNum(e.target.value)} />
            </label>
            <small className="muted">Numbers go in order. Coming from another system? Type its next number (e.g. 46) once.</small>
          </div>
          <label>
            From
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <div className="row between">
          <b>Drivers</b>
          <div className="row">
            <button className="small" onClick={() => setPicked(new Set(active.map((d) => d.id)))}>
              All
            </button>
            <button className="small" onClick={() => setPicked(new Set(active.filter((d) => unpaid(d.id) > 0).map((d) => d.id)))}>
              Only with unpaid loads
            </button>
          </div>
        </div>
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
        <p className="muted small-text">
          Each driver gets a draft settlement with their delivered loads up to the end date (including older ones not paid yet) and their
          automatic deductions. Review, then <b>Post</b> to send them to the drivers.
        </p>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || chosen.size === 0} onClick={() => void create()}>
            {busy ? 'Creating…' : `Create pay period #${num.trim() || nextNum} (${chosen.size} ${chosen.size === 1 ? 'driver' : 'drivers'})`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function RunView({
  run: r,
  settlements: xs,
  all,
  pay,
  onBack,
  openSettlement,
}: {
  run: SettlementRun
  settlements: Settlement[]
  all: Settlement[]
  pay: DriverPay[]
  onBack: () => void
  openSettlement: (id: string) => void
}) {
  const { drivers, readOnly } = useOffice()
  const { org } = useAuth()
  const settings = useInvoiceSettings()
  const [tab, setTab] = useState<'drivers' | 'payments' | 'summary'>('drivers')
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
    const r = rates.find((x) => x.load_id === l.load_id)
    if (r) return Number(r.rate)
    const f = feeOfLine(l)
    return l.rate != null && f < 100 ? round2(Number(l.rate) / (1 - f / 100)) : null
  }
  const drv = (id: string) => drivers.find((d) => d.id === id)
  const payOf = (id: string) => pay.find((p) => p.driver_id === id)
  const rows = xs
    .map((s) => ({ s, d: drv(s.driver_id), row: sheetRow(s, rateOf, !!payOf(s.driver_id)?.owner_operator) }))
    .sort((a, b) => (a.s.truck ?? a.d?.truck ?? '').localeCompare(b.s.truck ?? b.d?.truck ?? '', undefined, { numeric: true }))
  const tot = (k: keyof SheetRow) => round2(rows.reduce((a, x) => a + Number(x.row[k]), 0))
  const posted = r.status === 'Posted'
  const paidTotal = round2(xs.reduce((a, s) => a + (s.status === 'Paid' ? Number(s.amount_paid ?? s.net) : Number(s.amount_paid) || 0), 0))
  const missing = drivers.filter((d) => d.status === 'Active' && !xs.some((s) => s.driver_id === d.id))
  const name = (id: string) => drv(id)?.name ?? 'Driver'

  async function run(fn: () => PromiseLike<{ error: unknown }>, done: string) {
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { error } = await fn()
    setBusy(false)
    if (error) setErr(errorMessage(error))
    else setMsg(done)
  }
  const sendMail = useEmailSettlement()
  async function emailAll() {
    const ready = xs.filter((s) => s.status === 'Issued' || s.status === 'Paid')
    const withEmail = ready.filter((s) => drv(s.driver_id)?.email)
    const noEmail = ready.length - withEmail.length
    if (withEmail.length === 0) return setErr(ready.length ? 'None of these drivers has an email on the Drivers page.' : 'Post the pay period first.')
    if (!confirm(`Email ${withEmail.length} settlement${withEmail.length === 1 ? '' : 's'} to the drivers?${noEmail ? ` ${noEmail} driver${noEmail === 1 ? ' has' : 's have'} no email and will be skipped.` : ''}`)) return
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
  const [ownerFor, setOwnerFor] = useState<string | null>(null)
  const ownerSt = xs.find((s) => s.id === ownerFor)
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
  async function markAllPaid() {
    const issued = xs.filter((s) => s.status === 'Issued')
    if (!confirm(`Mark ${issued.length} issued settlement${issued.length === 1 ? '' : 's'} paid?`)) return
    setBusy(true)
    setErr(null)
    for (const s of issued) {
      const { error } = await supabase.from('settlements').update({ status: 'Paid' }).eq('id', s.id)
      if (error) {
        setBusy(false)
        return setErr(`${s.number}: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    setMsg(`${issued.length} marked paid.`)
  }
  async function previewAll() {
    try {
      const items = rows.map(({ s }) => ({ st: s, driverName: name(s.driver_id), ytd: ytdNet(all, s) }))
      saveBlob(await settlementsPdf(items, settings, org?.name ?? ''), `Pay period ${r.number} settlements.pdf`)
    } catch (e) {
      setErr(errorMessage(e))
    }
  }
  async function onePdf(s: Settlement) {
    try {
      saveBlob(await settlementPdf(s, name(s.driver_id), settings, org?.name ?? '', ytdNet(all, s)), `Settlement ${r.number} ${s.truck ?? ''} ${name(s.driver_id)}.pdf`)
    } catch (e) {
      setErr(errorMessage(e))
    }
  }
  function csv() {
    const head = ['Truck', 'Driver', 'Owner operator', 'Loads', 'Total miles', 'Gross before fees', 'Dispatch fees', 'Operation expenses', 'Non-taxable', 'Driver net pay', 'Truck net pay', 'Total net pay', 'Status']
    const q = (v: unknown) => {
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
    saveBlob(new Blob(['\ufeff' + lines.map((l) => l.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `Pay period ${r.number}.csv`)
  }

  // Summary: expenses, additional pay and reimbursements grouped by name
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
  const n = (v: number, neg = false) => (v ? (neg ? `−${money(v)}` : money(v)) : '')

  return (
    <div className="stack">
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="row">
          <button className="small ghost" onClick={onBack}>
            ← Pay periods
          </button>
          <h2 style={{ margin: 0 }}>Pay period #{r.number}</h2>
          {posted ? <span className="pill ok">Posted</span> : <span className="pill warn">Open</span>}
        </div>
        <span className="muted">
          {fmtDay(r.period_start)} – {fmtDay(r.period_end)}, {r.period_end.slice(0, 4)} · created {new Date(r.created_at).toLocaleDateString()}
          {r.posted_at ? ` · posted ${new Date(r.posted_at).toLocaleDateString()}` : ''}
        </span>
      </div>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label style={{ flex: 1 }}>
          Notes
          <input disabled={readOnly} maxLength={500} placeholder="e.g. Paid by ACH Friday" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {!readOnly && (notes.trim() || null) !== (r.notes ?? null) && (
          <button className="small" disabled={busy} onClick={() => void run(() => supabase.from('settlement_runs').update({ notes }).eq('id', r.id), 'Notes saved.')}>
            Save notes
          </button>
        )}
      </div>
      <div className="tabs">
        <button className={tab === 'drivers' ? 'on' : ''} onClick={() => setTab('drivers')}>
          Drivers &amp; trucks
        </button>
        <button className={tab === 'payments' ? 'on' : ''} onClick={() => setTab('payments')}>
          Payments
        </button>
        <button className={tab === 'summary' ? 'on' : ''} onClick={() => setTab('summary')}>
          Summary
        </button>
      </div>

      {tab === 'payments' ? (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Truck</th>
                <th>Driver</th>
                <th style={{ textAlign: 'right' }}>Net pay</th>
                <th style={{ textAlign: 'right' }}>Paid</th>
                <th style={{ textAlign: 'right' }}>Remaining</th>
                <th>Payment</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s }) => {
                const paid = s.status === 'Paid' ? Number(s.amount_paid ?? s.net) : Number(s.amount_paid) || 0
                return (
                  <tr key={s.id}>
                    <td>
                      <b>{s.truck ?? '—'}</b>
                    </td>
                    <td>
                      {name(s.driver_id)}
                      <div className="small-text">
                        <StlPill s={s} />
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>{money(Number(s.net))}</td>
                    <td style={{ textAlign: 'right' }}>{paid ? money(paid) : ''}</td>
                    <td style={{ textAlign: 'right', color: Number(s.net) - paid > 0.005 && s.status !== 'Draft' ? 'var(--danger)' : undefined }}>
                      {s.status === 'Draft' ? '' : money(round2(Math.max(Number(s.net) - paid, 0)))}
                    </td>
                    <td>
                      <PaymentBox key={`${s.id}-${s.status}-${s.amount_paid}`} s={s} compact />
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>
                  <b>Total</b>
                </td>
                <td style={{ textAlign: 'right' }}>
                  <b>{money(round2(xs.reduce((a, s) => a + Number(s.net), 0)))}</b>
                </td>
                <td style={{ textAlign: 'right' }}>
                  <b>{money(paidTotal)}</b>
                </td>
                <td style={{ textAlign: 'right' }}>
                  <b>{money(round2(xs.filter((s) => s.status !== 'Draft').reduce((a, s) => a + Number(s.net), 0) - paidTotal))}</b>
                </td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : tab === 'drivers' ? (
        <div className="card table-wrap">
          <table className="dense">
            <thead>
              <tr>
                <th>Truck</th>
                <th>Driver</th>
                <th>Owner op.</th>
                <th style={{ textAlign: 'right' }}>Loads</th>
                <th style={{ textAlign: 'right' }}>Total miles</th>
                <th style={{ textAlign: 'right' }}>Gross before fees</th>
                <th style={{ textAlign: 'right' }}>Dispatch fees</th>
                <th style={{ textAlign: 'right' }}>Operation expenses</th>
                <th style={{ textAlign: 'right' }}>Non-taxable</th>
                <th style={{ textAlign: 'right' }}>Driver net pay</th>
                <th style={{ textAlign: 'right' }}>Truck net pay</th>
                <th style={{ textAlign: 'right' }}>Total net pay</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, row }) => (
                <tr key={s.id} className="click" onClick={() => openSettlement(s.id)}>
                  <td>
                    <b>{s.truck ?? '—'}</b>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button className="linklike" title="Open the driver's settlement" onClick={() => openSettlement(s.id)}>
                      {name(s.driver_id)}
                    </button>
                    <div className="small-text">
                      <StlPill s={s} />
                      {s.emailed_at && <span className="muted" title={`Emailed to ${s.emailed_to}`}> ✉ emailed</span>}
                      {s.owner_emailed_at && <span className="muted" title={`Owner statement emailed to ${s.owner_emailed_to}`}> ✉ owner</span>}
                    </div>
                    <div className="muted small-text">
                      {!payOf(s.driver_id)?.owner_operator && payOf(s.driver_id)?.truck_owner_name && (
                        <>
                          Truck owner:{' '}
                          <button className="linklike" title="Open the owner statement" onClick={() => setOwnerFor(s.id)}>
                            {payOf(s.driver_id)!.truck_owner_name}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                  <td>{payOf(s.driver_id)?.owner_operator ? '✓' : ''}</td>
                  <td style={{ textAlign: 'right' }}>{row.loads}</td>
                  <td style={{ textAlign: 'right' }}>{row.miles ? row.miles.toLocaleString() : ''}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.grossBefore)}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.dispatch, true)}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.expenses, true)}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.nontax)}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.driverNet)}</td>
                  <td style={{ textAlign: 'right' }}>{n(row.truckNet)}</td>
                  <td style={{ textAlign: 'right', color: row.net < 0 ? 'var(--danger)' : undefined }}>
                    <b>{money(row.net)}</b>
                  </td>
                  <td className="nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                    <button className="small" onClick={() => openSettlement(s.id)}>
                      {s.status === 'Draft' && !readOnly ? 'Edit' : 'View'}
                    </button>{' '}
                    <button className="small" onClick={() => void onePdf(s)}>
                      PDF
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>
                  <b>{rows.length} {rows.length === 1 ? 'driver' : 'drivers'}</b>
                </td>
                <td style={{ textAlign: 'right' }}><b>{tot('loads')}</b></td>
                <td style={{ textAlign: 'right' }}><b>{tot('miles') ? tot('miles').toLocaleString() : ''}</b></td>
                <td style={{ textAlign: 'right' }}><b>{money(tot('grossBefore'))}</b></td>
                <td style={{ textAlign: 'right' }}><b>{n(tot('dispatch'), true)}</b></td>
                <td style={{ textAlign: 'right' }}><b>{n(tot('expenses'), true)}</b></td>
                <td style={{ textAlign: 'right' }}><b>{n(tot('nontax'))}</b></td>
                <td style={{ textAlign: 'right' }}><b>{money(tot('driverNet'))}</b></td>
                <td style={{ textAlign: 'right' }}><b>{money(tot('truckNet'))}</b></td>
                <td style={{ textAlign: 'right' }}><b>{money(tot('net'))}</b></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div className="card pad stack" style={{ minWidth: 260 }}>
            <b>Loads</b>
            {(
              [
                ['Number of loads', String(tot('loads'))],
                ['Total miles', tot('miles').toLocaleString()],
                ['Total gross before fees', money(tot('grossBefore'))],
                ['Dispatch fees', money(tot('dispatch'))],
                ['Total gross after fees', money(round2(tot('grossBefore') - tot('dispatch')))],
                ['Reimbursements (non-taxable)', money(tot('nontax'))],
                ['Total net pay', money(tot('net'))],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="row between">
                <span className="muted">{k}</span>
                <b>{v}</b>
              </div>
            ))}
          </div>
          <div className="card table-wrap" style={{ flex: 1, minWidth: 360 }}>
            <table>
              <thead>
                <tr>
                  <th>Expense</th>
                  <th style={{ textAlign: 'right' }}>Records</th>
                  <th style={{ textAlign: 'right' }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {group('deduct').length === 0 && (
                  <tr>
                    <td colSpan={3} className="muted">
                      No expenses or deductions.
                    </td>
                  </tr>
                )}
                {group('deduct').map(([k, g]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td style={{ textAlign: 'right' }}>{g.n}</td>
                    <td style={{ textAlign: 'right' }}>{money(g.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td><b>Total expenses</b></td>
                  <td></td>
                  <td style={{ textAlign: 'right' }}><b>{money(tot('expenses'))}</b></td>
                </tr>
              </tfoot>
            </table>
            {group('add').length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Additional pay</th>
                    <th style={{ textAlign: 'right' }}>Records</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {group('add').map(([k, g]) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td style={{ textAlign: 'right' }}>{g.n}</td>
                      <td style={{ textAlign: 'right' }}>{money(g.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {group('reimb').length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Reimbursements</th>
                    <th style={{ textAlign: 'right' }}>Records</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {group('reimb').map(([k, g]) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td style={{ textAlign: 'right' }}>{g.n}</td>
                      <td style={{ textAlign: 'right' }}>{money(g.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {err && <p className="error">{err}</p>}
      {msg && <p className="notice">{msg}</p>}
      <div className="actions" style={{ flexWrap: 'wrap' }}>
        {!readOnly && !posted && missing.length > 0 && (
          <select
            aria-label="Add a driver"
            className="small"
            style={{ width: 'auto' }}
            value=""
            disabled={busy}
            onChange={(e) => {
              const id = e.target.value
              if (id) void run(() => supabase.rpc('add_to_settlement_run', { p_run: r.id, p_driver: id }), `${name(id)} added.`)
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
        <button className="ghost" onClick={csv} disabled={rows.length === 0}>
          Excel
        </button>
        <button className="ghost" onClick={() => void previewAll()} disabled={rows.length === 0}>
          Preview all (PDF)
        </button>
        {!readOnly && posted && (
          <button className="ghost" disabled={busy} onClick={() => void emailAll()}>
            {busy ? 'Working…' : 'Email all to drivers'}
          </button>
        )}
        {!readOnly && posted && xs.some((s) => !payOf(s.driver_id)?.owner_operator && payOf(s.driver_id)?.truck_owner_email) && (
          <button className="ghost" disabled={busy} onClick={() => void emailOwners()}>
            Email truck owners
          </button>
        )}
        {!readOnly && xs.some((s) => s.status === 'Issued') && (
          <button className="ghost" disabled={busy} onClick={() => void markAllPaid()}>
            Mark all paid
          </button>
        )}
        {!readOnly &&
          (posted ? (
            <button className="ghost" disabled={busy} onClick={() => void run(() => supabase.rpc('post_settlement_run', { p_run: r.id, p_post: false }), 'Pay period reopened.')}>
              Unpost
            </button>
          ) : (
            <button
              className="primary"
              disabled={busy || rows.length === 0}
              onClick={() => {
                const drafts = xs.filter((s) => s.status === 'Draft').length
                if (confirm(`Post pay period #${r.number}? ${drafts} draft settlement${drafts === 1 ? '' : 's'} will be issued and the drivers will see them in their app.`))
                  void run(() => supabase.rpc('post_settlement_run', { p_run: r.id, p_post: true }), `Pay period #${r.number} posted. Drivers can see their settlements.`)
              }}
            >
              Post
            </button>
          ))}
      </div>
      {ownerSt && (
        <OwnerView
          s={ownerSt}
          driverName={name(ownerSt.driver_id)}
          pay={payOf(ownerSt.driver_id)}
          grossOf={(id) => rateOf({ kind: 'load', load_id: id, description: '', amount: 0, rate: ownerSt.lines.find((x) => x.load_id === id)?.rate })}
          onClose={() => setOwnerFor(null)}
          openDriver={() => {
            setOwnerFor(null)
            openSettlement(ownerSt.id)
          }}
        />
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
        <span className="pill ok">Paid in full</span>{' '}
        <span className="muted small-text">
          {money(Number(s.amount_paid ?? net))} · {s.pay_method ?? 'ACH'}
          {date ? ` · ${date}` : ''}
        </span>{' '}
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
          {date ? `, ${date}` : ''}) · <b style={{ color: 'var(--danger)' }}>{money(round2(net - paidSoFar))} remaining</b>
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
function OwnerView({
  s,
  driverName,
  pay,
  grossOf,
  onClose,
  openDriver,
}: {
  s: Settlement
  driverName: string
  pay?: DriverPay
  grossOf: (id: string | undefined) => number | null
  onClose: () => void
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
    <Modal title={`Owner statement · ${ownerName}${s.truck ? ` · truck ${s.truck}` : ''}`} onClose={onClose} wide>
      <div className="stack">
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
    </Modal>
  )
}
