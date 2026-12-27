import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { openDoc, uploadLoadDoc } from '../lib/docs'
import { DEFAULT_SETTINGS, LAYOUTS, billOfSalePdf, invoicePdf, money, saveBlob } from '../lib/invoicePdf'
import type { BillOfSale, DriverRequest, Invoice, InvoiceLine, InvoiceSettings, InvoiceStatus, Load, LoadDoc } from '../lib/types'
import { useAuth } from '../auth/AuthProvider'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'
import { EmailComposer, useScopedLoads } from './loads'

const QUICK_LINES = ['Linehaul', 'Fuel surcharge', 'Detention', 'Layover', 'Lumper', 'TONU', 'Other']
/** Charge names shown on the invoice: just the name, no extra details */
const CHARGES = QUICK_LINES.filter((q) => q !== 'Other')

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const fmtDay = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
export const isOverdue = (i: Invoice) => i.status === 'Sent' && i.due_date < today()

export function useInvoices() {
  return useLive<Invoice>(['invoices'], () => supabase.from('invoices').select('*').order('created_at', { ascending: false }))
}

export function useInvoiceSettings() {
  const { me } = useOffice()
  const { rows } = useLive<InvoiceSettings>(['invoice_settings'], () =>
    supabase.from('invoice_settings').select('*').eq('org_id', me.org_id),
  )
  return { ...DEFAULT_SETTINGS, ...(rows[0] ?? {}) } as Omit<InvoiceSettings, 'org_id'>
}

export const fmtInvDay = fmtDay
export { today as localToday }

export function InvoicePill({ inv }: { inv: Invoice }) {
  const cls = inv.status === 'Paid' ? 'pill ok' : inv.status === 'Void' ? 'pill' : isOverdue(inv) ? 'pill bad' : inv.status === 'Sent' ? 'pill warn' : 'pill burg'
  return <span className={cls}>{isOverdue(inv) ? 'Overdue' : inv.status === 'Sent' ? 'Sent, unpaid' : inv.status}</span>
}

/* ---------------- Invoices page ---------------- */
type Filter = 'All' | 'Draft' | 'Unpaid' | 'Overdue' | 'Paid' | 'Void'

