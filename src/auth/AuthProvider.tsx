import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { clearResetMarker, readResetLinkState } from '../lib/passwordReset'
import type { Org, Profile } from '../lib/types'

interface AuthState {
  /** true until we know whether someone is signed in and have loaded their profile */
  loading: boolean
  session: Session | null
  /** null when signed in but not yet part of a carrier */
  profile: Profile | null
  org: Org | null
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
  /** 'recovery' after opening a password-reset link; 'expired' if that link no longer works */
  resetLink: 'none' | 'recovery' | 'expired'
  finishReset: () => void
}

// Captured before supabase-js reads and clears the link details from the address bar
const INITIAL_RESET = readResetLinkState()

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [org, setOrg] = useState<Org | null>(null)
  const [loading, setLoading] = useState(true)
  const [resetLink, setResetLink] = useState<'none' | 'recovery' | 'expired'>(
    INITIAL_RESET === 'ok' ? 'recovery' : INITIAL_RESET,
  )

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null)
      setOrg(null)
      return
    }
    const { data: p } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', s.user.id)
      .maybeSingle<Profile>()
    setProfile(p ?? null)
    if (p) {
      const { data: o } = await supabase.from('orgs').select('id, name').eq('id', p.org_id).maybeSingle<Org>()
      setOrg(o ?? null)
    } else {
      setOrg(null)
    }
  }, [])

  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return
      setSession(data.session)
      await loadProfile(data.session)
      if (active) setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setResetLink('recovery')
      setSession(s)
      // Defer DB calls out of the auth callback (supabase-js recommendation)
      setTimeout(() => {
        void loadProfile(s)
      }, 0)
    })
    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [loadProfile])

  const value: AuthState = {
    loading,
    session,
    profile,
    org,
    refreshProfile: () => loadProfile(session),
    signOut: async () => {
      setResetLink('none')
      await supabase.auth.signOut()
    },
    resetLink,
    finishReset: () => {
      clearResetMarker()
      setResetLink('none')
    },
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
