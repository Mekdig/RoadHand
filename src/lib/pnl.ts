/**
 * Profit & loss from what RoadHand knows:
 * - revenue: the broker rate of each delivered load (month of delivery)
 * - driver and truck owner pay: from the load's settlement, or estimated from the driver's pay rules if not settled yet
 * - additional pay, reimbursements and deductions charged back: from settlements (month the pay period ends)
 * - factoring fees: from bills of sale
 * - company expenses: from the expenses log (monthly ones repeat)
 */
import { EXPENSE_CATEGORIES, type BillOfSale, type CompanyExpense, type Driver, type DriverPay, type Load, type Settlement } from './types'

const r2 = (n: number) => Math.round(n * 100) / 100
export const monthOf = (d: string) => d.slice(0, 7)
const localMonth = (ts: string) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** "Dallas, TX" → "TX" */
const stateOf = (place: string) => place.match(/,\s*([A-Z]{2})\b/)?.[1] ?? ''

export interface PnlInput {
  loads: Load[]
  rates: Map<string, number>
  settlements: Settlement[]
  pay: DriverPay[]
  drivers: Driver[]
  bills: BillOfSale[]
  expenses: CompanyExpense[]
  /** Short place name, e.g. "Dallas, TX" */
  place: (addr: string) => string
}

export interface LoadMoney {
  load: Load
  month: string
  revenue: number
  miles: number
  driverPay: number
  ownerPay: number
  dispatchFee: number
  estimated: boolean
  truck: string
}

export interface MonthPnl {
  month: string
  loads: number
  miles: number
  revenue: number
  chargedBack: number
  totalRevenue: number
  ownerPay: number
  driverPay: number
  extraPay: number
  factoring: number
  grossProfit: number
  expenses: Record<string, number>
  totalExpenses: number
  netProfit: number
  dispatchFees: number
  estimatedLoads: number
}

/** Months from `from` to `to` (YYYY-MM), inclusive */
export function monthsBetween(from: string, to: string) {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return out
}

/** A company expense's amount in a month (monthly ones repeat until ends_on) */
export function expenseIn(e: CompanyExpense, month: string) {
  const start = monthOf(e.spent_on)
  if (!e.monthly) return start === month ? Number(e.amount) : 0
  if (month < start) return 0
  if (e.ends_on && month > monthOf(e.ends_on)) return 0
  return Number(e.amount)
}

