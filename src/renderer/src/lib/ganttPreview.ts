import type { Todo, SubTask, TodoDependency } from '../types'
import { scheduleImpact, scheduleSignature } from '../../../../server/src/shared/schedule-impact'

interface Drag {
  targetId: string
  mode: 'resizeStart' | 'resizeEnd' | 'move'
  previewStartDate: string
  previewEndDate: string
}

export function buildPreview(todos: Todo[], edges: TodoDependency[], children: SubTask[], drag: Drag) {
  const tasks = new Map(todos.map(todo => [todo.id, todo]))
  const root = tasks.get(drag.targetId)
  if (!root) return null
  const groups = new Map<string, SubTask[]>()
  const latest = new Map<string, string>()
  for (const child of children) {
    if (!groups.has(child.todo_id)) groups.set(child.todo_id, [])
    groups.get(child.todo_id)!.push(child)
    const end = child.due_date?.slice(0, 10)
    if (end && end > (latest.get(child.todo_id) ?? '')) latest.set(child.todo_id, end)
  }
  const move = drag.mode === 'move'
  const start_date = drag.mode !== 'resizeStart' && !root.start_date ? null : drag.previewStartDate
  const due_date = drag.mode !== 'resizeEnd' && !root.due_date ? null : drag.previewEndDate
  const impact = scheduleImpact(root.id, edges, id => tasks.get(id), id => latest.get(id) ?? null, id => groups.get(id) ?? [],
    { start_date, due_date, move })
  const related = impact.tasks.filter(row => row.id !== root.id)
  const endOf = (row: typeof related[number]): string => row.after.due_date ?? row.after.start_date ?? ''
  const first = related.reduce<typeof related[number] | undefined>((last, row) =>
    !last || endOf(row) > endOf(last) ? row : last, undefined)
  const summary = first
    ? '後続' + related.length + '件が移動 ・ ' + tasks.get(first.id)!.title + '　' +
      (first.before.due_date ?? first.before.start_date ?? '未定') + ' → ' + (first.after.due_date ?? first.after.start_date)
    : '後続の移動なし'
  const next = impact.tasks.find(row => row.id === root.id)?.after ?? root
  const reverse = (changes: typeof related) => changes.map(({ id, before, after }) => ({ id, before: after, after: before }))
  return {
    tasks: new Map(impact.tasks.map(row => [row.id, row])),
    children: new Map(impact.children.map(row => [row.id, row])),
    followers: related.length,
    adjusted: next.start_date !== start_date || next.due_date !== due_date,
    summary: summary + (impact.children.length ? ' ・ 子' + impact.children.length + '件' : '') +
      (next.start_date !== start_date || next.due_date !== due_date ? ' ・ 先行または子の日程に合わせて補正' : ''),
    update: { start_date, due_date, gantt_schedule: { move, expected: scheduleSignature(impact) } },
    undo: {
      start_date: root.start_date, due_date: root.due_date,
      gantt_schedule: { move, expected: scheduleSignature({ tasks: reverse(impact.tasks), children: reverse(impact.children) }) }
    }
  }
}
