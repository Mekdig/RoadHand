import type { BillOfSale, Invoice, InvoiceSettings, Load, Settlement } from './types'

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
  layout: 'route',
  factor_name: null,
  factor_email: null,
  next_bos_number: 1001,
  factor_fee_pct: 0,
  escrow_pct: 0,
  disbursements: [
    { name: 'ACH (next day)', fee: 0 },
    { name: 'Wire (same day)', fee: 20 },
  ],
}

export const LAYOUTS: { id: InvoiceSettings['layout']; label: string; hint: string }[] = [
  { id: 'route', label: 'Route', hint: 'Light and airy, with a pickup-to-delivery trip line' },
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

/** "1200 Commerce St, Dallas, TX 75202" -> "Dallas, TX" */
export function cityState(addr: string) {
  const m = addr.match(/([A-Za-z.' -]+),\s*([A-Z]{2})\b(?:\s*\d{5})?\s*$/)
  return m ? `${m[1].trim()}, ${m[2]}` : addr.split(',').slice(-2).join(',').trim() || addr
}

/* ---------- Route: light, airy, trip line ---------- */
function route(doc: Doc, autoTable: AutoTable, inv: Invoice, load: Load, s: Settings, carrierName: string) {
  const P = parts(inv, load, s, carrierName)
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 52
  const ROSE: [number, number, number] = [250, 244, 245]
  const INK: [number, number, number] = [34, 34, 38]
  const MUTED: [number, number, number] = [128, 120, 124]

  // Thin accent stripe down the left edge
  doc.setFillColor(...BURG)
  doc.rect(0, 0, 7, H, 'F')

  // Header: logo + company (left), title (right)
  let y = 46
  const lh = logoBox(doc, s, M, y, 120, 46)
  let cy = lh ? y + lh + 16 : y + 10
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.text(P.company, M, cy)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  cy += 14
  for (const l of P.companyLines) {
    doc.text(l, M, cy)
    cy += 11
  }
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(32)
  doc.text('Invoice', W - M, 74, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...BURG)
  doc.text(`No. ${inv.number}`, W - M, 94, { align: 'right' })
  doc.setDrawColor(...BURG)
  doc.setLineWidth(1.5)
  doc.line(W - M - 40, 104, W - M, 104)

  // Trip line card
  y = Math.max(cy, 112) + 18
  const cardH = 86
  doc.setFillColor(...ROSE)
  doc.roundedRect(M, y, W - 2 * M, cardH, 10, 10, 'F')
  const x1 = M + 34
  const x2 = W - M - 34
  const ly = y + 40
  doc.setDrawColor(...BURG)
  doc.setLineWidth(1.4)
  doc.setLineDashPattern([4, 4], 0)
  doc.line(x1 + 8, ly, x2 - 14, ly)
  doc.setLineDashPattern([], 0)
  doc.setFillColor(255, 255, 255)
  doc.circle(x1, ly, 6, 'FD')
  doc.setFillColor(...BURG)
  doc.circle(x1, ly, 2.6, 'F')
  doc.triangle(x2 - 14, ly - 5, x2 - 14, ly + 5, x2 - 6, ly, 'F')
  doc.circle(x2, ly, 6, 'F')
  // Little semi-truck mark in the middle of the line, heading toward delivery
  const tx = (x1 + x2) / 2
  doc.setFillColor(255, 255, 255)
  doc.roundedRect(tx - 28, ly - 12, 56, 24, 12, 12, 'F')
  doc.setFillColor(...BURG)
  doc.roundedRect(tx - 18, ly - 8, 21, 11, 1.2, 1.2, 'F') // trailer
  doc.rect(tx + 4.5, ly - 4.5, 7, 7.5, 'F') // cab body
  doc.triangle(tx + 11.5, ly - 4.5, tx + 11.5, ly + 3, tx + 14.5, ly + 3, 'F') // sloped nose
  doc.rect(tx - 18, ly + 3, 32.5, 1.6, 'F') // chassis
  doc.setFillColor(255, 255, 255)
  doc.rect(tx + 8, ly - 3.2, 3, 2.8, 'F') // window
  doc.setDrawColor(255, 255, 255)
  doc.setLineWidth(0.9)
  doc.setFillColor(...BURG)
  for (const wx of [tx - 13, tx - 8, tx + 9.5]) doc.circle(wx, ly + 5.6, 2.3, 'FD') // wheels
  // Labels
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.5)
  doc.setTextColor(...MUTED)
  doc.text('PICKUP', x1 - 6, y + 20)
  doc.text('DELIVERY', x2 + 6, y + 20, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...INK)
  doc.text(cityState(load.origin), x1 - 6, ly + 22)
  doc.text(cityState(load.dest), x2 + 6, ly + 22, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  if (load.pickup_date) doc.text(day(load.pickup_date), x1 - 6, ly + 34)
  if (load.delivery_date) doc.text(day(load.delivery_date), x2 + 6, ly + 34, { align: 'right' })
  doc.text(`Load ${load.load_no}${load.ref ? ` · Ref ${load.ref}` : ''}`, tx, ly + 34, { align: 'center' })

  // Bill to | dates | amount due
  y += cardH + 30
  const col = (W - 2 * M) / 3
  const label = (t: string, x: number, yy: number, align: 'left' | 'right' = 'left') => {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    doc.text(t, x, yy, { align })
  }
  label('BILLED TO', M, y)
  doc.setTextColor(...INK)
  doc.setFontSize(9.5)
  let by = y + 15
  P.bill.forEach((l, i) => {
    doc.setFont('helvetica', i === 0 ? 'bold' : 'normal')
    const w = doc.splitTextToSize(l, col - 12)
    doc.text(w, M, by)
    by += 12 * w.length
  })
  label('INVOICE DATE', M + col, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.setTextColor(...INK)
  doc.text(day(inv.issue_date), M + col, y + 15)
  label('DUE DATE', M + col, y + 36)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.setTextColor(...INK)
  doc.text(day(inv.due_date), M + col, y + 51)
  label('AMOUNT DUE', W - M, y, 'right')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(24)
  doc.setTextColor(...BURG)
  doc.text(P.total, W - M, y + 26, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  doc.text(`Due ${day(inv.due_date)}`, W - M, y + 42, { align: 'right' })

  // Charges
  autoTable(doc, {
    startY: Math.max(by, y + 60) + 18,
    head: [['DESCRIPTION', { content: 'AMOUNT', styles: { halign: 'right' } }]],
    body: P.rows,
    theme: 'plain',
    styles: { fontSize: 10, cellPadding: { top: 9, bottom: 9, left: 2, right: 2 }, textColor: INK },
    headStyles: { textColor: BURG, fontStyle: 'bold', fontSize: 7.5 },
    columnStyles: { 1: { halign: 'right', cellWidth: 130 } },
    margin: { left: M, right: M },
    didDrawCell: (d) => {
      if (d.section === 'head' && d.column.index === 0) {
        doc.setDrawColor(...BURG)
        doc.setLineWidth(1)
        doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
      }
      if (d.section === 'body' && d.column.index === 0) {
        doc.setDrawColor(236, 228, 230)
        doc.setLineWidth(0.6)
        doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
      }
    },
  })
  y = lastY(doc) + 22
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...MUTED)
  doc.text('Total due', W - M - 150, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.setTextColor(...BURG)
  doc.text(P.total, W - M, y + 2, { align: 'right' })
  doc.setDrawColor(...BURG)
  doc.setLineWidth(2)
  doc.line(W - M - 150, y + 10, W - M, y + 10)

  // Remit + notes in a soft box
  y += 40
  if (s.remit_to || inv.notes) {
    const text: string[] = []
    if (s.remit_to) text.push(...doc.splitTextToSize(s.remit_to, W - 2 * M - 32))
    const notes = inv.notes ? doc.splitTextToSize(inv.notes, W - 2 * M - 32) : []
    const h = 24 + (s.remit_to ? 14 + text.length * 12 : 0) + notes.length * 12 + 6
    doc.setFillColor(...ROSE)
    doc.roundedRect(M, y, W - 2 * M, h, 8, 8, 'F')
    let ny = y + 20
    if (s.remit_to) {
      label('PLEASE REMIT PAYMENT TO', M + 16, ny)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9)
      doc.setTextColor(...INK)
      doc.text(text, M + 16, ny + 14)
      ny += 14 + text.length * 12 + 8
    }
    if (notes.length) {
      doc.setFont('helvetica', 'italic')
      doc.setFontSize(9)
      doc.setTextColor(...MUTED)
      doc.text(notes, M + 16, ny)
    }
  }

  // Footer
  doc.setDrawColor(...BURG)
  doc.setLineWidth(1.5)
  doc.line(W / 2 - 20, H - 46, W / 2 + 20, H - 46)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(...MUTED)
  doc.text(`${P.company}  ·  Invoice ${inv.number}`, W / 2, H - 32, { align: 'center' })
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
  const other = { modern, route, simple }[s.layout as 'modern' | 'route' | 'simple']
  if (other) {
    other(doc, autoTable, inv, load, s, carrierName)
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

/** Bill of sale (schedule of accounts) for the factoring company: same header style as Route invoices. */
export async function billOfSalePdf(
  b: BillOfSale,
  rows: { inv: Invoice; load: Load | undefined }[],
  s: Settings,
  carrierName: string,
) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 52
  const INK: [number, number, number] = [34, 34, 38]
  const MUTED: [number, number, number] = [128, 120, 124]
  const ROSE: [number, number, number] = [250, 244, 245]
  const company = s.company_name || carrierName
  const companyLines = [...(s.address ?? '').split('\n'), s.phone, s.email, s.mc_dot].filter(Boolean) as string[]
  const total = money(Number(b.total))
  const c = new Date(b.created_at)
  const created = day(`${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}-${String(c.getDate()).padStart(2, '0')}`)

  const stripe = () => {
    doc.setFillColor(...BURG)
    doc.rect(0, 0, 7, H, 'F')
  }
  stripe()
  let y = 46
  const lh = logoBox(doc, s, M, y, 120, 46)
  let cy = lh ? y + lh + 16 : y + 10
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.text(company, M, cy)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  cy += 14
  for (const l of companyLines) {
    doc.text(l, M, cy)
    cy += 11
  }
  doc.setTextColor(...INK)
  doc.setFontSize(30)
  doc.text('Bill of Sale', W - M, 74, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...BURG)
  doc.text(`No. ${b.number}`, W - M, 94, { align: 'right' })
  if (b.reference) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...MUTED)
    doc.text(`Reference: ${b.reference}`, W - M, 120, { align: 'right' })
  }
  doc.setDrawColor(...BURG)
  doc.setLineWidth(1.5)
  doc.line(W - M - 40, 104, W - M, 104)

  // Summary card
  y = Math.max(cy, 112) + 18
  doc.setFillColor(...ROSE)
  doc.roundedRect(M, y, W - 2 * M, 62, 10, 10, 'F')
  const cols: [string, string][] = [
    ['SOLD TO', b.factor_name],
    ['DATE', created],
    ['INVOICES', String(b.invoice_count)],
    ['TOTAL', total],
  ]
  const cw = (W - 2 * M - 32) / 4
  cols.forEach(([k, v], i) => {
    const x = M + 16 + i * cw
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    doc.text(k, x, y + 22)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(i === 3 ? 15 : 11)
    if (i === 3) doc.setTextColor(...BURG)
    else doc.setTextColor(...INK)
    doc.text(doc.splitTextToSize(v, cw - 8)[0], x, y + 42)
  })

  autoTable(doc, {
    startY: y + 84,
    head: [['#', 'INVOICE #', 'LOAD #', 'REF #', 'BILL TO', 'INVOICE DATE', { content: 'AMOUNT', styles: { halign: 'right' } }]],
    body: rows.map((r, i) => [
      String(i + 1),
      r.inv.number,
      r.load?.load_no ?? '',
      r.load?.ref ?? '',
      r.inv.bill_to_name ?? '',
      day(r.inv.issue_date),
      money(Number(r.inv.total)),
    ]),
    foot: [[
      { content: `Total (${rows.length} invoice${rows.length === 1 ? '' : 's'})`, colSpan: 6, styles: { halign: 'right' } },
      { content: total, styles: { halign: 'right' } },
    ]],
    theme: 'plain',
    styles: { fontSize: 9, cellPadding: { top: 7, bottom: 7, left: 3, right: 3 }, textColor: INK },
    headStyles: { textColor: BURG, fontStyle: 'bold', fontSize: 7.5 },
    footStyles: { textColor: BURG, fontStyle: 'bold', fontSize: 11 },
    columnStyles: { 0: { cellWidth: 22, textColor: MUTED }, 6: { halign: 'right', cellWidth: 82 } },
    margin: { left: M, right: M, top: 40 },
    willDrawPage: () => stripe(),
    didDrawCell: (d) => {
      if (d.section === 'head' && d.column.index === 0) {
        doc.setDrawColor(...BURG)
        doc.setLineWidth(1)
        doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
      }
      if (d.section === 'body' && d.column.index === 0) {
        doc.setDrawColor(236, 228, 230)
        doc.setLineWidth(0.6)
        doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
      }
      if (d.section === 'foot' && d.column.index === 0) {
        doc.setDrawColor(...BURG)
        doc.setLineWidth(1)
        doc.line(M, d.cell.y, W - M, d.cell.y)
      }
    },
  })

  // Assignment statement and signature
  y = lastY(doc) + 30
  if (y > H - 150) {
    doc.addPage()
    stripe()
    y = 60
  }
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.setTextColor(...INK)
  const statement = `The ${rows.length === 1 ? 'invoice' : `${rows.length} invoices`} listed above, totaling ${total}, ${rows.length === 1 ? 'is' : 'are'} submitted to ${b.factor_name} for factoring.`
  const st = doc.splitTextToSize(statement, W - 2 * M)
  doc.text(st, M, y)
  // Simple sign-off: carrier name, accounting team, date created
  y += st.length * 13 + 26
  doc.setDrawColor(...BURG)
  doc.setLineWidth(1.5)
  doc.line(M, y, M + 40, y)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...INK)
  doc.text(company, M, y + 18)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9.5)
  doc.setTextColor(...MUTED)
  doc.text('Accounting Team', M, y + 32)
  doc.text(created, M, y + 46)

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...MUTED)
    doc.text(`${company}  ·  Bill of Sale ${b.number}${pages > 1 ? `  ·  Page ${i} of ${pages}` : ''}`, W / 2, H - 32, { align: 'center' })
  }
  return doc.output('blob')
}

