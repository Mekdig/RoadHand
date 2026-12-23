import { useEffect, useState, type ReactNode } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import { SetNewPassword } from './screens/Password'
import { ProfileModal } from './screens/Profile'
import { SignIn } from './screens/SignIn'
import { CreateCarrier } from './screens/CreateCarrier'
import { JoinCarrier } from './screens/JoinCarrier'
import { captureInviteToken, clearInviteToken } from './lib/invite'
import { supabase } from './lib/supabase'
import { useLive } from './lib/useLive'
import type { Access, Role } from './lib/types'
import { TasksTab } from './tabs/tasks/TasksTab'
import { TeamTab } from './tabs/team/TeamTab'
import { OfficeProvider, useOffice } from './office/OfficeContext'
import {
  BrokerInbox,
  DocumentHub,
  Drivers,
  LoadManager,
  RateCons,
  Requests,
  StatusMonitor,
} from './office/pages1'
import { AccessPanel, Activity, Chats, Reports, Settings, TimeClock } from './office/pages2'
import { DriverApp } from './driver/DriverApp'
import { Schedule } from './office/Schedule'
import { Compliance, useComplianceAlerts } from './office/Compliance'
import { Invoices, isOverdue, useInvoices } from './office/Invoices'
import { AccountingSettings, Collections, Factoring } from './office/Accounting'
import { Dashboard } from './office/Dashboard'
import { Settlements } from './office/Settlements'
import { Expenses } from './office/Expenses'
import { Today } from './office/Today'
import { Logo } from './ui/ui'
import { ThemeSelect } from './ui/ThemeSelect'

interface Page {
  id: string
  label: string
  group: string
  roles: Role[]
  /** Also shown to anyone with this access (dispatchers or staff given it) */
  access?: Access
  render: (go: (id: string) => void) => ReactNode
}

// Add new pages here. `roles` controls who sees the page.
const PAGES: Page[] = [
  { id: 'dashboard', label: 'Dashboard', group: 'Overview', roles: ['owner', 'dispatcher', 'staff'], render: (go) => <Dashboard go={go} /> },
  { id: 'today', label: 'Today', group: 'Overview', roles: ['owner', 'dispatcher'], render: () => <Today /> },
  { id: 'monitor', label: 'Status monitor', group: 'Overview', roles: ['owner', 'dispatcher'], render: (go) => <StatusMonitor go={go} /> },
  { id: 'schedule', label: 'Schedule', group: 'Overview', roles: ['owner', 'dispatcher'], access: 'safety', render: () => <Schedule /> },
  { id: 'tasks', label: 'Tasks', group: 'Overview', roles: ['owner', 'dispatcher'], render: () => <TasksTab /> },
  { id: 'loads', label: 'Load manager', group: 'Loads', roles: ['owner', 'dispatcher'], render: () => <LoadManager /> },
  { id: 'ratecons', label: 'Rate confirmations', group: 'Loads', roles: ['owner', 'dispatcher'], render: () => <RateCons /> },
  { id: 'docs', label: 'Document hub', group: 'Loads', roles: ['owner', 'dispatcher'], render: () => <DocumentHub /> },
  { id: 'requests', label: 'Accessory requests', group: 'Loads', roles: ['owner', 'dispatcher'], render: () => <Requests /> },
  { id: 'inbox', label: 'Broker emails', group: 'Loads', roles: ['owner', 'dispatcher'], render: () => <BrokerInbox /> },
  { id: 'invoices', label: 'Invoices', group: 'Accounting', roles: ['owner', 'dispatcher'], access: 'accounting', render: () => <Invoices /> },
  { id: 'factoring', label: 'Factoring', group: 'Accounting', roles: ['owner', 'dispatcher'], access: 'accounting', render: () => <Factoring /> },
  { id: 'collections', label: 'Collections', group: 'Accounting', roles: ['owner', 'dispatcher'], access: 'accounting', render: () => <Collections /> },
  { id: 'settlements', label: 'Driver settlements', group: 'Accounting', roles: ['owner'], access: 'accounting', render: () => <Settlements /> },
  { id: 'expenses', label: 'Company expenses', group: 'Accounting', roles: ['owner'], access: 'accounting', render: () => <Expenses /> },
  { id: 'invoice-settings', label: 'Invoice settings', group: 'Accounting', roles: ['owner', 'dispatcher'], access: 'accounting', render: () => <AccountingSettings /> },
  { id: 'drivers', label: 'Drivers', group: 'People', roles: ['owner', 'dispatcher'], access: 'safety', render: () => <Drivers /> },
  { id: 'compliance', label: 'Compliance', group: 'People', roles: ['owner', 'dispatcher'], access: 'safety', render: (go) => <Compliance go={go} /> },
  { id: 'chats', label: 'Chats', group: 'People', roles: ['owner', 'dispatcher', 'staff'], render: () => <Chats /> },
  { id: 'clock', label: 'Time clock', group: 'People', roles: ['owner', 'dispatcher'], render: () => <TimeClock /> },
  {
    id: 'team',
    label: 'Team',
    group: 'People',
    roles: ['owner', 'dispatcher'],
    render: () => <TeamPage />,
  },
  { id: 'reports', label: 'Load reports', group: 'Records', roles: ['owner', 'dispatcher'], render: () => <Reports /> },
  { id: 'activity', label: 'Activity', group: 'Records', roles: ['owner', 'dispatcher'], render: () => <Activity /> },
  { id: 'settings', label: 'Settings', group: 'Records', roles: ['owner', 'dispatcher'], render: () => <Settings /> },
]

