import { diffDays, shiftDateKey } from './dueDate'
import type { CreateSubTaskInput, CreateTodoInput } from '../types'

export interface TodoTemplate {
  name: string
  todo: CreateTodoInput
  subTasks?: CreateSubTaskInput[]
}

// 以前の版で完了や進捗を含めて保存したものも、毎回新しい仕事として始める。
// 片端だけの予定はその日を今日にする。子も同じ日数だけ移し、日付なしの欄は空のままにする。
export function startTemplate(template: TodoTemplate, today: string): TodoTemplate {
  const { todo, subTasks = [] } = template
  const anchor = todo.start_date || todo.due_date ||
    subTasks.flatMap((child) => [child.start_date, child.due_date]).filter(Boolean).sort()[0]
  const days = anchor ? diffDays(today, anchor) : 0
  const shift = (date?: string | null): string | null => date ? shiftDateKey(date, days) : null
  return {
    name: template.name,
    todo: {
      ...todo, status: 'not_started', progress: 0,
      start_date: shift(todo.start_date), due_date: shift(todo.due_date)
    },
    subTasks: subTasks.map((child) => ({
      ...child, progress: 0, start_date: shift(child.start_date), due_date: shift(child.due_date)
    }))
  }
}

export function taskEditorStorageKey(kind: 'quick-add-draft' | 'todo-templates', userId: string | null): string {
  return userId ? `${kind}:${userId}` : kind
}

// 一覧に不正な項目が混じっていても、追加画面では正常なものを使えるようにする。
function isTemplate(value: unknown): value is TodoTemplate {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<TodoTemplate>
  return typeof entry.name === 'string' && typeof entry.todo?.title === 'string' &&
    (entry.subTasks === undefined || (Array.isArray(entry.subTasks) && entry.subTasks.every((child) => typeof child?.title === 'string')))
}

export function readTodoTemplates(userId: string | null): TodoTemplate[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(taskEditorStorageKey('todo-templates', userId)) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(isTemplate) : []
  } catch { return [] }
}

/** 保存直前に読み直す。壊れた保存内容を空の一覧で上書きしない。 */
export function saveTodoTemplate(userId: string | null, template: TodoTemplate, replace?: string): string | null {
  const key = taskEditorStorageKey('todo-templates', userId)
  const raw = window.localStorage.getItem(key)
  let templates: TodoTemplate[]
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(parsed) || !parsed.every(isTemplate)) throw new Error()
    templates = parsed
  } catch {
    throw new Error('保存済みのテンプレートを読み込めないため、保存を中止しました。')
  }
  const index = templates.findIndex((entry) => entry.name === template.name)
  if (index >= 0) {
    const old = JSON.stringify(templates[index])
    if (replace !== old) return old
    templates[index] = template
  } else {
    templates.push(template)
  }
  window.localStorage.setItem(key, JSON.stringify(templates))
  return null
}
