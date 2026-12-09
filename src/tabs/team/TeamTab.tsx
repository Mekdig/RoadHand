import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { inviteLink } from '../../lib/invite'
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
      supabase.from('invites').select('*').eq('status', 'Pending').eq('role', 'dispatcher').order('created_at', { ascending: false }),
    ])
    if (m.error || i.error) setError(errorMessage(m.error ?? i.error))
    setMembers((m.data ?? []) as Profile[])
    setInvites((i.data ?? []) as Invite[])
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function sendInvite(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { data, error } = await supabase
      .from('invites')
      .insert({ org_id: profile!.org_id, name: name.trim(), email: email.trim().toLowerCase() })
      .select()
      .single<Invite>()
    setBusy(false)
    if (error) {
      setError(
        error.code === '23505'
          ? 'There is already a pending invite for that email. Copy its link below, or revoke it first.'
          : errorMessage(error),
      )
      return
    }
    setName('')
    setEmail('')
    setJustCreated(data)
    setInvites((prev) => [data, ...prev])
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

  return (
    <section className="team">
      <div>
        <h1>Team</h1>
        <p className="muted">Invite dispatchers to your carrier. They'll appear in the Tasks tab once they join.</p>
      </div>

      <form className="card invite-form" onSubmit={sendInvite}>
        <h2>Invite a dispatcher</h2>
        <div className="row">
          <label>
            Name
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Jordan Smith" />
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
        {emailTaken && <p className="error">That person is already on your team.</p>}
        <div className="actions">
          <button className="primary" type="submit" disabled={busy || emailTaken}>
            {busy ? 'Creating…' : 'Create invite link'}
          </button>
        </div>

        {justCreated && (
          <div className="notice invite-created">
            <p>
              Send this link to <strong>{justCreated.email}</strong>. They must sign up with that email. It expires{' '}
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
                    <strong>{inv.name}</strong> <span className="muted">{inv.email}</span>
                    <div className={expired ? 'overdue-text small-text' : 'muted small-text'}>
                      {expired ? `Expired ${fmtDate(inv.expires_at)}` : `Expires ${fmtDate(inv.expires_at)}`}
                    </div>
                  </div>
                  <div className="task-actions">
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
