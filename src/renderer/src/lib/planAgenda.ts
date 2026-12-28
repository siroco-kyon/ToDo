// 計画の左に並べる「やること」の組み立て（React 非依存）
import type { DailyPlanItem, Todo, TodoDependency } from '../types'
import { planSuggestions } from './planSuggestions'

/** 自分が担当（主担当かサブ担当）のタスクか。個人用（null）ではすべて自分のもの。利用者が分かるまで（undefined）は含めない */
export function isMyTodo(todo: Pick<Todo, 'assignee_id' | 'co_assignees'>, userId: string | null | undefined): boolean {
  if (userId === null) return true
  if (userId === undefined) return false
  return todo.assignee_id === userId || (todo.co_assignees ?? []).some((assignee) => assignee.user_id === userId)
}

/** 終わったタスクか（完了・アーカイブ） */
export const isFinished = (todo: Pick<Todo, 'status'>): boolean => todo.status === 'done' || todo.status === 'archived'

/** 予定に入れられるタスクか（完了・アーカイブ・保留中は除く） */
export const isPlannable = (todo: Pick<Todo, 'status'>): boolean => !isFinished(todo) && todo.status !== 'on_hold'

export interface AgendaTask {
  todo: Todo
  /** 期限のほかに添える一言（「進行中」「先行の完了待ち」「後続2件」など） */
  note: string
  /** 終わっていない先行タスク */
  predecessor?: Todo
}

export interface PlanAgenda {
  /** 前に予定を立てた日の、終わっていないタスク */
  leftovers: Array<{ todo: Todo; item: DailyPlanItem }>
  overdue: AgendaTask[]
  dueOnDate: AgendaTask[]
  candidates: AgendaTask[]
  /** 先行が終わっていない・開始前 */
  waiting: AgendaTask[]
}

/** 見出しや期限の表示と同じことを言う理由は添えない */
const SAID_BY_DUE = new Set(['期限超過', '本日期限', 'この日が期限', '期限が近い'])

/** 期限の近い順（期限なしは最後）。同じ期限の中は優先度の高い順 */
const byDue = (a: Todo, b: Todo): number =>
  (a.due_date?.slice(0, 10) ?? '9999').localeCompare(b.due_date?.slice(0, 10) ?? '9999') || b.priority - a.priority

/**
 * 同じタスクは、上の見出しから順に、最初に当てはまる所へ1回だけ出す。その日の予定に入れてあるタスクは出さない。
 * 前回の残りのほかは、自分が担当のタスクだけを対象にする。
 */
export function buildPlanAgenda({ date, today, todos, userId, edges, planItems, previousItems, listedIds, runningTodoId }: {
  date: string
  today: string
  /** 画面に出してよいタスク（公開範囲と表示設定で絞ったもの） */
  todos: Todo[]
  userId: string | null | undefined
  /** 確かめられないときは null。先行が終わっていないタスクをすすめないよう、候補を出さない */
  edges: TodoDependency[] | null
  planItems: Array<Pick<DailyPlanItem, 'todo_id'>>
  previousItems: DailyPlanItem[]
  /** 「今日のToDo」に項目が出ている ToDoリストと、明日の予定に入れてあるタスク。候補と、まだ始められないタスクには重ねて出さない */
  listedIds: ReadonlySet<string>
  runningTodoId?: string | null
}): PlanAgenda {
  const byId = new Map(todos.map((todo) => [todo.id, todo]))
  const shown = new Set(planItems.map((item) => item.todo_id))
  const leftovers: PlanAgenda['leftovers'] = []
  for (const item of previousItems) {
    const todo = byId.get(item.todo_id)
    if (!todo || !isPlannable(todo) || shown.has(todo.id)) continue
    shown.add(todo.id)
    leftovers.push({ todo, item })
  }
  const rest = todos.filter((todo) => isPlannable(todo) && !shown.has(todo.id) && isMyTodo(todo, userId)).sort(byDue)
  const suggestions = planSuggestions(rest, todos, edges ?? [], date, today, runningTodoId)
  const ready = suggestions.ready.map(({ todo, state, reason }): AgendaTask => ({
    todo, note: [state, SAID_BY_DUE.has(reason) ? '' : reason].filter(Boolean).join('・')
  }))
  const waiting = suggestions.waiting.map(({ todo, reason, predecessor }): AgendaTask => ({ todo, note: reason, predecessor }))
  const dueOf = ({ todo }: AgendaTask): string => todo.due_date?.slice(0, 10) ?? ''
  // 先行が終わっていなくても、期限が来ていれば気づけるように、待ちのものも入れる
  const all = [...ready, ...waiting].sort((a, b) => byDue(a.todo, b.todo))
  const later = (task: AgendaTask): boolean => (dueOf(task) === '' || dueOf(task) > date) && !listedIds.has(task.todo.id)
  return {
    leftovers,
    overdue: all.filter((task) => dueOf(task) !== '' && dueOf(task) < date),
    dueOnDate: all.filter((task) => dueOf(task) === date),
    candidates: edges ? ready.filter(later) : [],
    waiting: edges ? waiting.filter(later) : []
  }
}
