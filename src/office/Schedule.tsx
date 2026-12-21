import { useMemo, useState, type FormEvent } from 'react'
import { supabase, errorMessage } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { addDays, fmtDate, fmtTime, isoDate, shortPlace, weekStart } from '../lib/format'
import { TIME_OFF_KINDS, type Driver, type DriverTimeOff, type Load, type TimeOffKind } from '../lib/types'
import { Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { LoadDetail, useScopedLoads } from './loads'

const DAYS = 7

/** First and last calendar day a load occupies */
function loadSpan(l: Load): [string, string] | null {
  const start = l.pickup_date ?? l.delivery_date
  const end = l.delivery_date ?? l.pickup_date
  if (!start || !end) return null
  return start <= end ? [start, end] : [end, start]
}

/** "Dallas, TX" from a full address */
const cityState = (address: string) => shortPlace(address).replace(/\s+\d{5}(-\d{4})?$/, '')

const overlaps = (a: [string, string], from: string, to: string) => a[0] <= to && a[1] >= from

/** Where the driver is right now, from their loads (no GPS yet) */
function whereNow(driverLoads: Load[], timeOff: DriverTimeOff[], today: string) {
  const active = driverLoads
    .filter((l) => l.status !== 'Empty')
    .sort((a, b) => (a.pickup_date ?? '9999').localeCompare(b.pickup_date ?? '9999'))[0]
  if (active) {
    const o = cityState(active.origin)
    const d = cityState(active.dest)
    switch (active.status) {
      case 'Dispatched':
        return { tone: 'burg', label: `Heading to pickup · ${o}`, busy: true }
      case 'At Pickup':
        return { tone: 'burg', label: `At pickup · ${o}`, busy: true }
      case 'Loaded':
        return { tone: 'burg', label: `En route → ${d}`, busy: true }
      case 'At Consignee':
        return { tone: 'burg', label: `At delivery · ${d}`, busy: true }
    }
  }
  const off = timeOff.find((t) => t.start_date <= today && t.end_date >= today)
  const last = driverLoads
    .filter((l) => l.status === 'Empty')
    .sort((a, b) => (b.delivery_date ?? '').localeCompare(a.delivery_date ?? ''))[0]
  if (off) return { tone: 'muted', label: `Off · ${off.kind}${last ? ` (last in ${cityState(last.dest)})` : ''}`, busy: true }
  if (last) return { tone: 'ok', label: `Empty in ${cityState(last.dest)}`, busy: false }
  return { tone: 'ok', label: 'Available', busy: false }
}

type BarItem =
  | { kind: 'load'; load: Load; s: [string, string] }
  | { kind: 'off'; off: DriverTimeOff; s: [string, string] }

interface Hover {
  load: Load
  x: number
  y: number
}

type Lane<T> = { item: T; start: number; end: number }[]

/** Place bars in lanes so overlapping ones stack instead of covering each other */
function lanes<T>(items: { item: T; start: number; end: number }[]): Lane<T>[] {
  const out: Lane<T>[] = []
  for (const it of items.sort((a, b) => a.start - b.start)) {
    const lane = out.find((ln) => ln.every((x) => x.end < it.start || x.start > it.end))
    if (lane) lane.push(it)
    else out.push([it])
  }
  return out
}

export function Schedule() {
  const { drivers, scopeFor, readOnly, canEditDriver, isOwner, nameOf } = useOffice()
  const scope = scopeFor('safety')
  const { loads } = useScopedLoads('safety')
  const today = isoDate(new Date())
  const [from, setFrom] = useState(() => weekStart(today))
  const to = addDays(from, DAYS - 1)
  const days = useMemo(() => Array.from({ length: DAYS }, (_, i) => addDays(from, i)), [from])
  const [hover, setHover] = useState<Hover | null>(null)
  const [open, setOpen] = useState<Load | null>(null)
  const [offEdit, setOffEdit] = useState<{ driver: Driver; date?: string; existing?: DriverTimeOff } | null>(null)
  const [showInactive, setShowInactive] = useState(false)

  const { rows: timeOff } = useLive<DriverTimeOff>(['driver_time_off'], () =>
    supabase.from('driver_time_off').select('*').order('start_date'),
  )

  const roster = drivers
    .filter((d) => !scope || d.dispatcher_id === scope)
    .filter((d) => showInactive || d.status === 'Active')
    .sort((a, b) => a.name.localeCompare(b.name))

  const byDriver = useMemo(() => {
    const m = new Map<string, Load[]>()
    loads.forEach((l) => m.set(l.driver_id, [...(m.get(l.driver_id) ?? []), l]))
    return m
  }, [loads])
  const offByDriver = useMemo(() => {
    const m = new Map<string, DriverTimeOff[]>()
    timeOff.forEach((t) => m.set(t.driver_id, [...(m.get(t.driver_id) ?? []), t]))
    return m
  }, [timeOff])

  const dayIndex = (d: string) => Math.max(0, Math.min(DAYS - 1, Math.round((Date.parse(d) - Date.parse(from)) / 864e5)))

  const busyOn = (driverId: string, day: string) =>
    (byDriver.get(driverId) ?? []).some((l) => {
      const s = loadSpan(l)
      return s && overlaps(s, day, day)
    }) || (offByDriver.get(driverId) ?? []).some((t) => t.start_date <= day && t.end_date >= day)

  const freeCount = (day: string) => roster.filter((d) => d.status === 'Active' && !busyOn(d.id, day)).length

  return (
    <section className="stack">
      <PageHead
        title="Schedule"
        sub="Who is on which load each day, where they are now, and who is off. Hover a load for details."
        actions={
          <div className="row">
            <button className="small" onClick={() => setFrom(addDays(from, -7))} aria-label="Previous week">
              ← Prev
            </button>
            <button className="small" onClick={() => setFrom(weekStart(today))}>
              This week
            </button>
            <button className="small" onClick={() => setFrom(addDays(from, 7))} aria-label="Next week">
              Next →
            </button>
          </div>
        }
      />
      <div className="row between">
        <b>
          {fmtDate(from)} – {fmtDate(to)}, {to.slice(0, 4)}
        </b>
        <div className="row small-text muted">
          <span className="legend-dot burg" /> On a load
          <span className="legend-dot ok" /> Delivered
          <span className="legend-dot plain" /> Booked
          <span className="legend-dot off" /> Time off
          <label className="check small-text">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show
            inactive
          </label>
        </div>
      </div>

      {roster.length === 0 ? (
        <div className="card empty">No drivers yet. Add drivers on the Drivers page.</div>
      ) : (
        <div className="card sched-wrap">
          <div className="sched" style={{ gridTemplateColumns: `220px repeat(${DAYS}, minmax(92px, 1fr))` }}>
            <div className="sched-corner">Driver · where now</div>
            {days.map((d) => {
              const dt = new Date(d + 'T00:00:00')
              return (
                <div key={d} className={d === today ? 'sched-day today' : 'sched-day'}>
                  <div className="b">{dt.toLocaleDateString(undefined, { weekday: 'short' })}</div>
                  <div className="small-text">{dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div>
                  <div className="small-text muted">{freeCount(d)} free</div>
                </div>
              )
            })}

            {roster.map((drv) => {
              const dl = byDriver.get(drv.id) ?? []
              const off = offByDriver.get(drv.id) ?? []
              const where = whereNow(dl, off, today)
              const editable = !readOnly && canEditDriver(drv.dispatcher_id)
              const items: { item: BarItem; start: number; end: number }[] = [
                ...dl
                  .map((l) => ({ l, s: loadSpan(l) }))
                  .filter((x): x is { l: Load; s: [string, string] } => !!x.s && overlaps(x.s, from, to))
                  .map((x) => ({ item: { kind: 'load' as const, load: x.l, s: x.s }, start: dayIndex(x.s[0]), end: dayIndex(x.s[1]) })),
                ...off
                  .filter((t) => overlaps([t.start_date, t.end_date], from, to))
                  .map((t) => ({ item: { kind: 'off' as const, off: t, s: [t.start_date, t.end_date] as [string, string] }, start: dayIndex(t.start_date), end: dayIndex(t.end_date) })),
              ]
              const ls = lanes(items)
              const rows = Math.max(1, ls.length)
              return (
                <div key={drv.id} className="sched-row" style={{ gridColumn: `1 / span ${DAYS + 1}`, gridTemplateRows: `repeat(${rows}, minmax(30px, auto))`, minHeight: 64 }}>
                  <div className="sched-driver" style={{ gridRow: `1 / span ${rows}` }}>
                    <div className="b">
                      {drv.name}
                      {drv.status === 'Inactive' && <span className="pill"> Inactive</span>}
                    </div>
                    <div className="small-text muted">
                      {[drv.truck, isOwner ? nameOf(drv.dispatcher_id) : null].filter(Boolean).join(' · ')}
                    </div>
                    <div className={`where ${where.tone}`}>{where.label}</div>
                  </div>
                  {days.map((d, i) => (
                    <button
                      key={d}
                      className={d === today ? 'sched-cell today' : 'sched-cell'}
                      style={{ gridColumn: i + 2, gridRow: `1 / span ${rows}` }}
                      disabled={!editable}
                      title={editable ? `Mark ${drv.name} off on ${fmtDate(d)}` : undefined}
                      aria-label={`${drv.name}, ${fmtDate(d)}`}
                      onClick={() => setOffEdit({ driver: drv, date: d })}
                    />
                  ))}
                  {ls.flatMap((lane, li) =>
                    lane.map(({ item, start, end }) =>
                      item.kind === 'load' ? (
                        <button
                          key={item.load.id}
                          className={`sched-bar ${item.load.status === 'Empty' ? 'ok' : item.load.status === 'Dispatched' ? 'plain' : 'burg'} ${item.s[0] < from ? 'cut-l' : ''} ${item.s[1] > to ? 'cut-r' : ''}`}
                          style={{ gridColumn: `${start + 2} / ${end + 3}`, gridRow: li + 1 }}
                          onMouseEnter={(e) => setHover({ load: item.load, x: e.clientX, y: e.clientY })}
                          onMouseMove={(e) => setHover({ load: item.load, x: e.clientX, y: e.clientY })}
                          onMouseLeave={() => setHover(null)}
                          onFocus={(e) => {
                            const r = e.currentTarget.getBoundingClientRect()
                            setHover({ load: item.load, x: r.left + 20, y: r.bottom })
                          }}
                          onBlur={() => setHover(null)}
                          onClick={() => {
                            setHover(null)
                            setOpen(item.load)
                          }}
                        >
                          <b>{item.load.load_no}</b> {shortPlace(item.load.origin).split(',')[0]} → {shortPlace(item.load.dest).split(',')[0]}
                        </button>
                      ) : (
                        <button
                          key={item.off.id}
                          className="sched-bar off"
                          style={{ gridColumn: `${start + 2} / ${end + 3}`, gridRow: li + 1 }}
                          disabled={!editable}
                          title={`${item.off.kind}${item.off.note ? ': ' + item.off.note : ''} (${fmtDate(item.off.start_date)} – ${fmtDate(item.off.end_date)})`}
                          onClick={() => setOffEdit({ driver: drv, existing: item.off })}
                        >
                          {item.off.kind}
                        </button>
                      ),
                    ),
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {!readOnly && (
        <p className="muted small-text">Click an empty day to mark a driver off. Click a load to open it.</p>
      )}

      {hover && <LoadHoverCard hover={hover} />}
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
      {offEdit && (
        <TimeOffForm
          driver={offEdit.driver}
          date={offEdit.date}
          existing={offEdit.existing}
          onClose={() => setOffEdit(null)}
        />
      )}
    </section>
  )
}

function LoadHoverCard({ hover }: { hover: Hover }) {
  const { nameOf } = useOffice()
  const l = hover.load
  const left = Math.min(hover.x + 14, window.innerWidth - 330)
  const top = hover.y + 16 + 230 > window.innerHeight ? hover.y - 240 : hover.y + 16
  return (
    <div className="card hovercard" style={{ left, top }} role="tooltip">
      <div className="row between">
        <b>
          {l.load_no}
          {l.ref ? ` · ${l.ref}` : ''}
        </b>
        <span className={l.status === 'Empty' ? 'pill ok' : l.status === 'Dispatched' ? 'pill' : 'pill burg'}>{l.status}</span>
      </div>
      <div className="hc-stop">
        <span className="muted small-text">Pickup</span>
        <div>{l.origin}</div>
        <div className="small-text">
          {fmtDate(l.pickup_date) || 'Date not set'} {fmtTime(l.pickup_time)}
        </div>
      </div>
      <div className="hc-stop">
        <span className="muted small-text">Delivery</span>
        <div>{l.dest}</div>
        <div className="small-text b">
          {fmtDate(l.delivery_date) || 'Date not set'} {fmtTime(l.delivery_time)}
        </div>
      </div>
      <div className="small-text muted">
        {[l.broker, l.commodity, l.weight && `${l.weight} lbs`, `Dispatcher: ${nameOf(l.dispatcher_id)}`].filter(Boolean).join(' · ')}
      </div>
    </div>
  )
}

function TimeOffForm({
  driver,
  date,
  existing,
  onClose,
}: {
  driver: Driver
  date?: string
  existing?: DriverTimeOff
  onClose: () => void
}) {
  const [start, setStart] = useState(existing?.start_date ?? date ?? isoDate(new Date()))
  const [end, setEnd] = useState(existing?.end_date ?? date ?? isoDate(new Date()))
  const [kind, setKind] = useState<TimeOffKind>(existing?.kind ?? 'Home time')
  const [note, setNote] = useState(existing?.note ?? '')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (end < start) return setErr('The last day must be on or after the first day.')
    setBusy(true)
    const row = { start_date: start, end_date: end, kind, note: note.trim() || null }
    const { error } = existing
      ? await supabase.from('driver_time_off').update(row).eq('id', existing.id)
      : await supabase.from('driver_time_off').insert({ ...row, org_id: driver.org_id, driver_id: driver.id })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  async function remove() {
    if (!existing) return
    const { error } = await supabase.from('driver_time_off').delete().eq('id', existing.id)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  return (
    <Modal title={`${existing ? 'Edit' : 'Add'} time off · ${driver.name}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid2">
          <label>
            First day off<input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            Last day off<input type="date" required value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <label>
          Reason
          <select value={kind} onChange={(e) => setKind(e.target.value as TimeOffKind)}>
            {TIME_OFF_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Note <span className="muted">(optional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Back Monday morning" />
        </label>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          {existing && (
            <button type="button" className="ghost danger" onClick={remove}>
              Remove
            </button>
          )}
          <span className="grow" />
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