export function Invoices() {
  const { readOnly } = useOffice()
  const { loads } = useScopedLoads('accounting')
  const { rows: invoices } = useInvoices()
  const [filter, setFilter] = useState<Filter>('All')
  const [open, setOpen] = useState<Invoice | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const { rows: bills } = useLive<BillOfSale>(['bills_of_sale'], () =>
    supabase.from('bills_of_sale').select('*').order('created_at', { ascending: false }))
  const loadIds = new Set(loads.map((l) => l.id))
  const mine = invoices.filter((i) => loadIds.has(i.load_id))
  const active = new Set(mine.filter((i) => i.status !== 'Void').map((i) => i.load_id))
  const ready = loads.filter((l) => l.status === 'Empty' && !active.has(l.id))
  const loadOf = (id: string) => loads.find((l) => l.id === id)
  const sum = (xs: Invoice[]) => xs.reduce((a, i) => a + Number(i.total), 0)
  const unpaid = mine.filter((i) => i.status === 'Sent')
  const overdue = unpaid.filter(isOverdue)
  const month = today().slice(0, 7)
  const localMonth = (ts: string) => {
    const t = new Date(ts)
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`
  }
  const paidMonth = mine.filter((i) => i.status === 'Paid' && !!i.paid_at && localMonth(i.paid_at) === month)
  const shown = mine.filter((i) =>
    filter === 'All' ? i.status !== 'Void'
      : filter === 'Unpaid' ? i.status === 'Sent'
        : filter === 'Overdue' ? isOverdue(i)
          : i.status === filter,
  )

  async function create(l: Load) {
    setErr(null)
    const { data, error } = await supabase.rpc('create_invoice', { p_load: l.id })
    if (error) return setErr(errorMessage(error))
    setOpen(data as Invoice)
  }
  const billOf = (id: string | null) => bills.find((x) => x.id === id)

  return (
    <section className="stack">
      <PageHead title="Invoices" sub="Bill brokers for delivered loads, email the invoice with the paperwork, and track payment." />
      <div className="row">
        <div className="card pad" style={{ minWidth: 170 }}>
          <div className="muted small-text">Unpaid ({unpaid.length})</div>
          <b style={{ fontSize: 22 }}>{money(sum(unpaid))}</b>
        </div>
        <div className="card pad" style={{ minWidth: 170 }}>
          <div className="muted small-text">Overdue ({overdue.length})</div>
          <b style={{ fontSize: 22, color: overdue.length ? 'var(--danger)' : undefined }}>{money(sum(overdue))}</b>
        </div>
        <div className="card pad" style={{ minWidth: 170 }}>
          <div className="muted small-text">Paid this month ({paidMonth.length})</div>
          <b style={{ fontSize: 22 }}>{money(sum(paidMonth))}</b>
        </div>
      </div>
      {err && <p className="error">{err}</p>}

      {ready.length > 0 && (
        <div className="card pad stack">
          <h3>Ready to invoice ({ready.length})</h3>
          <p className="muted small-text">Delivered loads that don't have an invoice yet.</p>
          <div className="table-wrap">
            <table>
              <tbody>
                {ready.map((l) => (
                  <tr key={l.id}>
                    <td className="nowrap">
                      <b>{l.load_no}</b> <span className="muted small-text">{l.ref}</span>
                    </td>
                    <td>{l.broker || <span className="muted">No broker</span>}</td>
                    <td className="small-text">{l.delivery_date ? fmtDay(l.delivery_date) : ''}</td>
                    <td style={{ textAlign: 'right' }}>
                      {!readOnly && (
                        <button className="small primary" onClick={() => void create(l)}>
                          Create invoice
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="row">
        {(['All', 'Draft', 'Unpaid', 'Overdue', 'Paid', 'Void'] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? 'small primary' : 'small'} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <Empty>No invoices in this view.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Load</th>
                <th>Bill to</th>
                <th>Date</th>
                <th>Due</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.id} className="click" onClick={() => setOpen(i)}>
                  <td className="nowrap">
                    <b>{i.number}</b>
                  </td>
                  <td className="nowrap">{loadOf(i.load_id)?.load_no}</td>
                  <td>{i.bill_to_name}</td>
                  <td className="nowrap small-text">{fmtDay(i.issue_date)}</td>
                  <td className="nowrap small-text">{fmtDay(i.due_date)}</td>
                  <td className="nowrap" style={{ textAlign: 'right' }}>
                    {money(Number(i.total))}
                  </td>
                  <td>
                    <InvoicePill inv={i} />
                    {i.bill_of_sale_id && (
                      <div className="muted small-text">On {billOf(i.bill_of_sale_id)?.number ?? 'bill of sale'}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && loadOf(open.load_id) && (
        <InvoiceEditor invoice={open} load={loadOf(open.load_id)!} onClose={() => setOpen(null)} onReplace={setOpen} />
      )}
    </section>
  )
}

/* ---------------- Bills of sale (factoring) ---------------- */
function useBosPdf() {
  const settings = useInvoiceSettings()
  const { org } = useAuth()
  return async (b: BillOfSale, invs: Invoice[], loadOf: (id: string) => Load | undefined) => {
    const rows = invs
      .slice()
      .sort((a, c) => a.number.localeCompare(c.number, undefined, { numeric: true }))
      .map((inv) => ({ inv, load: loadOf(inv.load_id) }))
    saveBlob(await billOfSalePdf(b, rows, settings, org?.name ?? ''), `Bill of Sale ${b.number}.pdf`)
  }
}

/* ---------------- Factoring fees on a bill of sale ---------------- */
interface FeeDraft {
  reference: string
  disbursement: string
  flat: string
  feePct: string
  escrowPct: string
}
const numOr0 = (t: string) => (t.trim() === '' ? 0 : Number(t))
function feeCalc(total: number, d: FeeDraft) {
  const r2 = (n: number) => Math.round(n * 100) / 100
  const flat = r2(numOr0(d.flat))
  const fee = r2((total * numOr0(d.feePct)) / 100)
  const escrow = r2((total * numOr0(d.escrowPct)) / 100)
  return { flat, fee, escrow, net: r2(total - flat - fee - escrow) }
}
function feeError(d: FeeDraft) {
  const f = numOr0(d.flat)
  const p = numOr0(d.feePct)
  const e = numOr0(d.escrowPct)
  if (![f, p, e].every(Number.isFinite) || f < 0 || p < 0 || e < 0) return 'Fees must be numbers, 0 or more.'
  if (p > 100 || e > 100) return 'Percentages can be 100 at most.'
  return null
}
const feeArgs = (id: string, d: FeeDraft) => ({
  p_bos: id,
  p_reference: d.reference,
  p_disbursement: d.disbursement,
  p_flat: numOr0(d.flat),
  p_fee_pct: numOr0(d.feePct),
  p_escrow_pct: numOr0(d.escrowPct),
})

function FeeFields({
  value: d,
  onChange,
  options,
  disabled,
}: {
  value: FeeDraft
  onChange: (d: FeeDraft) => void
  options: { name: string; fee: number }[]
  disabled?: boolean
}) {
  const set = (p: Partial<FeeDraft>) => onChange({ ...d, ...p })
  const names = options.map((o) => o.name)
  return (
    <div className="grid3">
      <label>
        Reference #
        <input disabled={disabled} maxLength={60} placeholder="Optional" value={d.reference} onChange={(e) => set({ reference: e.target.value })} />
      </label>
      <label>
        Disbursement of funds
        <select
          disabled={disabled}
          value={d.disbursement}
          onChange={(e) => {
            const o = options.find((x) => x.name === e.target.value)
            set({ disbursement: e.target.value, ...(o ? { flat: String(o.fee) } : {}) })
          }}
        >
          <option value="">—</option>
          {options.map((o) => (
            <option key={o.name} value={o.name}>
              {o.name} {money(o.fee)}
            </option>
          ))}
          {d.disbursement && !names.includes(d.disbursement) && <option value={d.disbursement}>{d.disbursement}</option>}
        </select>
      </label>
      <label>
        Disbursement fee ($)
        <input disabled={disabled} inputMode="decimal" value={d.flat} onChange={(e) => set({ flat: e.target.value })} />
      </label>
      <label>
        Factoring fee (%)
        <input disabled={disabled} inputMode="decimal" value={d.feePct} onChange={(e) => set({ feePct: e.target.value })} />
      </label>
      <label>
        Escrow / reserve (%)
        <input disabled={disabled} inputMode="decimal" value={d.escrowPct} onChange={(e) => set({ escrowPct: e.target.value })} />
      </label>
    </div>
  )
}

function FeeSummary({ total, d }: { total: number; d: FeeDraft }) {
  const c = feeCalc(total, d)
  const row = (k: string, v: string, strong = false) => (
    <div className="row between">
      <span className={strong ? '' : 'muted'}>{strong ? <b>{k}</b> : k}</span>
      {strong ? <b style={{ fontSize: 20, color: 'var(--burg)' }}>{v}</b> : <span>{v}</span>}
    </div>
  )
  return (
    <div className="card pad" style={{ marginLeft: 'auto', minWidth: 300 }}>
      {row('Total', money(total))}
      {row(`Disbursement fee${d.disbursement ? ` (${d.disbursement})` : ''}`, `${c.flat ? '−' : ''}${money(c.flat)}`)}
      {row(`Factoring fee (${numOr0(d.feePct) || 0}%)`, `${c.fee ? '−' : ''}${money(c.fee)}`)}
      {row(`Escrow (${numOr0(d.escrowPct) || 0}%)`, `${c.escrow ? '−' : ''}${money(c.escrow)}`)}
      <div style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 6 }}>{row('Expected deposit', money(c.net), true)}</div>
    </div>
  )
}

export function NewBillOfSale({
  invoices,
  loadOf,
  onClose,
  onDone,
}: {
  invoices: Invoice[]
  loadOf: (id: string) => Load | undefined
  onClose: () => void
  onDone: () => void
}) {
  const settings = useInvoiceSettings()
  const makePdf = useBosPdf()
  const [factor, setFactor] = useState(settings.factor_name ?? '')
  const savedFactor = settings.factor_name
  useEffect(() => {
    // Settings load a moment after the dialog opens: fill the saved factoring company if nothing was typed
    if (savedFactor) setFactor((f) => f || savedFactor)
  }, [savedFactor])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const total = invoices.reduce((a, i) => a + Number(i.total), 0)
  // Fees start from the carrier's defaults (Invoice settings) until changed here
  const first = settings.disbursements[0]
  const [fees, setFees] = useState<FeeDraft | null>(null)
  const feeValue: FeeDraft = fees ?? {
    reference: '',
    disbursement: first?.name ?? '',
    flat: String(first?.fee ?? 0),
    feePct: String(Number(settings.factor_fee_pct) || 0),
    escrowPct: String(Number(settings.escrow_pct) || 0),
  }
  async function create(e: FormEvent) {
    e.preventDefault()
    const fe = feeError(feeValue)
    if (fe) return setErr(fe)
    setBusy(true)
    setErr(null)
    const { data, error } = await supabase.rpc('create_bill_of_sale', { p_invoices: invoices.map((i) => i.id), p_factor: factor })
    if (error) {
      setBusy(false)
      return setErr(errorMessage(error))
    }
    let bos = data as BillOfSale
    const set = await supabase.rpc('bos_set_fees', feeArgs(bos.id, feeValue))
    if (set.error) setErr(`Bill of sale created, but the fees weren't saved: ${errorMessage(set.error)}`)
    else bos = set.data as BillOfSale
    try {
      await makePdf(bos, invoices, loadOf)
    } catch (e2) {
      setErr(errorMessage(e2))
    }
    setBusy(false)
    onDone()
  }
  return (
    <Modal title="Create bill of sale" onClose={onClose} wide>
      <form className="stack" onSubmit={create}>
        <p>
          <b>{invoices.length}</b> invoice{invoices.length > 1 ? 's' : ''} totaling <b>{money(total)}</b>:{' '}
          <span className="muted">{invoices.map((i) => i.number).join(', ')}</span>
        </p>
        <label>
          Factoring company (sold to)
          <input required maxLength={120} placeholder="e.g. RTS Financial" value={factor} onChange={(e) => setFactor(e.target.value)} />
        </label>
        <FeeFields value={feeValue} onChange={setFees} options={settings.disbursements} />
        <FeeSummary total={total} d={feeValue} />
        <p className="muted small-text">
          Creates the next bill of sale number and downloads the PDF with your company header, every invoice and the total.
          These invoices can't go on another bill of sale. Check the wording with your factoring company; some require their own form.
        </p>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create and download PDF'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function BosPill({ b }: { b: BillOfSale }) {
  const cls = b.status === 'Paid' ? 'pill ok' : b.status === 'Void' ? 'pill' : 'pill warn'
  return <span className={cls}>{b.status === 'Pending' ? 'Pending payment' : b.status}</span>
}

type BosFilter = 'Pending' | 'Paid' | 'Void' | 'All'

export function BillsOfSale({
  bills,
  invoices,
  loadOf,
}: {
  bills: BillOfSale[]
  invoices: Invoice[]
  loadOf: (id: string) => Load | undefined
}) {
  const { readOnly } = useOffice()
  const makePdf = useBosPdf()
  const [filter, setFilter] = useState<BosFilter>('Pending')
  const [openId, setOpenId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const shown = bills.filter((b) => filter === 'All' || b.status === filter)
  const count = (st: BosFilter) => bills.filter((b) => st === 'All' || b.status === st).length
  const open = bills.find((b) => b.id === openId)

  async function markPaid(b: BillOfSale) {
    if (!confirm(`Mark ${b.number} paid? Its ${b.invoice_count} unpaid invoice(s) will be marked paid too.`)) return
    setErr(null)
    const { error } = await supabase.rpc('bos_set_status', { p_bos: b.id, p_status: 'Paid' })
    if (error) setErr(errorMessage(error))
  }

  return (
    <div className="stack">
      <div className="row between">
        <h3>Bills of sale</h3>
        <div className="row">
          {(['Pending', 'Paid', 'Void', 'All'] as BosFilter[]).map((f) => (
            <button key={f} className={filter === f ? 'small primary' : 'small'} onClick={() => setFilter(f)}>
              {f === 'Pending' ? 'Pending payment' : f} ({count(f)})
            </button>
          ))}
        </div>
      </div>
      {err && <p className="error">{err}</p>}
      {shown.length === 0 ? (
        <Empty>No bills of sale here.</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Number</th>
                <th>Sold to</th>
                <th>Date</th>
                <th>Invoices</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'right' }}>Expected deposit</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => (
                <tr key={b.id} className="click" onClick={() => setOpenId(b.id)}>
                  <td>
                    <b>{b.number}</b>
                    {b.reference && <span className="muted small-text"> · ref {b.reference}</span>}
                    {b.notes && <div className="muted small-text">{b.notes}</div>}
                  </td>
                  <td>{b.factor_name}</td>
                  <td className="small-text nowrap">{new Date(b.created_at).toLocaleDateString()}</td>
                  <td>{b.invoice_count}</td>
                  <td style={{ textAlign: 'right' }}>{money(Number(b.total))}</td>
                  <td style={{ textAlign: 'right' }}>
                    {b.status === 'Void' ? '—' : money(Number(b.net_amount ?? b.total))}
                    {b.status !== 'Void' && b.net_amount != null && Number(b.total) !== Number(b.net_amount) && (
                      <div className="muted small-text">fees {money(Number(b.total) - Number(b.net_amount))}</div>
                    )}
                  </td>
                  <td>
                    <BosPill b={b} />
                    {b.paid_at && <div className="muted small-text">{new Date(b.paid_at).toLocaleDateString()}</div>}
                  </td>
                  <td className="nowrap" style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                    <button className="small" onClick={() => setOpenId(b.id)}>
                      View
                    </button>{' '}
                    {!readOnly && b.status === 'Pending' && b.invoice_count > 0 && (
                      <button className="small primary" onClick={() => void markPaid(b)}>
                        Mark paid
                      </button>
                    )}{' '}
                    {b.status !== 'Void' && (
                      <button
                        className="small"
                        onClick={() =>
                          void makePdf(b, invoices.filter((i) => i.bill_of_sale_id === b.id), loadOf).catch((e) => setErr(errorMessage(e)))
                        }
                      >
                        PDF
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <BosDetail bos={open} bills={bills} invoices={invoices} loadOf={loadOf} onClose={() => setOpenId(null)} />}
    </div>
  )
}

const REMOVE_REASONS = ['Held by factoring company', 'Denied by factoring company', 'Paperwork missing', 'Other']

function BosDetail({
  bos: b,
  bills,
  invoices,
  loadOf,
  onClose,
}: {
  bos: BillOfSale
  bills: BillOfSale[]
  invoices: Invoice[]
  loadOf: (id: string) => Load | undefined
  onClose: () => void
}) {
  const { readOnly } = useOffice()
  const makePdf = useBosPdf()
  const [factor, setFactor] = useState(b.factor_name)
  const [notes, setNotes] = useState(b.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [removing, setRemoving] = useState<Invoice | null>(null)
  const settings = useInvoiceSettings()
  const feeOf = (x: BillOfSale): FeeDraft => ({
    reference: x.reference ?? '',
    disbursement: x.disbursement ?? '',
    flat: String(Number(x.flat_fee)),
    feePct: String(Number(x.fee_pct)),
    escrowPct: String(Number(x.escrow_pct)),
  })
  const [fees, setFees] = useState<FeeDraft>(() => feeOf(b))
  const feesEdited = JSON.stringify(feeArgs(b.id, fees)) !== JSON.stringify(feeArgs(b.id, feeOf(b)))
  const [q, setQ] = useState('')
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({})
  async function saveNote(i: Invoice) {
    const v = notesDraft[i.id]
    if (v === undefined || v.trim() === (i.bos_note ?? '')) return
    await run(() => supabase.rpc('bos_note', { p_invoice: i.id, p_note: v }), `Note saved on ${i.number}.`)
  }
  const [reason, setReason] = useState(REMOVE_REASONS[0])
  const [otherReason, setOtherReason] = useState('')
  const all = invoices
    .filter((i) => i.bill_of_sale_id === b.id)
    .sort((a, c) => a.number.localeCompare(c.number, undefined, { numeric: true }))
  const qq = q.trim().toLowerCase()
  const rows = qq
    ? all.filter((i) => [i.number, loadOf(i.load_id)?.load_no, loadOf(i.load_id)?.ref, i.bill_to_name].some((x) => x?.toLowerCase().includes(qq)))
    : all
  const paid = all.filter((i) => i.status === 'Paid')
  const targets = bills.filter((x) => x.id !== b.id && x.status === 'Pending')
  const live = b.status !== 'Void' && !readOnly
  const edited = factor.trim() !== b.factor_name || (notes.trim() || null) !== (b.notes ?? null)

  async function run(fn: () => PromiseLike<{ error: unknown }>, done?: string) {
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { error } = await fn()
    setBusy(false)
    if (error) setErr(errorMessage(error))
    else if (done) setMsg(done)
  }
  const setStatus = (st: 'Pending' | 'Paid' | 'Void', done: string) =>
    run(() => supabase.rpc('bos_set_status', { p_bos: b.id, p_status: st }), done)
  const setInvoice = (i: Invoice, status: 'Paid' | 'Sent') =>
    run(() => supabase.from('invoices').update({ status }).eq('id', i.id), `${i.number} marked ${status === 'Paid' ? 'paid' : 'unpaid'}.`)
  const move = (i: Invoice, target: string) => {
    const t = bills.find((x) => x.id === target)
    return run(() => supabase.rpc('bos_move_invoice', { p_invoice: i.id, p_target: target }), `${i.number} moved to ${t?.number}.`)
  }
  async function confirmRemove() {
    if (!removing) return
    const why = reason === 'Other' ? otherReason.trim() || 'Removed' : reason
    await run(
      () => supabase.rpc('bos_remove_invoice', { p_invoice: removing.id, p_reason: why }),
      `${removing.number} is back in "Ready to factor" so it can go on your next bill of sale.`,
    )
    setRemoving(null)
  }

  return (
    <Modal title={`Bill of sale ${b.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between">
          <div className="row">
            <BosPill b={b} />
            <span className="muted small-text">
              Created {new Date(b.created_at).toLocaleDateString()}
              {b.paid_at ? ` · paid ${new Date(b.paid_at).toLocaleDateString()}` : ''}
            </span>
          </div>
          <span>
            {b.invoice_count} invoice{b.invoice_count === 1 ? '' : 's'} · <b style={{ fontSize: 18 }}>{money(Number(b.total))}</b>
          </span>
        </div>

        <div className="grid2">
          <label>
            Sold to (factoring company)
            <input disabled={!live} maxLength={120} value={factor} onChange={(e) => setFactor(e.target.value)} />
          </label>
          <label>
            Notes
            <input disabled={!live} maxLength={500} placeholder="e.g. Funded 3 of 4, 1 held for POD" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        {live && edited && (
          <div>
            <button className="small" disabled={busy} onClick={() => void run(() => supabase.rpc('bos_update', { p_bos: b.id, p_factor: factor, p_notes: notes }), 'Saved.')}>
              Save changes
            </button>
          </div>
        )}

        {b.status !== 'Void' && (
          <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div className="stack" style={{ flex: '1 1 420px' }}>
              <FeeFields value={fees} onChange={setFees} options={settings.disbursements} disabled={!live} />
              {live && feesEdited && (
                <div>
                  <button
                    className="small primary"
                    disabled={busy}
                    onClick={() => {
                      const fe = feeError(fees)
                      if (fe) return setErr(fe)
                      void run(() => supabase.rpc('bos_set_fees', feeArgs(b.id, fees)), 'Fees saved.')
                    }}
                  >
                    Save fees
                  </button>
                </div>
              )}
            </div>
            <FeeSummary total={Number(b.total)} d={fees} />
          </div>
        )}

        {all.length > 3 && (
          <input aria-label="Search by load number" placeholder="Search by load #, invoice # or broker" value={q} onChange={(e) => setQ(e.target.value)} />
        )}
        {all.length === 0 ? (
          <Empty>{b.status === 'Void' ? 'This bill of sale was voided; its invoices went back to Ready to factor.' : 'No invoices left on this bill of sale.'}</Empty>
        ) : rows.length === 0 ? (
          <Empty>No load matches “{q}”.</Empty>
        ) : (
          <div className="card table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Load</th>
                  <th>Broker</th>
                  <th>Delivered</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>Notes</th>
                  <th>Status</th>
                  {live && <th></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const l = loadOf(i.load_id)
                  return (
                    <tr key={i.id}>
                      <td className="nowrap">
                        <b>{l?.load_no}</b>
                        <div className="muted small-text">
                          {i.number}
                          {l?.ref ? ` · ${l.ref}` : ''}
                        </div>
                        {i.factor_note && <div className="muted small-text">{i.factor_note}</div>}
                      </td>
                      <td>{i.bill_to_name}</td>
                      <td className="nowrap small-text">{l?.delivery_date ? fmtDay(l.delivery_date) : ''}</td>
                      <td style={{ textAlign: 'right' }}>{money(Number(i.total))}</td>
                      <td style={{ minWidth: 160 }}>
                        {live ? (
                          <input
                            aria-label={`Note for ${l?.load_no ?? i.number}`}
                            maxLength={200}
                            placeholder="Add a note"
                            value={notesDraft[i.id] ?? i.bos_note ?? ''}
                            onChange={(e) => setNotesDraft((x) => ({ ...x, [i.id]: e.target.value }))}
                            onBlur={() => void saveNote(i)}
                            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                          />
                        ) : (
                          <span className="small-text">{i.bos_note}</span>
                        )}
                      </td>
                      <td>
                        <span className={i.status === 'Paid' ? 'pill ok' : 'pill warn'}>{i.status === 'Paid' ? 'Paid' : 'Pending'}</span>
                      </td>
                      {live && (
                        <td className="nowrap" style={{ textAlign: 'right' }}>
                          {i.status === 'Paid' ? (
                            <button className="small" disabled={busy} onClick={() => void setInvoice(i, 'Sent')}>
                              Undo paid
                            </button>
                          ) : (
                            <>
                              <button className="small primary" disabled={busy} onClick={() => void setInvoice(i, 'Paid')}>
                                Mark paid
                              </button>{' '}
                              <button className="small" disabled={busy} onClick={() => setRemoving(i)}>
                                Remove
                              </button>{' '}
                              {targets.length > 0 && (
                                <select
                                  aria-label={`Move ${i.number} to`}
                                  className="small"
                                  style={{ width: 'auto' }}
                                  value=""
                                  disabled={busy}
                                  onChange={(e) => e.target.value && void move(i, e.target.value)}
                                >
                                  <option value="">Move to…</option>
                                  {targets.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.number}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {removing && (
          <div className="card pad stack" style={{ borderColor: 'var(--burg)' }}>
            <b>
              Remove {removing.number} ({money(Number(removing.total))}) from {b.number}?
            </b>
            <p className="muted small-text">It goes back to "Ready to factor" with this note, so you can add it to your next bill of sale.</p>
            <div className="grid2">
              <label>
                Reason
                <select value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REMOVE_REASONS.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
              {reason === 'Other' && (
                <label>
                  Describe it
                  <input maxLength={120} value={otherReason} onChange={(e) => setOtherReason(e.target.value)} />
                </label>
              )}
            </div>
            <div className="actions">
              <button className="ghost" onClick={() => setRemoving(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy} onClick={() => void confirmRemove()}>
                Remove from {b.number}
              </button>
            </div>
          </div>
        )}

        {b.status === 'Pending' && all.length > 0 && paid.length === all.length && live && (
          <p className="notice">Every invoice on it is paid. Mark the bill of sale paid to close it.</p>
        )}
        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}

        <div className="actions" style={{ flexWrap: 'wrap' }}>
          {b.status !== 'Void' && (
            <button className="ghost" onClick={() => void makePdf(b, all, loadOf).catch((e) => setErr(errorMessage(e)))}>
              Download PDF
            </button>
          )}
          {live && b.status === 'Pending' && paid.length === 0 && (
            <button
              className="ghost danger"
              disabled={busy}
              onClick={() => confirm(`Void ${b.number}? Its invoices go back to Ready to factor.`) && void setStatus('Void', `${b.number} voided.`)}
            >
              Void
            </button>
          )}
          {live && b.status === 'Paid' && (
            <button className="ghost" disabled={busy} onClick={() => void setStatus('Pending', `${b.number} is pending again; its invoices are unpaid.`)}>
              Mark pending
            </button>
          )}
          {live && b.status === 'Pending' && all.length > 0 && (
            <button className="primary" disabled={busy} onClick={() => void setStatus('Paid', `${b.number} marked paid, with all its invoices.`)}>
              Mark bill of sale paid
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

/* ---------------- Invoice button for a load's detail view ---------------- */
export function LoadInvoiceButton({ load }: { load: Load }) {
  const { canBill, readOnly } = useOffice()
  const { rows } = useLive<Invoice>(['invoices'], () =>
    supabase.from('invoices').select('*').eq('load_id', load.id).neq('status', 'Void'), [load.id])
  const [open, setOpen] = useState<Invoice | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const inv = rows[0]
  const editable = canBill(load.dispatcher_id) && !readOnly
  async function create() {
    setErr(null)
    const { data, error } = await supabase.rpc('create_invoice', { p_load: load.id })
    if (error) return setErr(errorMessage(error))
    setOpen(data as Invoice)
  }
  if (!inv && !editable) return null
  // Only delivered loads (the driver marked it Empty) can be invoiced
  if (!inv && load.status !== 'Empty') return <span className="muted small-text">Invoice after delivery</span>
  return (
    <>
      {inv ? (
        <button className="small" onClick={() => setOpen(inv)}>
          Invoice {inv.number}
        </button>
      ) : (
        <button className="small" onClick={() => void create()}>
          Create invoice
        </button>
      )}
      {err && <span className="error small-text">{err}</span>}
      {open && <InvoiceEditor invoice={open} load={load} onClose={() => setOpen(null)} onReplace={setOpen} />}
    </>
  )
}

/* ---------------- Editor ---------------- */
export function InvoiceEditor({
  invoice,
  load,
  onClose,
  onReplace,
}: {
  invoice: Invoice
  load: Load
  onClose: () => void
  onReplace: (i: Invoice) => void
}) {
  const { canBill, readOnly } = useOffice()
  const { org } = useAuth()
  const settings = useInvoiceSettings()
  const { rows: fresh } = useLive<Invoice>(['invoices'], () => supabase.from('invoices').select('*').eq('id', invoice.id), [invoice.id])
  const inv = fresh[0] ?? invoice
  const { rows: requests } = useLive<DriverRequest>(['requests'], () =>
    supabase.from('requests').select('*').eq('load_id', load.id), [load.id])
  const { rows: docs } = useLive<LoadDoc>(['load_docs'], () => supabase.from('load_docs').select('*').eq('load_id', load.id), [load.id])
  const draft = inv.status === 'Draft'
  const editable = draft && canBill(load.dispatcher_id) && !readOnly
  const canAct = canBill(load.dispatcher_id) && !readOnly

  const [billName, setBillName] = useState(inv.bill_to_name ?? '')
  const [billEmail, setBillEmail] = useState(inv.bill_to_email ?? '')
  const [billAddr, setBillAddr] = useState(inv.bill_to_address ?? '')
  const [issue, setIssue] = useState(inv.issue_date)
  const [due, setDue] = useState(inv.due_date)
  const [lines, setLines] = useState<{ description: string; amount: string }[]>(
    inv.lines.map((l) => ({ description: l.description, amount: l.amount ? String(l.amount) : '' })),
  )
  const [notes, setNotes] = useState(inv.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [emailing, setEmailing] = useState<{ docIds: string[] } | null>(null)

  useEffect(() => {
    if (!draft) {
      setLines(inv.lines.map((l) => ({ description: l.description, amount: String(l.amount) })))
      setNotes(inv.notes ?? '')
    }
  }, [draft, inv])

  const parsed: InvoiceLine[] = lines
    .filter((l) => l.description.trim() || l.amount.trim())
    .map((l) => ({ description: l.description.trim() || 'Charge', amount: Math.round(Number(l.amount || 0) * 100) / 100 }))
  const badAmount = lines.some((l) => l.amount.trim() !== '' && !Number.isFinite(Number(l.amount)))
  const total = parsed.reduce((a, l) => a + l.amount, 0)

  async function save(quiet = false): Promise<boolean> {
    if (!editable) return true
    if (badAmount) {
      setErr('Amounts must be numbers, like 1850 or 75.50.')
      return false
    }
    setErr(null)
    const { error } = await supabase
      .from('invoices')
      .update({
        bill_to_name: billName.trim() || null,
        bill_to_email: billEmail.trim() || null,
        bill_to_address: billAddr.trim() || null,
        issue_date: issue,
        due_date: due,
        lines: parsed,
        notes: notes.trim() || null,
      })
      .eq('id', inv.id)
    if (error) {
      setErr(errorMessage(error))
      return false
    }
    if (!quiet) setMsg('Draft saved.')
    return true
  }

  async function setStatus(status: InvoiceStatus) {
    setErr(null)
    const { error } = await supabase.from('invoices').update({ status }).eq('id', inv.id)
    if (error) setErr(errorMessage(error))
  }

  async function pdfBlob(asOf: Invoice = inv) {
    const current: Invoice = draft ? { ...asOf, bill_to_name: billName, bill_to_email: billEmail, bill_to_address: billAddr, issue_date: issue, due_date: due, lines: parsed, total, notes } : asOf
    return invoicePdf(current, load, settings, org?.name ?? '')
  }

  async function download() {
    setBusy(true)
    try {
      saveBlob(await pdfBlob(), `Invoice ${inv.number}.pdf`)
    } catch (e) {
      setErr(errorMessage(e))
    }
    setBusy(false)
  }

  async function startEmail() {
    if (total <= 0) return setErr('Add the amounts before emailing.')
    setBusy(true)
    setErr(null)
    try {
      if (!(await save(true))) throw new Error('Could not save the draft.')
      const blob = await pdfBlob()
      const doc = await uploadLoadDoc(load.org_id, load.id, 'Invoice', blob, `Invoice ${inv.number}.pdf`)
      const paperwork = docs.filter((d) => d.doc_type === 'RC' || d.doc_type === 'BOL' || d.doc_type === 'POD').map((d) => d.id)
      setEmailing({ docIds: [doc.id, ...paperwork] })
    } catch (e) {
      setErr(errorMessage(e))
    }
    setBusy(false)
  }

  async function voidIt() {
    if (!confirm(`Void invoice ${inv.number}? It stays on record but can't be used. You can then create a new invoice for this load.`)) return
    await setStatus('Void')
  }

  async function reissue() {
    const { data, error } = await supabase.rpc('create_invoice', { p_load: load.id })
    if (error) return setErr(errorMessage(error))
    onReplace(data as Invoice)
  }

  const set = (i: number, k: 'description' | 'amount', v: string) =>
    setLines((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)))

  if (emailing) {
    return (
      <Modal title={`Email invoice ${inv.number}`} onClose={() => setEmailing(null)} wide>
        <EmailComposer
          load={{ ...load, broker_email: billEmail || load.broker_email }}
          thread={[]}
          preset={{
            subject: `Invoice ${inv.number} for load ${load.load_no}${load.ref ? ` (ref ${load.ref})` : ''}`,
            body: `Hello,\n\nPlease find attached invoice ${inv.number} for ${money(total)}, due ${fmtDay(due)}, along with the load paperwork.\n\nThank you,\n${settings.company_name || org?.name || ''}`,
            docIds: emailing.docIds,
          }}
          onDone={async () => {
            if (inv.status === 'Draft') await setStatus('Sent')
            setEmailing(null)
            setMsg('Invoice emailed and marked sent.')
          }}
        />
      </Modal>
    )
  }

  return (
    <Modal title={`Invoice ${inv.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between">
          <div className="row">
            <InvoicePill inv={inv} />
            <span className="muted small-text">
              Load {load.load_no}
              {load.ref ? ` · ref ${load.ref}` : ''}
              {inv.sent_at ? ` · sent ${new Date(inv.sent_at).toLocaleDateString()}` : ''}
              {inv.paid_at ? ` · paid ${new Date(inv.paid_at).toLocaleDateString()}` : ''}
            </span>
          </div>
          <b style={{ fontSize: 20 }}>{money(draft ? total : Number(inv.total))}</b>
        </div>

        {docs.some((d) => d.doc_type === 'RC') && (
          <div className="row">
            <span className="muted small-text">Rate confirmation:</span>
            {docs
              .filter((d) => d.doc_type === 'RC')
              .map((d) => (
                <button key={d.id} type="button" className="small" onClick={() => openDoc(d).catch((e) => setErr(errorMessage(e)))}>
                  View {d.filename}
                </button>
              ))}
          </div>
        )}
        {!draft && inv.status !== 'Void' && !inv.bill_of_sale_id && (
          <p className="note">This invoice was sent, so it's locked. To change it, void it and create a new one.</p>
        )}
        {inv.bill_of_sale_id && (
          <p className="note">This invoice is on a bill of sale for your factoring company, so it's locked and can't be voided.</p>
        )}

        <div className="grid2">
          <label>
            Bill to
            <input disabled={!editable} maxLength={120} value={billName} onChange={(e) => setBillName(e.target.value)} />
          </label>
          <label>
            Billing email
            <input disabled={!editable} type="email" maxLength={120} value={billEmail} onChange={(e) => setBillEmail(e.target.value)} />
          </label>
          <label>
            Billing address (optional)
            <textarea disabled={!editable} rows={2} maxLength={300} value={billAddr} onChange={(e) => setBillAddr(e.target.value)} />
          </label>
          <div className="grid2">
            <label>
              Invoice date
              <input disabled={!editable} type="date" required value={issue} onChange={(e) => setIssue(e.target.value)} />
            </label>
            <label>
              Due date
              <input disabled={!editable} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
          </div>
        </div>

        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Description</th>
                <th style={{ width: 160, textAlign: 'right' }}>Amount ($)</th>
                {editable && <th style={{ width: 40 }}></th>}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    {editable ? (
                      <div className="row" style={{ flexWrap: 'nowrap' }}>
                        <select
                          aria-label={`Line ${i + 1} charge`}
                          style={{ width: 'auto' }}
                          value={CHARGES.includes(l.description) ? l.description : 'Other'}
                          onChange={(e) => set(i, 'description', e.target.value === 'Other' ? '' : e.target.value)}
                        >
                          {QUICK_LINES.map((q) => (
                            <option key={q}>{q}</option>
                          ))}
                        </select>
                        {!CHARGES.includes(l.description) && (
                          <input
                            aria-label={`Line ${i + 1} charge name`}
                            maxLength={40}
                            placeholder="Charge name, e.g. Scale ticket"
                            value={l.description}
                            onChange={(e) => set(i, 'description', e.target.value)}
                          />
                        )}
                      </div>
                    ) : (
                      l.description
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {editable ? (
                      <input
                        aria-label={`Line ${i + 1} amount`}
                        inputMode="decimal"
                        style={{ textAlign: 'right' }}
                        value={l.amount}
                        placeholder="0.00"
                        onChange={(e) => set(i, 'amount', e.target.value.replace(/[$,\s]/g, ''))}
                      />
                    ) : (
                      money(Number(l.amount))
                    )}
                  </td>
                  {editable && (
                    <td>
                      <button type="button" className="small ghost danger" aria-label="Remove line" onClick={() => setLines((xs) => xs.filter((_, j) => j !== i))}>
                        ×
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editable && (
          <div className="row">
            <span className="muted small-text">Add line:</span>
            {QUICK_LINES.map((q) => (
              <button key={q} type="button" className="small" onClick={() => setLines((xs) => [...xs, { description: q === 'Other' ? '' : q, amount: '' }])}>
                + {q}
              </button>
            ))}
          </div>
        )}
        {editable && requests.length > 0 && (
          <p className="muted small-text">
            Driver requests on this load: {requests.map((r) => `${r.type}${r.note ? ` (${r.note})` : ''}`).join(', ')}
          </p>
        )}
        <label>
          Notes on the invoice
          <textarea disabled={!editable} rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>

        {err && <p className="error">{err}</p>}
        {msg && <p className="notice">{msg}</p>}

        <div className="actions" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="ghost" onClick={() => void download()} disabled={busy}>
            Download PDF
          </button>
          {editable && (
            <button type="button" className="ghost" onClick={() => void save()} disabled={busy}>
              Save draft
            </button>
          )}
          {canAct && inv.status === 'Draft' && (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={async () => {
                if ((await save(true)) && confirm('Mark as sent without emailing? It will be locked.')) await setStatus('Sent')
              }}
            >
              Mark sent
            </button>
          )}
          {canAct && (inv.status === 'Draft' || inv.status === 'Sent') && (
            <button type="button" className="primary" onClick={() => void startEmail()} disabled={busy}>
              {busy ? 'Preparing…' : inv.status === 'Sent' ? 'Email again' : 'Email invoice'}
            </button>
          )}
          {canAct && inv.status === 'Sent' && (
            <button type="button" className="primary" onClick={() => void setStatus('Paid')}>
              Mark paid
            </button>
          )}
          {canAct && inv.status === 'Paid' && (
            <button type="button" className="ghost" onClick={() => void setStatus('Sent')}>
              Undo paid
            </button>
          )}
          {canAct && inv.status !== 'Void' && !inv.bill_of_sale_id && (
            <button type="button" className="ghost danger" onClick={() => void voidIt()}>
              Void
            </button>
          )}
          {canAct && inv.status === 'Void' && (
            <button type="button" className="primary" onClick={() => void reissue()}>
              Create new invoice for this load
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

/* ---------------- Settings card (owner edits, everyone in the office sees) ---------------- */
export function InvoiceSettingsCard() {
  const { isOwner, me } = useOffice()
  const { org } = useAuth()
  const s = useInvoiceSettings()
  const [f, setF] = useState(s)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => setF(s), [JSON.stringify(s)]) // eslint-disable-line react-hooks/exhaustive-deps

  const txt = (k: keyof typeof f) => ({
    value: (f[k] as string | null) ?? '',
    disabled: !isOwner,
    onChange: (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value })),
  })

  async function pickLogo(file: File | undefined) {
    if (!file) return
    setErr(null)
    try {
      const url = await shrinkImage(file)
      setF((x) => ({ ...x, logo: url }))
    } catch {
      setErr('That image could not be read. Use a PNG or JPG.')
    }
  }

  async function preview() {
    const d = today()
    const dueD = new Date()
    dueD.setDate(dueD.getDate() + Number(f.terms_days || 0))
    const due = `${dueD.getFullYear()}-${String(dueD.getMonth() + 1).padStart(2, '0')}-${String(dueD.getDate()).padStart(2, '0')}`
    const sample: Invoice = {
      id: 'sample', org_id: me.org_id, load_id: 'sample', number: `${f.prefix}${f.next_number}`, status: 'Draft',
      bill_to_name: 'Sample Broker Logistics', bill_to_email: 'billing@samplebroker.com', bill_to_address: '500 Commerce Ave\nChicago, IL 60601',
      issue_date: d, due_date: due, total: 1925.5, notes: f.notes, sent_at: null, paid_at: null, voided_at: null, bill_of_sale_id: null, created_by: null, created_at: d,
      lines: [
        { description: 'Linehaul', amount: 1850 },
        { description: 'Detention', amount: 75.5 },
      ],
    }
    const load = {
      load_no: 'L-1001', ref: 'RC-88231', origin: '1200 Commerce St, Dallas, TX 75202', dest: '450 Peachtree Rd, Atlanta, GA 30303',
      pickup_date: d, delivery_date: d,
    } as Load
    try {
      saveBlob(await invoicePdf(sample, load, f, org?.name ?? ''), `Invoice preview (${f.layout}).pdf`)
    } catch (e) {
      setErr(errorMessage(e))
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    setMsg(null)
    const clean = (v: string | null) => (v && v.trim() ? v.trim() : null)
    const row = {
      org_id: me.org_id,
      company_name: clean(f.company_name),
      address: clean(f.address),
      phone: clean(f.phone),
      email: clean(f.email),
      mc_dot: clean(f.mc_dot),
      logo: f.logo,
      terms_days: Number(f.terms_days),
      prefix: f.prefix.trim(),
      next_number: Number(f.next_number),
      remit_to: clean(f.remit_to),
      notes: clean(f.notes),
      layout: f.layout,
      factor_name: clean(f.factor_name),
      factor_email: clean(f.factor_email),
      factor_fee_pct: Number(f.factor_fee_pct) || 0,
      escrow_pct: Number(f.escrow_pct) || 0,
      disbursements: f.disbursements
        .filter((d) => d.name.trim())
        .map((d) => ({ name: d.name.trim().slice(0, 60), fee: Math.round((Number(d.fee) || 0) * 100) / 100 })),
      updated_at: new Date().toISOString(),
    }
    if ([row.factor_fee_pct, row.escrow_pct].some((x) => x < 0 || x > 100) || row.disbursements.some((d) => d.fee < 0)) {
      setBusy(false)
      return setErr('Factoring fee and escrow must be between 0 and 100%, and disbursement fees 0 or more.')
    }
    const { error } = await supabase.from('invoice_settings').upsert(row)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    setMsg('Invoice settings saved.')
  }

  return (
    <form className="card pad stack" onSubmit={save}>
      <h2>Invoice settings</h2>
      <p className="muted small-text">
        Your company details on every invoice. RoadHand fills in defaults until you change them.
        {!isOwner && ' Only the owner can change these.'}
      </p>
      <div className="grid2">
        <label>
          Company name on invoices
          <input maxLength={120} placeholder={org?.name} {...txt('company_name')} />
        </label>
        <label>
          MC / DOT numbers
          <input maxLength={60} placeholder="MC 123456 · USDOT 7654321" {...txt('mc_dot')} />
        </label>
        <label>
          Address
          <textarea rows={2} maxLength={300} placeholder={'123 Main St\nDallas, TX 75201'} {...txt('address')} />
        </label>
        <div className="stack">
          <label>
            Phone
            <input maxLength={40} {...txt('phone')} />
          </label>
          <label>
            Billing email
            <input type="email" maxLength={120} {...txt('email')} />
          </label>
        </div>
        <label>
          Payment terms (days)
          <input type="number" min={0} max={180} required value={f.terms_days} disabled={!isOwner} onChange={(e) => setF((x) => ({ ...x, terms_days: Number(e.target.value) }))} />
          <small className="muted">30 means Net 30. Use 0 for due on receipt.</small>
        </label>
        <div className="grid2">
          <label>
            Number prefix
            <input maxLength={12} pattern="[^\s/\\]*" value={f.prefix} disabled={!isOwner} onChange={(e) => setF((x) => ({ ...x, prefix: e.target.value }))} />
          </label>
          <label>
            Next number
            <input type="number" min={1} required value={f.next_number} disabled={!isOwner} onChange={(e) => setF((x) => ({ ...x, next_number: Number(e.target.value) }))} />
          </label>
          <small className="muted" style={{ gridColumn: '1 / -1' }}>
            Next invoice: <b>{f.prefix}{f.next_number}</b>. Numbers never repeat.
          </small>
        </div>
        <label>
          Remit payment to (optional)
          <textarea rows={3} maxLength={500} placeholder={'Example: Pay by ACH to Your Company LLC\nor mail checks to 123 Main St, City, ST\nor your factoring company\'s remit address'} {...txt('remit_to')} />
          <small className="muted">Printed at the bottom of every invoice. Leave it empty to hide that section.</small>
        </label>
        <label>
          Factoring company (for bills of sale)
          <input maxLength={120} placeholder="e.g. RTS Financial" {...txt('factor_name')} />
        </label>
        <label>
          Factoring company email
          <input type="email" maxLength={120} {...txt('factor_email')} />
        </label>
        <div className="grid2">
          <label>
            Factoring fee (%)
            <input
              type="number" min={0} max={100} step="0.01" disabled={!isOwner}
              value={f.factor_fee_pct ?? 0}
              onChange={(e) => setF((x) => ({ ...x, factor_fee_pct: e.target.value === '' ? 0 : Number(e.target.value) }))}
            />
          </label>
          <label>
            Escrow / reserve (%)
            <input
              type="number" min={0} max={100} step="0.01" disabled={!isOwner}
              value={f.escrow_pct ?? 0}
              onChange={(e) => setF((x) => ({ ...x, escrow_pct: e.target.value === '' ? 0 : Number(e.target.value) }))}
            />
          </label>
          <small className="muted" style={{ gridColumn: '1 / -1' }}>Defaults for new bills of sale. You can change them on each one.</small>
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <b className="small-text">Disbursement of funds (first one is the default)</b>
          {f.disbursements.map((d, i) => (
            <div key={i} className="row">
              <input
                aria-label="Disbursement name" maxLength={60} disabled={!isOwner} placeholder="e.g. Wire (same day)" value={d.name}
                onChange={(e) => setF((x) => ({ ...x, disbursements: x.disbursements.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)) }))}
              />
              <input
                aria-label="Disbursement fee" type="number" min={0} step="0.01" style={{ width: 110 }} disabled={!isOwner} value={d.fee}
                onChange={(e) => setF((x) => ({ ...x, disbursements: x.disbursements.map((y, j) => (j === i ? { ...y, fee: Number(e.target.value) } : y)) }))}
              />
              {isOwner && (
                <button type="button" className="small" aria-label="Remove option" onClick={() => setF((x) => ({ ...x, disbursements: x.disbursements.filter((_, j) => j !== i) }))}>
                  Remove
                </button>
              )}
            </div>
          ))}
          {isOwner && f.disbursements.length < 10 && (
            <div>
              <button type="button" className="small" onClick={() => setF((x) => ({ ...x, disbursements: [...x.disbursements, { name: '', fee: 0 }] }))}>
                + Option
              </button>
            </div>
          )}
        </div>
        <label>
          Default note on invoices
          <textarea rows={2} maxLength={1000} {...txt('notes')} />
        </label>
      </div>
      <div className="stack">
        <b>Invoice layout</b>
        <div className="row" role="radiogroup" aria-label="Invoice layout">
          {LAYOUTS.map((l) => (
            <label key={l.id} className="card pad" style={{ cursor: isOwner ? 'pointer' : 'default', flex: '1 1 180px', borderColor: (f.layout === 'simple' ? 'simple' : 'route') === l.id ? 'var(--burg)' : undefined, borderWidth: (f.layout === 'simple' ? 'simple' : 'route') === l.id ? 2 : 1 }}>
              <span className="check">
                <input type="radio" name="layout" disabled={!isOwner} checked={(f.layout === 'simple' ? 'simple' : 'route') === l.id} onChange={() => setF((x) => ({ ...x, layout: l.id }))} />
                <b>{l.label}</b>
              </span>
              <span className="muted small-text">{l.hint}</span>
            </label>
          ))}
        </div>
        <div>
          <button type="button" className="small" onClick={() => void preview()}>
            Preview PDF
          </button>
          <span className="muted small-text"> Sample invoice with your details and the chosen layout.</span>
        </div>
      </div>
      <div className="row">
        {f.logo ? <img src={f.logo} alt="Logo" style={{ maxHeight: 48, maxWidth: 160 }} /> : <span className="muted small-text">No logo</span>}
        {isOwner && (
          <>
            <label style={{ cursor: 'pointer' }}>
              <input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => void pickLogo(e.target.files?.[0])} />
              <span className="pill burg" style={{ fontSize: 12, padding: '5px 12px' }}>
                {f.logo ? 'Change logo' : 'Upload logo'}
              </span>
            </label>
            {f.logo && (
              <button type="button" className="small ghost" onClick={() => setF((x) => ({ ...x, logo: null }))}>
                Remove logo
              </button>
            )}
          </>
        )}
      </div>
      {err && <p className="error">{err}</p>}
      {msg && <p className="notice">{msg}</p>}
      {isOwner && (
        <div className="actions">
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save invoice settings'}
          </button>
        </div>
      )}
    </form>
  )
}

/** Resize a logo to at most 480×180 and return it as a PNG data URL (kept small for the database). */
function shrinkImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const k = Math.min(1, 480 / img.width, 180 / img.height)
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * k)
      c.height = Math.round(img.height * k)
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      const out = c.toDataURL('image/png')
      if (out.length > 390000) resolve(c.toDataURL('image/jpeg', 0.85))
      else resolve(out)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('bad image'))
    }
    img.src = url
  })
}
