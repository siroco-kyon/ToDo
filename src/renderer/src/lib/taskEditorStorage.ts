import type { CreateSubTaskInput, CreateTodoInput } from '../types'

interface TodoTemplate {
  name: string
  todo: CreateTodoInput
  subTasks?: CreateSubTaskInput[]
}

export function taskEditorStorageKey(kind: 'quick-add-draft' | 'todo-templates', userId: string | null): string {
  return userId ? `${kind}:${userId}` : kind
}

export function readTodoTemplates(userId: string | null): TodoTemplate[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(taskEditorStorageKey('todo-templates', userId)) ?? '[]')
    return Array.isArray(parsed) ? parsed as TodoTemplate[] : []
  } catch { return [] }
}
