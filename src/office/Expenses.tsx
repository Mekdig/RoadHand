import { useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { isoDate } from '../lib/format'
import { money, saveBlob } from '../lib/invoicePdf'
import { expenseIn } from '../lib/pnl'
import { EXPENSE_CATEGORIES, type CompanyExpense, type ExpenseCategory } from '../lib/types'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'

export function useExpenses() {
  return useLive<CompanyExpense>(['company_expenses'], () => supabase.from('company_expenses').select('*').order('spent_on', { ascending: false }))
}

const monthName = (m: string) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
const shiftMonth = (m: string, n: number) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const fmtDay = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** Company costs for the profit & loss: one-time or repeating every month */
export function Expenses() {
  const { readOnly } = useOffice()
  const { rows } = useExpenses()
  const [month, setMonth] = useState(() => isoDate(new Date()).slice(0, 7))
  const [cat, setCat] = useState<'' | ExpenseCategory>('')
  const [editing, setEditing] = useState<CompanyExpense | 'new' | null>(null)
  const inMonth = rows.filter((e) => expenseIn(e, month) > 0 && (!cat || e.category === cat))
  const total = inMonth.reduce((a, e) => a + Number(e.amount), 0)
  const byCat = EXPENSE_CATEGORIES.map((c) => ({ c, v: rows.filter((e) => e.category === c).reduce((a, e) => a + expenseIn(e, month), 0) })).filter((x) => x.v > 0)
  const monthlyTotal = rows.filter((e) => e.monthly && expenseIn(e, month) > 0).reduce((a, e) => a + Number(e.amount), 0)

  function csv() {
    const q = (v: unknown) => {
      const t = String(v ?? '')
      return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
    }
    const lines = [
      ['Date', 'Category', 'Description', 'Vendor', 'Truck', 'Repeats', 'Amount'],
      ...inMonth.map((e) => [e.monthly ? `${month}-${e.spent_on.slice(8, 10)}` : e.spent_on, e.category, e.description ?? '', e.vendor ?? '', e.truck ?? '', e.monthly ? 'Monthly' : '', Number(e.amount)]),
      ['', 'Total', '', '', '', '', Math.round(total * 100) / 100],
    ]
    saveBlob(new Blob(['\ufeff' + lines.map((l) => l.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `Expenses ${month}.csv`)
  }

  return (
    <div className="stack">
      <PageHead
        title="Company expenses"
        sub="Costs your company pays: insurance, truck payments, ELD, office and more. They feed the Profit & loss on the Management dashboard. Owner and Accounting only."
        actions={
          !readOnly && (
            <button className="primary" onClick={() => setEditing('new')}>
              + Add expense
            </button>
          )
        }
      />
      <div className="row between" style={{ flexWrap: 'wrap' }}>
        <div className="row">
          <button className="small ghost" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
            ‹
          </button>
          <b style={{ minWidth: 150, textAlign: 'center' }}>{monthName(month)}</b>
          <button className="small ghost" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
            ›
          </button>
        </div>
        <div className="row">
          <select aria-label="Category" style={{ width: 'auto' }} value={cat} onChange={(e) => setCat(e.target.value as ExpenseCategory | '')}>
            <option value="">All categories</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <button className="ghost small" onClick={csv} disabled={inMonth.length === 0}>
            Excel
          </button>
        </div>
      </div>

      <div className="pw-cards">
        <div className="pw-card hero">
          <span>Total this month</span>
          <b>{money(total)}</b>
          <small>{inMonth.length} expense{inMonth.length === 1 ? '' : 's'}</small>
        </div>
        <div className="pw-card">
          <span>Repeats every month</span>
          <b>{money(monthlyTotal)}</b>
          <small>fixed costs</small>
        </div>
        {byCat.slice(0, 3).map((x) => (
          <div key={x.c} className="pw-card">
            <span>{x.c}</span>
            <b>{money(x.v)}</b>
            <small>{total ? Math.round((x.v / byCat.reduce((a, y) => a + y.v, 0)) * 100) : 0}% of costs</small>
          </div>
        ))}
      </div>

      {inMonth.length === 0 ? (
        <Empty>
          {rows.length === 0
            ? 'No expenses yet. Add your fixed monthly costs first (insurance, truck payments, ELD, office), then one-time costs as they happen.'
            : 'No expenses in this month.'}
        </Empty>
      ) : (
        <div className="card table-wrap">
          <table className="pw-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Category</th>
                <th>Description</th>
                <th>Truck</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {inMonth.map((e) => (
                <tr key={e.id} className={readOnly ? '' : 'click'} onClick={() => !readOnly && setEditing(e)}>
                  <td className="nowrap">
                    {e.monthly ? `${monthName(month).split(' ')[0].slice(0, 3)} ${Number(e.spent_on.slice(8, 10))}` : fmtDay(e.spent_on)}
                    {e.monthly && <div className="muted small-text">↻ monthly{e.ends_on ? ` until ${fmtDay(e.ends_on)}` : ''}</div>}
                  </td>
                  <td>
                    <span className="pill">{e.category}</span>
                  </td>
                  <td>
                    {e.description}
                    {e.vendor && <div className="muted small-text">{e.vendor}</div>}
                  </td>
                  <td>{e.truck && <span className="pw-truck">{e.truck}</span>}</td>
                  <td style={{ textAlign: 'right' }}>
                    <b>{money(Number(e.amount))}</b>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>
                  <b>Total</b>
                </td>
                <td style={{ textAlign: 'right' }}>
                  <b>{money(total)}</b>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="muted small-text">
        Driver pay, truck owner pay and factoring fees from bills of sale are added to the Profit &amp; loss on their own, so don't log them here.
      </p>
      {editing && <ExpenseEditor e={editing === 'new' ? null : editing} month={month} onClose={() => setEditing(null)} />}
    </div>
  )
}

function ExpenseEditor({ e, month, onClose }: { e: CompanyExpense | null; month: string; onClose: () => void }) {
  const { org } = useAuth()
  const { drivers } = useOffice()
  const today = isoDate(new Date())
  const [date, setDate] = useState(e?.spent_on ?? (today.startsWith(month) ? today : `${month}-01`))
  const [category, setCategory] = useState<ExpenseCategory>(e?.category ?? 'Insurance')
  const [description, setDescription] = useState(e?.description ?? '')
  const [vendor, setVendor] = useState(e?.vendor ?? '')
  const [amount, setAmount] = useState(e ? String(e.amount) : '')
  const [truck, setTruck] = useState(e?.truck ?? '')
  const [monthly, setMonthly] = useState(e?.monthly ?? false)
  const [endsOn, setEndsOn] = useState(e?.ends_on ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const trucks = [...new Set(drivers.map((d) => d.truck).filter((t): t is string => !!t))].sort()

  async function save() {
    const n = Number(amount)
    if (!date) return setErr('Pick a date.')
    if (!Number.isFinite(n) || n <= 0) return setErr('Enter an amount more than 0.')
    if (monthly && endsOn && endsOn < date) return setErr('The end date must be after the start date.')
    setBusy(true)
    setErr(null)
    const row = {
      spent_on: date,
      category,
      description: description.trim() || null,
      vendor: vendor.trim() || null,
      amount: Math.round(n * 100) / 100,
      truck: truck.trim() || null,
      monthly,
      ends_on: monthly && endsOn ? endsOn : null,
    }
    const { error } = e
      ? await supabase.from('company_expenses').update(row).eq('id', e.id)
      : await supabase.from('company_expenses').insert({ ...row, org_id: org!.id })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  async function del() {
    if (!e || !confirm(e.monthly ? 'Delete this monthly expense? It is removed from every month, past ones too. To stop it from now on, set an end date instead.' : 'Delete this expense?')) return
    const { error } = await supabase.from('company_expenses').delete().eq('id', e.id)
    if (error) return setErr(errorMessage(error))
    onClose()
  }

  return (
    <Modal title={e ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      <div className="stack">
        <div className="grid2">
          <label>
            Category
            <select value={category} onChange={(x) => setCategory(x.target.value as ExpenseCategory)}>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Amount ($)
            <input inputMode="decimal" value={amount} onChange={(x) => setAmount(x.target.value)} placeholder="0.00" />
          </label>
          <label>
            {monthly ? 'Starts on' : 'Date'}
            <input type="date" value={date} onChange={(x) => setDate(x.target.value)} />
          </label>
          <label>
            Truck (optional)
            <input list="exp-trucks" maxLength={40} value={truck} onChange={(x) => setTruck(x.target.value)} placeholder="Counts it against this truck" />
            <datalist id="exp-trucks">
              {trucks.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </label>
          <label>
            Description
            <input maxLength={160} value={description} onChange={(x) => setDescription(x.target.value)} placeholder="e.g. Cargo & liability policy" />
          </label>
          <label>
            Vendor (optional)
            <input maxLength={120} value={vendor} onChange={(x) => setVendor(x.target.value)} placeholder="e.g. Progressive" />
          </label>
        </div>
        <label className="row" style={{ flexDirection: 'row', gap: 8, color: 'var(--fg)' }}>
          <input type="checkbox" checked={monthly} onChange={(x) => setMonthly(x.target.checked)} />
          Repeats every month (insurance, truck payment, ELD subscription…)
        </label>
        {monthly && (
          <label>
            Ends on (optional)
            <input type="date" value={endsOn} onChange={(x) => setEndsOn(x.target.value)} />
            <small className="muted">Leave empty if it keeps going. Set it when a policy or loan ends; earlier months stay as they were.</small>
          </label>
        )}
        {err && <p className="error">{err}</p>}
        <div className="actions">
          {e && (
            <button className="ghost danger" onClick={() => void del()} style={{ marginRight: 'auto' }}>
              Delete
            </button>
          )}
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

