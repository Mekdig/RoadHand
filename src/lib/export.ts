// PDF libraries are loaded only when someone downloads or scans, to keep the app fast
const loadPdf = () => Promise.all([import('jspdf'), import('jspdf-autotable')])

export interface Sheet {
  name: string
  head: string[]
  rows: (string | number | null | undefined)[][]
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** CSV opens in Excel, Numbers and Google Sheets. */
export function downloadCsv(sheet: Sheet, filename: string) {
  const cell = (v: unknown) => '"' + String(v ?? '').replace(/"/g, '""') + '"'
  const text = [sheet.head, ...sheet.rows].map((r) => r.map(cell).join(',')).join('\r\n')
  download(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }), filename)
}

export async function downloadPdf(title: string, sheets: Sheet[], filename: string) {
  const [{ jsPDF }, { default: autoTable }] = await loadPdf()
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' })
  doc.setFillColor(122, 20, 40)
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 6, 'F')
  doc.setFontSize(16)
  doc.text(title, 40, 42)
  doc.setFontSize(9)
  doc.setTextColor(110)
  doc.text('RoadHand · generated ' + new Date().toLocaleString(), 40, 58)
  doc.setTextColor(0)
  let y = 76
  for (const s of sheets) {
    doc.setFontSize(12)
    doc.text(s.name, 40, y)
    autoTable(doc, {
      startY: y + 8,
      head: [s.head],
      body: s.rows.map((r) => r.map((c) => (c == null ? '' : String(c)))),
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [122, 20, 40] },
      margin: { left: 40, right: 40 },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 28
  }
  download(doc.output('blob'), filename)
}

/** Combine photos (e.g. a scanned BOL) into one PDF, one page per photo, downscaled for upload. */
export async function imagesToPdf(files: File[]): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const pw = doc.internal.pageSize.getWidth()
  const ph = doc.internal.pageSize.getHeight()
  for (let i = 0; i < files.length; i++) {
    const img = await loadImage(files[i])
    const max = 1800
    const scale = Math.min(1, max / Math.max(img.width, img.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.width * scale)
    canvas.height = Math.round(img.height * scale)
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.82)
    const fit = Math.min((pw - 36) / canvas.width, (ph - 36) / canvas.height)
    const w = canvas.width * fit
    const h = canvas.height * fit
    if (i > 0) doc.addPage()
    doc.addImage(data, 'JPEG', (pw - w) / 2, (ph - h) / 2, w, h)
  }
  return doc.output('blob')
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => reject(new Error('Could not read ' + file.name))
    img.src = url
  })
}
