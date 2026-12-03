import { useEffect, useState, type ReactNode } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import { SignIn } from './screens/SignIn'
import { CreateCarrier } from './screens/CreateCarrier'
import { JoinCarrier } from './screens/JoinCarrier'
import { TeamTab } from './tabs/team/TeamTab'
import { captureInviteToken, clearInviteToken } from './lib/invite'
import { TasksTab } from './tabs/tasks/TasksTab'
import type { Role } from './lib/types'

interface TabDef {
  id: string
  label: string
  roles: Role[]
  render: () => ReactNode
}

// Add new tabs here. `roles` controls who sees the tab.
const TABS: TabDef[] = [
  { id: 'tasks', label: 'Tasks', roles: ['owner', 'dispatcher'], render: () => <TasksTab /> },
  { id: 'team', label: 'Team', roles: ['owner'], render: () => <TeamTab /> },
]

function Shell() {
  const { loading, session, profile, org, signOut } = useAuth()
  const [active, setActive] = useState('tasks')
  const [inviteToken, setInviteToken] = useState(() => captureInviteToken())

  // Someone already in a carrier doesn't need a leftover invite
  useEffect(() => {
    if (profile && inviteToken) {
      clearInviteToken()
      setInviteToken(null)
    }
  }, [profile, inviteToken])

  if (loading) return <div className="center muted">Loading…</div>
  if (!session) return <SignIn inviteToken={inviteToken} />
  if (!profile)
    return inviteToken ? (
      <JoinCarrier token={inviteToken} onDismiss={() => setInviteToken(null)} />
    ) : (
      <CreateCarrier />
    )

  const tabs = TABS.filter((t) => t.roles.includes(profile.role))
  const current = tabs.find((t) => t.id === active) ?? tabs[0]

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand">RoadHand</span>
          {org && <span className="org-name">{org.name}</span>}
        </div>
        <nav className="tabs" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === current?.id}
              className={t.id === current?.id ? 'tab active' : 'tab'}
              onClick={() => setActive(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <span className="who">
            {profile.name} <span className="role-pill">{profile.role}</span>
          </span>
          <button className="ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="content">
        {current ? current.render() : <p className="muted">There's nothing here for your role yet.</p>}
      </main>
    </div>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  )
}
