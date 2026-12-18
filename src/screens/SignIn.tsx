import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage, supabase } from '../lib/supabase'
import { fetchInvite, inviteLink, type InviteInfo } from '../lib/invite'
import { Logo } from '../ui/ui'
import { MIN_PASSWORD, sendResetEmail } from '../lib/passwordReset'

export function SignIn({ inviteToken, resetExpired }: { inviteToken: string | null; resetExpired?: boolean }) {
  const [invite, setInvite] = useState<InviteInfo | null>(null)
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot'>(
    resetExpired ? 'forgot' : inviteToken ? 'signup' : 'signin',
  )
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(
    resetExpired ? 'That reset link has expired or was already used. Enter your email to get a new one.' : null,
  )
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
      if (mode === 'forgot') {
        await sendResetEmail(email)
        // Same message whether or not the account exists, so emails can't be guessed
        setNotice('If an account uses that email, a reset link is on its way. Check your inbox (and spam).')
      } else if (mode === 'signin') {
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

  function switchTo(m: 'signin' | 'signup' | 'forgot') {
    setMode(m)
    setError(null)
    setNotice(null)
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
          <p className="muted">
            {mode === 'signin'
              ? 'Sign in to your carrier'
              : mode === 'forgot'
                ? "Reset your password. We'll email you a link."
                : 'Create your account'}
          </p>
        )}

        <label>
          Email
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode !== 'forgot' && (
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'signup' ? MIN_PASSWORD : 6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {mode === 'signin' && (
          <button type="button" className="link" style={{ alignSelf: 'flex-end', marginTop: -6 }} onClick={() => switchTo('forgot')}>
            Forgot password?
          </button>
        )}

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'forgot' ? 'Email me a reset link' : 'Create account'}
        </button>

        <button type="button" className="link" onClick={() => switchTo(mode === 'signin' ? 'signup' : 'signin')}>
          {mode === 'signin' ? 'New here? Create an account' : mode === 'forgot' ? 'Back to sign in' : 'Already have an account? Sign in'}
        </button>
      </form>
    </div>
  )
}
