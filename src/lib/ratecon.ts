/**
 * Read a rate confirmation PDF in the browser and guess the load fields from its text.
 * No outside service: works for PDFs that contain real text (most broker-generated
 * rate cons), not for scans or photos. Every result must be checked by a person.
 */

export interface RateConGuess {
  ref?: string
  broker?: string
  broker_email?: string
  origin?: string
  dest?: string
  pickup_date?: string
  pickup_time?: string
  delivery_date?: string
  delivery_time?: string
  commodity?: string
  weight?: string
  dock?: string
  /** Total carrier pay, e.g. "3100.00". Saved separately from the load (office only). */
  rate?: string
}

export const GUESS_LABELS: Record<keyof RateConGuess, string> = {
  ref: 'Reference #',
  broker: 'Broker',
  broker_email: 'Broker email',
  origin: 'Pickup address',
  dest: 'Delivery address',
  pickup_date: 'Pickup date',
  pickup_time: 'Pickup time',
  delivery_date: 'Delivery date',
  delivery_time: 'Delivery time',
  commodity: 'Commodity',
  weight: 'Weight',
  dock: 'Dock instructions',
  rate: 'Rate',
}

/* ---------------- PDF text ---------------- */

/** Text lines of a PDF, top to bottom, left to right. Empty if the PDF has no text layer. */
export async function pdfLines(file: Blob): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  const doc = await task.promise
  const lines: string[] = []
  for (let p = 1; p <= Math.min(doc.numPages, 6); p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    const rows: { y: number; parts: { x: number; w: number; s: string }[] }[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue
      const x = item.transform[4]
      const y = item.transform[5]
      const part = { x, w: item.width, s: item.str }
      const row = rows.find((r) => Math.abs(r.y - y) < 3)
      if (row) row.parts.push(part)
      else rows.push({ y, parts: [part] })
    }
    rows
      .sort((a, b) => b.y - a.y)
      .forEach((r) => {
        // A wide horizontal gap means a separate column: keep it as a tab
        let text = ''
        let end = -Infinity
        for (const q of r.parts.sort((a, b) => a.x - b.x)) {
          text += text ? (q.x - end > 40 ? '\t' : ' ') : ''
          text += q.s.replace(/\s+/g, ' ').trim()
          end = q.x + q.w
        }
        if (text.trim()) lines.push(text.trim())
      })
  }
  await task.destroy()
  return lines
}

/* ---------------- Parsing ---------------- */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')

/** First date in the text as YYYY-MM-DD */
export function findDate(s: string): string | undefined {
  let m = s.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/)
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`
  m = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/)
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]
    const mo = +m[1]
    const d = +m[2]
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad(mo)}-${pad(d)}`
  }
  m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i)
  if (m) return `${m[3]}-${pad(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1)}-${pad(+m[2])}`
  m = s.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(20\d{2})\b/i)
  if (m) return `${m[3]}-${pad(MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1)}-${pad(+m[1])}`
  return undefined
}

/** First clock time in the text as HH:MM (24h) */
export function findTime(s: string): string | undefined {
  let m = s.match(/\b(\d{1,2}):(\d{2})\s*([ap])\.?m\.?\b/i)
  if (m) {
    let h = +m[1] % 12
    if (m[3].toLowerCase() === 'p') h += 12
    return `${pad(h)}:${m[2]}`
  }
  m = s.match(/\b(\d{1,2})\s*([ap])\.?m\.?\b/i)
  if (m) {
    let h = +m[1] % 12
    if (m[2].toLowerCase() === 'p') h += 12
    return `${pad(h)}:00`
  }
  m = s.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/)
  if (m) return `${pad(+m[1])}:${m[2]}`
  m = s.match(/\b(?:appt|appointment|time|at)\s*:?\s*([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?)?\b/i)
  if (m) return `${m[1]}:${m[2]}`
  return undefined
}

