import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import type { Access, Driver, OrgSettings, Profile } from '../lib/types'

interface OfficeState {
  me: Profile
  isOwner: boolean
  people: Profile[]
  dispatchers: Profile[]
  drivers: Driver[]
  settings: OrgSettings
  reloadSettings: () => Promise<void>
  nameOf: (profileId: string | null | undefined) => string
  driverName: (driverId: string | null | undefined) => string
  /** Dispatcher whose portal is being viewed (read-only), via an approved access grant */
  viewAs: string | null
  setViewAs: (id: string | null) => void
  /** Driver the dispatcher is acting for */
  actAs: string | null
  setActAs: (id: string | null) => void
  /** Dispatcher whose data the screens show: null = everyone (owner) */
  scope: string | null
  readOnly: boolean
  /** Can the current user edit records belonging to this dispatcher? */
  canEdit: (dispatcherId: string) => boolean
  /** Accounting or Safety access (owners always; dispatchers and staff when given) */
  has: (a: Access) => boolean
  /** Whose data an Accounting or Safety screen shows: null = the whole carrier */
  scopeFor: (a: Access) => string | null
  /** Can the current user invoice this dispatcher's loads? */
  canBill: (dispatcherId: string) => boolean
  /** Can the current user edit this dispatcher's drivers (Safety can edit any)? */
  canEditDriver: (dispatcherId: string) => boolean
}

const Ctx = createContext<OfficeState | null>(null)

export function OfficeProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const me = profile!
  const isOwner = me.role === 'owner'
  const [viewAs, setViewAs] = useState<string | null>(null)
  const [actAs, setActAs] = useState<string | null>(null)

  const { rows: people } = useLive<Profile>(['profiles'], () => supabase.from('profiles').select('*').order('name'))
  const { rows: drivers } = useLive<Driver>(['drivers'], () => supabase.from('drivers').select('*').order('name'))
  const { rows: settingsRows, reload: reloadSettings } = useLive<OrgSettings>(['org_settings'], () =>
    supabase.from('org_settings').select('*'),
  )

  const value = useMemo<OfficeState>(() => {
    const byId = new Map(people.map((p) => [p.id, p.name]))
    const dById = new Map(drivers.map((d) => [d.id, d.name]))
    const scope = viewAs ?? (isOwner || me.role === 'staff' ? null : me.id)
    const has = (a: Access) => isOwner || ((me.role === 'dispatcher' || me.role === 'staff') && !!me.access?.includes(a))
    const canEdit = (dispatcherId: string) => !viewAs && (isOwner || dispatcherId === me.id)
    return {
      me,
      isOwner,
      people,
      dispatchers: people.filter((p) => p.role === 'dispatcher'),
      drivers,
      settings: settingsRows[0] ?? { org_id: me.org_id, cc_owner: true, inbox_email: null, notify_events: [] },
      reloadSettings,
      nameOf: (id) => (id ? (byId.get(id) ?? 'Unknown') : '—'),
      driverName: (id) => (id ? (dById.get(id) ?? 'Unknown driver') : '—'),
      viewAs,
      setViewAs,
      actAs,
      setActAs,
      scope,
      readOnly: !!viewAs,
      canEdit,
      has,
      scopeFor: (a) => (!viewAs && has(a) ? null : scope),
      canBill: (d) => canEdit(d) || (!viewAs && has('accounting')),
      canEditDriver: (d) => canEdit(d) || (!viewAs && has('safety')),
    }
  }, [people, drivers, settingsRows, reloadSettings, viewAs, actAs, isOwner, me])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useOffice() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useOffice must be used inside <OfficeProvider>')
  return v
}
