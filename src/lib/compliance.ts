import type { ComplianceItem, Driver } from './types'

export const WARN_DAYS = 30

/** Whole days from today (local) until a YYYY-MM-DD date. Negative = already past. */
export function daysUntil(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const target = new Date(y, m - 1, d)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / 86400000)
}

export type ExpiryState = 'expired' | 'soon' | 'ok'
export function expiryState(date: string): ExpiryState {
  const n = daysUntil(date)
  return n < 0 ? 'expired' : n <= WARN_DAYS ? 'soon' : 'ok'
}

export function expiryText(date: string): string {
  const n = daysUntil(date)
  if (n < 0) return n === -1 ? 'Expired yesterday' : `Expired ${-n} days ago`
  if (n === 0) return 'Expires today'
  if (n === 1) return 'Expires tomorrow'
  return `${n} days left`
}

export interface ExpiryRow {
  key: string
  what: string
  who: string
  expires: string
  driverId?: string
  item?: ComplianceItem
}

/** Every tracked expiration: driver CDL and medical cards, plus truck/trailer/company items. */
export function expiryRows(drivers: Driver[], items: ComplianceItem[]): ExpiryRow[] {
  const rows: ExpiryRow[] = []
  for (const d of drivers) {
    if (d.status !== 'Active') continue
    if (d.cdl_expires) rows.push({ key: `cdl-${d.id}`, what: 'CDL', who: d.name, expires: d.cdl_expires, driverId: d.id })
    if (d.medical_expires)
      rows.push({ key: `med-${d.id}`, what: 'Medical card', who: d.name, expires: d.medical_expires, driverId: d.id })
  }
  for (const i of items) rows.push({ key: i.id, what: i.kind, who: i.unit, expires: i.expires_on, item: i })
  return rows.sort((a, b) => a.expires.localeCompare(b.expires))
}

export const needsAttention = (r: { expires: string }) => expiryState(r.expires) !== 'ok'

/** "Jul 5, 2027": expirations always show the year */
export function fmtExpiry(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
