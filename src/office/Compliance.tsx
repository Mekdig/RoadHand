import { useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { COMPLIANCE_KINDS, type ComplianceItem, type ComplianceKind } from '../lib/types'
import { WARN_DAYS, expiryRows, fmtExpiry, expiryState, expiryText, needsAttention, type ExpiryRow } from '../lib/compliance'
import { Empty, Modal, PageHead } from '../ui/ui'
import { useOffice } from './OfficeContext'

export function useComplianceItems() {
  return useLive<ComplianceItem>(['compliance_items'], () =>
    supabase.from('compliance_items').select('*').order('expires_on'),
  )
}

/** Expired or due-soon items the signed-in person should see (their drivers + company items). */
export function useComplianceAlerts() {
  const { drivers, scopeFor } = useOffice()
  const scope = scopeFor('safety')
  const { rows: items } = useComplianceItems()
  const mine = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  return expiryRows(mine, items).filter(needsAttention)
}

export function ExpiryPill({ date }: { date: string }) {
  const st = expiryState(date)
  return (
    <span className={st === 'expired' ? 'pill bad' : st === 'soon' ? 'pill warn' : 'pill ok'} title={fmtExpiry(date)}>
      {expiryText(date)}
    </span>
  )
}

export function Compliance({ go }: { go: (page: string) => void }) {
  const { drivers, scopeFor, readOnly } = useOffice()
  const scope = scopeFor('safety')
  const { rows: items } = useComplianceItems()
  const [edit, setEdit] = useState<ComplianceItem | 'new' | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const mine = drivers.filter((d) => !scope || d.dispatcher_id === scope)
  const all = expiryRows(mine, items)
  const expired = all.filter((r) => expiryState(r.expires) === 'expired').length
  const soon = all.filter((r) => expiryState(r.expires) === 'soon').length
  const shown = showAll ? all : all.filter(needsAttention)
  const missing = mine.filter((d) => d.status === 'Active' && (!d.cdl_expires || !d.medical_expires))

  async function remove(i: ComplianceItem) {
    if (!confirm(`Delete ${i.kind} for ${i.unit}?`)) return
    const { error } = await supabase.from('compliance_items').delete().eq('id', i.id)
    if (error) setErr(errorMessage(error))
  }

  return (
    <section className="stack">
      <PageHead
        title="Compliance"
        sub={`Expiration dates for CDLs, medical cards, plates, insurance and more. Items turn amber ${WARN_DAYS} days before they expire.`}
        actions={
          !readOnly && (
            <button className="primary" onClick={() => setEdit('new')}>
              + Add truck / company item
            </button>
          )
        }
      />
      <div className="row">
        <div className="card pad" style={{ minWidth: 150 }}>
          <div className="muted small-text">Expired</div>
          <b style={{ fontSize: 24, color: expired ? 'var(--danger)' : undefined }}>{expired}</b>
        </div>
        <div className="card pad" style={{ minWidth: 150 }}>
          <div className="muted small-text">Due in {WARN_DAYS} days</div>
          <b style={{ fontSize: 24, color: soon ? 'var(--warn)' : undefined }}>{soon}</b>
        </div>
        <div className="card pad" style={{ minWidth: 150 }}>
          <div className="muted small-text">Tracked</div>
          <b style={{ fontSize: 24 }}>{all.length}</b>
        </div>
      </div>
      {err && <p className="error">{err}</p>}
      <div className="row between">
        <h3>{showAll ? 'Everything tracked' : 'Needs attention'}</h3>
        <label className="check">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show everything
        </label>
      </div>
      {shown.length === 0 ? (
        <Empty>{all.length ? 'Nothing expired or due in the next 30 days.' : 'Nothing tracked yet.'}</Empty>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Driver / unit</th>
                <th>Expires</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r: ExpiryRow) => (
                <tr key={r.key}>
                  <td>
                    <b>{r.what}</b>
                    {r.item?.notes && <div className="muted small-text">{r.item.notes}</div>}
                  </td>
                  <td>{r.who}</td>
                  <td className="nowrap">{fmtExpiry(r.expires)}</td>
                  <td>
                    <ExpiryPill date={r.expires} />
                  </td>
                  <td className="nowrap">
                    {!readOnly &&
                      (r.item ? (
                        <>
                          <button className="small" onClick={() => setEdit(r.item!)}>
                            Edit
                          </button>{' '}
                          <button className="small danger" onClick={() => void remove(r.item!)}>
                            Delete
                          </button>
                        </>
                      ) : (
                        <button className="small" onClick={() => go('drivers')}>
                          Update on Drivers
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {missing.length > 0 && (
        <p className="muted small-text">
          No CDL or medical card date yet for: {missing.map((d) => d.name).join(', ')}. Add them with Edit on the Drivers
          page.
        </p>
      )}
      {edit && <ItemForm item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </section>
  )
}

function ItemForm({ item, onClose }: { item: ComplianceItem | null; onClose: () => void }) {
  const { me } = useOffice()
  const [kind, setKind] = useState<ComplianceKind>(item?.kind ?? 'Plates (IRP)')
  const [unit, setUnit] = useState(item?.unit ?? '')
  const [expires, setExpires] = useState(item?.expires_on ?? '')
  const [notes, setNotes] = useState(item?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    const row = { kind, unit: unit.trim(), expires_on: expires, notes: notes.trim() || null }
    const { error } = item
      ? await supabase.from('compliance_items').update(row).eq('id', item.id)
      : await supabase.from('compliance_items').insert({ ...row, org_id: me.org_id })
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    onClose()
  }
  return (
    <Modal title={item ? 'Edit item' : 'Add truck / company item'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid2">
          <label>
            Type
            <select value={kind} onChange={(e) => setKind(e.target.value as ComplianceKind)}>
              {COMPLIANCE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label>
            Truck / trailer / company
            <input required maxLength={60} placeholder="T-101, TR-21 or Company" value={unit} onChange={(e) => setUnit(e.target.value)} />
          </label>
          <label>
            Expires on
            <input type="date" required value={expires} onChange={(e) => setExpires(e.target.value)} />
          </label>
          <label>
            Notes (optional)
            <input maxLength={500} placeholder="Policy #, state, etc." value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        {err && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
