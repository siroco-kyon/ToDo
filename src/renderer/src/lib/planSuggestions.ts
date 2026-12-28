import type { Todo, TodoDependency } from '../types'
import { formatShortDate, shiftDateKey, toDateKey } from './dueDate'

interface Candidate {
  todo: Todo
  /** 計測中・今日から・進行中・開始日を過ぎたの一言。どれでもなければ空 */
  state?: string
  reason: string
  priority: number
  predecessor?: Todo
}

/** 下の reasons の「期限が近い」の位置 */
const NEAR_DUE = 2

export function planSuggestions(
  unplanned: Todo[], visible: Todo[], edges: TodoDependency[], date: string, today: string, runningTodoId: string | null = null
): { ready: Candidate[]; waiting: Candidate[] } {
  const byId = new Map(visible.map(todo => [todo.id, todo]))
  const incoming = new Map<string, TodoDependency[]>()
  const successors = new Map<string, number>()
  for (const edge of edges) {
    const from = edge.predecessor_todo_id
    const to = edge.successor_todo_id
    if (!incoming.has(to)) incoming.set(to, [])
    incoming.get(to)!.push(edge)
    const child = byId.get(to)
    if (child && child.status !== 'archived' && child.status !== 'done') successors.set(from, (successors.get(from) ?? 0) + 1)
  }
  const ready: Candidate[] = []
  const waiting: Candidate[] = []
  const soon = shiftDateKey(date, 3)
  const stale = shiftDateKey(date, -7)
  for (const todo of unplanned) {
    const due = todo.due_date?.slice(0, 10)
    let reason = ''
    let predecessor: Todo | undefined
    let earliest = todo.start_date?.slice(0, 10)
    for (const edge of incoming.get(todo.id) ?? []) {
      const before = byId.get(edge.predecessor_todo_id)
      if (!before || before.status !== 'done') {
        reason = !before || before.list_mode || before.status === 'archived' ? '先行を確認' : '先行の完了待ち'
        predecessor = before
        break
      }
      const end = before.due_date ?? before.start_date
      if (end) {
        const first = shiftDateKey(end.slice(0, 10), edge.lag_days + 1)
        if (!earliest || earliest <= first) { earliest = first; predecessor = before }
      }
    }
    if (!reason && earliest && earliest > date) reason = `${predecessor ? '先行後の待機中' : '開始前'}・${formatShortDate(earliest)}から`
    if (reason) {
      waiting.push({ todo, reason, predecessor, priority: 0 })
      continue
    }
    const count = successors.get(todo.id)
    const reasons = [
      due && due < date && '期限超過',
      due === date && (date === today ? '本日期限' : 'この日が期限'),
      due && due <= soon && '期限が近い',
      count && '後続' + count + '件',
      todo.priority >= 4 && '優先度が高い',
      !todo.list_mode && toDateKey(new Date(todo.updated_at)) <= stale && 'しばらく更新なし'
    ]
    const found = reasons.findIndex(Boolean)
    // 計測中 → 今日足した → 進行中 → 今の候補の順。前の3つの中は渡された順（期限の近い順）のまま
    const states = [
      todo.id === runningTodoId && '計測中',
      // ToDoリストはいつも進行中なので、ここには入れない
      !todo.list_mode && (todo.start_date?.slice(0, 10) === date ? (date === today ? '今日から' : 'この日から')
        : Boolean(todo.created_at) && toDateKey(new Date(todo.created_at)) === today && '今日追加'),
      !todo.list_mode && todo.status === 'active' && (!due || due > date) && '進行中'
    ]
    const group = states.findIndex(Boolean)
    // 開始日を過ぎた未着手。進行中と期限の近いもののあと、ほかの理由のものより前に出す
    const late = group < 0 && !todo.list_mode && todo.status === 'not_started' && (todo.start_date?.slice(0, 10) ?? date) < date && (!due || due > date)
    if (group < 0 && found < 0 && !late) continue
    const reasonOrder = late && (found < 0 || found > NEAR_DUE) ? NEAR_DUE + 0.5 : found
    ready.push({
      todo,
      state: late ? '開始日を過ぎた' : group < 0 ? undefined : String(states[group]),
      reason: found < 0 ? '' : String(reasons[found]),
      priority: group < 0 ? states.length + reasonOrder : group
    })
  }
  return { ready: ready.sort((a, b) => a.priority - b.priority), waiting }
}
