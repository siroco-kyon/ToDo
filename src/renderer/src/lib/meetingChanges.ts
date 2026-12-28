import type { ProgressNote, Todo, TodoChangeEntry } from '../types'
import { formatShortDate, isoToDateKey } from './dueDate'

export interface MeetingSnapshot {
  todos: Todo[]
  changes: TodoChangeEntry[]
  discussions: ProgressNote[]
  /** この時刻より後の変更を出す（前回の定例を始めた時刻） */
  since: number
  /** この時刻までの変更を出す（今回の定例を始めた時刻。会議中の変更は次回に出る） */
  through: number
}

export interface MeetingChangeTask {
  todoId: string
  title: string
  detail: string
}
export interface MeetingChange extends MeetingChangeTask {
  key: string
  /** 書いた人と日付など、内容のあとに薄く出すもの */
  meta?: string
  /** 依存関係で一緒に動いたタスク */
  linked: MeetingChangeTask[]
}
export interface MeetingChangeSummary {
  /** 決めたいこと（要相談） */
  discussions: MeetingChange[]
  /** 遅れているもの（期限超過を日数の多い順に、続けて進捗の遅れ）。今の様子で出す */
  late: MeetingChange[]
  /** 予定の変更 */
  moved: MeetingChange[]
  /** 完了 */
  done: MeetingChange[]
}

/** 期限超過・進捗の遅れの判定と、その書き方。遅れていなければ null */
export type LateOf = (todo: Todo) => { overdue: boolean; days: number; detail: string } | null

/** 個人用の「前回から」の起点（絞り込みを変えても同じ起点を使う） */
const LOCAL_CHECKPOINT_KEY = 'hakobi-meeting-since:local'

export function readLocalCheckpoint(): number | null {
  try {
    const through = JSON.parse(window.localStorage.getItem(LOCAL_CHECKPOINT_KEY) ?? 'null')?.through
    return Number.isFinite(through) && through > 0 ? through : null
  } catch { return null }
}

export function writeLocalCheckpoint(through: number): void {
  window.localStorage.setItem(LOCAL_CHECKPOINT_KEY, JSON.stringify({ through }))
}

/** 要相談の、書いた人・日付・回答者 */
export function discussionMeta(note: ProgressNote, nameOf: (userId: string) => string | null): string {
  const responder = note.responder ? nameOf(note.responder) : null
  return [note.author_name, formatShortDate(isoToDateKey(note.created_at)), responder ? `回答 ${responder}` : null].filter(Boolean).join('・')
}

/** 何度も変えていても、前回と今の違いだけを1行にする。元に戻っていれば null */
function dateChange(entries: TodoChangeEntry[], field: 'start_date' | 'due_date'): string | null {
  const own = entries.filter((entry) => entry.field === field)
  if (own.length === 0) return null
  const from = own[0].old_value?.slice(0, 10) ?? null
  const to = own[own.length - 1].new_value?.slice(0, 10) ?? null
  const label = (value: string | null): string => value ? formatShortDate(value) : 'なし'
  return from === to ? null : `${field === 'due_date' ? '期限' : '開始'} ${label(from)} → ${label(to)}`
}

/** isShown に当てはまるタスクだけをまとめる */
export function meetingChanges(snapshot: MeetingSnapshot, isShown: (todo: Todo) => boolean, nameOf: (userId: string) => string | null = () => null, lateOf: LateOf = () => null): MeetingChangeSummary {
  const todos = new Map(snapshot.todos.filter((todo) => !todo.is_personal && !todo.legacy_excluded && isShown(todo)).map((todo) => [todo.id, todo]))
  const inWindow = (iso: string): boolean => {
    const time = Date.parse(iso)
    return time > snapshot.since && time <= snapshot.through
  }

  const discussions = snapshot.discussions.flatMap((note): MeetingChange[] => {
    const todo = todos.get(note.todo_id)
    // アーカイブしたタスクの相談は出さない（1人ずつのページと「まとめ」にも出ないので、ここにだけ残り続けていた）
    if (!todo || todo.status === 'archived' || !note.needs_discussion) return []
    return [{
      key: note.id, todoId: todo.id, title: todo.title, detail: note.body.trim().replace(/\s+/g, ' '), linked: [],
      meta: discussionMeta(note, nameOf)
    }]
  })

  const late = [...todos.values()].flatMap((todo) => {
    const found = todo.status === 'done' || todo.status === 'archived' ? null : lateOf(todo)
    return found ? [{ ...found, todo }] : []
  }).sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.days - a.days)
    .map(({ todo, detail }): MeetingChange => ({ key: todo.id, todoId: todo.id, title: todo.title, detail, linked: [] }))

  const entriesByTodo = new Map<string, TodoChangeEntry[]>()
  for (const change of [...snapshot.changes].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (change.subtask_id || !todos.has(change.todo_id) || (change.field !== 'start_date' && change.field !== 'due_date')) continue
    if (!inWindow(change.created_at)) continue
    const entries = entriesByTodo.get(change.todo_id)
    if (entries) entries.push(change)
    else entriesByTodo.set(change.todo_id, [change])
  }
  const moved: MeetingChange[] = []
  const headByOperation = new Map<string, MeetingChange>()
  const followers: Array<{ change: MeetingChange; operations: string[] }> = []
  for (const [todoId, entries] of entriesByTodo) {
    const detail = dateChange(entries, 'due_date') ?? dateChange(entries, 'start_date')
    if (!detail) continue
    const change: MeetingChange = { key: todoId, todoId, title: todos.get(todoId)!.title, detail, linked: [] }
    const operations = entries.flatMap((entry) => entry.operation_id ?? [])
    if (entries.every((entry) => entry.change_reason === 'dependency')) {
      followers.push({ change, operations })
      continue
    }
    moved.push(change)
    for (const operation of operations) if (!headByOperation.has(operation)) headByOperation.set(operation, change)
  }
  // 一緒に動いた分は、動かしたタスクの下にまとめる。動かしたタスクが分からなければ、そのまま1件にする
  for (const { change, operations } of followers) {
    const head = operations.map((operation) => headByOperation.get(operation)).find(Boolean)
    if (head) head.linked.push({ todoId: change.todoId, title: change.title, detail: change.detail })
    else moved.push({ ...change, meta: '依存関係で移動' })
  }

  const done = [...todos.values()].flatMap((todo): MeetingChange[] => {
    const finished = todo.completed_at && (todo.status === 'done' || todo.status === 'archived')
    if (!finished || todo.list_mode || !inWindow(todo.completed_at!)) return []
    return [{ key: todo.id, todoId: todo.id, title: todo.title, detail: todo.assignee_name ?? '', linked: [] }]
  })
  return { discussions, late, moved, done }
}

/** 絞り込みで出していない行の数。一緒に動いた分も1件ずつ数える（出すと、別の行になることがあるため） */
export function countHiddenChanges(snapshot: MeetingSnapshot, isShown: (todo: Todo) => boolean, lateOf?: LateOf): number {
  const { discussions, late, moved, done } = meetingChanges(snapshot, () => true, undefined, lateOf)
  const hidden = new Set(snapshot.todos.filter((todo) => !isShown(todo)).map((todo) => todo.id))
  return [...discussions, ...late, ...moved.flatMap((row) => [row, ...row.linked]), ...done].filter((row) => hidden.has(row.todoId)).length
}
