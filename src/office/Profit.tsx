import { useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { isoDate } from '../lib/format'
import { cityState, money, saveBlob } from '../lib/invoicePdf'
import { computePnl, monthsBetween, type MonthPnl } from '../lib/pnl'
import { EXPENSE_CATEGORIES, type BillOfSale, type DriverPay, type Settlement } from '../lib/types'
import { useOffice } from './OfficeContext'
import { useScopedLoads } from './loads'
import { useExpenses } from './Expenses'

type Range = 'month' | 'last' | 'q' | 'ytd' | '12'
const RANGES: [Range, string][] = [
  ['month', 'This month'],
  ['last', 'Last month'],
  ['q', 'Last 3 months'],
  ['ytd', 'This year'],
  ['12', 'Last 12 months'],
]
const shift = (m: string, n: number) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const mLabel = (m: string, long = false) =>
  new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', long ? { month: 'long', year: 'numeric' } : { month: 'short', year: '2-digit' })
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—')
const r2 = (n: number) => Math.round(n * 100) / 100
const neg = (n: number) => (n ? `−${money(n)}` : money(0))
const k = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n) >= 1000 ? `$${(Math.abs(n) / 1000).toFixed(1)}k` : money(Math.abs(n))}`

function csvBlob(rows: (string | number)[][], name: string) {
  const q = (v: unknown) => {
    const t = String(v ?? '')
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  saveBlob(new Blob(['\ufeff' + rows.map((l) => l.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name)
}

function MarginBar({ kept, revenue }: { kept: number; revenue: number }) {
  const m = revenue ? kept / revenue : 0
  return (
    <span className="pl-mbar" title={`${pct(kept, revenue)} of revenue`}>
      <i className={m < 0 ? 'loss' : ''} style={{ width: `${Math.max(2, Math.min(70, Math.abs(m) * 175))}px` }} />
      <small>{pct(kept, revenue)}</small>
    </span>
  )
}

export function ProfitLoss() {
  const { drivers, nameOf } = useOffice()
  const { loads } = useScopedLoads()
  const { rows: rateRows } = useLive<{ load_id: string; rate: number }>(['load_rates'], () => supabase.from('load_rates').select('load_id,rate'))
  const { rows: settlements } = useLive<Settlement>(['settlements'], () => supabase.from('settlements').select('*'))
  const { rows: pay } = useLive<DriverPay>(['driver_pay'], () => supabase.from('driver_pay').select('*'))
  const { rows: bills } = useLive<BillOfSale>(['bills_of_sale'], () => supabase.from('bills_of_sale').select('*'))
  const { rows: expenses } = useExpenses()
  const [range, setRange] = useState<Range>('ytd')
  const [table, setTable] = useState<'truck' | 'dispatcher' | 'lane'>('truck')
  const [laneLevel, setLaneLevel] = useState<'city' | 'state'>('city')
  const [openRows, setOpenRows] = useState<Set<string>>(new Set())
  const flip = (g: string) => {
    const n = new Set(openRows)
    if (n.has(g)) n.delete(g)
    else n.add(g)
    setOpenRows(n)
  }

  const now = isoDate(new Date()).slice(0, 7)
  const months =
    range === 'month'
      ? [now]
      : range === 'last'
        ? [shift(now, -1)]
        : range === 'q'
          ? monthsBetween(shift(now, -2), now)
          : range === 'ytd'
            ? monthsBetween(`${now.slice(0, 4)}-01`, now)
            : monthsBetween(shift(now, -11), now)
  const rates = useMemo(() => new Map(rateRows.map((r) => [r.load_id, Number(r.rate)])), [rateRows])
  // Skip empty months at the start (before RoadHand had any loads or expenses)
  const firstActive = (() => {
    const starts = [
      ...loads.filter((l) => l.status === 'Empty').map((l) => (l.delivery_date ?? l.pickup_date ?? '').slice(0, 7)),
      ...expenses.map((e) => e.spent_on.slice(0, 7)),
    ].filter(Boolean)
    return starts.length ? starts.sort()[0] : now
  })()
  const shown = months.length > 1 ? months.filter((m) => m >= firstActive) : months
  const mkey = (shown.length ? shown : [now]).join(',')
  const ms = mkey.split(',')
  const p = useMemo(
    () => computePnl({ loads, rates, settlements, pay, drivers, bills, expenses, place: cityState }, mkey.split(',')),
    [loads, rates, settlements, pay, drivers, bills, expenses, mkey],
  )
  const t = p.total
  const cols: MonthPnl[] = ms.length > 1 ? [...p.byMonth, t] : [t]
  const cats = EXPENSE_CATEGORIES.filter((c) => t.expenses[c])
  const paidOut = t.ownerPay + t.driverPay + t.extraPay
  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'
  const lanes = p.lanes(laneLevel).slice(0, 25)

  // P&L statement rows: [label, value, style]
  type Row = [string, (m: MonthPnl) => string, ('head' | 'total' | 'big' | 'sub' | 'memo')?]
  const rows: Row[] = [
    ['Revenue', () => '', 'head'],
    ['Load revenue', (m) => money(m.revenue)],
    ['Charged back to drivers & truck owners', (m) => money(m.chargedBack), 'sub'],
    ['Total revenue', (m) => money(m.totalRevenue), 'total'],
    ['Direct costs', () => '', 'head'],
    ['Owner-operator & truck owner pay', (m) => neg(m.ownerPay)],
    ['Company driver pay', (m) => neg(m.driverPay)],
    ['Additional pay & reimbursements', (m) => neg(m.extraPay)],
    ['Factoring fees', (m) => neg(m.factoring)],
    ['Gross profit', (m) => money(m.grossProfit), 'total'],
    ['Gross margin', (m) => pct(m.grossProfit, m.totalRevenue), 'memo'],
    ['Company expenses', () => '', 'head'],
    ...cats.map((c): Row => [c, (m) => neg(m.expenses[c] ?? 0)]),
    ...(cats.length === 0 ? [['No expenses logged yet', () => '—', 'memo'] as Row] : []),
    ['Total company expenses', (m) => neg(m.totalExpenses), 'total'],
    ['Net profit', (m) => money(m.netProfit), 'big'],
    ['Net margin', (m) => pct(m.netProfit, m.totalRevenue), 'memo'],
    ['Loads delivered', (m) => String(m.loads), 'memo'],
    ['Loaded miles', (m) => (m.miles ? m.miles.toLocaleString() : '—'), 'memo'],
    ['Revenue per loaded mile', (m) => (m.miles ? money(m.revenue / m.miles) : '—'), 'memo'],
    ['Dispatch fees kept', (m) => money(m.dispatchFees), 'memo'],
  ]

  type VRow = { label: string; value: (m: MonthPnl) => number; fmt: (n: number) => string; kind: 'sum' | 'detail' | 'total' | 'big'; group?: string; toggle?: string; margin?: (m: MonthPnl) => number }
  const plus = (n: number) => money(n)
  const minus = (n: number) => neg(n)
  const direct = (m: MonthPnl) => r2(m.ownerPay + m.driverPay + m.extraPay + m.factoring)
  const nonZero = (f: (m: MonthPnl) => number) => cols.some((c) => f(c) !== 0)
  const detail = (label: string, value: (m: MonthPnl) => number, group: string, fmt = minus): VRow[] => (nonZero(value) ? [{ label, value, fmt, kind: 'detail', group }] : [])
  const view: VRow[] = [
    { label: 'Revenue', value: (m) => m.totalRevenue, fmt: plus, kind: 'sum', toggle: 'rev' },
    ...detail('Load revenue', (m) => m.revenue, 'rev', plus),
    ...detail('Charged back to drivers & truck owners', (m) => m.chargedBack, 'rev', plus),
    { label: 'Driver, truck owner & factoring costs', value: direct, fmt: minus, kind: 'sum', toggle: 'cost' },
    ...detail('Owner-operator & truck owner pay', (m) => m.ownerPay, 'cost'),
    ...detail('Company driver pay', (m) => m.driverPay, 'cost'),
    ...detail('Additional pay & reimbursements', (m) => m.extraPay, 'cost'),
    ...detail('Factoring fees', (m) => m.factoring, 'cost'),
    { label: 'Gross profit', value: (m) => m.grossProfit, fmt: plus, kind: 'total', margin: (m) => m.grossProfit },
    { label: cats.length ? 'Company expenses' : 'Company expenses (none logged yet)', value: (m) => m.totalExpenses, fmt: minus, kind: 'sum', toggle: cats.length ? 'exp' : undefined },
    ...cats.flatMap((c) => detail(c, (m) => m.expenses[c] ?? 0, 'exp')),
    { label: 'Net profit', value: (m) => m.netProfit, fmt: plus, kind: 'big', margin: (m) => m.netProfit },
  ]

  function exportPnl() {
    const strip = (s: string) => s.replace('−', '-').replace(/[$,]/g, '')
    csvBlob(
      [
        ['Profit & loss', RANGES.find((r) => r[0] === range)![1]],
        [],
        ['', ...cols.map((c) => (c.month === 'Total' ? 'Total' : mLabel(c.month, true)))],
        ...rows.map(([label, f, kind]) => [label, ...cols.map((c) => (kind === 'head' ? '' : strip(f(c))))]),
      ],
      `Profit and loss ${ms[0]}${ms.length > 1 ? ` to ${ms[ms.length - 1]}` : ''}.csv`,
    )
  }
  function exportTable() {
    if (table === 'truck')
      csvBlob(
        [
          ['Truck', 'Driver', 'Loads', 'Loaded miles', 'Revenue', 'Revenue per mile', 'Paid to driver & owner', 'Truck expenses', 'Company keeps', 'Margin'],
          ...p.trucks.map((r) => [r.truck, driverName(r.driverId), r.loads, r.miles, r.revenue, r.miles ? Math.round((r.revenue / r.miles) * 100) / 100 : '', r.paidOut, r.truckExpenses, r.kept, pct(r.kept, r.revenue)]),
        ],
        'Profit by truck.csv',
      )
    else if (table === 'dispatcher')
      csvBlob(
        [['Dispatcher', 'Loads', 'Revenue', 'Average per load', 'Company keeps (before expenses)', 'Margin'], ...p.dispatchers.map((d) => [nameOf(d.id), d.loads, d.revenue, Math.round((d.revenue / d.loads) * 100) / 100, d.kept, pct(d.kept, d.revenue)])],
        'Revenue by dispatcher.csv',
      )
    else csvBlob([['Lane', 'Loads', 'Revenue', 'Average rate', 'Revenue per loaded mile'], ...lanes.map((l) => [l.lane, l.loads, l.revenue, Math.round((l.revenue / l.loads) * 100) / 100, l.miles ? Math.round((l.revenue / l.miles) * 100) / 100 : ''])], 'Revenue by lane.csv')
  }

  const otherCosts = r2(t.totalExpenses)
  const flow = [
    { label: 'Drivers & truck owners', value: paidOut, cls: 'f-pay' },
    { label: 'Factoring fees', value: t.factoring, cls: 'f-fac' },
    { label: 'Company expenses', value: otherCosts, cls: 'f-exp' },
    ...(t.netProfit > 0 ? [{ label: 'Profit', value: t.netProfit, cls: 'f-profit' }] : []),
  ]
  const max = Math.max(1, ...p.byMonth.map((m) => Math.max(m.totalRevenue, Math.abs(m.netProfit))))

  return (
    <div className="stack pl">
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="pw-chips">
          {RANGES.map(([id, label]) => (
            <button key={id} className={range === id ? 'chip on' : 'chip'} onClick={() => setRange(id)}>
              {label}
            </button>
          ))}
        </div>
        <button className="ghost small" onClick={exportPnl}>
          ⤓ Excel
        </button>
      </div>

      <div className={t.netProfit < 0 ? 'pl-hero card loss' : 'pl-hero card'}>
        <div className="pl-hero-num">
          <span>Net profit · {RANGES.find((r) => r[0] === range)![1].toLowerCase()}</span>
          <b>{money(t.netProfit)}</b>
          <small>
            {pct(t.netProfit, t.totalRevenue)} margin on {money(t.totalRevenue)} revenue
          </small>
        </div>
        <div className="pl-flow">
          <span className="pl-flow-title">{t.netProfit < 0 ? 'Where the money went (costs were more than revenue)' : 'Where every revenue dollar went'}</span>
          <div className="pl-flow-bar" role="img" aria-label={flow.map((f) => `${f.label} ${money(f.value)}`).join(', ')}>
            {flow
              .filter((f) => f.value > 0)
              .map((f) => (
                <i key={f.label} className={f.cls} style={{ flex: f.value }} title={`${f.label}: ${money(f.value)}`} />
              ))}
          </div>
          <div className="pl-flow-legend">
            {flow.map((f) => (
              <div key={f.label}>
                <i className={f.cls} />
                <span>
                  {f.label}
                  <b>{money(f.value)}</b>
                </span>
                <em>{t.totalRevenue ? `${Math.round((f.value / t.totalRevenue) * 100)}¢` : '—'}</em>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="pl-stats">
        {(
          [
            ['Loads delivered', String(t.loads)],
            ['Loaded miles', t.miles ? t.miles.toLocaleString() : '—'],
            ['Revenue per mile', t.miles ? money(t.revenue / t.miles) : '—'],
            ['Average load', t.loads ? money(t.revenue / t.loads) : '—'],
            ['Dispatch fees kept', money(t.dispatchFees)],
          ] as [string, string][]
        ).map(([label, v]) => (
          <div key={label}>
            <span>{label}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {t.estimatedLoads > 0 && (
        <p className="muted small-text" style={{ margin: 0 }}>
          {t.estimatedLoads} delivered load{t.estimatedLoads === 1 ? ' isn’t' : 's aren’t'} on a settlement yet, so {t.estimatedLoads === 1 ? 'its' : 'their'} driver pay is estimated from the pay rules.
        </p>
      )}

      {p.byMonth.length > 1 && (
        <div className="card pad">
          <div className="row between">
            <b>Revenue and net profit by month</b>
            <span className="row small-text muted" style={{ gap: 12 }}>
              <span className="row" style={{ gap: 4 }}>
                <i className="pl-key rev" /> Revenue
              </span>
              <span className="row" style={{ gap: 4 }}>
                <i className="pl-key net" /> Net profit <i className="pl-key net loss" /> loss
              </span>
            </span>
          </div>
          <div className="pl-chart" role="img" aria-label={p.byMonth.map((m) => `${mLabel(m.month, true)}: revenue ${money(m.totalRevenue)}, net profit ${money(m.netProfit)}`).join('; ')}>
            {p.byMonth.map((m) => (
              <div key={m.month} className="pl-col" title={`${mLabel(m.month, true)}\nRevenue ${money(m.totalRevenue)}\nNet profit ${money(m.netProfit)} (${pct(m.netProfit, m.totalRevenue)})`}>
                <div className="pl-bars">
                  <i className="rev" style={{ height: `${(m.totalRevenue / max) * 100}%` }} />
                  <i className={m.netProfit < 0 ? 'net loss' : 'net'} style={{ height: `${(Math.abs(m.netProfit) / max) * 100}%` }} />
                </div>
                <small>{mLabel(m.month)}</small>
                <small className="muted">{k(m.netProfit)}</small>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card table-wrap">
        <table className="pw-table pl-table">
          <thead>
            <tr>
              <th>Profit &amp; loss statement</th>
              {cols.map((c) => (
                <th key={c.month} style={{ textAlign: 'right' }}>
                  {c.month === 'Total' ? (ms.length > 1 ? 'Total' : mLabel(ms[0], true)) : mLabel(c.month)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.map((r) =>
              r.group && !openRows.has(r.group) && r.kind === 'detail' ? null : (
                <tr key={r.label} className={r.kind} onClick={r.toggle ? () => flip(r.toggle!) : undefined}>
                  <td>
                    {r.toggle && <span className="pl-caret">{openRows.has(r.toggle) ? '▾' : '▸'}</span>}
                    {r.label}
                  </td>
                  {cols.map((c) => {
                    const v = r.value(c)
                    return (
                      <td key={c.month} style={{ textAlign: 'right', color: r.kind === 'big' && c.netProfit < 0 ? 'var(--danger)' : undefined }}>
                        {r.kind === 'detail' && v === 0 ? <span className="muted">—</span> : r.fmt(v)}
                        {r.margin && <small className="pl-margin">{pct(r.margin(c), c.totalRevenue)}</small>}
                      </td>
                    )
                  })}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <p className="muted small-text" style={{ margin: 0 }}>Click a ▸ line to see what's in it.</p>

      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="seg" style={{ margin: 0 }}>
          <button className={table === 'truck' ? 'on' : ''} onClick={() => setTable('truck')}>
            By truck &amp; driver
          </button>
          <button className={table === 'dispatcher' ? 'on' : ''} onClick={() => setTable('dispatcher')}>
            By dispatcher
          </button>
          <button className={table === 'lane' ? 'on' : ''} onClick={() => setTable('lane')}>
            By lane
          </button>
        </div>
        <div className="row">
          {table === 'lane' && (
            <select aria-label="Lane detail" style={{ width: 'auto' }} value={laneLevel} onChange={(e) => setLaneLevel(e.target.value as 'city' | 'state')}>
              <option value="city">City to city</option>
              <option value="state">State to state</option>
            </select>
          )}
          <button className="ghost small" onClick={exportTable}>
            ⤓ Excel
          </button>
        </div>
      </div>

      <div className="card table-wrap">
        {table === 'truck' ? (
          <table className="pw-table">
            <thead>
              <tr>
                <th>Truck &amp; driver</th>
                <th style={{ textAlign: 'right' }}>Loads</th>
                <th style={{ textAlign: 'right' }}>Miles</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
                <th style={{ textAlign: 'right' }}>Per mile</th>
                <th style={{ textAlign: 'right' }}>Paid out</th>
                <th style={{ textAlign: 'right' }}>Truck expenses</th>
                <th style={{ textAlign: 'right' }}>Company keeps</th>
                <th style={{ textAlign: 'right' }}>Margin</th>
              </tr>
            </thead>
            <tbody>
              {p.trucks.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    No delivered loads in this period.
                  </td>
                </tr>
              )}
              {p.trucks.map((r) => (
                <tr key={r.truck + r.driverId}>
                  <td>
                    {r.truck && <span className="pw-truck">{r.truck}</span>} {driverName(r.driverId)}
                    {pay.find((x) => x.driver_id === r.driverId)?.owner_operator && <span className="muted small-text"> · owner-operator</span>}
                  </td>
                  <td style={{ textAlign: 'right' }}>{r.loads}</td>
                  <td style={{ textAlign: 'right' }}>{r.miles ? r.miles.toLocaleString() : '—'}</td>
                  <td style={{ textAlign: 'right' }}>{money(r.revenue)}</td>
                  <td style={{ textAlign: 'right' }}>{r.miles ? money(r.revenue / r.miles) : '—'}</td>
                  <td style={{ textAlign: 'right' }} className="muted">
                    {neg(r.paidOut)}
                  </td>
                  <td style={{ textAlign: 'right' }} className="muted">
                    {r.truckExpenses ? neg(r.truckExpenses) : '—'}
                  </td>
                  <td style={{ textAlign: 'right', color: r.kept < 0 ? 'var(--danger)' : undefined }}>
                    <b>{money(r.kept)}</b>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <MarginBar kept={r.kept} revenue={r.revenue} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : table === 'dispatcher' ? (
          <table className="pw-table">
            <thead>
              <tr>
                <th>Dispatcher</th>
                <th style={{ textAlign: 'right' }}>Loads</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
                <th style={{ textAlign: 'right' }}>Average per load</th>
                <th style={{ textAlign: 'right' }}>Company keeps</th>
                <th style={{ textAlign: 'right' }}>Margin</th>
              </tr>
            </thead>
            <tbody>
              {p.dispatchers.map((d) => (
                <tr key={d.id}>
                  <td>{nameOf(d.id)}</td>
                  <td style={{ textAlign: 'right' }}>{d.loads}</td>
                  <td style={{ textAlign: 'right' }}>{money(d.revenue)}</td>
                  <td style={{ textAlign: 'right' }}>{money(d.revenue / d.loads)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <b>{money(d.kept)}</b>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <MarginBar kept={d.kept} revenue={d.revenue} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="pw-table">
            <thead>
              <tr>
                <th>Lane</th>
                <th style={{ textAlign: 'right' }}>Loads</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
                <th style={{ textAlign: 'right' }}>Average rate</th>
                <th style={{ textAlign: 'right' }}>Per loaded mile</th>
              </tr>
            </thead>
            <tbody>
              {lanes.map((l) => (
                <tr key={l.lane}>
                  <td>{l.lane}</td>
                  <td style={{ textAlign: 'right' }}>{l.loads}</td>
                  <td style={{ textAlign: 'right' }}>{money(l.revenue)}</td>
                  <td style={{ textAlign: 'right' }}>{money(l.revenue / l.loads)}</td>
                  <td style={{ textAlign: 'right' }}>{l.miles ? money(l.revenue / l.miles) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {table === 'dispatcher' && <p className="muted small-text" style={{ margin: 0 }}>Company keeps = revenue minus driver and truck owner pay for that dispatcher's loads, before company expenses.</p>}
    </div>
  )
}