function TeamPage() {

  return (
    <div className="stack">
      <TeamTab />
      <AccessPanel />
    </div>
  )
}

function useBadges() {
  const { scope } = useOffice()
  const { rows: reqs } = useLive<{ id: string; load_id: string }>(['requests'], () =>
    supabase.from('requests').select('id,load_id').eq('status', 'Pending'),
  )
  const { rows: mail } = useLive<{ id: string; load_id: string }>(['email_messages'], () =>
    supabase.from('email_messages').select('id,load_id').eq('direction', 'in').eq('is_read', false),
  )
  const { rows: loads } = useLive<{ id: string; dispatcher_id: string }>(['loads'], () =>
    supabase.from('loads').select('id,dispatcher_id'),
  )
  const mine = new Set(loads.filter((l) => !scope || l.dispatcher_id === scope).map((l) => l.id))
  const alerts = useComplianceAlerts()
  const { rows: invoices } = useInvoices()
  return {
    invoices: invoices.filter((i) => mine.has(i.load_id) && isOverdue(i)).length,
    compliance: alerts.length,
    requests: reqs.filter((r) => mine.has(r.load_id)).length,
    inbox: mail.filter((m) => mine.has(m.load_id)).length,
  } as Record<string, number>
}

function Office() {
  const { me, viewAs, setViewAs, nameOf, actAs, setActAs, drivers } = useOffice()
  const { org, signOut } = useAuth()
  const [pwOpen, setPwOpen] = useState(false)
  const [page, setPage] = useState('dashboard')
  const [menuOpen, setMenuOpen] = useState(false)
  const badges = useBadges()
  const { has } = useOffice()
  const pages = PAGES.filter((p) => p.roles.includes(me.role) || (!!p.access && has(p.access)))
  const current = pages.find((p) => p.id === page) ?? pages[0]
  const groups = [...new Set(pages.map((p) => p.group))]
  const go = (id: string) => {
    setPage(id)
    setMenuOpen(false)
  }

  const actingDriver = actAs ? drivers.find((d) => d.id === actAs) : undefined
  if (actingDriver) return <DriverApp actingFor={actingDriver} onExit={() => setActAs(null)} />

  return (
    <div className="shell">
      <aside className={menuOpen ? 'side open' : 'side'}>
        <div className="row between">
          <Logo />
          <button className="small menu-btn" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen}>
            Menu
          </button>
        </div>
        <div className="who">
          <div className="org">{org?.name}</div>
          {me.name} · <span className="role-pill">{me.role}</span>
        </div>
        <nav className="nav">
          {groups.map((g) => (
            <div key={g} className="nav">
              <div className="nav-group">{g}</div>
              {pages
                .filter((p) => p.group === g)
                .map((p) => (
                  <button key={p.id} className={p.id === current.id ? 'on' : ''} onClick={() => go(p.id)}>
                    {p.label}
                    {badges[p.id] ? <span className="badge">{badges[p.id]}</span> : null}
                  </button>
                ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <ThemeSelect />
          <button className="small" onClick={() => setPwOpen(true)}>
            My profile
          </button>
          <button className="small" onClick={() => void signOut()}>
            Sign out
          </button>
          {pwOpen && <ProfileModal onClose={() => setPwOpen(false)} />}
        </div>
      </aside>
      <main className="main">
        {viewAs && (
          <div className="banner">
            <span>
              Viewing <b>{nameOf(viewAs)}</b>'s portal (view only)
            </span>
            <button className="small" onClick={() => setViewAs(null)}>
              Exit
            </button>
          </div>
        )}
        {current.render(go)}
      </main>
    </div>
  )
}

function Root() {
  const { loading, session, profile, resetLink } = useAuth()
  const [inviteToken, setInviteToken] = useState(() => captureInviteToken())

  // Someone already in a carrier doesn't need a leftover invite
  useEffect(() => {
    if (profile && inviteToken) {
      clearInviteToken()
      setInviteToken(null)
    }
  }, [profile, inviteToken])

  if (loading) return <div className="center muted">Loading…</div>
  if (!session) return <SignIn inviteToken={inviteToken} resetExpired={resetLink === 'expired'} />
  if (resetLink === 'recovery') return <SetNewPassword />
  if (!profile)
    return inviteToken ? (
      <JoinCarrier token={inviteToken} onDismiss={() => setInviteToken(null)} />
    ) : (
      <CreateCarrier />
    )
  if (profile.role === 'driver') return <DriverApp />
  return (
    <OfficeProvider>
      <Office />
    </OfficeProvider>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <Root />
    </AuthProvider>
  )
}
