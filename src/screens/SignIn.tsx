import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { fetchInvite, inviteLink, type InviteInfo } from '../lib/invite'
import { Logo } from '../ui/ui'

export function SignIn({ inviteToken }: { inviteToken: string | null }) {
  const [invite, setInvite] = useState<InviteInfo | null>(null)
  const [mode, setMode] = useState<'signin' | 'signup'>(inviteToken ? 'signup' : 'signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!inviteToken) return
    let active = true
    fetchInvite(inviteToken).then((inv) => {
      if (!active || !inv) return
      setInvite(inv)
      if (inv.status === 'Pending' && !inv.expired) setEmail(inv.email)
    })
    return () => {
      active = false
    }
  }, [inviteToken])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      } else {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          // Keep the invite through the email-confirmation round trip
          options: { emailRedirectTo: inviteToken ? inviteLink(inviteToken) : window.location.origin },
        })
        if (error) throw error
        if (!data.session) setNotice('Check your email to confirm your account, then sign in.')
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const liveInvite = invite && invite.status === 'Pending' && !invite.expired

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <Logo />

        {liveInvite ? (
          <p className="notice">
            You've been invited to join <strong>{invite.carrier_name}</strong> as a {invite.role}. Create an account
            with <strong>{invite.email}</strong> to accept.
          </p>
        ) : invite ? (
          <p className="error">
            This invite link {invite.expired ? 'has expired' : `was already ${invite.status.toLowerCase()}`}. Ask your
            carrier owner for a new one.
          </p>
        ) : (
          <p className="muted">{mode === 'signin' ? 'Sign in to your carrier' : 'Create your account'}</p>
        )}

        <label>
          Email
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
        </button>

        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === 'signin' ? 'signup' : 'signin')
            setError(null)
            setNotice(null)
          }}
        >
          {mode === 'signin' ? 'New here? Create an account' : 'Already have an account? Sign in'}
        </button>
      </form>
    </div>
  )
}
