import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { emailInvite, inviteLink } from '../../lib/invite'
import { useOffice } from '../../office/OfficeContext'
import { errorMessage, supabase } from '../../lib/supabase'
import type { Profile } from '../../lib/types'

interface Invite {
  id: string
  email: string
  name: string
  role: string
  token: string
  status: 'Pending' | 'Accepted' | 'Revoked'
  created_at: string
  expires_at: string
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function TeamTab() {
  const { profile } = useAuth()
  const { drivers, people, isOwner, scope } = useOffice()
  const [role, setRole] = useState<'driver' | 'dispatcher'>('driver')
  const [driverPick, setDriverPick] = useState<string>('new')
  const [phone, setPhone] = useState('')
  const [assignTo, setAssignTo] = useState<string>('')
  const [sendNote, setSendNote] = useState<string | null>(null)
  const [members, setMembers] = useState<Profile[]>([])
  const [invites, setInvites] = useState<Invite[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [justCreated, setJustCreated] = useState<Invite | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [m, i] = await Promise.all([
      supabase.from('profiles').select('*').order('role').order('name'),
      supabase.from('invites').select('*').eq('status', 'Pending').order('created_at', { ascending: false }),
    ])
    if (m.error || i.error) setError(errorMessage(m.error ?? i.error))
    setMembers((m.data ?? []) as Profile[])
    setInvites((i.data ?? []) as Invite[])
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const dispatchers = people.filter((p) => p.role === 'owner' || p.role === 'dispatcher')
  const pendingDriverIds = new Set(invites.map((i) => (i as Invite & { driver_id?: string }).driver_id).filter(Boolean))
  const openDrivers = drivers.filter(
    (d) => !d.profile_id && !pendingDriverIds.has(d.id) && (isOwner || d.dispatcher_id === profile?.id) && (!scope || d.dispatcher_id === scope),
  )
  const asDispatcher = role === 'dispatcher' && isOwner

  function pickDriver(id: string) {
    setDriverPick(id)
    const d = drivers.find((x) => x.id === id)
    setName(d?.name ?? '')
    setEmail(d?.email ?? '')
    setPhone(d?.phone ?? '')
  }

  async function sendInvite(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setSendNote(null)
    const cleanEmail = email.trim().toLowerCase()
    try {
      let driverId: string | null = null
      if (!asDispatcher) {
        if (driverPick === 'new') {
          const { data: d, error: dErr } = await supabase
            .from('drivers')
            .insert({
              org_id: profile!.org_id,
              dispatcher_id: isOwner ? assignTo || profile!.id : profile!.id,
              name: name.trim(),
              email: cleanEmail,
              phone: phone.trim() || null,
            })
            .select('id')
            .single<{ id: string }>()
          if (dErr) throw dErr
          driverId = d.id
        } else {
          driverId = driverPick
          await supabase.from('drivers').update({ email: cleanEmail }).eq('id', driverId)
        }
      }
      const { data, error } = await supabase
        .from('invites')
        .insert({
          org_id: profile!.org_id,
          name: name.trim(),
          email: cleanEmail,
          role: asDispatcher ? 'dispatcher' : 'driver',
          driver_id: driverId,
          invited_by: profile!.id,
        })
        .select()
        .single<Invite>()
      if (error) {
        throw new Error(
          error.code === '23505'
            ? 'There is already a pending invite for that email. Copy its link below, or revoke it first.'
            : errorMessage(error),
        )
      }
      setName('')
      setEmail('')
      setPhone('')
      setDriverPick('new')
      setJustCreated(data)
      setInvites((prev) => [data, ...prev])
      const why = await emailInvite(data.id)
      setSendNote(why ? `Not emailed (${why}). Copy the link below and send it yourself.` : `Invite emailed to ${data.email}.`)
    } catch (err) {
      setError(errorMessage(err))
    }
    setBusy(false)
  }

  async function resend(inv: Invite) {
    setError(null)
    const why = await emailInvite(inv.id)
    setSendNote(why ? `Not emailed (${why}).` : `Invite emailed again to ${inv.email}.`)
  }

  async function revoke(inv: Invite) {
    if (!confirm(`Revoke the invite for ${inv.email}? The link will stop working.`)) return
    const { error } = await supabase.from('invites').update({ status: 'Revoked' }).eq('id', inv.id)
    if (error) return setError(errorMessage(error))
    setInvites((prev) => prev.filter((x) => x.id !== inv.id))
    if (justCreated?.id === inv.id) setJustCreated(null)
  }

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(inviteLink(token))
      setCopied(token)
      setTimeout(() => setCopied((c) => (c === token ? null : c)), 2000)
    } catch {
      setError('Could not copy automatically. Select the link and copy it.')
    }
  }

