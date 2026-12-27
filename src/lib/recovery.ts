/**
 * Predictive delay alerts and recovery planning, from addresses, appointment times and status changes only (no GPS).
 *
 * Times are "wall minutes": the company's local clock time counted in minutes, so appointments
 * (which are local times) and now can be compared directly.
 */
import { clock, localNow, place, when, type TodayDriver, type TodayTimeOff } from '../../supabase/functions/_shared/today.ts'
import { roadMiles, tripHours, type Geo, type Point } from './geo'

export interface PlanLoad {
  id: string
  load_no: string
  driver_id: string
  status: string
  origin: string
  dest: string
  pickup_date: string | null
  pickup_time: string | null
  delivery_date: string | null
  delivery_time: string | null
  trouble?: string | null
  trouble_note?: string | null
}
export interface StatusChange {
  load_id: string
  status: string
  at: string
}

const LOAD_MIN = 120 // loading or unloading, minutes
const GRACE = 15 // minutes late before it counts as late
const TIGHT = 60 // minutes of slack below which it counts as tight

/** Local date+time → wall minutes. A missing time means "by end of day". */
export function wall(date: string, time?: string | null) {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = (time || '23:59').split(':').map(Number)
  return Date.UTC(y, m - 1, d, hh, mm || 0) / 60000
}
/** An instant (ISO) → wall minutes in the time zone */
export function wallOf(iso: string, tz: string) {
  const n = localNow(tz, new Date(iso))
  return wall(n.date) - (23 * 60 + 59) + n.minutes
}
export function nowWall(tz: string) {
  const n = localNow(tz)
  return { wall: wall(n.date) - (23 * 60 + 59) + n.minutes, today: n.date }
}
/** Wall minutes → "today 2:30 PM", "Thu 9 AM" */
export function wallText(w: number, today: string) {
  const d = new Date(w * 60000)
  const date = d.toISOString().slice(0, 10)
  const time = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  return when(date, time, today)
}
export function duration(min: number) {
  const m = Math.round(Math.abs(min))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  if (h >= 24) return `${Math.floor(h / 24)} d ${h % 24} h`
  return r ? `${h} h ${r} min` : `${h} h`
}

export interface DelayAlert {
  driver: TodayDriver
  load: PlanLoad
  stop: 'Pickup' | 'Delivery'
  place: string
  apptText: string
  etaText: string | null
  /** Minutes late (negative = early) */
  lateBy: number
  miles: number | null
  severity: 'late' | 'tight' | 'stale'
  reason: string
}

interface Ctx {
  drivers: TodayDriver[]
  loads: PlanLoad[]
  history: StatusChange[]
  tz: string
  geo: Geo
}

function helpers(c: Ctx) {
  const lastAt = (loadId: string, status: string) => {
    let best: string | null = null
    for (const h of c.history) if (h.load_id === loadId && h.status === status && (!best || h.at > best)) best = h.at
    return best ? wallOf(best, c.tz) : null
  }
  const byPick = (a: PlanLoad, b: PlanLoad) => `${a.pickup_date ?? '9999'}${a.pickup_time ?? ''}`.localeCompare(`${b.pickup_date ?? '9999'}${b.pickup_time ?? ''}`)
  const lastDelivered = (driverId: string, except?: string) =>
    c.loads
      .filter((l) => l.driver_id === driverId && l.status === 'Empty' && l.id !== except)
      .sort((a, b) => `${b.delivery_date ?? ''}${b.delivery_time ?? ''}`.localeCompare(`${a.delivery_date ?? ''}${a.delivery_time ?? ''}`))[0]
  /** When the driver became empty after a delivered load */
  const emptyAt = (l: PlanLoad | undefined) => (l ? (lastAt(l.id, 'Empty') ?? (l.delivery_date ? wall(l.delivery_date, l.delivery_time ?? '12:00') : null)) : null)
  return { lastAt, byPick, lastDelivered, emptyAt }
}

