import type { SubTask, Todo } from '../types'
import { isKnownAssignee, NO_ASSIGNEE } from './assigneeFilter'
import { keepKnownCategories } from './categoryFilter'
import { ganttRowFor, readGanttStates, showsGanttSubTask, type GanttState } from './ganttStates'
import { makeTaskMatcher, type TaskFilters } from './taskFilters'
import { todoSearchText } from './textSearch'

export interface GanttFilters extends TaskFilters {
  states: GanttState[]
  flags: string[]
}

/** 以前の保存条件は categoryIds・query がない。そのときは、今のカテゴリ・検索を変えない。 */
export interface SavedGanttFilter {
  name: string
  focus: { people: string[]; states: string[]; flags: string[]; categoryIds?: string[]; query?: string }
}

export function parseSavedGanttFilters(raw: string | null): SavedGanttFilter[] {
  const strings = (value: unknown): boolean => Array.isArray(value) && value.every((id) => typeof id === 'string')
  try {
    const rows: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(rows)) return []
    return rows.filter((row) => {
      const focus = row?.focus
      return typeof row?.name === 'string' && row.name.trim() && strings(focus?.people) && strings(focus.states) && strings(focus.flags)
        && (focus.categoryIds === undefined || strings(focus.categoryIds))
        && (focus.query === undefined || typeof focus.query === 'string')
    })
  } catch { return [] }
}

export function saveGanttFilter(name: string, current: GanttFilters, includeCategory: boolean, includeSearch: boolean): SavedGanttFilter {
  return {
    name: name.trim(),
    focus: {
      people: current.assignee === null ? ['*'] : current.assignee.map((id) => id || '-'),
      states: current.states, flags: current.flags,
      categoryIds: includeCategory ? current.categoryIds : [],
      query: includeSearch ? current.query.trim() : ''
    }
  }
}

export function resolveGanttFilter(
  { focus }: SavedGanttFilter, current: TaskFilters, userIds: string[], knownCategories: string[]
): GanttFilters | null {
  const people = focus.people.map((id) => id === '-' ? NO_ASSIGNEE : id).filter((id) => isKnownAssignee(id, userIds))
  const categoryIds = keepKnownCategories(focus.categoryIds ?? current.categoryIds, knownCategories)
  // カテゴリをすべて削除した場合、意図せず全カテゴリに広げない。
  if (focus.categoryIds?.length && !categoryIds.length) return null
  return {
    assignee: focus.people.includes('*') ? null : people.length ? people : current.assignee,
    categoryIds, query: focus.query ?? current.query,
    states: readGanttStates(focus.states), flags: focus.flags
  }
}

export interface GanttPreview {
  visible: Todo[]
  flagsById: Map<string, string[]>
  subTasksByTodo: Map<string, SubTask[]>
  selectedTodoIds: string[]
  showTodoLists: boolean
  showSubtasks: boolean
  showArchived: boolean
}

/** 期間・遅れ・折りたたみを適用する前の、日程がある親の行数。検索用の文字列は枠内で使い回す。 */
export function makeGanttCounter({ visible, flagsById, subTasksByTodo, selectedTodoIds, showTodoLists, showSubtasks, showArchived }: GanttPreview) {
  const selected = new Set(selectedTodoIds)
  const text = new Map<string, string>()
  const textOf = (todo: Todo): string => {
    if (!text.has(todo.id)) text.set(todo.id, todoSearchText(todo, subTasksByTodo.get(todo.id)))
    return text.get(todo.id)!
  }
  return (filters: GanttFilters): number => {
    const { states, flags } = filters
    const matches = makeTaskMatcher(filters, showArchived, textOf)
    let count = 0
    for (const todo of visible) {
      if ((!showTodoLists && todo.list_mode) || (selected.size && !selected.has(todo.id))) continue
      if (!matches(todo) || !flags.every((flag) => flagsById.get(todo.id)?.includes(flag))) continue
      const row = ganttRowFor(todo.status, states)
      if (row === 'none') continue
      if ((row === 'full' && (todo.list_mode || todo.start_date || todo.due_date)) ||
        (showSubtasks && subTasksByTodo.get(todo.id)?.some((item) =>
          (item.start_date || item.due_date) && showsGanttSubTask(Boolean(item.done), states)
        ))) count++
    }
    return count
  }
}
