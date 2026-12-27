import { useState } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { money } from '../lib/invoicePdf'
import type { BillOfSale, Invoice, Load } from '../lib/types'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { EmailComposer, useScopedLoads } from './loads'
import {
  BillsOfSale,
  InvoiceEditor,
  InvoicePill,
  InvoiceSettingsCard,
  NewBillOfSale,
  fmtInvDay,
  localToday,
  useInvoiceSettings,
  useInvoices,
} from './Invoices'

function useAccounting() {
  const { loads } = useScopedLoads('accounting')
  const { rows: invoices } = useInvoices()
  const { rows: bills } = useLive<BillOfSale>(['bills_of_sale'], () =>
    supabase.from('bills_of_sale').select('*').order('created_at', { ascending: false }),
  )
  const ids = new Set(loads.map((l) => l.id))
  const mine = invoices.filter((i) => ids.has(i.load_id))
  const loadOf = (id: string) => loads.find((l) => l.id === id)
  return { loads, invoices, mine, bills, loadOf }
}

const sum = (xs: Invoice[]) => xs.reduce((a, i) => a + Number(i.total), 0)

/** Whole days past the due date (0 or less = not due yet). */
function daysPastDue(due: string) {
  const [y, m, d] = due.split('-').map(Number)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((today.getTime() - new Date(y, m - 1, d).getTime()) / 86400000)
}

