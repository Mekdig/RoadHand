const pad = (n: number) => String(n).padStart(2, '0')

/** YYYY-MM-DD for a local date */
export function isoDate(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function addDays(iso: string, n: number) {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() + n)
  return isoDate(d)
}

/** Monday of the week containing `iso` */
export function weekStart(iso: string) {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return isoDate(d)
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return ''
  return new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

export function fmtTime(t: string | null | undefined) {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  const d = new Date()
  d.setHours(h, m)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return ''
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** ISO timestamp -> value for <input type="datetime-local"> */
export function toLocalInput(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function hoursBetween(a: string, b: string | null) {
  if (!b) return null
  return (new Date(b).getTime() - new Date(a).getTime()) / 36e5
}

export const mapsUrl = (address: string) =>
  'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address)

/** "Dallas, TX 75202" from a full address */
export function shortPlace(address: string) {
  const parts = address.split(',').map((s) => s.trim())
  return parts.length > 2 ? parts.slice(-2).join(', ') : address
}

export type RangePreset = 'all' | 'today' | 'week' | 'next' | 'custom'
export interface DateRange {
  preset: RangePreset
  from: string
  to: string
}

export function rangeBounds(r: DateRange): [string, string] {
  const today = isoDate(new Date())
  if (r.preset === 'today') return [today, today]
  if (r.preset === 'week') {
    const w = weekStart(today)
    return [w, addDays(w, 6)]
  }
  if (r.preset === 'next') {
    const w = addDays(weekStart(today), 7)
    return [w, addDays(w, 6)]
  }
  if (r.preset === 'custom') return [r.from || '0000-01-01', r.to || '9999-12-31']
  return ['0000-01-01', '9999-12-31']
}

export function inRange(date: string | null, r: DateRange) {
  if (r.preset === 'all') return true
  if (!date) return false
  const [a, b] = rangeBounds(r)
  return date >= a && date <= b
}

export function safeFileName(name: string) {
  return name.replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '_').slice(-120)
}