/** Drivers who look like they'll miss (or have missed) their next appointment */
export function predictDelays(c: Ctx): DelayAlert[] {
  const { wall: now, today } = nowWall(c.tz)
  const { lastAt, byPick, lastDelivered, emptyAt } = helpers(c)
  const out: DelayAlert[] = []
  const push = (a: Omit<DelayAlert, 'severity'> & { severity?: DelayAlert['severity'] }, noTime: boolean) => {
    const sev = a.severity ?? (a.lateBy > GRACE ? 'late' : !noTime && a.lateBy > -TIGHT ? 'tight' : null)
    if (sev) out.push({ ...a, severity: sev })
  }

  for (const d of c.drivers) {
    if (d.status !== 'Active') continue
    const open = c.loads.filter((l) => l.driver_id === d.id && l.status !== 'Empty').sort(byPick)
    const cur = open[0]
    if (!cur) continue
    const o = c.geo.locate(cur.origin)
    const dst = c.geo.locate(cur.dest)
    const pickAppt = cur.pickup_date ? wall(cur.pickup_date, cur.pickup_time) : null
    const delAppt = cur.delivery_date ? wall(cur.delivery_date, cur.delivery_time) : null
    let freeAt: number | null = null // when this driver is done with the current load

    if (cur.status === 'Dispatched' && pickAppt != null) {
      const prev = lastDelivered(d.id)
      const from = prev ? c.geo.locate(prev.dest) : null
      if (now > pickAppt + 30) {
        push({ driver: d, load: cur, stop: 'Pickup', place: place(cur.origin), apptText: wallText(pickAppt, today), etaText: null, lateBy: now - pickAppt, miles: null, severity: 'stale', reason: 'Pickup time passed and not marked At pickup' }, false)
      } else if (from && o) {
        const miles = roadMiles(from, o)
        const start = Math.max(now, emptyAt(prev) ?? now)
        const eta = start + tripHours(miles) * 60
        push({ driver: d, load: cur, stop: 'Pickup', place: place(cur.origin), apptText: wallText(pickAppt, today), etaText: wallText(eta, today), lateBy: eta - pickAppt, miles, reason: `${miles} mi from ${place(prev!.dest)}` }, !cur.pickup_time)
      }
    } else if ((cur.status === 'At Pickup' || cur.status === 'Loaded') && delAppt != null) {
      if (cur.status === 'Loaded' && now > delAppt + 30) {
        push({ driver: d, load: cur, stop: 'Delivery', place: place(cur.dest), apptText: wallText(delAppt, today), etaText: null, lateBy: now - delAppt, miles: null, severity: 'stale', reason: 'Delivery time passed and not marked At consignee' }, false)
      } else if (o && dst) {
        const miles = roadMiles(o, dst)
        const leave =
          cur.status === 'At Pickup'
            ? Math.max(now, (lastAt(cur.id, 'At Pickup') ?? now) + LOAD_MIN)
            : (lastAt(cur.id, 'Loaded') ?? (pickAppt != null ? pickAppt + LOAD_MIN : now))
        const eta = Math.max(leave + tripHours(miles) * 60, now)
        const why = cur.status === 'At Pickup' ? `still at pickup · ${miles} mi to go` : `left ${place(cur.origin)} ${wallText(leave, today)} · ${miles} mi trip`
        push({ driver: d, load: cur, stop: 'Delivery', place: place(cur.dest), apptText: wallText(delAppt, today), etaText: wallText(eta, today), lateBy: eta - delAppt, miles, reason: why }, !cur.delivery_time)
        freeAt = Math.max(eta, delAppt) + LOAD_MIN
      }
    } else if (cur.status === 'At Consignee') {
      freeAt = Math.max(now, (lastAt(cur.id, 'At Consignee') ?? now) + LOAD_MIN)
    }

    // The next booked load, after this one is delivered
    const next = open[1]
    if (next && next.status === 'Dispatched' && next.pickup_date && freeAt != null && dst) {
      const no = c.geo.locate(next.origin)
      if (no) {
        const appt = wall(next.pickup_date, next.pickup_time)
        const miles = roadMiles(dst, no)
        const eta = freeAt + tripHours(miles) * 60
        push({ driver: d, load: next, stop: 'Pickup', place: place(next.origin), apptText: wallText(appt, today), etaText: wallText(eta, today), lateBy: eta - appt, miles, reason: `next load · ${miles} mi after delivering in ${place(cur.dest)}` }, !next.pickup_time)
      }
    }
  }
  const rank = { stale: 0, late: 1, tight: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.lateBy - a.lateBy)
}