/* ---------------- Factoring ---------------- */
export function Factoring() {
  const { readOnly } = useOffice()
  const settings = useInvoiceSettings()
  const { mine, invoices, bills, loadOf, loads } = useAccounting()
  const [picked, setPicked] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  // Delivered loads that still need an invoice, or whose invoice hasn't been sent
  const invoiced = new Set(mine.filter((i) => i.status !== 'Void').map((i) => i.load_id))
  const notInvoiced = loads.filter((l) => l.status === 'Empty' && !invoiced.has(l.id))
  const drafts = mine.filter((i) => i.status === 'Draft')
  async function invoiceLoad(id: string) {
    setErr(null)
    const { data, error } = await supabase.rpc('create_invoice', { p_load: id })
    if (error) return setErr(errorMessage(error))
    setOpen(data as Invoice)
  }
  const [creating, setCreating] = useState(false)
  const [open, setOpen] = useState<Invoice | null>(null)
  const ready = mine.filter((i) => i.status === 'Sent' && !i.bill_of_sale_id)
  const pickedInv = ready.filter((i) => picked.includes(i.id))
  const month = localToday().slice(0, 7)
  const thisMonth = bills.filter((b) => {
    if (b.status === 'Void') return false
    const d = new Date(b.created_at)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === month
  })
  const pendingBills = bills.filter((b) => b.status === 'Pending')
  const toggle = (id: string) => setPicked((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]))
  const allPicked = ready.length > 0 && ready.every((i) => picked.includes(i.id))

  return (
    <section className="stack">
      <PageHead
        title="Factoring"
        sub={`Pick sent, unpaid invoices and create one bill of sale${settings.factor_name ? ` for ${settings.factor_name}` : ' for your factoring company'}.`}
      />
      <div className="row">
        <div className="card pad" style={{ minWidth: 190 }}>
          <div className="muted small-text">Ready to factor ({ready.length} {ready.length === 1 ? 'invoice' : 'invoices'})</div>
          <b style={{ fontSize: 22 }}>{money(sum(ready))}</b>
        </div>
        <div className="card pad" style={{ minWidth: 190 }}>
          <div className="muted small-text">Escrow held by the factor</div>
          <b style={{ fontSize: 22 }}>{money(bills.filter((b) => b.status !== 'Void').reduce((a, b) => a + Number(b.escrow_amount ?? 0), 0))}</b>
        </div>
        <div className="card pad" style={{ minWidth: 190 }}>
          <div className="muted small-text">Waiting on the factor ({pendingBills.length} {pendingBills.length === 1 ? 'bill' : 'bills'} of sale)</div>
          <b style={{ fontSize: 22 }}>{money(pendingBills.reduce((a, b) => a + Number(b.net_amount ?? b.total), 0))}</b>
        </div>
        <div className="card pad" style={{ minWidth: 190 }}>
          <div className="muted small-text">Factored this month ({thisMonth.length} {thisMonth.length === 1 ? 'bill' : 'bills'} of sale)</div>
          <b style={{ fontSize: 22 }}>{money(thisMonth.reduce((a, b) => a + Number(b.total), 0))}</b>
        </div>
      </div>

      {!readOnly && pickedInv.length > 0 && (
        <div className="card pad row between" style={{ borderColor: 'var(--burg)', borderWidth: 2 }}>
          <b>
            {pickedInv.length} invoice{pickedInv.length > 1 ? 's' : ''} selected · {money(sum(pickedInv))}
          </b>
          <div className="row">
            <button className="small ghost" onClick={() => setPicked([])}>
              Clear
            </button>
            <button className="small primary" onClick={() => setCreating(true)}>
              Create bill of sale
            </button>
          </div>
        </div>
      )}

      {err && <p className="error">{err}</p>}
      {(notInvoiced.length > 0 || drafts.length > 0) && (
        <div className="card pad stack">
          <h3>
            Delivered, not ready to factor yet ({notInvoiced.length + drafts.length})
          </h3>
          <p className="muted small-text">Delivered loads appear here. Invoice them and send the invoice to the broker, then they move to “Ready to factor”.</p>
          <div className="table-wrap">
            <table>
              <tbody>
                {notInvoiced.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <b>{l.load_no}</b> <span className="muted small-text">{l.ref}</span>
                    </td>
                    <td>{l.broker}</td>
                    <td className="small-text">Delivered{l.delivery_date ? ` ${fmtInvDay(l.delivery_date)}` : ''} · no invoice yet</td>
                    <td style={{ textAlign: 'right' }}>
                      {!readOnly && (
                        <button className="small primary" onClick={() => void invoiceLoad(l.id)}>
                          Create invoice
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {drafts.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <b>{loadOf(i.load_id)?.load_no}</b> <span className="muted small-text">{loadOf(i.load_id)?.ref}</span>
                    </td>
                    <td>{i.bill_to_name}</td>
                    <td className="small-text">
                      Invoice {i.number} · draft, not sent · {money(Number(i.total))}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="small" onClick={() => setOpen(i)}>
                        Open and send
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <h3>Ready to factor</h3>
      {ready.length === 0 ? (
        <Empty>No sent, unpaid invoices waiting. Email an invoice (or mark it sent) on the Invoices page first.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 28 }}>
                  {!readOnly && (
                    <input
                      type="checkbox"
                      aria-label="Pick all"
                      checked={allPicked}
                      onChange={() => setPicked(allPicked ? [] : ready.map((i) => i.id))}
                    />
                  )}
                </th>
                <th>Invoice</th>
                <th>Load</th>
                <th>Bill to</th>
                <th>Sent</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {ready.map((i) => (
                <tr key={i.id} className="click" onClick={() => setOpen(i)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    {!readOnly && (
                      <input type="checkbox" aria-label={`Pick ${i.number}`} checked={picked.includes(i.id)} onChange={() => toggle(i.id)} />
                    )}
                  </td>
                  <td>
                    <b>{i.number}</b>
                    {i.factor_note && <div className="small-text" style={{ color: 'var(--warn)' }}>{i.factor_note}</div>}
                  </td>
                  <td className="nowrap">
                    {loadOf(i.load_id)?.load_no} <span className="muted small-text">{loadOf(i.load_id)?.ref}</span>
                  </td>
                  <td>{i.bill_to_name}</td>
                  <td className="small-text nowrap">{i.sent_at ? new Date(i.sent_at).toLocaleDateString() : ''}</td>
                  <td style={{ textAlign: 'right' }}>{money(Number(i.total))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {bills.length > 0 ? <BillsOfSale bills={bills} invoices={invoices} loadOf={loadOf} /> : null}

      {creating && (
        <NewBillOfSale
          invoices={pickedInv}
          loadOf={loadOf}
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false)
            setPicked([])
          }}
        />
      )}
      {open && loadOf(open.load_id) && (
        <InvoiceEditor invoice={open} load={loadOf(open.load_id)!} onClose={() => setOpen(null)} onReplace={setOpen} />
      )}
    </section>
  )
}

/* ---------------- Collections ---------------- */
const BUCKETS: [string, (d: number) => boolean][] = [
  ['Not due yet', (d) => d <= 0],
  ['1–30 days late', (d) => d >= 1 && d <= 30],
  ['31–60 days late', (d) => d >= 31 && d <= 60],
  ['61–90 days late', (d) => d >= 61 && d <= 90],
  ['Over 90 days late', (d) => d > 90],
]

export function Collections() {
  const { readOnly, canBill } = useOffice()
  const settings = useInvoiceSettings()
  const { mine, loadOf } = useAccounting()
  const [withFactored, setWithFactored] = useState(false)
  const [open, setOpen] = useState<Invoice | null>(null)
  const [remind, setRemind] = useState<Invoice | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const unpaid = mine.filter((i) => i.status === 'Sent' && (withFactored || !i.bill_of_sale_id))
  const byBroker = new Map<string, Invoice[]>()
  for (const i of unpaid) {
    const k = i.bill_to_name?.trim() || 'No broker name'
    byBroker.set(k, [...(byBroker.get(k) ?? []), i])
  }
  const brokers = [...byBroker.entries()].sort((a, b) => sum(b[1]) - sum(a[1]))
  const bucketTotal = (xs: Invoice[], test: (d: number) => boolean) => sum(xs.filter((i) => test(daysPastDue(i.due_date))))

  async function markPaid(i: Invoice) {
    setErr(null)
    const { error } = await supabase.from('invoices').update({ status: 'Paid' }).eq('id', i.id)
    if (error) setErr(errorMessage(error))
  }

  return (
    <section className="stack">
      <PageHead title="Collections" sub="Unpaid invoices by broker and how late they are. Send a reminder or mark them paid." />
      <div className="row">
        {BUCKETS.map(([label, test], n) => (
          <div key={label} className="card pad" style={{ minWidth: 150, flex: 1 }}>
            <div className="muted small-text">{label}</div>
            <b style={{ fontSize: 19, color: n >= 2 && bucketTotal(unpaid, test) > 0 ? 'var(--danger)' : undefined }}>
              {money(bucketTotal(unpaid, test))}
            </b>
          </div>
        ))}
      </div>
      <div className="row between">
        <b>Total unpaid: {money(sum(unpaid))}</b>
        <label className="check">
          <input type="checkbox" checked={withFactored} onChange={(e) => setWithFactored(e.target.checked)} />
          Include factored invoices (your factoring company collects those)
        </label>
      </div>
      {err && <p className="error">{err}</p>}
      {brokers.length === 0 ? (
        <Empty>Nothing to collect right now.</Empty>
      ) : (
        brokers.map(([broker, xs]) => (
          <div key={broker} className="card">
            <div className="pad row between">
              <b>{broker}</b>
              <span>
                {xs.length} invoice{xs.length > 1 ? 's' : ''} · <b>{money(sum(xs))}</b>
              </span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Load</th>
                    <th>Due</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {xs
                    .slice()
                    .sort((a, b) => a.due_date.localeCompare(b.due_date))
                    .map((i) => {
                      const late = daysPastDue(i.due_date)
                      const l = loadOf(i.load_id)
                      const can = !readOnly && !!l && canBill(l.dispatcher_id)
                      return (
                        <tr key={i.id}>
                          <td>
                            <button className="link" onClick={() => setOpen(i)}>
                              <b>{i.number}</b>
                            </button>
                          </td>
                          <td className="nowrap">{l?.load_no}</td>
                          <td className="nowrap small-text">
                            {fmtInvDay(i.due_date)}
                            <div className={late > 0 ? 'error' : 'muted'}>{late > 0 ? `${late} days late` : late === 0 ? 'Due today' : `In ${-late} days`}</div>
                          </td>
                          <td>
                            <InvoicePill inv={i} />
                            {i.bill_of_sale_id && <div className="muted small-text">Factored</div>}
                          </td>
                          <td style={{ textAlign: 'right' }}>{money(Number(i.total))}</td>
                          <td className="nowrap" style={{ textAlign: 'right' }}>
                            {can && !i.bill_of_sale_id && (
                              <button className="small" onClick={() => setRemind(i)}>
                                Send reminder
                              </button>
                            )}{' '}
                            {can && (
                              <button className="small primary" onClick={() => void markPaid(i)}>
                                Mark paid
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}
      {open && loadOf(open.load_id) && (
        <InvoiceEditor invoice={open} load={loadOf(open.load_id)!} onClose={() => setOpen(null)} onReplace={setOpen} />
      )}
      {remind && loadOf(remind.load_id) && (
        <ReminderEmail invoice={remind} load={loadOf(remind.load_id)!} company={settings.company_name} onClose={() => setRemind(null)} />
      )}
    </section>
  )
}

function ReminderEmail({ invoice: i, load, company, onClose }: { invoice: Invoice; load: Load; company: string | null; onClose: () => void }) {
  const { me } = useOffice()
  const { rows: docs } = useLive<{ id: string; doc_type: string; created_at: string }>(['load_docs'], () =>
    supabase.from('load_docs').select('id,doc_type,created_at').eq('load_id', load.id).order('created_at', { ascending: false }),
    [load.id],
  )
  const invoiceDoc = docs.find((d) => d.doc_type === 'Invoice')
  const late = daysPastDue(i.due_date)
  return (
    <Modal title={`Payment reminder for ${i.number}`} onClose={onClose} wide>
      <EmailComposer
        key={invoiceDoc?.id ?? 'none'}
        load={{ ...load, broker_email: i.bill_to_email || load.broker_email }}
        thread={[]}
        preset={{
          subject: `Payment reminder: invoice ${i.number} for load ${load.load_no}${load.ref ? ` (ref ${load.ref})` : ''}`,
          body: `Hello,\n\nThis is a friendly reminder that invoice ${i.number} for ${money(Number(i.total))} was due ${fmtInvDay(i.due_date)}${late > 0 ? ` (${late} days ago)` : ''}. A copy is attached.\n\nPlease let us know when payment is scheduled.\n\nThank you,\n${me.name}\n${company ?? ''}`.trim(),
          docIds: invoiceDoc ? [invoiceDoc.id] : [],
        }}
        onDone={onClose}
      />
    </Modal>
  )
}

/* ---------------- Invoice settings (same card as in Settings) ---------------- */
export function AccountingSettings() {
  return (
    <section className="stack">
      <PageHead title="Invoice settings" sub="Company details, layout, payment terms, numbering and factoring company. Also in Settings." />
      <InvoiceSettingsCard />
    </section>
  )
}
