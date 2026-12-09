import { Logo } from '../ui/ui'
import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { errorMessage, supabase } from '../lib/supabase'

/** Shown to a signed-in user who isn't part of a carrier yet. */
export function CreateCarrier() {
  const { refreshProfile, signOut, session } = useAuth()
  const [carrierName, setCarrierName] = useState('')
  const [ownerName, setOwnerName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('create_carrier', {
      p_carrier_name: carrierName.trim(),
      p_owner_name: ownerName.trim(),
    })
    if (error) {
      setError(errorMessage(error))
      setBusy(false)
      return
    }
    await refreshProfile()
  }

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <Logo />
        <h1>Set up your carrier</h1>
        <p className="muted">
          Signed in as {session?.user.email}. If you were invited as a dispatcher or driver, ask your carrier owner to
          add you instead.
        </p>
        <label>
          Carrier name
          <input required value={carrierName} onChange={(e) => setCarrierName(e.target.value)} />
        </label>
        <label>
          Your name
          <input required value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create carrier'}
        </button>
        <button type="button" className="link" onClick={() => void signOut()}>
          Sign out
        </button>
      </form>
    </div>
  )
}