/** Driver pay statement. Same header style as the bill of sale. */
export async function settlementPdf(st: Settlement, driverName: string, s: Settings, carrierName: string, ytd?: number) {
  return settlementsPdf([{ st, driverName, ytd }], s, carrierName)
}

/** Several pay statements in one PDF (e.g. every driver in a pay period), each starting on a new page */
export async function settlementsPdf(items: { st: Settlement; driverName: string; ytd?: number }[], s: Settings, carrierName: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const ranges: { from: number; to: number; label: string }[] = []
  items.forEach((it, i) => {
    if (i > 0) doc.addPage()
    const from = doc.getNumberOfPages()
    drawSettlement(doc, autoTable, it.st, it.driverName, s, carrierName, it.ytd)
    ranges.push({ from, to: doc.getNumberOfPages(), label: `Settlement ${it.st.number}  ·  ${it.driverName}` })
  })
  const company = s.company_name || carrierName
  const H = doc.internal.pageSize.getHeight()
  const W = doc.internal.pageSize.getWidth()
  for (const r of ranges) {
    for (let i = r.from; i <= r.to; i++) {
      doc.setPage(i)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      doc.setTextColor(128, 120, 124)
      const n = r.to - r.from + 1
      doc.text(`${company}  ·  ${r.label}${n > 1 ? `  ·  Page ${i - r.from + 1} of ${n}` : ''}`, W / 2, H - 30, { align: 'center' })
    }
  }
  return doc.output('blob')
}

