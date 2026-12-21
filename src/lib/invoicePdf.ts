import type { Invoice, InvoiceSettings, Load } from './types'

export const money = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })

const day = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export const DEFAULT_SETTINGS: Omit<InvoiceSettings, 'org_id'> = {
  company_name: null, address: null, phone: null, email: null, mc_dot: null, logo: null,
  terms_days: 30, prefix: 'INV-', next_number: 1001, remit_to: null, notes: 'Thank you for your business.',
  layout: 'classic',
}

export const LAYOUTS: { id: InvoiceSettings['layout']; label: string; hint: string }[] = [
  { id: 'classic', label: 'Classic', hint: 'Color accents, company on the left, details on the right' },
  { id: 'modern', label: 'Modern', hint: 'Bold color header with the amount due up front' },
  { id: 'simple', label: 'Simple', hint: 'Black and white, compact, best for printing and fax' },
]

type Settings = Omit<InvoiceSettings, 'org_id'>
type Doc = InstanceType<typeof import('jspdf').jsPDF>
type AutoTable = typeof import('jspdf-autotable').default
const BURG: [number, number, number] = [122, 20, 40]
const lastY = (doc: Doc) => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY

function parts(inv: Invoice, load: Load, s: Settings, carrierName: string) {
  return {
    company: s.company_name || carrierName,
    companyLines: [...(s.address ?? '').split('\n'), s.phone, s.email, s.mc_dot].filter(Boolean) as string[],
    bill: [inv.bill_to_name, ...(inv.bill_to_address ?? '').split('\n'), inv.bill_to_email].filter(Boolean) as string[],
    ship: [
      `Pickup: ${load.origin}${load.pickup_date ? ` (${day(load.pickup_date)})` : ''}`,
      `Delivery: ${load.dest}${load.delivery_date ? ` (${day(load.delivery_date)})` : ''}`,
    ],
    meta: [
      ['Invoice #', inv.number],
      ['Invoice date', day(inv.issue_date)],
      ['Due date', day(inv.due_date)],
      ['Load #', load.load_no],
      ...(load.ref ? [['Reference #', load.ref]] : []),
    ] as [string, string][],
    rows: inv.lines.map((l) => [l.description, money(Number(l.amount))]),
    total: money(Number(inv.total)),
  }
}

function logoBox(doc: Doc, s: Settings, x: number, y: number, maxW: number, maxH: number): number {
  if (!s.logo) return 0
  try {
    const p = doc.getImageProperties(s.logo)
    let h = maxH
    let w = (p.width / p.height) * h
    if (w > maxW) {
      w = maxW
      h = (p.height / p.width) * w
    }
    doc.addImage(s.logo, x, y, w, h)
    return h
  } catch {
    return 0
  }
}

function stamp(doc: Doc, inv: Invoice) {
  if (inv.status !== 'Paid' && inv.status !== 'Void') return
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  if (inv.status === 'Paid') doc.setTextColor(30, 130, 70)
  else doc.setTextColor(180, 40, 40)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(64)
  doc.text(inv.status.toUpperCase(), W / 2, H / 2, { align: 'center', angle: 30 })
}

function footerNotes(doc: Doc, s: Settings, inv: Invoice, y: number, x: number, width: number, bold = true) {
  doc.setFontSize(9)
  doc.setTextColor(60)
  if (s.remit_to) {
    doc.setFont('helvetica', bold ? 'bold' : 'normal')
    doc.text('Please remit payment to', x, y)
    doc.setFont('helvetica', 'normal')
    const r = doc.splitTextToSize(s.remit_to, width)
    doc.text(r, x, y + 13)
    y += 13 + r.length * 12 + 10
  }
  if (inv.notes) doc.text(doc.splitTextToSize(inv.notes, width), x, y)
}

