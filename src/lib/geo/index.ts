/**
 * Rough driving distances from addresses, with no map service: each address is placed at its ZIP code
 * (or city) center, and road miles are estimated from the straight-line distance.
 * The coordinate data is large, so it loads on first use.
 */
export interface Point {
  lat: number
  lon: number
}
export interface Geo {
  locate: (addr: string | null | undefined) => Point | null
}

let cache: Promise<Geo> | null = null

function parse(s: string, keyLen: number | null) {
  const m = new Map<string, Point>()
  for (const e of s.split(';')) {
    // key, then two signed numbers: "75202+32.78-96.80" or "DALLAS|TX+32.80-96.79"
    const at = keyLen ?? e.search(/[+-]\d/)
    const rest = e.slice(at)
    const j = rest.slice(1).search(/[+-]/) + 1
    m.set(e.slice(0, at), { lat: Number(rest.slice(0, j)), lon: Number(rest.slice(j)) })
  }
  return m
}

export function loadGeo(): Promise<Geo> {
  cache ??= import('./usData').then(({ ZIPS, CITIES }) => {
    const zips = parse(ZIPS, 5)
    const cities = parse(CITIES, null)
    const locate = (addr: string | null | undefined): Point | null => {
      if (!addr) return null
      const zs = addr.match(/\b\d{5}\b/g)
      if (zs) {
        const p = zips.get(zs[zs.length - 1])
        if (p) return p
      }
      const m = addr.match(/([A-Za-z.' -]+),\s*([A-Z]{2})\b(?:\s*\d{5})?\s*$/) ?? addr.match(/([A-Za-z.' -]+),\s*([A-Z]{2})\b/)
      if (m) {
        const c = cities.get(`${m[1].trim().toUpperCase().replace(/^ST\.? /, 'SAINT ')}|${m[2]}`) ?? cities.get(`${m[1].trim().toUpperCase()}|${m[2]}`)
        if (c) return c
      }
      return null
    }
    return { locate }
  })
  return cache
}

/** Estimated road miles: straight-line distance plus 18% for roads */
export function roadMiles(a: Point, b: Point) {
  const R = 3958.8
  const r = (d: number) => (d * Math.PI) / 180
  const dLat = r(b.lat - a.lat)
  const dLon = r(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.18)
}

/** Average truck speed used for estimates (mph) */
export const AVG_MPH = 50

/**
 * Hours from leaving to arriving for a truck driver, counting hours-of-service:
 * a 30-minute break after 8 hours of driving, and a 10-hour rest after every 11 hours of driving.
 */
export function tripHours(miles: number) {
  const drive = miles / AVG_MPH
  const rests = Math.floor(Math.max(drive - 0.001, 0) / 11)
  const breaks = Math.floor(Math.max(drive - 0.001, 0) / 8) - rests
  return drive + rests * 10 + Math.max(breaks, 0) * 0.5
}
