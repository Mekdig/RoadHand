import { useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import type { DriverTimeOff, Load } from '../lib/types'
import { buildToday, clock, localNow, place, when, type TodayItem } from '../../supabase/functions/_shared/today.ts'
import { Modal } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { AlertsPanel } from './Recovery'
import { wallMin } from './hero/time'
import { FleetWorking, LiveTicker, NextAppointment, TodayHero, TripProgress, WaitingCards, type Appt, type TickerItem, type Trip } from './hero/TodayHero'

const TZS: [string, string][] = [
  ['America/New_York', 'Eastern'],
  ['America/Chicago', 'Central'],
  ['America/Denver', 'Mountain'],
  ['America/Phoenix', 'Arizona'],
  ['America/Los_Angeles', 'Pacific'],
  ['America/Anchorage', 'Alaska'],
  ['Pacific/Honolulu', 'Hawaii'],
]
const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`

interface Prefs {
  profile_id: string
  org_id: string
  morning_email: boolean
  send_hour: number
  tz: string
  last_sent_on: string | null
}

const AV = ['#7a1428', '#1f7a4d', '#2f5fd0', '#a35a00', '#5b2a86', '#5f5a57', '#0e7c86', '#b03a6b']
function Avatar({ name }: { name: string }) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
  return (
    <span className="td-av" style={{ background: AV[h % AV.length] }} aria-hidden>
      {ini}
    </span>
  )
}

function List({ title, tone, items, empty, startOpen = true }: { title: string; tone: string; items: TodayItem[]; empty: string; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <section className={`td-list ${tone}`}>
      <button className="td-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="td-dot" />
        {title}
        <span className="td-n">{items.length}</span>
        <span className="td-caret">{open ? '▾' : '▸'}</span>
      </button>
      {open &&
        (items.length === 0 ? (
          <div className="td-row muted small-text">{empty}</div>
        ) : (
          items.map((i) => (
            <div key={i.driver.id + i.note} className="td-row">
              <Avatar name={i.driver.name} />
              <div className="td-who">
                <b>
                  {i.driver.name}
                  {i.driver.truck && <span className="pw-truck">{i.driver.truck}</span>}
                </b>
                <span>
                  {i.where} · {i.note}
                </span>
              </div>
              <span className={`td-tag ${i.tone}`}>{i.tag}</span>
            </div>
          ))
        ))}
    </section>
  )
}

/** Who needs a load, who is on route, who delivers today. Owners see everyone; dispatchers their own drivers. */
export function Today() {
  const { drivers, scope, readOnly } = useOffice()
  const { profile } = useAuth()
  const { rows: loads } = useLive<Load>(['loads'], () => supabase.from('loads').select('*'))
  const { rows: off } = useLive<DriverTimeOff>(['driver_time_off'], () => supabase.from('driver_time_off').select('*'))
  const [since] = useState(() => new Date(Date.now() - 24 * 3600_000).toISOString())
  const { rows: history } = useLive<{ load_id: string; status: string; at: string }>(['load_status_history', 'loads'], () =>
    supabase.from('load_status_history').select('load_id,status,at').gte('at', since).order('at', { ascending: false }).limit(40),
  )
  const { rows: prefRows } = useLive<Prefs>(['notification_prefs'], () => supabase.from('notification_prefs').select('*'))
  const prefs = prefRows.find((p) => p.profile_id === profile?.id)
  const tz = prefs?.tz ?? 'America/Chicago'
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  const [settings, setSettings] = useState(false)
  void tick
  const now = localNow(tz)
  const mine = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  const board = buildToday(mine, loads, off, now.date, now.minutes)
  const ticker = (() => {
    const ids = new Set(mine.map((d) => d.id))
    const byId = new Map(loads.map((l) => [l.id, l]))
    const name = new Map(mine.map((d) => [d.id, d.name]))
    const KIND: Record<string, TickerItem['kind']> = { Dispatched: 'Booked', 'At Pickup': 'At pickup', Loaded: 'Loaded', 'At Consignee': 'At delivery', Empty: 'Delivered' }
    const t = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })
    const out: (TickerItem & { ts: string })[] = []
    for (const h of history) {
      const l = byId.get(h.load_id)
      if (!l || !ids.has(l.driver_id) || !KIND[h.status]) continue
      const where = h.status === 'Empty' || h.status === 'At Consignee' ? place(l.dest) : h.status === 'Dispatched' ? `${place(l.origin)} → ${place(l.dest)}` : place(l.origin)
      out.push({ key: `${h.load_id}-${h.status}-${h.at}`, kind: KIND[h.status], text: `${name.get(l.driver_id) ?? ''} · ${l.load_no} · ${where}`, at: t(h.at), ts: h.at })
    }
    for (const l of loads) {
      if (!l.trouble || !l.trouble_at || l.trouble_at < since || !ids.has(l.driver_id)) continue
      out.push({ key: `${l.id}-trouble`, kind: 'Problem', text: `${name.get(l.driver_id) ?? ''} · ${l.load_no} · ${l.trouble}`, at: t(l.trouble_at), ts: l.trouble_at })
    }
    return out.sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 12)
  })()
  const active = mine.filter((d) => d.status === 'Active').length
  const nowW = Date.parse(`${now.date}T00:00:00Z`) / 60000 + now.minutes
  const byPick = (a: Load, b: Load) => `${a.pickup_date ?? '9999'}${a.pickup_time ?? ''}`.localeCompare(`${b.pickup_date ?? '9999'}${b.pickup_time ?? ''}`)
  const openOf = (id: string) => loads.filter((l) => l.driver_id === id && l.status !== 'Empty').sort(byPick)[0]
  const trips: Trip[] = board.route.flatMap((item) => {
    const l = openOf(item.driver.id)
    if (!l) return []
    const toPickup = l.status === 'Dispatched'
    const start = wallMin(l.pickup_date, l.pickup_time)
    const end = wallMin(l.delivery_date, l.delivery_time)
    let progress = toPickup ? 0.03 : 0.5
    if (!toPickup && start != null && end != null && end > start) progress = Math.min(Math.max((nowW - start) / (end - start), 0.03), 0.97)
    return [{ item, from: place(l.origin), to: place(l.dest), eta: toPickup ? when(l.pickup_date, l.pickup_time, now.date) : when(l.delivery_date, l.delivery_time, now.date), progress, toPickup }]
  })
  const appts: Appt[] = loads
    .filter((l) => l.status !== 'Empty' && mine.some((d) => d.id === l.driver_id))
    .map((l) => {
      const pick = l.status === 'Dispatched'
      const at = pick ? wallMin(l.pickup_date, l.pickup_time) : wallMin(l.delivery_date, l.delivery_time)
      const time = pick ? l.pickup_time : l.delivery_time
      return { key: l.id, driver: mine.find((d) => d.id === l.driver_id)?.name ?? '', kind: (pick ? 'Pickup' : 'Delivery') as Appt['kind'], where: place(pick ? l.origin : l.dest).split(',')[0], clock: time ? clock(time) : when(pick ? l.pickup_date : l.delivery_date, null, now.date), left: at == null ? -1 : at - nowW }
    })
    .filter((a) => a.left >= 0)
    .sort((a, b) => a.left - b.left)
  const day = new Date(now.date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })

  return (
    <div className="stack td">
      <div className="row between" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div>
          <div className="muted small-text">
            {day} · {active} drivers{scope ? ' (yours)' : ''}
          </div>
          <h1 style={{ margin: 0 }}>Today</h1>
        </div>
        {!readOnly && (
          <button className="ghost small" onClick={() => setSettings(true)}>
            ✉ Morning summary {prefs?.morning_email ? `· ${hourLabel(prefs.send_hour)}` : '· off'}
          </button>
        )}
      </div>
      <TodayHero board={board} />
      <LiveTicker items={ticker} />
      <AlertsPanel tz={tz} />
      <div className="td-cols">
        <WaitingCards items={board.needs} />
        <div className="stack" style={{ gap: 12 }}>
          <NextAppointment appts={appts} />
          <FleetWorking board={board} active={active} />
        </div>
        <TripProgress trips={trips} />
      </div>
      <div className="td-cols two">
        <List title="Delivering today" tone="amber" items={board.delivering} empty="No deliveries today." />
        {board.off.length > 0 && <List title="Home time" tone="gray" items={board.off} empty="" startOpen={false} />}
      </div>
      <p className="muted small-text" style={{ margin: 0 }}>
        A driver needs a load when they're empty, or deliver today with no next load booked. It updates as load statuses change.
      </p>
      {settings && profile && <SummarySettings prefs={prefs} me={profile} onClose={() => setSettings(false)} />}
    </div>
  )
}

function SummarySettings({ prefs, me, onClose }: { prefs?: Prefs; me: { id: string; org_id: string; email?: string | null }; onClose: () => void }) {
  const [on, setOn] = useState(prefs?.morning_email ?? true)
  const [hour, setHour] = useState(prefs?.send_hour ?? 6)
  const [tz, setTz] = useState(prefs?.tz ?? 'America/Chicago')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    setErr(null)
    const { error } = await supabase
      .from('notification_prefs')
      .upsert({ profile_id: me.id, org_id: me.org_id, morning_email: on, send_hour: hour, tz, updated_at: new Date().toISOString() })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  async function test() {
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { data, error } = await supabase.functions.invoke('morning-summary', { body: { test: true } })
    setBusy(false)
    if (error) {
      const ctx = (error as { context?: Response }).context
      const j = ctx && typeof ctx.json === 'function' ? await ctx.json().catch(() => null) : null
      return setErr(j?.error ?? error.message)
    }
    setMsg(`Sent to ${(data as { to?: string })?.to ?? 'your email'}. Check your inbox.`)
  }

  return (
    <Modal title="Morning summary" onClose={onClose}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          A short email every morning with the same lists: who needs a load, who's on route, who delivers today. It goes to your own sign-in
          email{me.email ? ` (${me.email})` : ''}.
        </p>
        <label className="row" style={{ flexDirection: 'row', gap: 8, color: 'var(--fg)' }}>
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          Email me the Today summary every morning
        </label>
        <div className="grid2">
          <label>
            Send at
            <select value={hour} disabled={!on} onChange={(e) => setHour(Number(e.target.value))}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Time zone
            <select value={tz} disabled={!on} onChange={(e) => setTz(e.target.value)}>
              {TZS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small-text" style={{ margin: 0 }}>
          Phone notifications and a home screen widget come once RoadHand is online at its own web address.
        </p>
        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}
        <div className="actions">
          <button className="ghost" disabled={busy} onClick={() => void test()} style={{ marginRight: 'auto' }}>
            Send me one now
          </button>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  )
}
