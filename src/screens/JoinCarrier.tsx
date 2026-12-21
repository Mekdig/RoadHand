import { roleLabel } from '../tabs/team/TeamTab'
import { Logo } from '../ui/ui'
import { useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { clearInviteToken, fetchInvite, type InviteInfo } from '../lib/invite'
import { errorMessage, supabase } from '../lib/supabase'

/** Shown to a signed-in user with no carrier yet who arrived through an invite link. */
export function JoinCarrier({ token, onDismiss }: { token: string; onDismiss: () => void }) {
  const { session, refreshProfile, signOut } = useAuth()
  const [invite, setInvite] = useState<InviteInfo | null | 'missing'>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetchInvite(token).then((inv) => {
      if (active) setInvite(inv ?? 'missing')
    })
    return () => {
      active = false
    }
  }, [token])

  async function accept() {
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('accept_invite', { p_token: token })
    if (error) {
      setError(errorMessage(error))
      setBusy(false)
      return
    }
    clearInviteToken()
    await refreshProfile()
  }

  function dismiss() {
    clearInviteToken()
    onDismiss()
  }

  const myEmail = session?.user.email?.toLowerCase() ?? ''

  let body
  if (invite === null) {
    body = <p className="muted">Loading invite…</p>
  } else if (invite === 'missing' || invite.status !== 'Pending' || invite.expired) {
    body = (
      <>
        <p className="error">
          {invite === 'missing'
            ? 'This invite link is not valid.'
            : invite.expired
              ? 'This invite has expired.'
              : `This invite was already ${invite.status.toLowerCase()}.`}{' '}
          Ask whoever invited you for a new link.
        </p>
        <button className="link" type="button" onClick={dismiss}>
          Set up my own carrier instead
        </button>
      </>
    )
  } else if (invite.email !== myEmail) {
    body = (
      <>
        <p className="error">
          This invite is for <strong>{invite.email}</strong>, but you're signed in as <strong>{myEmail}</strong>.
        </p>
        <button className="primary" type="button" onClick={() => void signOut()}>
          Sign out and use {invite.email}
        </button>
        <button className="link" type="button" onClick={dismiss}>
          Ignore this invite
        </button>
      </>
    )
  } else {
    body = (
      <>
        <p>
          <strong>{invite.carrier_name}</strong> invited you to join as <strong>{roleLabel(invite.role, invite.access)}</strong>, under the
          name <strong>{invite.invitee_name}</strong>.
        </p>
        {error && <p className="error">{error}</p>}
        <button className="primary" type="button" onClick={() => void accept()} disabled={busy}>
          {busy ? 'Joining…' : `Join ${invite.carrier_name}`}
        </button>
        <button className="link" type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </>
    )
  }

  return (
    <div className="auth-page">
      <div className="card auth-card">
        <Logo />
        <h1>Join a carrier</h1>
        {body}
      </div>
    </div>
  )
}