/* ---------- Modern: color header band, summary tiles ---------- */
function modern(doc: Doc, autoTable: AutoTable, inv: Invoice, load: Load, s: Settings, carrierName: string) {
  const P = parts(inv, load, s, carrierName)
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 44
  const bandH = 128
  doc.setFillColor(...BURG)
  doc.rect(0, 0, W, bandH, 'F')
  let x = M
  if (s.logo) {
    try {
      const p = doc.getImageProperties(s.logo)
      let h = 52
      let w = (p.width / p.height) * h
      if (w > 96) {
        w = 96
        h = (p.height / p.width) * w
      }
      doc.setFillColor(255, 255, 255)
      doc.roundedRect(M - 8, 64 - h / 2 - 8, w + 16, h + 16, 6, 6, 'F')
      doc.addImage(s.logo, M, 64 - h / 2, w, h)
      x = M + w + 20
    } catch {
      /* unreadable logo: skip it */
    }
  }
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(17)
  doc.text(P.company, x, 46)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  P.companyLines.slice(0, 5).forEach((l, i) => doc.text(l, x, 62 + i * 12))
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(28)
  doc.text('INVOICE', W - M, 56, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(11)
  doc.text(inv.number, W - M, 76, { align: 'right' })

  // Summary tiles
  const tiles: [string, string][] = [
    ['Invoice date', day(inv.issue_date)],
    ['Due date', day(inv.due_date)],
    ['Amount due', P.total],
  ]
  const gap = 12
  const tw = (W - 2 * M - 2 * gap) / 3
  let y = bandH + 22
  tiles.forEach(([k, v], i) => {
    const tx = M + i * (tw + gap)
    const last = i === 2
    if (last) doc.setFillColor(...BURG)
    else doc.setFillColor(246, 241, 242)
    doc.roundedRect(tx, y, tw, 54, 6, 6, 'F')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    if (last) doc.setTextColor(255, 255, 255)
    else doc.setTextColor(120, 90, 96)
    doc.text(k.toUpperCase(), tx + 12, y + 18)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(last ? 16 : 12)
    if (last) doc.setTextColor(255, 255, 255)
    else doc.setTextColor(30, 30, 30)
    doc.text(v, tx + 12, y + 40)
  })

  // Bill to / shipment / references
  y += 84
  const col = (W - 2 * M) / 3
  const heads: [string, string[]][] = [
    ['BILL TO', P.bill],
    ['SHIPMENT', P.ship],
    ['REFERENCES', [`Load # ${load.load_no}`, ...(load.ref ? [`Ref # ${load.ref}`] : [])]],
  ]
  let maxY = y
  heads.forEach(([h, lines], i) => {
    const cx = M + i * col
    doc.setTextColor(...BURG)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.text(h, cx, y)
    doc.setTextColor(40, 40, 40)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    let ly = y + 14
    for (const l of lines) {
      const w = doc.splitTextToSize(l, col - 14)
      doc.text(w, cx, ly)
      ly += 12 * w.length
    }
    maxY = Math.max(maxY, ly)
  })

  autoTable(doc, {
    startY: maxY + 14,
    head: [['Description', { content: 'Amount', styles: { halign: 'right' } }]],
    body: P.rows,
    theme: 'plain',
    styles: { fontSize: 10, cellPadding: { top: 8, bottom: 8, left: 10, right: 10 }, textColor: 30 },
    headStyles: { fillColor: [246, 241, 242], textColor: BURG, fontStyle: 'bold', fontSize: 9 },
    alternateRowStyles: { fillColor: [252, 250, 250] },
    columnStyles: { 1: { halign: 'right', cellWidth: 130 } },
    margin: { left: M, right: M },
  })
  y = lastY(doc) + 10
  doc.setFillColor(...BURG)
  doc.roundedRect(W - M - 220, y, 220, 38, 6, 6, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.text('TOTAL DUE', W - M - 208, y + 24)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text(P.total, W - M - 12, y + 25, { align: 'right' })

  footerNotes(doc, s, inv, y + 70, M, W - 2 * M)
  doc.setDrawColor(...BURG)
  doc.setLineWidth(2)
  doc.line(M, H - 40, W - M, H - 40)
  doc.setTextColor(140)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.text(`${P.company} · Invoice ${inv.number}`, M, H - 26)
  doc.text(`Due ${day(inv.due_date)}`, W - M, H - 26, { align: 'right' })
  stamp(doc, inv)
}

/* ---------- Simple: black and white, compact ---------- */
function simple(doc: Doc, autoTable: AutoTable, inv: Invoice, load: Load, s: Settings, carrierName: string) {
  const P = parts(inv, load, s, carrierName)
  const W = doc.internal.pageSize.getWidth()
  const M = 54
  let y = 54
  const lh = logoBox(doc, s, M, y - 12, 120, 40)
  if (lh) y += lh + 2
  doc.setTextColor(0)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.text(P.company, M, y + 6)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  P.companyLines.forEach((l, i) => doc.text(l, M, y + 20 + i * 11))
  const cEnd = y + 20 + P.companyLines.length * 11

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.text(`Invoice ${inv.number}`, W - M, 60, { align: 'right' })
  doc.setFontSize(9)
  let my = 78
  for (const [k, v] of P.meta.slice(1)) {
    doc.setFont('helvetica', 'normal')
    doc.text(`${k}: `, W - M - doc.getTextWidth(v) - 2, my, { align: 'right' })
    doc.setFont('helvetica', 'bold')
    doc.text(v, W - M, my, { align: 'right' })
    my += 12
  }

  y = Math.max(cEnd, my) + 14
  doc.setDrawColor(0)
  doc.setLineWidth(0.8)
  doc.line(M, y, W - M, y)
  y += 18
  doc.setFont('helvetica', 'bold')
  doc.text('Bill to', M, y)
  doc.text('Shipment', W / 2, y)
  doc.setFont('helvetica', 'normal')
  let by = y + 13
  for (const l of P.bill) {
    doc.text(l, M, by)
    by += 11
  }
  let sy = y + 13
  for (const l of P.ship) {
    const w = doc.splitTextToSize(l, W / 2 - M)
    doc.text(w, W / 2, sy)
    sy += 11 * w.length
  }

  autoTable(doc, {
    startY: Math.max(by, sy) + 12,
    head: [['Description', { content: 'Amount', styles: { halign: 'right' } }]],
    body: P.rows,
    foot: [['Total due', { content: P.total, styles: { halign: 'right' } }]],
    theme: 'grid',
    styles: { fontSize: 10, cellPadding: 5, textColor: 0, lineColor: 0, lineWidth: 0.5 },
    headStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold' },
    footStyles: { fillColor: [255, 255, 255], textColor: 0, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 120 } },
    margin: { left: M, right: M },
  })
  footerNotes(doc, s, inv, lastY(doc) + 22, M, W - 2 * M)
  stamp(doc, inv)
}

/** Build the invoice PDF in the browser. Layout uses the carrier's own settings. */
export async function invoicePdf(inv: Invoice, load: Load, s: Omit<InvoiceSettings, 'org_id'>, carrierName: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  if (s.layout === 'modern' || s.layout === 'simple') {
    ;(s.layout === 'modern' ? modern : simple)(doc, autoTable, inv, load, s, carrierName)
    return doc.output('blob')
  }
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 48
  const burg: [number, number, number] = [122, 20, 40]

  doc.setFillColor(...burg)
  doc.rect(0, 0, W, 6, 'F')

  // Company block (left)
  let y = 40
  if (s.logo) {
    try {
      const p = doc.getImageProperties(s.logo)
      const h = Math.min(56, (p.height / p.width) * 160)
      const w = (p.width / p.height) * h
      doc.addImage(s.logo, M, y, w, h)
      y += h + 10
    } catch {
      /* unreadable logo: skip it */
    }
  }
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.text(s.company_name || carrierName, M, y + 12)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(70)
  let cy = y + 28
  for (const line of [...(s.address ?? '').split('\n'), s.phone, s.email, s.mc_dot].filter(Boolean) as string[]) {
    doc.text(line, M, cy)
    cy += 12
  }

  // Invoice block (right)
  doc.setTextColor(...burg)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(24)
  doc.text('INVOICE', W - M, 62, { align: 'right' })
  doc.setTextColor(40)
  doc.setFontSize(9)
  const meta: [string, string][] = [
    ['Invoice #', inv.number],
    ['Invoice date', day(inv.issue_date)],
    ['Due date', day(inv.due_date)],
    ['Load #', load.load_no],
  ]
  if (load.ref) meta.push(['Reference #', load.ref])
  let my = 84
  for (const [k, v] of meta) {
    doc.setFont('helvetica', 'normal')
    doc.text(k, W - M - 150, my)
    doc.setFont('helvetica', 'bold')
    doc.text(v, W - M, my, { align: 'right' })
    my += 14
  }

  // Bill to + shipment
  y = Math.max(cy, my) + 18
  doc.setDrawColor(220)
  doc.line(M, y, W - M, y)
  y += 20
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.text('Bill to', M, y)
  doc.text('Shipment', W / 2, y)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  const bill = [inv.bill_to_name, ...(inv.bill_to_address ?? '').split('\n'), inv.bill_to_email].filter(Boolean) as string[]
  const ship = [
    `Pickup: ${load.origin}`,
    load.pickup_date ? `   ${day(load.pickup_date)}` : '',
    `Delivery: ${load.dest}`,
    load.delivery_date ? `   ${day(load.delivery_date)}` : '',
  ].filter(Boolean)
  let by = y + 14
  for (const l of bill) {
    doc.text(doc.splitTextToSize(l, W / 2 - M - 12), M, by)
    by += 12
  }
  let sy = y + 14
  for (const l of ship) {
    const wrapped = doc.splitTextToSize(l, W / 2 - M)
    doc.text(wrapped, W / 2, sy)
    sy += 12 * wrapped.length
  }
  y = Math.max(by, sy) + 14

  autoTable(doc, {
    startY: y,
    head: [['Description', { content: 'Amount', styles: { halign: 'right' } }]],
    body: inv.lines.map((l) => [l.description, money(Number(l.amount))]),
    foot: [['Total due', { content: money(Number(inv.total)), styles: { halign: 'right' } }]],
    styles: { fontSize: 10, cellPadding: 6 },
    headStyles: { fillColor: burg },
    footStyles: { fillColor: [245, 240, 241], textColor: 20, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 120 } },
    margin: { left: M, right: M },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 24

  doc.setFontSize(9)
  doc.setTextColor(60)
  if (s.remit_to) {
    doc.setFont('helvetica', 'bold')
    doc.text('Please remit payment to', M, y)
    doc.setFont('helvetica', 'normal')
    const r = doc.splitTextToSize(s.remit_to, W - 2 * M)
    doc.text(r, M, y + 13)
    y += 13 + r.length * 12 + 10
  }
  const notes = inv.notes ?? ''
  if (notes) doc.text(doc.splitTextToSize(notes, W - 2 * M), M, y)

  if (inv.status === 'Paid' || inv.status === 'Void') {
    doc.setTextColor(inv.status === 'Paid' ? 30 : 180, inv.status === 'Paid' ? 130 : 40, inv.status === 'Paid' ? 70 : 40)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(64)
    doc.text(inv.status.toUpperCase(), W / 2, H / 2, { align: 'center', angle: 30 })
  }
  doc.setTextColor(150)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.text(`${s.company_name || carrierName} · Invoice ${inv.number}`, M, H - 28)
  return doc.output('blob')
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
