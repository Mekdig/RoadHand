import { useState, type FormEvent } from 'react'
import { errorMessage } from '../../lib/supabase'
import { TASK_PRIORITIES, type Profile, type Task, type TaskDraft, type TaskPriority } from '../../lib/types'

interface Props {
  dispatchers: Profile[]
  initial?: Task
  onSave: (draft: TaskDraft) => Promise<void>
  onCancel: () => void
}

/** ISO timestamp -> value for <input type="datetime-local"> in the user's local time */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function TaskForm({ dispatchers, initial, onSave, onCancel }: Props) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [assignedTo, setAssignedTo] = useState(initial?.assigned_to ?? dispatchers[0]?.id ?? '')
  const [priority, setPriority] = useState<TaskPriority>(initial?.priority ?? 'Normal')
  const [due, setDue] = useState(toLocalInput(initial?.due_at ?? null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSave({
        title: title.trim(),
        description: description.trim() || null,
        assigned_to: assignedTo,
        priority,
        due_at: due ? new Date(due).toISOString() : null,
      })
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <form className="card modal" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <h2>{initial ? 'Edit task' : 'New task'}</h2>

        <label>
          Title
          <input required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>

        <label>
          Details <span className="muted">(optional)</span>
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        <div className="row">
          <label>
            Assign to
            <select required value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}>
              {dispatchers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Priority
            <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
              {TASK_PRIORITIES.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <label>
            Due <span className="muted">(optional)</span>
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
        </div>

        {error && <p className="error">{error}</p>}

        <div className="actions">
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !assignedTo}>
            {busy ? 'Saving…' : initial ? 'Save changes' : 'Assign task'}
          </button>
        </div>
      </form>
    </div>
  )
}
