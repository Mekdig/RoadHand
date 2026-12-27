import { useEffect, useMemo, useState } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { loadGeo, roadMiles, type Geo } from '../lib/geo'
import { duration, nowWall, place, planRecovery, predictDelays, wall, wallText, type DelayAlert, type StatusChange } from '../lib/recovery'
import type { DriverTimeOff, Load } from '../lib/types'
import { Modal } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { LoadDetail } from './loads'

const TZ = 'America/Chicago'

export function useGeo() {
  const [geo, setGeo] = useState<Geo | null>(null)
  useEffect(() => {
    let live = true
    void loadGeo().then((g) => live && setGeo(g))
    return () => {
      live = false
    }
  }, [])
  return geo
}

/** Open loads' status changes (for when a truck arrived or left) */
function useHistory(loads: Load[]) {
  const ids = useMemo(() => loads.filter((l) => l.status !== 'Empty' || l.delivery_date).map((l) => l.id), [loads])
  const { rows } = useLive<StatusChange>(
    ['load_status_history', 'loads'],
    () => supabase.from('load_status_history').select('load_id,status,at').in('load_id', ids.length ? ids.slice(0, 300) : ['00000000-0000-0000-0000-000000000000']),
    [ids.slice(0, 300).join(',')],
  )
  return rows
}

const TAG: Record<DelayAlert['severity'], string> = { late: 'red', stale: 'red', tight: 'amber' }

