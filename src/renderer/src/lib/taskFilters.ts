import type { SubTask, Todo } from '../types'
import { matchesAssigneeFilter, type AssigneeFilterValue } from './assigneeFilter'
import { hasTerms, searchTerms } from './textSearch'

export interface TaskFilters {
  assignee: AssigneeFilterValue
  categoryIds: string[]
  query: string
}

export function groupSubTasks(subTasks: SubTask[]): Map<string, SubTask[]> {
  const groups = new Map<string, SubTask[]>()
  for (const item of subTasks) {
    const list = groups.get(item.todo_id)
    if (list) list.push(item)
    else groups.set(item.todo_id, [item])
  }
  return groups
}

/** 一覧と保存条件の件数で同じ判定を使う。報告だけは画面独自の担当絞り込みを使う。 */
export function makeTaskMatcher({ assignee, categoryIds, query }: TaskFilters, showArchived: boolean, textOf: (todo: Todo) => string) {
  const terms = searchTerms(query)
  return (todo: Todo, ignoreAssignee = false): boolean => {
    if (!showArchived && todo.status === 'archived') return false
    if (categoryIds.length && !categoryIds.includes(todo.category_id ?? '')) return false
    if (!ignoreAssignee && !matchesAssigneeFilter(todo, assignee)) return false
    return !terms.length || hasTerms(textOf(todo), terms)
  }
}