  const memberEmails = new Set(members.map((m) => m.email.toLowerCase()))
  const emailTaken = email.trim() !== '' && memberEmails.has(email.trim().toLowerCase())
  void loading

  return (
    <section className="team">
      <div>
        <h1>Team</h1>
        <p className="muted">Invite drivers and dispatchers. Choose the role, and RoadHand emails them a link for that kind of account.</p>
      </div>

      <form className="card invite-form" onSubmit={sendInvite}>
        <h2>Invite someone</h2>
        <div className="row">
          <label>
            Invite as
            <select
              value={asDispatcher ? 'dispatcher' : 'driver'}
              onChange={(e) => {
                setRole(e.target.value as 'driver' | 'dispatcher')
                pickDriver('new')
              }}
            >
              <option value="driver">Driver (phone app)</option>
              {isOwner && <option value="dispatcher">Dispatcher (office)</option>}
            </select>
          </label>
          {!asDispatcher && (
            <label>
              Driver
              <select value={driverPick} onChange={(e) => pickDriver(e.target.value)}>
                <option value="new">New driver</option>
                {openDrivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} (on roster, no app account yet)
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="row">
          <label>
            Name
            <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Jordan Smith" />
          </label>
          <label>
            Email
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jordan@example.com"
            />
          </label>
        </div>
        {!asDispatcher && driverPick === 'new' && (
          <div className="row">
            <label>
              Phone (optional)
              <input type="tel" maxLength={30} value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            {isOwner && (
              <label>
                Dispatcher
                <select value={assignTo || profile?.id} onChange={(e) => setAssignTo(e.target.value)}>
                  {dispatchers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.role === 'owner' ? ' (owner)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <p className="muted small-text">
          {asDispatcher
            ? 'They get an email with a link to create a dispatcher account for your carrier.'
            : 'They get an email with a link to create their driver account. It opens the RoadHand driver app on their phone.'}
        </p>
        {emailTaken && <p className="error">That person is already on your team.</p>}
        <div className="actions">
          <button className="primary" type="submit" disabled={busy || emailTaken}>
            {busy ? 'Sending…' : asDispatcher ? 'Send dispatcher invite' : 'Send driver invite'}
          </button>
        </div>

        {sendNote && <p className={sendNote.startsWith('Not emailed') ? 'error' : 'notice'}>{sendNote}</p>}
        {justCreated && (
          <div className="notice invite-created">
            <p>
              Invite link for <strong>{justCreated.email}</strong>. They must sign up with that email. It expires{' '}
              {fmtDate(justCreated.expires_at)}.
            </p>
            <div className="link-row">
              <input readOnly value={inviteLink(justCreated.token)} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" onClick={() => void copy(justCreated.token)}>
                {copied === justCreated.token ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}
      </form>

      {error && <p className="error">{error}</p>}

      {invites.length > 0 && (
        <div>
          <h2>Pending invites</h2>
          <ul className="people">
            {invites.map((inv) => {
              const expired = new Date(inv.expires_at) < new Date()
              return (
                <li key={inv.id} className="card person">
                  <div>
                    <strong>{inv.name}</strong> <span className="role-pill">{inv.role}</span>{' '}
                    <span className="muted">{inv.email}</span>
                    <div className={expired ? 'overdue-text small-text' : 'muted small-text'}>
                      {expired ? `Expired ${fmtDate(inv.expires_at)}` : `Expires ${fmtDate(inv.expires_at)}`}
                    </div>
                  </div>
                  <div className="task-actions">
                    {!expired && (
                      <button className="small" onClick={() => void resend(inv)}>
                        Email again
                      </button>
                    )}
                    {!expired && (
                      <button className="small" onClick={() => void copy(inv.token)}>
                        {copied === inv.token ? 'Copied' : 'Copy link'}
                      </button>
                    )}
                    <button className="small ghost danger" onClick={() => void revoke(inv)}>
                      {expired ? 'Remove' : 'Revoke'}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div>
        <h2>Members</h2>
        {loading ? (
          <p className="muted">Loading…</p>
        ) : (
          <ul className="people">
            {members.map((m) => (
              <li key={m.id} className="card person">
                <div>
                  <strong>{m.name}</strong> <span className="muted">{m.email}</span>
                </div>
                <span className="role-pill">{m.role}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
