import { diffDays, shiftDateKey } from './dueDate'
import type { CreateSubTaskInput, CreateTodoInput } from '../types'

export interface TodoTemplate {
  name: string
  todo: CreateTodoInput
  /** 親のチェックリストの項目名（ToDoリストにはない） */
  steps?: string[]
  subTasks?: Array<CreateSubTaskInput & { steps?: string[] }>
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
    ...template,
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
  const names = (steps: unknown): boolean => steps === undefined || (Array.isArray(steps) && steps.every((step) => typeof step === 'string'))
  return typeof entry.name === 'string' && typeof entry.todo?.title === 'string' && names(entry.steps) &&
    (entry.subTasks === undefined || (Array.isArray(entry.subTasks) && entry.subTasks.every((child) => typeof child?.title === 'string' && names(child.steps))))
}

export function readTodoTemplates(userId: string | null): TodoTemplate[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(taskEditorStorageKey('todo-templates', userId)) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(isTemplate) : []
  } catch { return [] }
}

/** 変える直前に読み直す。壊れた保存内容を空の一覧で上書きしない。 */
function storedTemplates(userId: string | null): { templates: TodoTemplate[]; write: (next: TodoTemplate[]) => void } {
  const key = taskEditorStorageKey('todo-templates', userId)
  const raw = window.localStorage.getItem(key)
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(parsed) || !parsed.every(isTemplate)) throw new Error()
    return { templates: parsed, write: (next) => window.localStorage.setItem(key, JSON.stringify(next)) }
  } catch {
    throw new Error('保存済みのテンプレートを読み込めないため、保存を中止しました。')
  }
}

export function saveTodoTemplate(userId: string | null, template: TodoTemplate, replace?: string): string | null {
  const { templates, write } = storedTemplates(userId)
  const index = templates.findIndex((entry) => entry.name === template.name)
  if (index >= 0) {
    const old = JSON.stringify(templates[index])
    if (replace !== old) return old
    templates[index] = template
  } else {
    templates.push(template)
  }
  write(templates)
  return null
}

const GONE = 'このテンプレートは、別の画面で名前が変わったか削除されました。'

export function renameTodoTemplate(userId: string | null, name: string, next: string): void {
  const { templates, write } = storedTemplates(userId)
  if (!templates.some((entry) => entry.name === name)) throw new Error(GONE)
  if (templates.some((entry) => entry.name === next)) throw new Error(`「${next}」という名前のテンプレートがあります。別の名前にしてください。`)
  write(templates.map((entry) => entry.name === name ? { ...entry, name: next } : entry))
}

export interface RemovedTemplate {
  template: TodoTemplate
  index: number
}

/** 返した値を restoreTodoTemplate に渡すと、元の位置に戻せる */
export function deleteTodoTemplate(userId: string | null, name: string): RemovedTemplate {
  const { templates, write } = storedTemplates(userId)
  const index = templates.findIndex((entry) => entry.name === name)
  if (index < 0) throw new Error(GONE)
  const [template] = templates.splice(index, 1)
  write(templates)
  return { template, index }
}

export function restoreTodoTemplate(userId: string | null, { template, index }: RemovedTemplate): void {
  const { templates, write } = storedTemplates(userId)
  if (templates.some((entry) => entry.name === template.name)) throw new Error(`「${template.name}」という名前のテンプレートがほかにできたため、元に戻せません。`)
  templates.splice(index, 0, template)
  write(templates)
}

/** テンプレートを書き換えられなかったときに見せる文 */
export function templateFailure(reason: unknown): string {
  return reason instanceof DOMException ? 'この端末に保存できません。空き容量と保存設定を確認してください。'
    : reason instanceof Error ? reason.message : 'テンプレートを保存できませんでした。'
}

/** 一緒に作る子の数（「サブタスク3件・チェック項目5件」）。なければ空 */
export function templateContents({ todo, steps = [], subTasks = [] }: TodoTemplate): string {
  const stepCount = [todo.list_mode ? [] : steps, ...subTasks.map((child) => child.steps ?? [])].reduce((sum, list) => sum + list.length, 0)
  return [
    subTasks.length > 0 && `${todo.list_mode ? '項目' : 'サブタスク'}${subTasks.length}件`,
    stepCount > 0 && `チェック項目${stepCount}件`
  ].filter(Boolean).join('・')
}
