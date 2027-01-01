// 進捗タブで、進捗ログを書くタスクの並びと候補（React 非依存）
import type { Todo } from '../types'
import { compareDoneCards } from './kanbanOrder'
import { isFinished, isMyTodo } from './planAgenda'

const MAX_TARGETS = 5
/** 予定の多い日でも、最近書いたタスクのために空けておく数 */
const KEPT_FOR_RECENT = 2

export interface ProgressTarget {
  todo: Todo
  reason: '計測中' | '今日の予定' | '最近'
}

/** 選べるタスク。自分の担当、ほかのタスク、完了したタスクの順（それぞれの中は元の並び。完了したタスクは、完了の新しい順） */
export function progressTargetOptions(todos: Todo[], userId: string | null): Todo[] {
  const rank = (todo: Todo): number => todo.status === 'done' ? 2 : isMyTodo(todo, userId) ? 0 : 1
  return todos.filter((todo) => todo.status !== 'archived').sort((a, b) =>
    rank(a) - rank(b) || (a.status === 'done' ? compareDoneCards(a, b) : 0))
}

/** 1回押すだけで選べる候補。同じタスクは、計測中・今日の予定・最近の順で先に当てはまるものとして1回だけ出す。addedIds は、開いてから投稿した分 */
export function progressTargets({ options, runningTodoId, planIds, recentIds, addedIds }: {
  options: Todo[]
  runningTodoId: string | null
  planIds: string[]
  recentIds: string[]
  addedIds: string[]
}): ProgressTarget[] {
  const byId = new Map(options.filter((todo) => !isFinished(todo)).map((todo) => [todo.id, todo]))
  const take = (ids: string[], reason: ProgressTarget['reason']): ProgressTarget[] => ids.flatMap((id) => {
    const todo = byId.get(id)
    byId.delete(id)
    return todo ? [{ todo, reason }] : []
  })
  const running = take(runningTodoId ? [runningTodoId] : [], '計測中')
  const planned = take(planIds, '今日の予定')
  const recent = take(recentIds, '最近')
  const room = MAX_TARGETS - running.length
  const shownPlans = planned.slice(0, room - Math.min(recent.length, KEPT_FOR_RECENT))
  // 開いてから投稿した分は、空いている所にだけ足す（ほかの候補を押し出すと、続けて書くときに、ねらったのと違うタスクを押してしまう）
  return [...running, ...shownPlans, ...[...recent, ...take(addedIds, '最近')].slice(0, room - shownPlans.length)]
}
