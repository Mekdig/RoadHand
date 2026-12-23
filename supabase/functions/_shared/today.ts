/**
 * "Today" board: which drivers need a load, are on route, deliver today, or are on home time.
 * Plain TypeScript with no imports, shared by the RoadHand app and the morning-summary function.
 */

export interface TodayLoad {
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
}
export interface TodayDriver {
  id: string
  name: string
  truck: string | null
  status: string
  dispatcher_id: string
}
export interface TodayTimeOff {
  driver_id: string
  start_date: string
  end_date: string
  kind: string
}

export type Tone = 'red' | 'amber' | 'blue' | 'green' | 'gray'
export interface TodayItem {
  driver: TodayDriver
  /** Short place or route, e.g. "Dallas, TX" or "Dallas, TX → Atlanta, GA" */
  where: string
  /** One short phrase, e.g. "empty since 4 PM yesterday" */
  note: string
  tag: string
  tone: Tone
  /** For sorting: longest waiting first */
  sort: number
}
export interface TodayBoard {
  needs: TodayItem[]
  route: TodayItem[]
  delivering: TodayItem[]
  off: TodayItem[]
}

/** "1200 Commerce St, Dallas, TX 75202" → "Dallas, TX" */
export function place(addr: string) {
  const m = (addr ?? '').match(/([A-Za-z.' -]+),\s*([A-Z]{2})\b(?:\s*\d{5})?\s*$/)
  return m ? `${m[1].trim()}, ${m[2]}` : (addr ?? '').split(',').slice(-2).join(',').trim() || addr || ''
}
const city = (addr: string) => place(addr).split(',')[0]

/** "14:30:00" → "2:30 PM"; "" → "" */
export function clock(t: string | null | undefined) {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  if (!Number.isFinite(h)) return ''
  const ap = h >= 12 ? 'PM' : 'AM'
  const hh = h % 12 || 12
  return m ? `${hh}:${String(m).padStart(2, '0')} ${ap}` : `${hh} ${ap}`
}
const addDay = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number)
  const x = new Date(Date.UTC(y, m - 1, d + n))
  return x.toISOString().slice(0, 10)
}
/** "Thu 3 PM", "today 10 AM", "yesterday 4 PM" */
export function when(date: string | null, time: string | null, today: string) {
  if (!date) return ''
  const t = clock(time)
  let d: string
  if (date === today) d = 'today'
  else if (date === addDay(today, -1)) d = 'yesterday'
  else if (date === addDay(today, 1)) d = 'tomorrow'
  else {
    const [y, m, dd] = date.split('-').map(Number)
    const x = new Date(Date.UTC(y, m - 1, dd))
    const diff = Math.round((x.getTime() - Date.parse(today + 'T00:00:00Z')) / 86400000)
    d = Math.abs(diff) < 7
      ? x.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
      : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  }
  return t ? `${d} ${t}` : d
}

/** Hours from a date+time (local wall clock) to now (local wall clock), given as "YYYY-MM-DD" and minutes since midnight */
function hoursSince(date: string, time: string | null, today: string, nowMinutes: number) {
  const [h, m] = (time ?? '12:00').split(':').map(Number)
  const days = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000)
  return (days * 1440 + nowMinutes - (h * 60 + (m || 0))) / 60
}

/**
 * Sort drivers into the Today lists.
 * @param today local date "YYYY-MM-DD" in the company's time zone
 * @param nowMinutes local minutes since midnight
 */
export function buildToday(drivers: TodayDriver[], loads: TodayLoad[], timeOff: TodayTimeOff[], today: string, nowMinutes: number): TodayBoard {
  const board: TodayBoard = { needs: [], route: [], delivering: [], off: [] }
  const byPick = (a: TodayLoad, b: TodayLoad) => `${a.pickup_date ?? '9999'}${a.pickup_time ?? ''}`.localeCompare(`${b.pickup_date ?? '9999'}${b.pickup_time ?? ''}`)
  for (const d of drivers) {
    if (d.status !== 'Active') continue
    const mine = loads.filter((l) => l.driver_id === d.id)
    const open = mine.filter((l) => l.status !== 'Empty').sort(byPick)
    const done = mine
      .filter((l) => l.status === 'Empty')
      .sort((a, b) => `${b.delivery_date ?? b.pickup_date ?? ''}${b.delivery_time ?? ''}`.localeCompare(`${a.delivery_date ?? a.pickup_date ?? ''}${a.delivery_time ?? ''}`))
    const off = timeOff.find((o) => o.driver_id === d.id && o.start_date <= today && o.end_date >= today)

    if (open.length === 0) {
      if (off) {
        board.off.push({ driver: d, where: off.kind, note: `back ${when(addDay(off.end_date, 1), null, today)}`, tag: off.kind, tone: 'gray', sort: 0 })
        continue
      }
      const last = done[0]
      if (!last) {
        board.needs.push({ driver: d, where: 'No loads yet', note: 'ready for a first load', tag: 'New', tone: 'red', sort: -1000 })
        continue
      }
      const at = last.delivery_date ?? last.pickup_date ?? today
      const hrs = hoursSince(at, last.delivery_time, today, nowMinutes)
      // Marked delivered earlier than planned: they're empty now
      const early = hrs < 1
      board.needs.push({
        driver: d,
        where: place(last.dest),
        note: early ? 'empty now' : `empty since ${when(at, last.delivery_time, today)}`,
        tag: early ? 'now' : hrs >= 48 ? `${Math.floor(hrs / 24)} days` : `${Math.round(hrs)} h`,
        tone: early ? 'amber' : 'red',
        sort: Math.max(hrs, 0),
      })
      continue
    }

    const cur = open[0]
    const next = open.slice(1).find((l) => l.status === 'Dispatched')
    const deliversToday = cur.status === 'At Consignee' || ((cur.status === 'Loaded' || cur.status === 'At Pickup') && cur.delivery_date === today)
    if (deliversToday) {
      board.delivering.push({
        driver: d,
        where: place(cur.dest),
        note: next ? `next load booked · ${city(next.origin)}` : 'no next load',
        tag: cur.status === 'At Consignee' ? 'Unloading' : clock(cur.delivery_time) || 'today',
        tone: next ? 'green' : 'amber',
        sort: 0,
      })
      if (!next)
        board.needs.push({
          driver: d,
          where: place(cur.dest),
          note: `after ${cur.status === 'At Consignee' ? 'unloading now' : `${clock(cur.delivery_time) || 'today’s'} delivery`}`,
          tag: cur.status === 'At Consignee' ? 'now' : clock(cur.delivery_time) || 'today',
          tone: 'amber',
          sort: -1,
        })
      continue
    }
    if (cur.status === 'Dispatched') {
      board.route.push({ driver: d, where: place(cur.origin), note: `pickup ${when(cur.pickup_date, cur.pickup_time, today)}`, tag: 'To pickup', tone: 'gray', sort: 0 })
    } else {
      board.route.push({
        driver: d,
        where: `${city(cur.origin)} → ${city(cur.dest)}`,
        note: cur.delivery_date ? `ETA ${when(cur.delivery_date, cur.delivery_time, today)}` : cur.status,
        tag: cur.status === 'At Pickup' ? 'At pickup' : 'Loaded',
        tone: 'blue',
        sort: 0,
      })
    }
  }
  board.needs.sort((a, b) => b.sort - a.sort)
  return board
}

/** Local date and minutes since midnight in a time zone */
export function localNow(tz: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return { date: `${g('year')}-${g('month')}-${g('day')}`, minutes: Number(g('hour')) * 60 + Number(g('minute')), hour: Number(g('hour')) }
}