export interface Candidate {
  driver: TodayDriver
  /** "Empty in Dallas, TX since 6 h" or "Delivers Memphis, TN today 2 PM" */
  status: string
  from: string
  miles: number | null
  etaText: string | null
  lateBy: number | null
  canMakeIt: boolean
}

/**
 * Nearby drivers who could take over a load: empty now, or finishing their only load soon.
 * @param at where the replacement must go (pickup, or the broken-down truck)
 * @param apptWall the appointment to make (pickup or delivery), in wall minutes
 * @param extraMin time needed at the meeting point (e.g. moving the freight) before the appointment trip
 * @param thenMiles miles from the meeting point to the appointment (0 when the meeting point is the pickup)
 */
export function planRecovery(c: Ctx & { timeOff: TodayTimeOff[]; load: PlanLoad; at: Point; apptWall: number | null; extraMin?: number; thenMiles?: number }): Candidate[] {
  const { wall: now, today } = nowWall(c.tz)
  const { byPick, lastDelivered, emptyAt } = helpers(c)
  const out: Candidate[] = []
  for (const d of c.drivers) {
    if (d.status !== 'Active' || d.id === c.load.driver_id) continue
    if (c.timeOff.some((o) => o.driver_id === d.id && o.start_date <= today && o.end_date >= today)) continue
    const open = c.loads.filter((l) => l.driver_id === d.id && l.status !== 'Empty' && l.id !== c.load.id).sort(byPick)
    let pos: Point | null = null
    let ready = now
    let status = ''
    let from = ''
    if (open.length === 0) {
      const last = lastDelivered(d.id)
      if (!last) continue
      pos = c.geo.locate(last.dest)
      const e = emptyAt(last)
      ready = Math.max(now, e ?? now)
      from = place(last.dest)
      status = e != null && e <= now ? `Empty in ${from} · ${duration(now - e)}` : `Empty in ${from} ${e != null ? wallText(e, today) : ''}`.trim()
    } else if (open.length === 1 && ['At Pickup', 'Loaded', 'At Consignee'].includes(open[0].status) && open[0].delivery_date) {
      const l = open[0]
      pos = c.geo.locate(l.dest)
      ready = Math.max(now, wall(l.delivery_date!, l.delivery_time ?? '12:00')) + LOAD_MIN
      from = place(l.dest)
      status = `Delivers in ${from} ${wallText(wall(l.delivery_date!, l.delivery_time), today)}`
    } else continue
    if (!pos) {
      out.push({ driver: d, status: status || 'Location unknown', from, miles: null, etaText: null, lateBy: null, canMakeIt: false })
      continue
    }
    const miles = roadMiles(pos, c.at)
    const arrive = ready + tripHours(miles) * 60
    const done = arrive + (c.extraMin ?? 0) + tripHours(c.thenMiles ?? 0) * 60
    const lateBy = c.apptWall != null ? done - c.apptWall : null
    out.push({ driver: d, status, from, miles, etaText: wallText(done, today), lateBy, canMakeIt: lateBy == null || lateBy <= GRACE })
  }
  return out.sort((a, b) => Number(b.canMakeIt) - Number(a.canMakeIt) || (a.miles ?? 1e9) - (b.miles ?? 1e9)).slice(0, 6)
}

export { clock, place }