/** Delay warnings and loads that need a new driver, shown on the Today page */
export function AlertsPanel({ tz = TZ }: { tz?: string }) {
  const { drivers, scope } = useOffice()
  const { rows: loads } = useLive<Load>(['loads'], () => supabase.from('loads').select('*'))
  const history = useHistory(loads)
  const geo = useGeo()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 5 * 60_000)
    return () => clearInterval(t)
  }, [])
  const [plan, setPlan] = useState<Load | null>(null)
  const [open, setOpen] = useState<Load | null>(null)
  const mine = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  const mineIds = new Set(mine.map((d) => d.id))
  const myLoads = loads.filter((l) => mineIds.has(l.driver_id))
  const alerts = useMemo(
    () => (geo ? predictDelays({ drivers: mine, loads, history, tz, geo }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [geo, loads, history, mine.length, tz, tick],
  )
  const trouble = myLoads.filter((l) => l.trouble && l.status !== 'Empty')
  if (!geo || (alerts.length === 0 && trouble.length === 0)) return null
  const name = (id: string) => drivers.find((d) => d.id === id)?.name ?? 'Driver'

  return (
    <section className="rc-panel card">
      <div className="rc-head">
        <b>⚠ Heads-up</b>
        <span className="muted small-text">Estimated from addresses, appointments and status changes. No GPS.</span>
      </div>
      {trouble.map((l) => (
        <div key={l.id} className="rc-row trouble">
          <span className="rc-ico">🛠</span>
          <div className="rc-main">
            <b>
              {name(l.driver_id)} · {l.load_no}
            </b>
            <span>
              {l.trouble}
              {l.trouble_note ? ` · ${l.trouble_note}` : ''} · needs a new driver
            </span>
          </div>
          <button className="primary small" onClick={() => setPlan(l)}>
            Find a driver
          </button>
        </div>
      ))}
      {alerts.map((a) => (
        <div key={a.load.id + a.stop} className="rc-row">
          <span className={`td-tag ${TAG[a.severity]}`}>
            {a.severity === 'stale' ? 'Not updated' : a.severity === 'late' ? `${duration(a.lateBy)} late` : a.lateBy > 0 ? `${duration(a.lateBy)} late?` : `${duration(-a.lateBy)} spare`}
          </span>
          <div className="rc-main">
            <b>
              {a.driver.name}
              {a.driver.truck && <span className="pw-truck">{a.driver.truck}</span>}
              <button className="linklike small-text" style={{ marginLeft: 6 }} onClick={() => setOpen(loads.find((l) => l.id === a.load.id) ?? null)}>
                {a.load.load_no}
              </button>
            </b>
            <span>
              {a.stop} {a.place} · appt {a.apptText}
              {a.etaText ? ` · ETA ${a.etaText}` : ''} · {a.reason}
            </span>
          </div>
          {a.severity !== 'tight' && (
            <button className="small" onClick={() => setPlan(loads.find((l) => l.id === a.load.id) ?? null)}>
              Backup driver
            </button>
          )}
        </div>
      ))}
      {plan && <RecoveryPlanner load={plan} geo={geo} history={history} allLoads={loads} tz={tz} onClose={() => setPlan(null)} />}
      {open && <LoadDetail load={open} onClose={() => setOpen(null)} />}
    </section>
  )
}

/** Nearby drivers who could take over a load */
export function RecoveryPlanner({ load, geo, history, allLoads, tz = TZ, initialWhere, onClose }: { load: Load; geo: Geo; history: StatusChange[]; allLoads: Load[]; tz?: string; initialWhere?: string; onClose: () => void }) {
  const { drivers } = useOffice()
  const { rows: timeOff } = useLive<DriverTimeOff>(['driver_time_off'], () => supabase.from('driver_time_off').select('*'))
  const onTruck = load.status === 'At Pickup' || load.status === 'Loaded' || load.status === 'At Consignee'
  const [where, setWhere] = useState(initialWhere ?? load.trouble_location ?? (onTruck ? '' : load.origin))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const at = geo.locate(onTruck ? where || load.origin : load.origin)
  const dest = geo.locate(load.dest)
  const appt = onTruck ? (load.delivery_date ? wall(load.delivery_date, load.delivery_time) : null) : load.pickup_date ? wall(load.pickup_date, load.pickup_time) : null
  const list = at
    ? planRecovery({
        drivers,
        loads: allLoads,
        history,
        tz,
        geo,
        timeOff,
        load,
        at,
        apptWall: appt,
        extraMin: onTruck ? 120 : 0,
        thenMiles: onTruck && dest ? roadMiles(at, dest) : 0,
      })
    : []
  const current = drivers.find((d) => d.id === load.driver_id)?.name ?? 'the driver'

  async function assign(id: string, nm: string) {
    if (!confirm(`Move ${load.load_no} from ${current} to ${nm}? ${current} will no longer see it in the driver app.`)) return
    setBusy(true)
    setErr(null)
    const { error } = await supabase
      .from('loads')
      .update({ driver_id: id, trouble: null, trouble_note: null, trouble_at: null, trouble_location: null })
      .eq('id', load.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  async function clear() {
    setBusy(true)
    const { error } = await supabase.from('loads').update({ trouble: null, trouble_note: null, trouble_at: null, trouble_location: null }).eq('id', load.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  return (
    <Modal title={`Backup driver · ${load.load_no}`} onClose={onClose} wide>
      <div className="stack">
        <div className="rc-load">
          <div>
            <b>
              {place(load.origin)} → {place(load.dest)}
            </b>
            <div className="muted small-text">
              {current} · {load.status}
              {load.trouble ? ` · ${load.trouble}${load.trouble_note ? ` (${load.trouble_note})` : ''}` : ''}
            </div>
          </div>
          <div className="muted small-text" style={{ textAlign: 'right' }}>
            {onTruck ? 'Delivery' : 'Pickup'} appointment
            <br />
            <b style={{ color: 'var(--fg)' }}>
              {appt != null ? wallText(appt, nowWall(tz).today) : 'not set'}
            </b>
          </div>
        </div>
        {onTruck && (
          <label>
            Where is the truck now? (city, state or ZIP)
            <input value={where} maxLength={120} placeholder={`e.g. Shreveport, LA · leave empty to use ${place(load.origin)}`} onChange={(e) => setWhere(e.target.value)} />
            <small className="muted">The freight is on the truck, so the backup driver goes there first. We count 2 hours to move it.</small>
          </label>
        )}
        {!at ? (
          <p className="error">Can't place that location. Try "City, ST" or a 5-digit ZIP.</p>
        ) : list.length === 0 ? (
          <p className="muted">No free drivers right now. Everyone else is on a load or off.</p>
        ) : (
          <div className="card table-wrap">
            <table className="pw-table">
              <thead>
                <tr>
                  <th>Driver</th>
                  <th>Now</th>
                  <th style={{ textAlign: 'right' }}>Distance</th>
                  <th>Would make it</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {list.map((c, i) => (
                  <tr key={c.driver.id} className={i === 0 && c.miles != null ? 'rc-best' : ''}>
                    <td>
                      <b>{c.driver.name}</b>
                      {c.driver.truck && <span className="pw-truck">{c.driver.truck}</span>}
                      {i === 0 && c.miles != null && (
                        <div className="small-text" style={{ color: c.canMakeIt ? 'var(--ok)' : 'var(--warn)', fontWeight: 700 }}>{c.canMakeIt ? '★ Best match' : '★ Closest (ask the broker for more time)'}</div>
                      )}
                    </td>
                    <td className="small-text">{c.status}</td>
                    <td style={{ textAlign: 'right' }}>{c.miles != null ? `${c.miles.toLocaleString()} mi` : '—'}</td>
                    <td className="small-text">
                      {c.lateBy == null ? (
                        <span className="muted">{c.etaText ? `ETA ${c.etaText}` : 'Location unknown'}</span>
                      ) : c.canMakeIt ? (
                        <span className="td-tag green">✓ ETA {c.etaText}</span>
                      ) : (
                        <span className="td-tag red">{duration(c.lateBy)} late</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button className={i === 0 && c.miles != null ? 'primary small' : 'small'} disabled={busy} onClick={() => void assign(c.driver.id, c.driver.name)}>
                        Give load
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small-text" style={{ margin: 0 }}>
          Distances and times are estimates: road miles from ZIP codes, 50 mph average, with the 30-minute break and 10-hour rest. Call the driver to confirm before moving the load.
        </p>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          {load.trouble && (
            <button className="ghost" disabled={busy} onClick={() => void clear()} style={{ marginRight: 'auto' }}>
              Problem solved, keep {current}
            </button>
          )}
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  )
}

/** "Report a problem" on a load: mark it as needing a new driver, then find one */
export function ProblemButton({ load }: { load: Load }) {
  const [step, setStep] = useState<null | 'report' | 'plan'>(null)
  const [reason, setReason] = useState<NonNullable<Load['trouble']>>(load.trouble ?? 'Breakdown')
  const [note, setNote] = useState(load.trouble_note ?? '')
  const [where, setWhere] = useState(load.trouble_location ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const geo = useGeo()
  const { rows: loads } = useLive<Load>(['loads'], () => supabase.from('loads').select('*'))
  const history = useHistory(loads)
  const onTruck = load.status === 'At Pickup' || load.status === 'Loaded' || load.status === 'At Consignee'
  if (load.status === 'Empty') return null

  async function save() {
    if (where.trim() && geo && !geo.locate(where)) return setErr('Can\'t place that location. Try "City, ST" or a 5-digit ZIP.')
    setBusy(true)
    setErr(null)
    const { error } = await supabase
      .from('loads')
      .update({ trouble: reason, trouble_note: note.trim() || null, trouble_at: new Date().toISOString(), trouble_location: onTruck ? where.trim() || null : null })
      .eq('id', load.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    setStep('plan')
  }

  const fresh = loads.find((l) => l.id === load.id) ?? load
  return (
    <>
      <button className={load.trouble ? 'small danger' : 'small ghost'} onClick={() => setStep(load.trouble ? 'plan' : 'report')}>
        {load.trouble ? `🛠 ${load.trouble} · find a driver` : 'Report a problem'}
      </button>
      {step === 'report' && (
        <Modal title={`Problem with ${load.load_no}`} onClose={() => setStep(null)}>
          <div className="stack">
            <div className="row" role="radiogroup" aria-label="What happened" style={{ flexWrap: 'wrap' }}>
              {(['Breakdown', 'Driver unavailable', 'Other'] as const).map((r) => (
                <label key={r} className={reason === r ? 'chip on' : 'chip'} style={{ cursor: 'pointer' }}>
                  <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} style={{ display: 'none' }} />
                  {r === 'Breakdown' ? '🛠 Breakdown' : r === 'Driver unavailable' ? '🤒 Driver unavailable' : 'Other'}
                </label>
              ))}
            </div>
            <label>
              What happened? (optional)
              <input maxLength={300} value={note} placeholder="e.g. Engine light, towed to shop, back tomorrow" onChange={(e) => setNote(e.target.value)} />
            </label>
            {onTruck && (
              <label>
                Where is the truck? (city, state or ZIP)
                <input maxLength={120} value={where} placeholder="e.g. Shreveport, LA" onChange={(e) => setWhere(e.target.value)} />
              </label>
            )}
            {err && <p className="error">{err}</p>}
            <div className="actions">
              <button className="ghost" onClick={() => setStep(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy} onClick={() => void save()}>
                Save and find a driver
              </button>
            </div>
          </div>
        </Modal>
      )}
      {step === 'plan' && geo && <RecoveryPlanner load={{ ...fresh, trouble: fresh.trouble ?? reason, trouble_note: fresh.trouble_note ?? (note.trim() || null) }} geo={geo} history={history} allLoads={loads} initialWhere={where.trim() || undefined} onClose={() => setStep(null)} />}
    </>
  )
}