export function computePnl(input: PnlInput, months: string[]) {
  const { loads, rates, settlements, pay, drivers, bills, expenses } = input
  const inRange = new Set(months)
  const live = settlements.filter((s) => s.status !== 'Void')
  const lineOf = new Map<string, { s: Settlement; amount: number }>()
  for (const s of live) for (const l of s.lines) if (l.kind === 'load' && l.load_id) lineOf.set(l.load_id, { s, amount: Number(l.amount) || 0 })
  const payOf = (id: string) => pay.find((p) => p.driver_id === id)
  const driverOf = (id: string) => drivers.find((d) => d.id === id)
  const hasOwner = (p?: DriverPay) => !p?.owner_operator && !!(p?.truck_owner_name || p?.truck_owner_email)

  // Each delivered load: revenue and what was (or will be) paid for it
  const perLoad: LoadMoney[] = []
  for (const l of loads) {
    if (l.status !== 'Empty') continue
    const day = l.delivery_date ?? l.pickup_date
    if (!day || !inRange.has(monthOf(day))) continue
    const R = rates.get(l.id) ?? 0
    const p = payOf(l.driver_id)
    const settled = lineOf.get(l.id)
    const f = Number(settled ? settled.s.dispatch_fee_pct : p?.dispatch_fee_pct) || 0
    const after = r2(R * (1 - f / 100))
    const miles = Number(l.loaded_miles) || 0
    let A = 0
    if (settled) A = settled.amount
    else if (p && Number(p.pay_rate)) {
      const rate = Number(p.pay_rate)
      A = p.pay_type === 'percent' ? r2((after * rate) / 100) : p.pay_type === 'flat' ? rate : r2(miles * rate)
    }
    const ownerOp = !!p?.owner_operator
    perLoad.push({
      load: l,
      month: monthOf(day),
      revenue: R,
      miles,
      driverPay: ownerOp ? 0 : A,
      ownerPay: ownerOp ? A : hasOwner(p) ? r2(Math.max(after - A, 0)) : 0,
      dispatchFee: ownerOp || hasOwner(p) ? r2(R - after) : 0,
      estimated: !settled,
      truck: (settled?.s.truck ?? driverOf(l.driver_id)?.truck ?? '').trim(),
    })
  }

  // Settlement extras, by the month the pay period ends
  const extras = live
    .filter((s) => inRange.has(monthOf(s.period_end)))
    .map((s) => {
      const p = payOf(s.driver_id)
      const third = !!p?.owner_operator || hasOwner(p)
      const adds = r2(s.lines.filter((l) => l.kind === 'add').reduce((a, l) => a + Number(l.amount), 0))
      const ded = s.lines.filter((l) => l.kind === 'deduct')
      // The driver's part of deductions; the truck owner's part of shared ones; for hired drivers the truck owner also covers additional pay
      const back = r2(
        ded.reduce((a, l) => a + Number(l.amount) + (third && l.total != null ? Number(l.total) - Number(l.amount) : 0), 0) + (hasOwner(p) ? adds : 0),
      )
      return { s, month: monthOf(s.period_end), adds, back, truck: (s.truck ?? driverOf(s.driver_id)?.truck ?? '').trim() }
    })

  const byMonth: MonthPnl[] = months.map((month) => {
    const ls = perLoad.filter((x) => x.month === month)
    const ex = extras.filter((x) => x.month === month)
    const sum = <T,>(xs: T[], f: (x: T) => number) => r2(xs.reduce((a, x) => a + f(x), 0))
    const revenue = sum(ls, (x) => x.revenue)
    const chargedBack = sum(ex, (x) => x.back)
    const ownerPay = sum(ls, (x) => x.ownerPay)
    const driverPay = sum(ls, (x) => x.driverPay)
    const extraPay = sum(ex, (x) => x.adds)
    const factoring = sum(
      bills.filter((b) => b.status !== 'Void' && localMonth(b.created_at) === month),
      (b) => Number(b.flat_fee) + Number(b.fee_amount),
    )
    const exp: Record<string, number> = {}
    for (const c of EXPENSE_CATEGORIES) {
      const v = sum(
        expenses.filter((e) => e.category === c),
        (e) => expenseIn(e, month),
      )
      if (v) exp[c] = v
    }
    const totalRevenue = r2(revenue + chargedBack)
    const grossProfit = r2(totalRevenue - ownerPay - driverPay - extraPay - factoring)
    const totalExpenses = r2(Object.values(exp).reduce((a, b) => a + b, 0))
    return {
      month,
      loads: ls.length,
      miles: sum(ls, (x) => x.miles),
      revenue,
      chargedBack,
      totalRevenue,
      ownerPay,
      driverPay,
      extraPay,
      factoring,
      grossProfit,
      expenses: exp,
      totalExpenses,
      netProfit: r2(grossProfit - totalExpenses),
      dispatchFees: sum(ls, (x) => x.dispatchFee),
      estimatedLoads: ls.filter((x) => x.estimated).length,
    }
  })

  const total: MonthPnl = byMonth.reduce(
    (a, m) => {
      const exp = { ...a.expenses }
      for (const [k, v] of Object.entries(m.expenses)) exp[k] = r2((exp[k] ?? 0) + v)
      const add = (k: keyof MonthPnl) => r2((a[k] as number) + (m[k] as number))
      return {
        month: 'Total',
        loads: add('loads'),
        miles: add('miles'),
        revenue: add('revenue'),
        chargedBack: add('chargedBack'),
        totalRevenue: add('totalRevenue'),
        ownerPay: add('ownerPay'),
        driverPay: add('driverPay'),
        extraPay: add('extraPay'),
        factoring: add('factoring'),
        grossProfit: add('grossProfit'),
        expenses: exp,
        totalExpenses: add('totalExpenses'),
        netProfit: add('netProfit'),
        dispatchFees: add('dispatchFees'),
        estimatedLoads: add('estimatedLoads'),
      }
    },
    {
      month: 'Total', loads: 0, miles: 0, revenue: 0, chargedBack: 0, totalRevenue: 0, ownerPay: 0, driverPay: 0, extraPay: 0, factoring: 0,
      grossProfit: 0, expenses: {}, totalExpenses: 0, netProfit: 0, dispatchFees: 0, estimatedLoads: 0,
    } as MonthPnl,
  )

  // By truck and driver
  const truckKey = (truck: string, driverId: string) => `${truck}|${driverId}`
  const trucks = new Map<string, { truck: string; driverId: string; loads: number; miles: number; revenue: number; paidOut: number; truckExpenses: number }>()
  const tRow = (truck: string, driverId: string) => {
    const k = truckKey(truck, driverId)
    if (!trucks.has(k)) trucks.set(k, { truck, driverId, loads: 0, miles: 0, revenue: 0, paidOut: 0, truckExpenses: 0 })
    return trucks.get(k)!
  }
  for (const x of perLoad) {
    const t = tRow(x.truck, x.load.driver_id)
    t.loads++
    t.miles += x.miles
    t.revenue = r2(t.revenue + x.revenue)
    t.paidOut = r2(t.paidOut + x.driverPay + x.ownerPay)
  }
  for (const x of extras) {
    const t = tRow(x.truck, x.s.driver_id)
    t.paidOut = r2(t.paidOut + x.adds - x.back)
  }
  const truckRows = [...trucks.values()].map((t) => {
    const te = r2(
      expenses.filter((e) => e.truck && e.truck.trim() === t.truck && t.truck).reduce((a, e) => a + months.reduce((b, m) => b + expenseIn(e, m), 0), 0),
    )
    return { ...t, truckExpenses: te, kept: r2(t.revenue - t.paidOut - te) }
  })
  // A truck with several drivers: count its expenses once, on its first row
  const seen = new Set<string>()
  for (const t of truckRows.sort((a, b) => b.revenue - a.revenue)) {
    if (!t.truck) continue
    if (seen.has(t.truck)) {
      t.kept = r2(t.kept + t.truckExpenses)
      t.truckExpenses = 0
    }
    seen.add(t.truck)
  }

  // By dispatcher
  const disp = new Map<string, { id: string; loads: number; revenue: number; kept: number }>()
  for (const x of perLoad) {
    const d = disp.get(x.load.dispatcher_id) ?? { id: x.load.dispatcher_id, loads: 0, revenue: 0, kept: 0 }
    d.loads++
    d.revenue = r2(d.revenue + x.revenue)
    d.kept = r2(d.kept + x.revenue - x.driverPay - x.ownerPay)
    disp.set(x.load.dispatcher_id, d)
  }

  // By lane: city to city, and state to state
  const lanes = (level: 'city' | 'state') => {
    const m = new Map<string, { lane: string; loads: number; revenue: number; miles: number }>()
    for (const x of perLoad) {
      const a = input.place(x.load.origin)
      const b = input.place(x.load.dest)
      const lane = level === 'state' ? `${stateOf(a) || a} → ${stateOf(b) || b}` : `${a} → ${b}`
      const row = m.get(lane) ?? { lane, loads: 0, revenue: 0, miles: 0 }
      row.loads++
      row.revenue = r2(row.revenue + x.revenue)
      row.miles += x.miles
      m.set(lane, row)
    }
    return [...m.values()].sort((p, q) => q.revenue - p.revenue)
  }

  return {
    byMonth,
    total,
    perLoad,
    trucks: truckRows.sort((a, b) => b.revenue - a.revenue),
    dispatchers: [...disp.values()].sort((a, b) => b.revenue - a.revenue),
    lanes,
  }
}
