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
const normLines = (ls: SettlementLine[]): SettlementLine[] =>
  ls.map((l) => ({
    kind: l.kind,
    ...(l.kind === 'load' ? { load_id: l.load_id } : {}),
    description: l.description.trim(),
    ...(l.kind === 'load' ? { miles: l.miles == null || l.miles === 0 ? null : Number(l.miles) } : {}),
    amount: round2(Number(l.amount) || 0),
  }))

/** Last full Monday–Sunday week */
function lastWeek() {
  const now = new Date()
  const today = isoDate(now)
  const sinceMonday = (now.getDay() + 6) % 7
  const thisMonday = addDays(today, -sinceMonday)
  return { start: addDays(thisMonday, -7), end: addDays(thisMonday, -1) }
}

function payLabel(p: { pay_type: PayType; pay_rate: number } | undefined) {
  if (!p || !Number(p.pay_rate)) return 'Not set'
  const r = Number(p.pay_rate)
  return p.pay_type === 'percent' ? `${r}% of load rate` : p.pay_type === 'per_mile' ? `${money(r)} per mile` : `${money(r)} per load`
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
  return async (s: Settlement) => {
    const name = drivers.find((d) => d.id === s.driver_id)?.name ?? nameOf(s.driver_id)
    saveBlob(await settlementPdf(s, name, settings, org?.name ?? ''), `Settlement ${s.number} ${name}.pdf`)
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
                          <button className="small" onClick={() => void makePdf(s).catch((e) => setErr(errorMessage(e)))}>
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
      {open && <SettlementEditor key={open.id + open.status} s={open} driverName={driverName(open.driver_id)} onClose={() => setOpenId(null)} />}
    </div>
  )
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
  onCreated: (id: string) => void
}) {
  const wk = lastWeek()
  const active = drivers.filter((d) => d.status === 'Active')
  const [driverId, setDriverId] = useState(active[0]?.id ?? '')
  const [start, setStart] = useState(wk.start)
  const [end, setEnd] = useState(wk.end)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const p = pay.find((x) => x.driver_id === driverId)

  async function create() {
    if (!driverId) return setErr('Pick a driver.')
    if (end < start) return setErr('The end date must be on or after the start date.')
    setBusy(true)
    setErr(null)
    const { data, error } = await supabase.rpc('create_settlement', { p_driver: driverId, p_start: start, p_end: end })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onCreated((data as Settlement).id)
  }

  return (
    <Modal title="New settlement" onClose={onClose}>
      <div className="stack">
        <label>
          Driver
          <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
            {active.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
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
        <p className="muted small-text">
          Pay: <b>{payLabel(p)}</b>
          {p?.recurring.length ? ` · ${p.recurring.length} recurring deduction${p.recurring.length === 1 ? '' : 's'}` : ''}
          <br />
          Adds every delivered load up to the end date that isn't on a settlement yet, including older ones that were missed.
          You can change anything before you issue it.
        </p>
        {!p?.pay_rate && <p className="notice">This driver's pay isn't set up yet, so load amounts start at $0. You can type them in, or set it up under “Driver pay setup” first.</p>}
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !driverId} onClick={() => void create()}>
            {busy ? 'Creating…' : 'Create draft'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function SettlementEditor({ s, driverName, onClose }: { s: Settlement; driverName: string; onClose: () => void }) {
  const { readOnly } = useOffice()
  const makePdf = useSettlementPdf()
  const editable = s.status === 'Draft' && !readOnly
  const [lines, setLines] = useState<SettlementLine[]>(s.lines)
  const [notes, setNotes] = useState(s.notes ?? '')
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
  const rateOf = (id?: string) => {
    const r = rates.find((x) => x.load_id === id)
    return r ? Number(r.rate) : null
  }
  const onLines = new Set(lines.filter((l) => l.kind === 'load').map((l) => l.load_id))
  const takenElsewhere = new Set(taken.filter((t) => t.settlement_id !== s.id).map((t) => t.load_id))
  const addable = loads.filter((l) => l.status === 'Empty' && !onLines.has(l.id) && !takenElsewhere.has(l.id))

  const earn = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind !== 'deduct')
  const ded = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.kind === 'deduct')
  const gross = round2(earn.reduce((a, { l }) => a + (Number(l.amount) || 0), 0))
  const deductions = round2(ded.reduce((a, { l }) => a + (Number(l.amount) || 0), 0))
  const net = round2(gross - deductions)
  const dirty = JSON.stringify(normLines(lines)) !== JSON.stringify(normLines(s.lines)) || (notes.trim() || null) !== (s.notes ?? null) || start !== s.period_start || end !== s.period_end
  const showMiles = s.pay_type === 'per_mile' || lines.some((l) => l.miles)

  const patch = (i: number, p: Partial<SettlementLine>) =>
    setLines((xs) =>
      xs.map((l, j) => {
        if (j !== i) return l
        const n = { ...l, ...p }
        // Per-mile drivers: amount follows the miles
        if (p.miles !== undefined && l.kind === 'load' && s.pay_type === 'per_mile') n.amount = round2((Number(p.miles) || 0) * Number(s.pay_rate))
        return n
      }),
    )
  const remove = (i: number) => setLines((xs) => xs.filter((_, j) => j !== i))
  function addLoad(id: string) {
    const l = loads.find((x) => x.id === id)
    if (!l) return
    const rate = rateOf(id) ?? 0
    const amount = s.pay_type === 'percent' ? round2((rate * Number(s.pay_rate)) / 100) : s.pay_type === 'flat' ? Number(s.pay_rate) : 0
    const load: SettlementLine = { kind: 'load', load_id: l.id, description: `${l.load_no} ${cityState(l.origin)} → ${cityState(l.dest)}`, miles: null, amount }
    setLines((xs) => {
      const firstDeduct = xs.findIndex((x) => x.kind !== 'load')
      const at = firstDeduct < 0 ? xs.length : firstDeduct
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
    if (editable) {
      Object.assign(upd, {
        period_start: start,
        period_end: end,
        lines: normLines(lines),
      })
    }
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

  const amountInput = (l: SettlementLine, i: number) =>
    editable ? (
      <input
        aria-label={`Amount for ${l.description || 'line'}`}
        type="number"
        min={0}
        step="0.01"
        style={{ width: 110, textAlign: 'right' }}
        value={Number.isFinite(l.amount) ? l.amount : ''}
        onChange={(e) => patch(i, { amount: e.target.value === '' ? 0 : Number(e.target.value) })}
      />
    ) : (
      money(Number(l.amount))
    )

  const descInput = (l: SettlementLine, i: number, list: string) =>
    editable ? (
      <input aria-label="Description" list={list} maxLength={160} value={l.description} onChange={(e) => patch(i, { description: e.target.value })} />
    ) : (
      l.description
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
            </span>
          </div>
          {editable ? (
            <div className="row">
              <input aria-label="Period start" type="date" value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 'auto' }} />
              <span>–</span>
              <input aria-label="Period end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} style={{ width: 'auto' }} />
            </div>
          ) : (
            <span className="muted">{period(s)}</span>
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

        <h3>Earnings</h3>
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Load / item</th>
                {showMiles && <th style={{ textAlign: 'right' }}>Miles</th>}
                <th style={{ textAlign: 'right' }}>Amount</th>
                {editable && <th></th>}
              </tr>
            </thead>
            <tbody>
              {earn.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    No delivered loads to pay. Add a load or extra pay below.
                  </td>
                </tr>
              )}
              {earn.map(({ l, i }) => {
                const rate = l.kind === 'load' ? rateOf(l.load_id) : null
                return (
                  <tr key={i}>
                    <td>
                      {l.kind === 'load' ? <span>{l.description}</span> : descInput(l, i, 'stl-extra')}
                      {l.kind === 'load' && rate !== null && (
                        <div className="muted small-text">
                          Load rate {money(rate)}
                          {s.pay_type === 'percent' && Number(s.pay_rate) ? ` × ${Number(s.pay_rate)}%` : ''}
                        </div>
                      )}
                      {l.kind === 'add' && !editable && <div className="muted small-text">Extra pay</div>}
                    </td>
                    {showMiles && (
                      <td style={{ textAlign: 'right' }}>
                        {l.kind === 'load' && editable ? (
                          <input
                            aria-label={`Miles for ${l.description}`}
                            type="number"
                            min={0}
                            style={{ width: 90, textAlign: 'right' }}
                            value={l.miles ?? ''}
                            onChange={(e) => patch(i, { miles: e.target.value === '' ? null : Number(e.target.value) })}
                          />
                        ) : (
                          (l.miles ?? '')
                        )}
                      </td>
                    )}
                    <td style={{ textAlign: 'right' }}>{amountInput(l, i)}</td>
                    {editable && (
                      <td style={{ textAlign: 'right' }}>
                        <button className="small" aria-label={`Remove ${l.description}`} onClick={() => remove(i)}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {editable && (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'add', description: '', amount: 0 }])}>
              + Extra pay
            </button>
            {addable.length > 0 && (
              <select aria-label="Add an unpaid load" className="small" style={{ width: 'auto' }} value="" onChange={(e) => e.target.value && addLoad(e.target.value)}>
                <option value="">+ Add an unpaid load…</option>
                {addable.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.load_no} {cityState(l.origin)} → {cityState(l.dest)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <h3>Deductions</h3>
        {ded.length === 0 && !editable ? (
          <p className="muted small-text">None.</p>
        ) : (
          <div className="card table-wrap">
            <table>
              <tbody>
                {ded.length === 0 && (
                  <tr>
                    <td className="muted">No deductions.</td>
                  </tr>
                )}
                {ded.map(({ l, i }) => (
                  <tr key={i}>
                    <td>{descInput(l, i, 'stl-ded')}</td>
                    <td style={{ textAlign: 'right' }}>{amountInput(l, i)}</td>
                    {editable && (
                      <td style={{ textAlign: 'right', width: 90 }}>
                        <button className="small" aria-label={`Remove ${l.description || 'deduction'}`} onClick={() => remove(i)}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editable && (
          <div>
            <button className="small" onClick={() => setLines((xs) => [...xs, { kind: 'deduct', description: '', amount: 0 }])}>
              + Deduction
            </button>
          </div>
        )}

        <div className="card pad" style={{ marginLeft: 'auto', minWidth: 260 }}>
          <div className="row between">
            <span className="muted">Gross pay</span>
            <span>{money(gross)}</span>
          </div>
          <div className="row between">
            <span className="muted">Deductions</span>
            <span>−{money(deductions)}</span>
          </div>
          <div className="row between" style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 6 }}>
            <b>Net pay</b>
            <b style={{ fontSize: 20, color: net < 0 ? 'var(--danger)' : undefined }}>{money(net)}</b>
          </div>
        </div>
        {net < 0 && <p className="notice">Deductions are more than the pay. Check the amounts, or carry part of a deduction to the next settlement.</p>}

        <label>
          Notes (shown on the driver's copy)
          <input disabled={readOnly || s.status === 'Void'} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>

        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}

        <div className="actions" style={{ flexWrap: 'wrap' }}>
          {s.status !== 'Void' && (
            <button className="ghost" disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => void makePdf(s).catch((e) => setErr(errorMessage(e)))}>
              Download PDF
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
            <button className="primary" disabled={busy} onClick={() => confirm(`Issue ${s.number} to ${driverName}? They'll see it in their app. Net pay ${money(net)}.`) && void save('Issued', `Issued. ${driverName} can now see it in the driver app.`)}>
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
      <p className="muted small-text">How each driver is paid. New settlements use this to fill in load pay and recurring deductions. Only the owner and Accounting can see it.</p>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Driver</th>
              <th>Pay</th>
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

function PayEditor({ driver, current, onClose }: { driver: Driver; current?: DriverPay; onClose: () => void }) {
  const [type, setType] = useState<PayType>(current?.pay_type ?? 'percent')
  const [rate, setRate] = useState(current ? String(Number(current.pay_rate)) : '')
  const [rec, setRec] = useState<{ description: string; amount: string }[]>(
    (current?.recurring ?? []).map((r) => ({ description: r.description, amount: String(r.amount) })),
  )
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const unit = PAY_TYPES.find((p) => p.id === type)!.unit

  async function save() {
    const r = Number(rate)
    if (rate.trim() === '' || !Number.isFinite(r) || r < 0) return setErr('Enter the pay rate as a number.')
    if (type === 'percent' && r > 100) return setErr('A percentage can’t be more than 100.')
    const recurring = []
    for (const x of rec) {
      if (!x.description.trim() && !x.amount.trim()) continue
      const a = Number(x.amount)
      if (!x.description.trim() || !Number.isFinite(a) || a < 0) return setErr('Each deduction needs a name and an amount.')
      recurring.push({ description: x.description.trim(), amount: round2(a) })
    }
    setBusy(true)
    setErr(null)
    const { error } = await supabase
      .from('driver_pay')
      .upsert({ driver_id: driver.id, org_id: driver.org_id, pay_type: type, pay_rate: r, recurring })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  return (
    <Modal title={`Pay for ${driver.name}`} onClose={onClose}>
      <div className="stack">
        <div className="grid2">
          <label>
            Pay type
            <select value={type} onChange={(e) => setType(e.target.value as PayType)}>
              {PAY_TYPES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Rate ({unit})
            <input
              inputMode="decimal"
              placeholder={type === 'percent' ? 'e.g. 25' : type === 'per_mile' ? 'e.g. 0.60' : 'e.g. 450'}
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </label>
        </div>
        <p className="muted small-text">
          {type === 'percent'
            ? 'Percent of the load rate from the rate confirmation (company drivers often 25–30%, owner-operators 85–90%).'
            : type === 'per_mile'
              ? 'You enter the miles for each load on the settlement and the pay is worked out.'
              : 'The same amount for every load.'}
        </p>
        <div>
          <b>Recurring deductions</b>
          <p className="muted small-text">Taken on every settlement, e.g. insurance, ELD, escrow, trailer rental. You can still change them on each settlement.</p>
        </div>
        <datalist id="pay-ded">
          {DEDUCTIONS.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
        {rec.map((x, i) => (
          <div key={i} className="row">
            <input
              aria-label="Deduction name"
              list="pay-ded"
              placeholder="Name"
              maxLength={120}
              value={x.description}
              onChange={(e) => setRec((xs) => xs.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))}
            />
            <input
              aria-label="Deduction amount"
              inputMode="decimal"
              placeholder="Amount"
              style={{ width: 120 }}
              value={x.amount}
              onChange={(e) => setRec((xs) => xs.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))}
            />
            <button className="small" aria-label="Remove deduction" onClick={() => setRec((xs) => xs.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        {rec.length < 20 && (
          <div>
            <button className="small" onClick={() => setRec((xs) => [...xs, { description: '', amount: '' }])}>
              + Recurring deduction
            </button>
          </div>
        )}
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