function drawSettlement(doc: Doc, autoTable: AutoTable, st: Settlement, driverName: string, s: Settings, carrierName: string, ytd?: number) {
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 44
  const INK: [number, number, number] = [34, 34, 38]
  const MUTED: [number, number, number] = [128, 120, 124]
  const ROSE: [number, number, number] = [250, 244, 245]
  const company = s.company_name || carrierName
  const companyLines = [...(s.address ?? '').split('\n'), s.phone, s.email, s.mc_dot].filter(Boolean) as string[]
  const short = (iso?: string | null) => {
    if (!iso) return ''
    const [y, m, d] = iso.slice(0, 10).split('-')
    return `${m}/${d}/${y}`
  }
  const stripe = () => {
    doc.setFillColor(...BURG)
    doc.rect(0, 0, 7, H, 'F')
  }
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const rule = (d: { section: string; column: { index: number }; cell: { y: number; height: number } }) => {
    if (d.section === 'head' && d.column.index === 0) {
      doc.setDrawColor(...BURG)
      doc.setLineWidth(1)
      doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
    }
  }
  const base = {
    theme: 'plain' as const,
    styles: { fontSize: 8.5, cellPadding: { top: 5, bottom: 5, left: 3, right: 3 }, textColor: INK, valign: 'middle' as const },
    headStyles: { textColor: BURG, fontStyle: 'bold' as const, fontSize: 7 },
    footStyles: { textColor: INK, fontStyle: 'bold' as const, fontSize: 9 },
    margin: { left: M, right: M, top: 40, bottom: 56 },
    willDrawPage: () => stripe(),
    didDrawCell: rule,
  }
  const R = { halign: 'right' as const }

  stripe()
  let y = 40
  const lh = logoBox(doc, s, M, y, 110, 42)
  let cy = lh ? y + lh + 14 : y + 10
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.text(company, M, cy)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  cy += 13
  for (const l of companyLines) {
    doc.text(l, M, cy)
    cy += 11
  }
  doc.setTextColor(...INK)
  doc.setFontSize(24)
  doc.text('Settlement', W - M, 66, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...BURG)
  doc.text(`No. ${st.number}`, W - M, 86, { align: 'right' })
  if (st.status === 'Paid' || st.status === 'Void') {
    doc.setFontSize(9)
    doc.text(st.status === 'Paid' ? `PAID ${day(st.paid_at)}` : 'VOID', W - M, 101, { align: 'right' })
  }

  y = Math.max(cy, 110) + 12
  doc.setFillColor(...ROSE)
  doc.roundedRect(M, y, W - 2 * M, 58, 10, 10, 'F')
  const cols: [string, string, number][] = [
    ['DRIVER', driverName, 0.27],
    ['TRUCK', st.truck || '—', 0.13],
    ['PAY PERIOD', `${day(st.period_start)} - ${day(st.period_end)}`, 0.38],
    ['NET PAY', money(Number(st.net)), 0.22],
  ]
  let x = M + 14
  cols.forEach(([k, v, f], i) => {
    const w = f * (W - 2 * M - 28)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    doc.text(k, x, y + 21)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(i === 3 ? 14 : 10.5)
    if (i === 3) doc.setTextColor(...BURG)
    else doc.setTextColor(...INK)
    doc.text(doc.splitTextToSize(v, w - 6)[0], x, y + 40)
    x += w
  })
  y += 76

  const loads = st.lines.filter((l) => l.kind === 'load')
  const extras = st.lines.filter((l) => l.kind === 'add' && !l.nontaxable)
  const reimbs = st.lines.filter((l) => l.kind === 'add' && l.nontaxable)
  const deds = st.lines.filter((l) => l.kind === 'deduct')
  const sumOf = (xs: typeof st.lines) => xs.reduce((a, l) => a + Number(l.amount), 0)
  // Rates on settlements are already after the driver's dispatch fee
  const hasRate = loads.some((l) => l.rate != null)
  // Owner-operators at 100%: rate after dispatch = pay, so show one column
  const sameAsPay = hasRate && loads.every((l) => l.rate != null && Math.abs(Number(l.rate) - Number(l.amount)) < 0.005)
  const showRate = hasRate && !sameAsPay
  const showMiles = loads.some((l) => l.miles)
  const mi = loads.reduce((a, l) => a + (Number(l.miles) || 0), 0)
  const fee = Number(st.dispatch_fee_pct) || 0
  const showFee = false
  const after = (r: number) => r
  const pct = st.pay_type === 'percent' && Number(st.pay_rate) ? ` (${Number(st.pay_rate)}%)` : ''

  if (loads.length) {
    const body = loads.map((l) => {
      const sp = l.description.indexOf(' ')
      const no = sp > 0 ? l.description.slice(0, sp) : l.description
      const [from, to] = (sp > 0 ? l.description.slice(sp + 1) : '').split(/\s*→\s*/)
      return [
        no,
        [short(l.pickup_date), from ?? ''].filter(Boolean).join('\n'),
        [short(l.delivery_date), to ?? ''].filter(Boolean).join('\n'),
        ...(showRate ? [l.rate != null ? money(Number(l.rate)) : ''] : []),
        ...(showFee ? [l.rate != null ? money(after(Number(l.rate))) : ''] : []),
        ...(showMiles ? [l.miles ? String(l.miles) : ''] : []),
        money(Number(l.amount)),
      ]
    })
    const rateTotal = loads.reduce((a, l) => a + (Number(l.rate) || 0), 0)
    autoTable(doc, {
      ...base,
      startY: y,
      head: [[
        'LOAD #', 'PICKUP', 'DELIVERY',
        ...(showRate ? [{ content: fee ? `RATE (AFTER ${fee}% DISPATCH)` : 'RATE', styles: R }] : []),
        ...(showFee ? [{ content: `AFTER ${fee}% FEE`, styles: R }] : []),
        ...(showMiles ? [{ content: 'LOADED MI', styles: R }] : []),
        { content: sameAsPay ? (fee ? `RATE (AFTER ${fee}% DISPATCH)` : 'RATE') : `PAY${pct}`, styles: R },
      ]],
      body,
      foot: [[
        { content: `${loads.length} load${loads.length === 1 ? '' : 's'}`, colSpan: 3 },
        ...(showRate ? [{ content: money(rateTotal), styles: R }] : []),
        ...(showFee ? [{ content: money(after(rateTotal)), styles: R }] : []),
        ...(showMiles ? [{ content: mi ? String(mi) : '', styles: R }] : []),
        { content: money(sumOf(loads)), styles: R },
      ]],
      columnStyles: Object.fromEntries(
        Array.from({ length: 4 + (showRate ? 1 : 0) + (showFee ? 1 : 0) + (showMiles ? 1 : 0) }, (_, i) => [i, i >= 3 ? { halign: 'right' as const } : {}]),
      ),
    })
    y = lastY() + 16
  }

  const items = (title: string, xs: typeof st.lines, label: string, neg: boolean) => {
    autoTable(doc, {
      ...base,
      startY: y,
      head: [[title, 'DATE', 'NOTES', { content: 'AMOUNT', styles: R }]],
      body: xs.map((l) => [
        l.description +
          (l.share != null && Number(l.share) !== 100 ? ` (${Number(l.share)}% of ${money(Number(l.total ?? 0))})` : ''),
        short(l.date),
        l.note ?? '',
        (neg ? '-' : '') + money(Number(l.amount)),
      ]),
      foot: [[{ content: label, colSpan: 3, styles: R }, { content: (neg ? '-' : '') + money(sumOf(xs)), styles: R }]],
      columnStyles: { 1: { cellWidth: 64 }, 3: { halign: 'right', cellWidth: 80 } },
    })
    y = lastY() + 16
  }
  if (extras.length) items('ADDITIONAL PAY', extras, 'Total additional pay', false)
  if (reimbs.length) items('REIMBURSEMENTS (NON-TAXABLE)', reimbs, 'Total reimbursements', false)
  if (deds.length) items('EXPENSES & DEDUCTIONS', deds, 'Total expenses & deductions', true)

  // Summary box
  const rows: [string, string, boolean][] = [
    ['Gross pay', money(Number(st.gross)), false],
    ['Expenses & deductions', (Number(st.deductions) ? '-' : '') + money(Number(st.deductions)), false],
    [`Net pay${st.truck ? ` (truck ${st.truck})` : ''}`, money(Number(st.net)), true],
  ]
  if (ytd != null) rows.push([`Year to date net pay (through ${short(st.period_end)})`, money(ytd), false])
  if (st.pay_due && st.status !== 'Paid') rows.push(['Pay by', short(st.pay_due), false])
  const boxH = rows.length * 20 + 16
  if (y + boxH > H - 60) {
    doc.addPage()
    stripe()
    y = 50
  }
  const bw = 270
  doc.setFillColor(...ROSE)
  doc.roundedRect(W - M - bw, y, bw, boxH, 8, 8, 'F')
  rows.forEach(([k, v, strong], i) => {
    const ry = y + 22 + i * 20
    doc.setFont('helvetica', strong ? 'bold' : 'normal')
    doc.setFontSize(strong ? 10.5 : 9)
    doc.setTextColor(...(strong ? INK : MUTED))
    doc.text(k, W - M - bw + 12, ry)
    doc.setTextColor(...(strong ? BURG : INK))
    doc.setFont('helvetica', 'bold')
    doc.text(v, W - M - 12, ry, { align: 'right' })
  })
  if (st.notes) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(...MUTED)
    doc.text('NOTES', M, y + 14)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...INK)
    doc.text(doc.splitTextToSize(st.notes.replace(/\s*→\s*/g, ' to '), W - 2 * M - bw - 20), M, y + 28)
  }

}