const CITY_STATE_ZIP = /([A-Za-z][A-Za-z .'-]+),?\s+([A-Z]{2})[ ,]+(\d{5})(?:-\d{4})?\b/
const STREET = /^\d{1,6}\s+[A-Za-z0-9 .'#-]+$/
/** The part of a line that looks like a street address (tables often put other columns on the same row). */
const streetIn = (line: string) =>
  line
    .split(/\s{3,}|\t/)
    .map((c) => c.trim())
    .find((c) => STREET.test(c) && !/^\d+\s*(lbs?|miles?|mi)\b/i.test(c))

const PICKUP = /\b(pick\s*-?\s*up|shipper|origin|load\s+at|stop\s*1\b|ship\s+from)\b/i
const DELIVERY = /\b(deliver(y)?|drop(\s*off)?|consignee|receiver|destination|ship\s+to|stop\s*2\b)\b/i

type Section = 'pickup' | 'delivery' | null

export function parseRateCon(rawLines: string[]): RateConGuess {
  const g: RateConGuess = {}
  const lines = rawLines.map((l) => l.replace(/\t/g, '   '))
  const text = lines.join('\n')
  const labelled = (re: RegExp) => {
    for (const l of lines) {
      const m = l.match(re)
      if (m?.[1]?.trim()) return m[1].trim()
    }
    return undefined
  }

  // Reference / load number
  g.ref = labelled(
    /\b(?:load|ref(?:erence)?|confirmation|conf|order|pro|shipment|trip|rate\s*con(?:firmation)?)\s*(?:#|no\.?|number|id)\s*:?\s*([A-Z0-9][A-Z0-9-]{3,})/i,
  )

  // Broker email: prefer one on a broker/dispatch/contact line, else the first email
  const emails = [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0])
  const brokerLine = lines.find((l) => /\b(broker|dispatch|contact|rep|agent|carrier\s+sales|email)\b/i.test(l) && /@/.test(l))
  g.broker_email = (brokerLine?.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0] ?? emails.find((e) => !/no-?reply/i.test(e)))?.toLowerCase()

  // Broker name: "Broker: X" or a company-looking line near the top
  const COMPANY = /\b(LLC|Inc\.?|Logistics|Freight|Transport(ation)?|Brokerage|Corp\.?|Co\.)/i
  g.broker =
    labelled(/\bbroker(?:\s+name)?\s*:\s*([^|]+?)(?:\s{2,}|$)/i) ??
    lines.map((l) => l.match(/\(([^()]{3,60})\)/)?.[1]).find((c) => c && COMPANY.test(c) && !/carrier/i.test(c)) ??
    lines
      .slice(0, 10)
      .find((l) => /\b(LLC|Inc\.?|Logistics|Freight|Transport(ation)?|Brokerage|Corp\.?|Co\.)\b/i.test(l) && !/carrier/i.test(l) && l.length < 60)
      ?.replace(/\s*(carrier\s+)?(rate|load)\s+confirmation.*$/i, '')
      .replace(/[\s\-–|:]+$/, '')
      .trim()

  // Walk the lines, tracking whether we're in the pickup or delivery part
  let section: Section = null
  const found: Record<'pickup' | 'delivery', { addr?: string; date?: string; time?: string }> = { pickup: {}, delivery: {} }

  // Side-by-side layout: a row whose first column says pickup and second says delivery
  let colMode = false
  const colLines: Record<'pickup' | 'delivery', string[]> = { pickup: [], delivery: [] }
  const flowLines: string[] = []
  rawLines.forEach((raw) => {
    const cells = raw.split('\t').map((c) => c.trim()).filter(Boolean)
    if (cells.length === 2 && PICKUP.test(cells[0]) && DELIVERY.test(cells[1])) {
      colMode = true
      colLines.pickup.push(cells[0])
      colLines.delivery.push(cells[1])
      return
    }
    if (colMode && cells.length === 2) {
      colLines.pickup.push(cells[0])
      colLines.delivery.push(cells[1])
      return
    }
    colMode = false
    flowLines.push(raw.replace(/\t/g, '   '))
  })
  const ordered = [...colLines.pickup, ...colLines.delivery, ...flowLines]

  ordered.forEach((line, i, lines) => {
    const isP = PICKUP.test(line)
    const isD = DELIVERY.test(line)
    if (isP && !isD) section = 'pickup'
    else if (isD && !isP) section = 'delivery'
    else if (isP && isD) section = line.search(PICKUP) < line.search(DELIVERY) ? 'pickup' : 'delivery'
    if (!section) return
    const slot = found[section]

    const csz = line.match(CITY_STATE_ZIP)
    if (csz && !slot.addr) {
      const before = line.slice(0, csz.index).replace(/^.*?(?:address|location|shipper|consignee|receiver|pick\s*-?\s*up|delivery|stop\s*\d)\s*:?\s*/i, '').trim()
      let street = /\d/.test(before) ? before.slice(before.search(/\d/)).replace(/,\s*$/, '') : ''
      if (!street) street = streetIn(lines[i - 1] ?? '') ?? ''
      const city = csz[1].replace(/^.*?(?:address|location)\s*:?\s*/i, '').trim()
      slot.addr = `${street ? street + ', ' : ''}${city}, ${csz[2]} ${csz[3]}`.replace(/\s+/g, ' ')
    }
    if (!slot.date) slot.date = findDate(line)
    if (!slot.time && (slot.date || /\b(appt|appointment|time|window|hours)\b/i.test(line))) slot.time = findTime(line)
  })

  // If no sections were labelled, fall back to the first two addresses in order
  if (!found.pickup.addr || !found.delivery.addr) {
    const addrs: string[] = []
    lines.forEach((l, i) => {
      const csz = l.match(CITY_STATE_ZIP)
      if (!csz) return
      const st = streetIn(lines[i - 1] ?? '')
      const street = st ? st + ', ' : ''
      addrs.push(`${street}${csz[1].trim()}, ${csz[2]} ${csz[3]}`)
    })
    const unique = [...new Set(addrs)].filter((a) => a !== found.pickup.addr && a !== found.delivery.addr)
    if (!found.pickup.addr) found.pickup.addr = unique.shift()
    if (!found.delivery.addr) found.delivery.addr = unique.shift()
  }

  g.origin = found.pickup.addr
  g.dest = found.delivery.addr
  g.pickup_date = found.pickup.date
  g.pickup_time = found.pickup.time
  g.delivery_date = found.delivery.date
  g.delivery_time = found.delivery.time

  // Weight
  const w =
    text.match(/\bweight\b[^\d\n]{0,20}([\d,]{3,7}(?:\.\d+)?)/i) ?? text.match(/\b([\d,]{4,7})\s*(?:lbs?|pounds)\b/i)
  if (w) g.weight = w[1].replace(/\.\d+$/, '')

  // Commodity
  g.commodity =
    labelled(/^(?:commodity|product)\s*:?\s+([^|:]{2,60}?)(?:\s{2,}|\s+weight\b|$)/i) ??
    labelled(/\b(?:commodity|description|product|freight)\s*:\s*([^|]{2,60}?)(?:\s{2,}|\s+weight\b|$)/i)

  // Dock / instructions
  const HEADING = /^(stops?\b|pay items|carrier|shipper|consignee|pick\s*-?\s*up|deliver|total|rate|charges|terms|load confirmation terms|\d+\.\s)/i
  const NOTE = /^(?:dock(?:\s+instructions)?|special\s+instructions|instructions|notes?(?!\s+(?:and|&)\b))\s*:?\s+(?=\S)/i
  const noteAt = lines.findIndex((l) => NOTE.test(l))
  if (noteAt >= 0) {
    const parts = [lines[noteAt].replace(NOTE, '')]
    for (let j = noteAt + 1; j < lines.length && j <= noteAt + 5 && !HEADING.test(lines[j]) && !/:\s*$/.test(lines[j]) && !/@|https?:\/\//.test(lines[j]); j++) {
      parts.push(lines[j])
    }
    g.dock = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 800)
  } else {
    g.dock = labelled(/\b(?:dock|special\s+instructions|instructions|notes)\s*:\s*(.{3,200})$/i)
  }

  for (const k of Object.keys(g) as (keyof RateConGuess)[]) if (!g[k]) delete g[k]
  const rate = findRate(lines)
  if (rate) g.rate = rate
  return g
}

/** Money like "$ 3,100.00", "$2,450", "3100.00" -> "3100.00" */
function toAmount(raw: string): string | null {
  const n = Number(raw.replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n >= 50 && n <= 1_000_000 ? n.toFixed(2) : null
}

/**
 * The total the broker pays the carrier. Prefers an explicit total line
 * ("Total Rate", "Total Carrier Pay", "Total ... $3,100.00"), then a plain rate line.
 */
export function findRate(lines: string[]): string | undefined {
  const MONEY = /\$\s*([\d,]+(?:\.\d{2})?)|\b(\d{1,3}(?:,\d{3})+\.\d{2}|\d{3,7}\.\d{2})\b/
  const last = (l: string) => {
    const all = [...l.matchAll(new RegExp(MONEY.source, 'g'))]
    const m = all[all.length - 1]
    return m ? toAmount(m[1] ?? m[2]) : null
  }
  const tiers: RegExp[] = [
    /\btotal\s+(?:carrier\s+)?(?:rate|pay|payment|amount|charges?|due|cost|freight)\b/i,
    /\b(?:carrier\s+(?:pay|rate|total)|agreed\s+(?:rate|amount)|amount\s+(?:due|payable))\b/i,
    /^\s*total\b(?!\s*(?:weight|miles|mileage|pieces|pallets|pcs|lbs|stops))/i,
    /\b(?:flat\s+rate|line\s*haul|all[\s-]*in\s+rate|rate)\b/i,
  ]
  for (const re of tiers) {
    for (const l of lines) {
      if (!re.test(l) || /\b(?:per\s+hour|\/\s*hr|hourly|detention|layover|tonu|lumper|fine|penalty)\b/i.test(l)) continue
      const v = last(l)
      if (v) return v
    }
  }
  return undefined
}
