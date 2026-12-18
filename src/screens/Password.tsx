import { useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { MIN_PASSWORD } from '../lib/passwordReset'
import { useAuth } from '../auth/AuthProvider'
import { Logo, Modal } from '../ui/ui'

type Labels = {
  current: string; next: string; confirm: string; mismatch: string; short: string; wrongCurrent: string
  save: string; saving: string; done: string; cancel: string; title: string
}
const EN: Labels = {
  current: 'Current password', next: 'New password', confirm: 'Confirm new password',
  mismatch: 'The two new passwords do not match.', short: `Use at least ${MIN_PASSWORD} characters.`,
  wrongCurrent: 'Your current password is not correct.', save: 'Save new password', saving: 'Saving…',
  done: 'Your password was changed.', cancel: 'Cancel', title: 'Change password',
}

function check(next: string, confirm: string, l: Labels) {
  if (next.length < MIN_PASSWORD) return l.short
  if (next !== confirm) return l.mismatch
  return null
}

/** Shown after someone opens the reset link from their email. */
export function SetNewPassword() {
  const { session, finishReset, signOut } = useAuth()
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const bad = check(next, confirm, EN)
    if (bad) return setError(bad)
    setBusy(true)
    setError(null)
    const { error } = await supabase.auth.updateUser({ password: next })
    setBusy(false)
    if (error) return setError(errorMessage(error))
    finishReset()
  }

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <Logo />
        <p className="muted">
          Set a new password for <strong>{session?.user.email}</strong>
        </p>
        <label>
          New password
          <input type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label>
          Confirm new password
          <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <p className="muted small-text">At least {MIN_PASSWORD} characters.</p>
        {error && <p className="error">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save new password'}
        </button>
        <button type="button" className="link" onClick={() => void signOut()}>
          Cancel and sign out
        </button>
      </form>
    </div>
  )
}

/** For someone already signed in. Asks for the current password first. */
export function ChangePasswordModal({ onClose, labels }: { onClose: () => void; labels?: Partial<Labels> }) {
  const l = { ...EN, ...labels }
  const { session } = useAuth()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const bad = check(next, confirm, l)
    if (bad) return setError(bad)
    setBusy(true)
    setError(null)
    try {
      const email = session?.user.email ?? ''
      const { error: wrong } = await supabase.auth.signInWithPassword({ email, password: current })
      if (wrong) throw new Error(l.wrongCurrent)
      const { error } = await supabase.auth.updateUser({ password: next })
      if (error) throw error
      setDone(true)
    } catch (err) {
      setError(errorMessage(err))
    }
    setBusy(false)
  }

  return (
    <Modal title={l.title} onClose={onClose}>
      {done ? (
        <div className="stack">
          <p className="notice">{l.done}</p>
          <div className="actions">
            <button className="primary" onClick={onClose}>
              OK
            </button>
          </div>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <label>
            {l.current}
            <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label>
            {l.next}
            <input type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <label>
            {l.confirm}
            <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <p className="muted small-text">{l.short}</p>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button type="button" className="ghost" onClick={onClose}>
              {l.cancel}
            </button>
            <button className="primary" disabled={busy}>
              {busy ? l.saving : l.save}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
