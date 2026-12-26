import type { Todo, TodoDependency } from '../types'

/** 同じ関係を二度作ったり、逆向きにつないで循環させたりしないよう、直接つながる相手を省く。 */
export function dependencyCandidates(tasks: Todo[], edges: TodoDependency[], otherId: string): Todo[] {
  const blocked = new Set([otherId])
  for (const edge of edges) {
    if (edge.predecessor_todo_id === otherId) blocked.add(edge.successor_todo_id)
    if (edge.successor_todo_id === otherId) blocked.add(edge.predecessor_todo_id)
  }
  return tasks.filter((task) => task.status !== 'archived' && !blocked.has(task.id))
}
