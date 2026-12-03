import { useCallback, useEffect, useState } from 'react'
import { errorMessage, supabase } from '../../lib/supabase'
import type { Profile, Task, TaskDraft, TaskStatus } from '../../lib/types'

/**
 * Loads tasks the signed-in user can see (RLS decides: owners get the whole org,
 * dispatchers get their own) and keeps them live via Realtime.
 */
export function useTasks(orgId: string) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) setError(errorMessage(error))
    else {
      setTasks((data ?? []) as Task[])
      setError(null)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
    const channel = supabase
      .channel(`tasks:${orgId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: `org_id=eq.${orgId}` }, (msg) => {
        setTasks((prev) => {
          if (msg.eventType === 'DELETE') return prev.filter((t) => t.id !== (msg.old as Partial<Task>).id)
          const row = msg.new as Task
          const i = prev.findIndex((t) => t.id === row.id)
          if (i === -1) return [row, ...prev]
          const next = prev.slice()
          next[i] = row
          return next
        })
      })
      .subscribe()
    return () => {
      void supabase.removeChannel(channel)
    }
  }, [orgId, load])

  /** Replace or insert a row locally so the UI updates without waiting for Realtime. */
  const upsertLocal = (row: Task) =>
    setTasks((prev) => {
      const i = prev.findIndex((t) => t.id === row.id)
      if (i === -1) return [row, ...prev]
      const next = prev.slice()
      next[i] = row
      return next
    })

  const create = async (draft: TaskDraft) => {
    const { data, error } = await supabase
      .from('tasks')
      .insert({ ...draft, org_id: orgId })
      .select()
      .single<Task>()
    if (error) throw error
    upsertLocal(data)
  }

  const update = async (id: string, draft: TaskDraft) => {
    const { data, error } = await supabase.from('tasks').update(draft).eq('id', id).select().single<Task>()
    if (error) throw error
    upsertLocal(data)
  }

  const setStatus = async (id: string, status: TaskStatus) => {
    const { data, error } = await supabase.rpc('set_task_status', { p_task: id, p_status: status }).single<Task>()
    if (error) throw error
    upsertLocal(data)
  }

  const remove = async (id: string) => {
    const { error } = await supabase.from('tasks').delete().eq('id', id)
    if (error) throw error
    setTasks((prev) => prev.filter((t) => t.id !== id))
  }

  return { tasks, loading, error, reload: load, create, update, setStatus, remove }
}

/** Everyone in the org the owner can assign to (dispatchers), plus a name lookup for all profiles. */
export function useOrgPeople() {
  const [people, setPeople] = useState<Profile[]>([])
  useEffect(() => {
    supabase
      .from('profiles')
      .select('*')
      .order('name')
      .then(({ data }) => setPeople((data ?? []) as Profile[]))
  }, [])
  return people
}
