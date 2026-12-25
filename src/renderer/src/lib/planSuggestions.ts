import type { Todo, TodoDependency } from '../types'
import { formatShortDate, shiftDateKey, toDateKey } from './dueDate'

interface Candidate {
  todo: Todo
  reason: string
  priority: number
  predecessor?: Todo
}

export function planSuggestions(
  unplanned: Todo[], visible: Todo[], edges: TodoDependency[], date: string, today: string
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
    const priority = reasons.findIndex(Boolean)
    if (priority >= 0) ready.push({ todo, priority, reason: String(reasons[priority]) })
  }
  return { ready: ready.sort((a, b) => a.priority - b.priority), waiting }
}
