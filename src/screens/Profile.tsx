import { useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { Modal } from '../ui/ui'
import { ChangePasswordModal } from './Password'

type Labels = {
  title: string; name: string; phone: string; email: string; role: string; carrier: string
  save: string; saving: string; saved: string; cancel: string; changeEmail: string; newEmail: string
  sendLink: string; emailSent: string; pending: string; password: string
}
const EN: Labels = {
  title: 'My profile', name: 'Full name', phone: 'Phone', email: 'Email', role: 'Role', carrier: 'Carrier',
  save: 'Save changes', saving: 'Saving…', saved: 'Saved.', cancel: 'Close', changeEmail: 'Change email',
  newEmail: 'New email address', sendLink: 'Send confirmation link',
  emailSent: 'Check your inbox. We sent confirmation links to your current and new email. Your email changes once you confirm.',
  pending: 'Waiting for confirmation:', password: 'Change password',
}

export function ProfileModal({
  onClose,
  labels,
  passwordLabels,
}: {
  onClose: () => void
  labels?: Partial<Labels>
  passwordLabels?: Parameters<typeof ChangePasswordModal>[0]['labels']
}) {
  const l = { ...EN, ...labels }
  const { profile, org, session, refreshProfile } = useAuth()
  const [name, setName] = useState(profile?.name ?? '')
  const [phone, setPhone] = useState(profile?.phone ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [emailMsg, setEmailMsg] = useState<string | null>(null)
  const [pwOpen, setPwOpen] = useState(false)
  const pendingEmail = (session?.user as { new_email?: string } | undefined)?.new_email

  if (pwOpen) return <ChangePasswordModal labels={passwordLabels} onClose={() => setPwOpen(false)} />

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!profile) return
    setBusy(true)
    setErr(null)
    setMsg(null)
    const { error } = await supabase
      .from('profiles')
      .update({ name: name.trim(), phone: phone.trim() || null })
      .eq('id', profile.id)
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    await refreshProfile()
    setMsg(l.saved)
  }

  async function changeEmail(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    const { error } = await supabase.auth.updateUser(
      { email: newEmail.trim() },
      { emailRedirectTo: window.location.origin },
    )
    setBusy(false)
    if (error) return setErr(errorMessage(error))
    setEmailMsg(l.emailSent)
    setEmailOpen(false)
    setNewEmail('')
  }

  return (
    <Modal title={l.title} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label>
          {l.name}
          <input required maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {l.phone}
          <input type="tel" maxLength={30} autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <div className="kv">
          <span>{l.email}</span>
          <span>
            <span dir="ltr">{profile?.email}</span>{' '}
            {!emailOpen && (
              <button type="button" className="link" onClick={() => setEmailOpen(true)}>
                {l.changeEmail}
              </button>
            )}
            {pendingEmail && (
              <div className="muted small-text">
                {l.pending} <span dir="ltr">{pendingEmail}</span>
              </div>
            )}
          </span>
          <span>{l.role}</span>
          <span style={{ textTransform: 'capitalize' }}>{profile?.role}</span>
          <span>{l.carrier}</span>
          <span>{org?.name}</span>
        </div>
        {msg && <p className="notice">{msg}</p>}
        {err && !emailOpen && <p className="error">{err}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={() => setPwOpen(true)}>
            {l.password}
          </button>
          <button type="button" className="ghost" onClick={onClose}>
            {l.cancel}
          </button>
          <button className="primary" disabled={busy}>
            {busy ? l.saving : l.save}
          </button>
        </div>
      </form>
      {emailOpen && (
        <form className="stack card pad" style={{ marginTop: 12 }} onSubmit={changeEmail}>
          <label>
            {l.newEmail}
            <input type="email" required autoComplete="email" dir="ltr" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
          </label>
          {err && <p className="error">{err}</p>}
          <div className="actions">
            <button type="button" className="ghost" onClick={() => setEmailOpen(false)}>
              {l.cancel}
            </button>
            <button className="primary" disabled={busy}>
              {l.sendLink}
            </button>
          </div>
        </form>
      )}
      {emailMsg && <p className="notice" style={{ marginTop: 12 }}>{emailMsg}</p>}
    </Modal>
  )
}
