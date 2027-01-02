import type { Category, SubTask, SubTaskStatus, Todo } from '../types'
import { compareDoneCards, compareOpenCards, isRecentlyDone } from './kanbanOrder'

/** カンバンのまとめ方。none は段に分けない、いつもの4列 */
export type KanbanGrouping = 'none' | 'category' | 'task'

export const KANBAN_GROUPINGS: Array<{ value: KanbanGrouping; label: string; title: string }> = [
  { value: 'none', label: 'なし', title: '段に分けずに、4つの列で見ます' },
  { value: 'category', label: 'カテゴリごと', title: 'カテゴリで横の段に分けます。別の段へ移すと、カテゴリも変わります' },
  { value: 'task', label: 'タスクごと', title: 'タスクで横の段に分け、サブタスクをカードにして動かします' }
]

/** カードを置く場所。カテゴリの段なら categoryId、タスクの段なら todoId が付く */
export interface KanbanPlace {
  status: SubTaskStatus
  /** null は未分類 */
  categoryId?: string | null
  todoId?: string
}

/** 追加欄の書きかけを、場所ごとに分けておくためのキー */
export function placeKey({ status, categoryId, todoId }: KanbanPlace): string {
  return todoId !== undefined ? `t:${todoId}|${status}` : categoryId !== undefined ? `c:${categoryId ?? ''}|${status}` : status
}

export type KanbanItem = { kind: 'todo'; id: string; todo: Todo } | { kind: 'sub'; id: string; sub: SubTask; todo: Todo }

export type KanbanCells = Record<SubTaskStatus, KanbanItem[]>

export interface KanbanLane {
  key: string
  title: string
  /** この段に置いたときに付く、カテゴリかタスク */
  at: Omit<KanbanPlace, 'status'>
  color?: string | null
  /** タスクの段の、親のタスク */
  todo?: Todo
  cells: KanbanCells
  count: number
}

/** 段の1マスに、初めから出しておくカードの数。多いカテゴリが1つあっても、次の段まで遠くならないようにする */
export const LANE_CELL_LIMIT = 5

const emptyCells = (): KanbanCells => ({ not_started: [], active: [], on_hold: [], done: [] })

const countOf = (cells: KanbanCells): number => Object.values(cells).reduce((sum, items) => sum + items.length, 0)

/** タスクを列ごとに分けて、いつものカンバンと同じ順に並べる */
export function todoCells(todos: readonly Todo[]): KanbanCells {
  const cells = emptyCells()
  for (const todo of [...todos].sort(compareOpenCards)) {
    if (todo.status !== 'archived' && todo.status !== 'done') cells[todo.status].push({ kind: 'todo', id: todo.id, todo })
  }
  cells.done = todos.filter((todo) => todo.status === 'done').sort(compareDoneCards).map((todo) => ({ kind: 'todo', id: todo.id, todo }))
  return cells
}

function subTaskCells(todo: Todo, subTasks: readonly SubTask[]): KanbanCells {
  const cells = emptyCells()
  const item = (sub: SubTask): KanbanItem => ({ kind: 'sub', id: sub.id, sub, todo })
  for (const sub of [...subTasks].sort(compareOpenCards)) if (sub.status !== 'done') cells[sub.status].push(item(sub))
  cells.done = subTasks.filter((sub) => sub.status === 'done').sort(compareDoneCards).map(item)
  return cells
}

/** カテゴリごとの段。カテゴリの並び順で、未分類は最後。カテゴリで絞り込んでいるときは、その段だけにする */
export function categoryLanes(todos: readonly Todo[], categories: readonly Category[], onlyIds: readonly string[] = []): KanbanLane[] {
  const known = new Set(categories.map((category) => category.id))
  const byCategory = new Map<string, Todo[]>()
  for (const todo of todos) {
    const id = todo.category_id && known.has(todo.category_id) ? todo.category_id : ''
    const list = byCategory.get(id)
    if (list) list.push(todo)
    else byCategory.set(id, [todo])
  }
  return [...categories.map(({ id, name, color }) => ({ id, name, color: color as string | null })), { id: '', name: '未分類', color: null }]
    .filter(({ id }) => onlyIds.length === 0 || onlyIds.includes(id))
    .map(({ id, name, color }) => {
      const cells = todoCells(byCategory.get(id) ?? [])
      return { key: `c:${id}`, title: name, at: { categoryId: id || null }, color, cells, count: countOf(cells) }
    })
}

export interface TaskLanes {
  open: KanbanLane[]
  /** 完了したタスクの段（初めは出さない） */
  done: KanbanLane[]
  /** サブタスクのないタスクと ToDoリスト。段にせず、タスクのカードのまま下に1段でまとめる */
  rest: KanbanLane | null
}

/** タスクごとの段。段の並びはカードと同じ（期限を過ぎたもの → 優先度 → 期限） */
export function taskLanes(todos: readonly Todo[], subTasksByTodo: ReadonlyMap<string, SubTask[]>): TaskLanes {
  const withSubTasks: Todo[] = []
  const rest: Todo[] = []
  for (const todo of todos) {
    if (todo.status === 'archived') continue
    // ToDoリストの項目は周期で未チェックに戻り、途中の状態を持たないので、段にしない
    if (!todo.list_mode && subTasksByTodo.get(todo.id)?.length) withSubTasks.push(todo)
    else rest.push(todo)
  }
  const lane = (todo: Todo): KanbanLane => {
    const cells = subTaskCells(todo, subTasksByTodo.get(todo.id) ?? [])
    return { key: `t:${todo.id}`, title: todo.title, at: { todoId: todo.id }, todo, cells, count: countOf(cells) }
  }
  const restCells = todoCells(rest)
  return {
    open: withSubTasks.filter((todo) => todo.status !== 'done').sort(compareOpenCards).map(lane),
    done: withSubTasks.filter((todo) => todo.status === 'done').sort(compareDoneCards).map(lane),
    rest: rest.length ? { key: 'rest', title: 'サブタスクのないタスク', at: {}, cells: restCells, count: countOf(restCells) } : null
  }
}

/** マスに初めから出すカードと、隠した数。keep のカード（移した直後・詳細を開いている・そこで足した）は必ず出す */
export function shownItems(items: readonly KanbanItem[], expanded: boolean, keep: ReadonlyArray<string | null | undefined>): { shown: KanbanItem[]; hidden: number } {
  // 完了したタスクは、いつものカンバンと同じく最近の分だけにする。サブタスクは、段の進み具合が分かるように日数では隠さない
  const kept = (item: KanbanItem): boolean => keep.includes(item.id)
  const recent = items.filter((item) => item.kind === 'sub' || item.todo.status !== 'done' || isRecentlyDone(item.todo) || kept(item))
  const first = recent.length > LANE_CELL_LIMIT + 1 ? recent.filter((item, index) => index < LANE_CELL_LIMIT || kept(item)) : recent
  return { shown: expanded ? [...items] : first, hidden: items.length - first.length }
}

/** ここへ置けるか。サブタスクは親の日程と結び付いているので、ほかのタスクの段へは移せない */
export function canPlace(item: KanbanItem, { todoId }: Omit<KanbanPlace, 'status'>): boolean {
  return todoId === (item.kind === 'sub' ? item.sub.todo_id : undefined)
}
