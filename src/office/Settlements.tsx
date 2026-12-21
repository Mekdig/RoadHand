import { useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { addDays, isoDate } from '../lib/format'
import { cityState, money, saveBlob, settlementPdf } from '../lib/invoicePdf'
import {
  PAY_TYPES,
  type Driver,
  type DriverPay,
  type Load,
  type PayType,
  type Settlement,
  type SettlementLine,
  type SettlementStatus,
} from '../lib/types'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { useInvoiceSettings } from './Invoices'

const EXTRA_PAY = ['Detention', 'Layover', 'Lumper reimbursement', 'TONU', 'Bonus', 'Reimbursement', 'Stop pay']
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

function payLabel(p: { pay_type: PayType; pay_rate: number; dispatch_fee_pct?: number } | undefined) {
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

function StlPill({ s }: { s: { status: SettlementStatus } }) {
  const cls = s.status === 'Paid' ? 'pill ok' : s.status === 'Issued' ? 'pill warn' : 'pill'
  const label = s.status === 'Issued' ? 'Issued · unpaid' : s.status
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

type Filter = 'Open' | 'Paid' | 'Void' | 'All'

export function Settlements() {
  const { drivers, readOnly } = useOffice()
  const settlements = useSettlements()
  const pay = useDriverPay()
  const makePdf = useSettlementPdf()
  const [tab, setTab] = useState<'statements' | 'pay'>('statements')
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
        sub="Pay statements built from each driver's delivered loads, plus extra pay and deductions."
        actions={
          !readOnly && (
            <button className="primary" onClick={() => setCreating(true)}>
              New settlement
            </button>
          )
        }
      />
      <div className="tabs">
        <button className={tab === 'statements' ? 'on' : ''} onClick={() => setTab('statements')}>
          Settlements
        </button>
        <button className={tab === 'pay' ? 'on' : ''} onClick={() => setTab('pay')}>
          Driver pay setup
        </button>
      </div>

      {tab === 'pay' ? (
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
          showRate={pay.find((p) => p.driver_id === open.driver_id)?.show_rate ?? true}
          commissionPct={Number(pay.find((p) => p.driver_id === open.driver_id)?.dispatcher_commission_pct) || 0}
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
    ['Type', 'Load / item', 'Pickup date', 'Delivery date', 'Date', 'Rate', 'After dispatch fee', 'Loaded miles', 'Notes', 'Amount'],
    ...s.lines.map((l) => [
      l.kind === 'load' ? 'Load' : l.kind === 'add' ? 'Extra pay' : 'Deduction',
      l.description.replace(/\s*→\s*/g, ' to '),
      l.pickup_date ?? '',
      l.delivery_date ?? '',
      l.date ?? '',
      l.rate ?? '',
      l.rate != null && Number(s.dispatch_fee_pct) ? round2(Number(l.rate) * (1 - Number(s.dispatch_fee_pct) / 100)) : '',
      l.miles ?? '',
      l.note ?? '',
      l.kind === 'deduct' ? -Number(l.amount) : Number(l.amount),
    ]),
    [],
    ['Gross pay', '', '', '', '', '', '', '', '', Number(s.gross)],
    ['Deductions', '', '', '', '', '', '', '', '', -Number(s.deductions)],
    ['Net pay', '', '', '', '', '', '', '', '', Number(s.net)],
    [`Year to date net pay (through ${s.period_end})`, '', '', '', '', '', '', '', '', ytd],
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
  showRate,
  commissionPct,
  onClose,
}: {
  s: Settlement
  all: Settlement[]
  driverName: string
  showRate: boolean
  commissionPct: number
  onClose: () => void
}) {
  const { readOnly } = useOffice()
  const makePdf = useSettlementPdf()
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
  const rateOf = (l: SettlementLine) => {
    if (l.rate != null) return Number(l.rate)
    const r = rates.find((x) => x.load_id === l.load_id)
    return r ? Number(r.rate) : null
  }
  const onLines = new Set(lines.filter((l) => l.kind === 'load').map((l) => l.load_id))
  const takenElsewhere = new Set(taken.filter((t) => t.settlement_id !== s.id).map((t) => t.load_id))
  const addable = loads.filter((l) => l.status === 'Empty' && !onLines.has(l.id) && !takenElsewhere.has(l.id))

  const loadRows = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'load')
  const extraRows = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'add')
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
      ...(showRate && rate != null ? { rate: Number(rate) } : {}),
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
            <th style={{ textAlign: 'right' }}>Amount</th>
            {editable && <th></th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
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
                  <input aria-label="Notes" maxLength={200} placeholder="e.g. December insurance" value={l.note ?? ''} onChange={(e) => patch(i, { note: e.target.value || null })} />
                ) : (
                  <span className="small-text">{l.note}</span>
                )}
              </td>
              <td style={{ textAlign: 'right' }}>{amountCell(l, i)}</td>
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
          {EXTRA_PAY.map((x) => (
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
                <th style={{ textAlign: 'right' }}>Rate</th>
                {fee > 0 && <th style={{ textAlign: 'right' }}>After {fee}% fee</th>}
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
                      {rate != null ? money(rate) : '—'}
                      {rate != null && l.rate == null && <div className="muted small-text">not on driver copy</div>}
                    </td>
                    {fee > 0 && <td style={{ textAlign: 'right' }}>{rate != null ? money(afterFee(rate)) : '—'}</td>}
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
                  <td style={{ textAlign: 'right' }}>{loadGross ? <b>{money(loadGross)}</b> : ''}</td>
                  {fee > 0 && (
                    <td style={{ textAlign: 'right' }}>
                      <b>{loadGross ? money(afterFee(loadGross)) : ''}</b>
                    </td>
                  )}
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

        {(editable || extraRows.length > 0) && (
          <>
            <h3>Extra pay</h3>
            {itemTable(extraRows, 'stl-extra', 'None. Add detention, layover, bonus or reimbursements here.')}
            {editable && (
              <div>
                <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'add', description: '', date: end, amount: 0 }])}>
                  + Extra pay
                </button>
              </div>
            )}
          </>
        )}

        <h3>Expenses &amp; deductions</h3>
        {itemTable(dedRows, 'stl-ded', 'No deductions.')}
        {editable && (
          <div>
            <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'deduct', description: '', date: end, amount: 0 }])}>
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
            {extraRows.length > 0 && (
              <div className="row between">
                <span className="muted">Extra pay</span>
                <span>{money(sum(extraRows))}</span>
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
                  <td>{p && Number(p.pay_rate) ? payLabel(p) : <span className="pill warn">Not set</span>}</td>
                  <td>{p && Number(p.dispatcher_commission_pct) ? `${Number(p.dispatcher_commission_pct)}%` : '—'}</td>
                  <td>{p?.pay_terms_days ? `${p.pay_terms_days} days` : '—'}</td>
                  <td className="small-text">
                    {p?.recurring.length ? p.recurring.map((r) => `${r.description} ${money(Number(r.amount))}`).join(', ') : <span className="muted">None</span>}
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
  rec: { description: string; amount: string }[]
}

export function payDraftFrom(p?: DriverPay): PayDraft {
  return {
    pay_type: p?.pay_type ?? 'percent',
    rate: p ? String(Number(p.pay_rate)) : '',
    fee: p && Number(p.dispatch_fee_pct) ? String(Number(p.dispatch_fee_pct)) : '',
    commission: p && Number(p.dispatcher_commission_pct) ? String(Number(p.dispatcher_commission_pct)) : '',
    terms: p && p.pay_terms_days ? String(p.pay_terms_days) : '',
    show_rate: p?.show_rate ?? true,
    rec: (p?.recurring ?? []).map((r) => ({ description: r.description, amount: String(r.amount) })),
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
  const recurring = []
  for (const x of d.rec) {
    if (!x.description.trim() && !x.amount.trim()) continue
    const a = Number(x.amount)
    if (!x.description.trim() || !Number.isFinite(a) || a < 0) return { error: 'Each deduction needs a name and an amount.' }
    recurring.push({ description: x.description.trim(), amount: round2(a) })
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
          ? `Example: on a $2,400 load the driver gets ${money(round2(2400 * (1 - fee / 100) * (r / 100)))}` +
            (fee ? ` (${fee}% dispatch fee off first, then ${r || 0}%).` : '.') +
            ' Owner-operators: 100% with a dispatch fee. Company drivers: e.g. 30% with no fee.'
          : d.pay_type === 'per_mile'
            ? 'Pay = loaded miles on the load × this rate.'
            : 'The same amount for every load.'}{' '}
        Dispatcher commission is for your records and never shows on the driver's copy.
      </p>
      <label className="row" style={{ gap: 8, justifyContent: 'flex-start', textAlign: 'left', flexDirection: 'row' }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={d.show_rate} onChange={(e) => set({ show_rate: e.target.checked })} />
        Show each load's rate on the driver's statement (usual for owner-operators)
      </label>
      <div>
        <b>Recurring deductions</b>
        <p className="muted small-text">Taken on every settlement, e.g. insurance, ELD, escrow, trailer rental. You can still change them on each settlement.</p>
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
          <button type="button" className="small" aria-label="Remove deduction" onClick={() => set({ rec: d.rec.filter((_, j) => j !== i) })}>
            Remove
          </button>
        </div>
      ))}
      {d.rec.length < 20 && (
        <div>
          <button type="button" className="small" onClick={() => set({ rec: [...d.rec, { description: '', amount: '' }] })}>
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
