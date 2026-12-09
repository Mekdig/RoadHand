import { useEffect, type ReactNode } from 'react'
import type { DateRange, RangePreset } from '../lib/format'
import type { LoadStatus } from '../lib/types'

export function Logo({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <span className={`logo logo-${size}`}>
      <i aria-hidden="true">RH</i>
      RoadHand
    </span>
  )
}

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={wide ? 'card modal wide' : 'card modal'} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="ghost small" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

const STATUS_CLASS: Record<string, string> = {
  Dispatched: 'pill',
  'At Pickup': 'pill burg',
  Loaded: 'pill burg',
  'At Consignee': 'pill burg',
  Empty: 'pill ok',
}
export function StatusPill({ status, label }: { status: LoadStatus; label?: string }) {
  return <span className={STATUS_CLASS[status] ?? 'pill'}>{label ?? status}</span>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="card empty">{children}</div>
}

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  )
}

export function RangeBar({
  value,
  onChange,
  hint = 'by pickup date',
}: {
  value: DateRange
  onChange: (r: DateRange) => void
  hint?: string
}) {
  return (
    <div className="row toolbar">
      <select
        value={value.preset}
        onChange={(e) => onChange({ ...value, preset: e.target.value as RangePreset })}
        aria-label="Date range"
      >
        <option value="all">All dates</option>
        <option value="today">Today</option>
        <option value="week">This week</option>
        <option value="next">Next week</option>
        <option value="custom">Date range…</option>
      </select>
      {value.preset === 'custom' && (
        <>
          <input type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          <span className="muted">to</span>
          <input type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
        </>
      )}
      <span className="muted small-text">{hint}</span>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  )
}