/**
 * Owner statement for a truck driven by a hired driver: the truck's loads at the full rate,
 * minus the dispatch fee, the driver's pay and the truck's share of expenses = truck net.
 */
export async function ownerStatementPdf(
  st: Settlement,
  driverName: string,
  ownerName: string,
  grossOf: (load_id: string | undefined) => number | null,
  s: Settings,
  carrierName: string,
) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 44
  const INK: [number, number, number] = [34, 34, 38]
  const MUTED: [number, number, number] = [128, 120, 124]
  const ROSE: [number, number, number] = [250, 244, 245]
  const company = s.company_name || carrierName
  const r2 = (n: number) => Math.round(n * 100) / 100
  const short = (iso?: string | null) => {
    if (!iso) return ''
    const [y, m, d] = iso.slice(0, 10).split('-')
    return `${m}/${d}/${y}`
  }
  const stripe = () => {
    doc.setFillColor(...BURG)
    doc.rect(0, 0, 7, H, 'F')
  }
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const R = { halign: 'right' as const }
  const base = {
    theme: 'plain' as const,
    styles: { fontSize: 8.5, cellPadding: { top: 5, bottom: 5, left: 3, right: 3 }, textColor: INK, valign: 'middle' as const },
    headStyles: { textColor: BURG, fontStyle: 'bold' as const, fontSize: 7 },
    footStyles: { textColor: INK, fontStyle: 'bold' as const, fontSize: 9 },
    margin: { left: M, right: M, top: 40, bottom: 56 },
    willDrawPage: () => stripe(),
    didDrawCell: (d: { section: string; column: { index: number }; cell: { y: number; height: number } }) => {
      if (d.section === 'head' && d.column.index === 0) {
        doc.setDrawColor(...BURG)
        doc.setLineWidth(1)
        doc.line(M, d.cell.y + d.cell.height, W - M, d.cell.y + d.cell.height)
      }
    },
  }

  const fee = Number(st.dispatch_fee_pct) || 0
  const loads = st.lines.filter((l) => l.kind === 'load')
  const gross = r2(loads.reduce((a, l) => a + (grossOf(l.load_id) ?? 0), 0))
  const dispatch = r2((gross * fee) / 100)
  const driverPay = Number(st.gross)
  const truckExp = st.lines.filter((l) => l.kind === 'deduct' && l.total != null && Number(l.total) - Number(l.amount) > 0)
  const truckExpTotal = r2(truckExp.reduce((a, l) => a + Number(l.total) - Number(l.amount), 0))
  const net = r2(gross - dispatch - driverPay - truckExpTotal)

  stripe()
  let y = 40
  const lh = logoBox(doc, s, M, y, 110, 42)
  let cy = lh ? y + lh + 14 : y + 10
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.text(company, M, cy)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  cy += 13
  for (const l of [...(s.address ?? '').split('\n'), s.phone, s.email, s.mc_dot].filter(Boolean) as string[]) {
    doc.text(l, M, cy)
    cy += 11
  }
  doc.setTextColor(...INK)
  doc.setFontSize(22)
  doc.text('Owner Statement', W - M, 66, { align: 'right' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(...BURG)
  doc.text(`No. ${st.number}`, W - M, 86, { align: 'right' })

  y = Math.max(cy, 110) + 12
  doc.setFillColor(...ROSE)
  doc.roundedRect(M, y, W - 2 * M, 58, 10, 10, 'F')
  const cols: [string, string, number][] = [
    ['TRUCK OWNER', ownerName || '—', 0.24],
    ['TRUCK', st.truck || '—', 0.11],
    ['DRIVER', driverName, 0.2],
    ['PERIOD', `${short(st.period_start)} - ${short(st.period_end)}`, 0.25],
    ['TRUCK NET', money(net), 0.2],
  ]
  let x = M + 14
  cols.forEach(([k, v, f], i) => {
    const w = f * (W - 2 * M - 28)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    doc.text(k, x, y + 21)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(i === 4 ? 13 : 10)
    if (i === 4) doc.setTextColor(...BURG)
    else doc.setTextColor(...INK)
    doc.text(doc.splitTextToSize(v, w - 6)[0], x, y + 40)
    x += w
  })
  y += 76

  autoTable(doc, {
    ...base,
    startY: y,
    head: [['LOAD #', 'PICKUP', 'DELIVERY', { content: 'RATE', styles: R }, { content: `DISPATCH (${fee}%)`, styles: R }, { content: 'AFTER DISPATCH', styles: R }]],
    body: loads.map((l) => {
      const sp = l.description.indexOf(' ')
      const no = sp > 0 ? l.description.slice(0, sp) : l.description
      const [from, to] = (sp > 0 ? l.description.slice(sp + 1) : '').split(/\s*→\s*/)
      const g = grossOf(l.load_id) ?? 0
      return [
        no,
        [short(l.pickup_date), from ?? ''].filter(Boolean).join('\n'),
        [short(l.delivery_date), to ?? ''].filter(Boolean).join('\n'),
        money(g),
        fee ? '-' + money(r2((g * fee) / 100)) : '',
        money(r2(g - (g * fee) / 100)),
      ]
    }),
    foot: [[
      { content: `${loads.length} load${loads.length === 1 ? '' : 's'}`, colSpan: 3 },
      { content: money(gross), styles: R },
      { content: fee ? '-' + money(dispatch) : '', styles: R },
      { content: money(r2(gross - dispatch)), styles: R },
    ]],
    columnStyles: { 3: R, 4: R, 5: R },
  })
  y = lastY() + 16

  const pay = st.lines.filter((l) => l.kind !== 'deduct')
  const loadPay = r2(loads.reduce((a, l) => a + Number(l.amount), 0))
  autoTable(doc, {
    ...base,
    startY: y,
    head: [['DRIVER PAY', { content: 'AMOUNT', styles: R }]],
    body: [
      [`Load pay (${driverName}${st.pay_type === 'percent' ? `, ${Number(st.pay_rate)}%` : ''})`, '-' + money(loadPay)],
      ...pay.filter((l) => l.kind === 'add').map((l) => [`${l.description}${l.nontaxable ? ' (reimbursement)' : ''}`, '-' + money(Number(l.amount))]),
    ],
    foot: [[{ content: 'Total driver pay', styles: R }, { content: '-' + money(driverPay), styles: R }]],
    columnStyles: { 1: { halign: 'right', cellWidth: 90 } },
  })
  y = lastY() + 16

  if (truckExp.length) {
    autoTable(doc, {
      ...base,
      startY: y,
      head: [['TRUCK EXPENSES', 'DATE', { content: 'EXPENSE', styles: R }, { content: 'TRUCK SHARE', styles: R }, { content: 'TRUCK PAYS', styles: R }]],
      body: truckExp.map((l) => [
        l.description,
        short(l.date),
        money(Number(l.total)),
        `${r2(100 - Number(l.share ?? 100))}%`,
        '-' + money(r2(Number(l.total) - Number(l.amount))),
      ]),
      foot: [[{ content: 'Total truck expenses', colSpan: 4, styles: R }, { content: '-' + money(truckExpTotal), styles: R }]],
      columnStyles: { 2: R, 3: R, 4: { halign: 'right', cellWidth: 90 } },
    })
    y = lastY() + 16
  }

  const rows: [string, string, boolean][] = [
    ['Gross revenue', money(gross), false],
    [`Dispatch fee (${fee}%)`, fee ? '-' + money(dispatch) : money(0), false],
    ['Driver pay', '-' + money(driverPay), false],
    ['Truck expenses', truckExpTotal ? '-' + money(truckExpTotal) : money(0), false],
    [`Truck net${st.truck ? ` (truck ${st.truck})` : ''}`, money(net), true],
  ]
  const boxH = rows.length * 20 + 16
  if (y + boxH > H - 60) {
    doc.addPage()
    stripe()
    y = 50
  }
  const bw = 270
  doc.setFillColor(...ROSE)
  doc.roundedRect(W - M - bw, y + 8, bw, boxH, 8, 8, 'F')
  rows.forEach(([k, v, strong], i) => {
    const ry = y + 30 + i * 20
    doc.setFont('helvetica', strong ? 'bold' : 'normal')
    doc.setFontSize(strong ? 10.5 : 9)
    doc.setTextColor(...(strong ? INK : MUTED))
    doc.text(k, W - M - bw + 12, ry)
    doc.setTextColor(...(strong ? BURG : INK))
    doc.setFont('helvetica', 'bold')
    doc.text(v, W - M - 12, ry, { align: 'right' })
  })

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...MUTED)
    doc.text(`${company}  ·  Owner statement ${st.number}${pages > 1 ? `  ·  Page ${i} of ${pages}` : ''}`, W / 2, H - 30, { align: 'center' })
  }
  return doc.output('blob')
}
