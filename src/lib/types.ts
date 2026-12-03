export type Role = 'owner' | 'dispatcher' | 'driver'

export interface Profile {
  id: string
  org_id: string
  role: Role
  name: string
  email: string
  phone: string | null
  lang: string
  created_at: string | null
}

export interface Org {
  id: string
  name: string
}

export const TASK_STATUSES = ['Open', 'In Progress', 'Done', 'Cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export interface Task {
  id: string
  org_id: string
  title: string
  description: string | null
  assigned_to: string
  created_by: string
  load_id: string | null
  priority: TaskPriority
  status: TaskStatus
  due_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export type TaskDraft = Pick<Task, 'title' | 'description' | 'assigned_to' | 'priority' | 'due_at'>
