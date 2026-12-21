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
}

/** Build the invoice PDF in the browser. Layout uses the carrier's own settings. */
export async function invoicePdf(inv: Invoice, load: Load, s: Omit<InvoiceSettings, 'org_id'>, carrierName: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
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
