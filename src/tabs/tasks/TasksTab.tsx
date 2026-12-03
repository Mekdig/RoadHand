import { useMemo, useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { errorMessage } from '../../lib/supabase'
import type { Task, TaskStatus } from '../../lib/types'
import { TaskForm } from './TaskForm'
import { useOrgPeople, useTasks } from './useTasks'

type View = 'active' | 'done' | 'all'

const STATUS_RANK: Record<TaskStatus, number> = { 'In Progress': 0, Open: 1, Done: 2, Cancelled: 3 }
const PRIORITY_RANK = { Urgent: 0, High: 1, Normal: 2, Low: 3 } as const

function isOverdue(t: Task) {
  return !!t.due_at && t.status !== 'Done' && t.status !== 'Cancelled' && new Date(t.due_at) < new Date()
}

function formatDue(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function sortTasks(a: Task, b: Task) {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    Number(isOverdue(b)) - Number(isOverdue(a)) ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999') ||
    b.created_at.localeCompare(a.created_at)
  )
}

export function TasksTab() {
  const { profile } = useAuth()
  const isOwner = profile?.role === 'owner'
  const { tasks, loading, error, create, update, setStatus, remove } = useTasks(profile!.org_id)
  const people = useOrgPeople()
  const dispatchers = useMemo(() => people.filter((p) => p.role === 'dispatcher'), [people])
  const nameOf = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people])

  const [view, setView] = useState<View>('active')
  const [who, setWho] = useState<string>('all')
  const [editing, setEditing] = useState<Task | 'new' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const visible = useMemo(() => {
    return tasks
      .filter((t) => isOwner || t.assigned_to === profile!.id)
      .filter((t) =>
        view === 'all' ? true : view === 'done' ? t.status === 'Done' || t.status === 'Cancelled' : t.status === 'Open' || t.status === 'In Progress',
      )
      .filter((t) => !isOwner || who === 'all' || t.assigned_to === who)
      .sort(sortTasks)
  }, [tasks, isOwner, profile, view, who])

  const counts = useMemo(() => {
    const mine = tasks.filter((t) => isOwner || t.assigned_to === profile!.id)
    return {
      open: mine.filter((t) => t.status === 'Open').length,
      progress: mine.filter((t) => t.status === 'In Progress').length,
      overdue: mine.filter(isOverdue).length,
    }
  }, [tasks, isOwner, profile])

  async function run(fn: () => Promise<void>) {
    setActionError(null)
    try {
      await fn()
    } catch (err) {
      setActionError(errorMessage(err))
    }
  }

  return (
    <section className="tasks">
      <div className="tasks-header">
        <div>
          <h1>{isOwner ? 'Task assignments' : 'My tasks'}</h1>
          <p className="muted">
            {counts.open} open · {counts.progress} in progress
            {counts.overdue > 0 && <span className="overdue-text"> · {counts.overdue} overdue</span>}
          </p>
        </div>
        {isOwner && (
          <button className="primary" onClick={() => setEditing('new')} disabled={dispatchers.length === 0}>
            + New task
          </button>
        )}
      </div>

      {isOwner && people.length > 0 && dispatchers.length === 0 && (
        <p className="notice">
          There are no dispatchers in your carrier yet. Invite them from the Team tab, then assign them tasks here.
        </p>
      )}

      <div className="toolbar">
        <div className="segmented" role="tablist">
          {(['active', 'done', 'all'] as View[]).map((v) => (
            <button key={v} className={view === v ? 'seg active' : 'seg'} onClick={() => setView(v)}>
              {v === 'active' ? 'Active' : v === 'done' ? 'Completed' : 'All'}
            </button>
          ))}
        </div>
        {isOwner && dispatchers.length > 0 && (
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Filter by dispatcher">
            <option value="all">All dispatchers</option>
            {dispatchers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {(error || actionError) && <p className="error">{error ?? actionError}</p>}

      {loading ? (
        <p className="muted">Loading tasks…</p>
      ) : visible.length === 0 ? (
        <div className="empty card">
          {view === 'active'
            ? isOwner
              ? 'No active tasks. Assign one with “New task”.'
              : 'Nothing assigned to you right now.'
            : 'No tasks here.'}
        </div>
      ) : (
        <ul className="task-list">
          {visible.map((t) => (
            <li key={t.id} className={`card task status-${t.status.replace(' ', '-').toLowerCase()}`}>
              <div className="task-main">
                <div className="task-title-row">
                  <span className={`priority p-${t.priority.toLowerCase()}`}>{t.priority}</span>
                  <h3>{t.title}</h3>
                </div>
                {t.description && <p className="task-desc">{t.description}</p>}
                <div className="task-meta">
                  {isOwner && <span>→ {nameOf.get(t.assigned_to) ?? 'Unknown'}</span>}
                  {t.due_at && (
                    <span className={isOverdue(t) ? 'overdue-text' : undefined}>
                      Due {formatDue(t.due_at)}
                      {isOverdue(t) && ' (overdue)'}
                    </span>
                  )}
                  {t.completed_at && <span>Completed {formatDue(t.completed_at)}</span>}
                  {!isOwner && <span>From {nameOf.get(t.created_by) ?? 'owner'}</span>}
                </div>
              </div>

              <div className="task-side">
                <span className={`status-pill s-${t.status.replace(' ', '-').toLowerCase()}`}>{t.status}</span>
                <div className="task-actions">
                  {t.status === 'Open' && (
                    <button className="small" onClick={() => run(() => setStatus(t.id, 'In Progress'))}>
                      Start
                    </button>
                  )}
                  {(t.status === 'Open' || t.status === 'In Progress') && (
                    <button className="small primary" onClick={() => run(() => setStatus(t.id, 'Done'))}>
                      Mark done
                    </button>
                  )}
                  {t.status === 'Done' && (
                    <button className="small" onClick={() => run(() => setStatus(t.id, 'Open'))}>
                      Reopen
                    </button>
                  )}
                  {isOwner && (
                    <>
                      {t.status === 'Cancelled' ? (
                        <button className="small" onClick={() => run(() => setStatus(t.id, 'Open'))}>
                          Restore
                        </button>
                      ) : (
                        t.status !== 'Done' && (
                          <button className="small ghost" onClick={() => run(() => setStatus(t.id, 'Cancelled'))}>
                            Cancel
                          </button>
                        )
                      )}
                      <button className="small ghost" onClick={() => setEditing(t)}>
                        Edit
                      </button>
                      <button
                        className="small ghost danger"
                        onClick={() => {
                          if (confirm(`Delete “${t.title}”? This can't be undone.`)) void run(() => remove(t.id))
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <TaskForm
          dispatchers={dispatchers}
          initial={editing === 'new' ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSave={async (draft) => {
            if (editing === 'new') await create(draft)
            else await update(editing.id, draft)
            setEditing(null)
          }}
        />
      )}
    </section>
  )
}
