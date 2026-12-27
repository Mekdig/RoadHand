import { useEffect, useMemo, useState } from 'react'
import type { TodayBoard, TodayItem } from '../../../supabase/functions/_shared/today.ts'
import { SCENES, SCENE_CSS } from './scenes'

/** Follows the app theme: the data-theme attribute, or the device setting when it's "system". */
export function useResolvedTheme(): 'light' | 'dark' {
  const read = () => {
    const t = document.documentElement.getAttribute('data-theme')
    if (t === 'light' || t === 'dark') return t
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  const [theme, setTheme] = useState<'light' | 'dark'>(read)
  useEffect(() => {
    const update = () => setTheme(read())
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', update)
    return () => {
      mo.disconnect()
      mq?.removeEventListener?.('change', update)
    }
  }, [])
  return theme
}

const first = (i: TodayItem) => i.driver.name.split(/\s+/)[0]
const lines = (items: TodayItem[], n = 3) => items.slice(0, n).map((i) => `${first(i)} · ${i.tag}`)

function Sign({ tone, label, count, rows }: { tone: string; label: string; count: number; rows: string[] }) {
  return (
    <div className={`th-sign ${tone}`}>
      <div>
        <div className="th-sign-l">{label}</div>
        <div className="th-sign-n">{count}</div>
      </div>
      <div className="th-sign-r">
        {rows.length ? rows.map((r) => <div key={r}>{r}</div>) : <div>None</div>}
      </div>
    </div>
  )
}

/** Cinematic header for the Today page: three realistic scenes that cut every 6 seconds, with live counts on overhead signs. */
export function TodayHero({ board }: { board: TodayBoard }) {
  const theme = useResolvedTheme()
  const [a, b, c] = SCENES[theme]
  const nextRoute = board.route[0]
  const html = useMemo(() => ({ a: { __html: a }, b: { __html: b }, c: { __html: c } }), [a, b, c])
  return (
    <section className={`th ${theme}`} aria-label={`${board.needs.length} need a load, ${board.route.length} on route, ${board.delivering.length} delivering today`}>
      <style>{SCENE_CSS}</style>
      <div className="th-scene th-sa">
        <div className="th-art" dangerouslySetInnerHTML={html.a} />
        <div className="th-tag th-tag-bl">On the road.</div>
      </div>
      <div className="th-scene th-sb" aria-hidden>
        <div className="th-art" dangerouslySetInnerHTML={html.b} />
        <div className="th-card th-card-tl">
          <div className="th-tag">{board.route.length} on route.</div>
          {nextRoute && (
            <div className="th-sub">
              {nextRoute.driver.name} · {nextRoute.where}
            </div>
          )}
        </div>
      </div>
      <div className="th-scene th-sc" aria-hidden>
        <div className="th-art" dangerouslySetInnerHTML={html.c} />
        <div className="th-card th-card-tr">
          <div className="th-tag th-red">{board.needs.length} need a load.</div>
          {board.needs.length > 0 && <div className="th-sub">{board.needs.slice(0, 3).map((i) => `${first(i)} · ${i.where}`).join(' · ')}</div>}
        </div>
      </div>
      <div className="th-gantry" aria-hidden />
      <div className="th-signs">
        <Sign tone="red" label="NEED A LOAD" count={board.needs.length} rows={lines(board.needs)} />
        <Sign tone="blue" label="ON ROUTE" count={board.route.length} rows={lines(board.route)} />
        <Sign tone="amber" label="DELIVERING" count={board.delivering.length} rows={lines(board.delivering)} />
      </div>
      <div className="th-pills" aria-hidden>
        <i className="p1" />
        <i className="p2" />
        <i className="p3" />
      </div>
    </section>
  )
}

/** Gauge of how much of the fleet is earning: one segment per driver (up to 40). */
export function FleetWorking({ board, active }: { board: TodayBoard; active: number }) {
  const seen = new Set<string>()
  const take = (items: TodayItem[]) => items.filter((i) => !seen.has(i.driver.id) && seen.add(i.driver.id)).length
  const off = take(board.off)
  const rolling = take(board.route)
  const unloading = take(board.delivering)
  const waiting = take(board.needs)
  const total = Math.max(active, rolling + unloading + waiting + off, 1)
  const other = total - rolling - unloading - waiting - off
  const pct = Math.round(((rolling + unloading) / total) * 100)
  const segs = Math.min(total, 40)
  const scale = segs / total
  const cols: string[] = []
  const push = (n: number, c: string) => {
    for (let i = 0; i < Math.round(n * scale); i++) cols.push(c)
  }
  push(rolling, 'var(--fw-green)')
  push(unloading, 'var(--fw-amber)')
  push(waiting, 'var(--fw-red)')
  push(off, 'var(--fw-gray)')
  while (cols.length < segs) cols.push('var(--fw-empty)')
  cols.length = segs
  const r = 82
  const cx = 110
  const cy = 104
  const gap = 2.2
  const span = 180 / segs
  const arc = (i: number) => {
    const a0 = Math.PI - ((i * span + gap / 2) * Math.PI) / 180
    const a1 = Math.PI - (((i + 1) * span - gap / 2) * Math.PI) / 180
    return `M${cx + r * Math.cos(a0)} ${cy - r * Math.sin(a0)} A${r} ${r} 0 0 1 ${cx + r * Math.cos(a1)} ${cy - r * Math.sin(a1)}`
  }
  return (
    <section className="card fw">
      <div className="row between">
        <h3>Fleet working</h3>
        <span className="muted small-text">{total} drivers</span>
      </div>
      <svg viewBox="0 0 220 120" className="fw-svg" role="img" aria-label={`${pct}% of the fleet is earning`}>
        {cols.map((c, i) => (
          <path key={i} d={arc(i)} stroke={c} strokeWidth={15} fill="none" style={{ animationDelay: `${i * 0.03}s` }} className="fw-seg" />
        ))}
        <text x="110" y="96" textAnchor="middle" className="fw-pct">
          {pct}%
        </text>
        <text x="110" y="114" textAnchor="middle" className="fw-cap">
          {rolling + unloading} of {total} earning
        </text>
      </svg>
      <div className="fw-legend">
        <span>
          <i style={{ background: 'var(--fw-green)' }} />
          {rolling} rolling
        </span>
        <span>
          <i style={{ background: 'var(--fw-amber)' }} />
          {unloading} unloading
        </span>
        <span>
          <i style={{ background: 'var(--fw-red)' }} />
          {waiting} waiting
        </span>
        <span>
          <i style={{ background: 'var(--fw-gray)' }} />
          {off + other} home / other
        </span>
      </div>
    </section>
  )
}

export interface TickerItem {
  key: string
  kind: 'Booked' | 'At pickup' | 'Loaded' | 'At delivery' | 'Delivered' | 'Problem'
  text: string
  at: string
}

/** Moving line of the last day's load events. Pauses on hover. */
export function LiveTicker({ items }: { items: TickerItem[] }) {
  if (items.length === 0) return null
  const row = items.map((i) => (
    <span key={i.key} className="tk-item">
      <b className={`tk-kind k-${i.kind.replace(/\s/g, '').toLowerCase()}`}>{i.kind}</b>
      {i.text}
      <span className="tk-at">{i.at}</span>
    </span>
  ))
  const dur = Math.max(24, items.length * 7)
  return (
    <section className="tk card" aria-label="Live updates">
      <span className="tk-live">
        <i />
        Live updates
      </span>
      <div className="tk-mask">
        <div className="tk-track" style={{ animationDuration: `${dur}s` }}>
          {row}
          <span aria-hidden className="tk-dup">
            {row}
          </span>
        </div>
      </div>
    </section>
  )
}
