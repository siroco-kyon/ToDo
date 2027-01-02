import type { Todo } from '../types'
import { diffDaysFromToday, isoToDateKey } from './dueDate'

/** 完了の列で、初めから出しておく日数。これより前の完了は畳む */
export const RECENT_DONE_DAYS = 14

/** カードにするタスクとサブタスク。サブタスクには優先度がない */
type Card = Pick<Todo, 'due_date' | 'completed_at' | 'sort_order'> & { status: Todo['status']; priority?: number }

export function isOverdueCard(todo: Card): boolean {
  return todo.status !== 'done' && todo.due_date != null && diffDaysFromToday(todo.due_date) < 0
}

/** 完了していない列の並び: 期限を過ぎたもの（古い期限から）→ 優先度の高い順 → 期限の早い順（無期限は後ろ）→ 手動順 */
export function compareOpenCards(a: Card, b: Card): number {
  const late = isOverdueCard(a)
  if (late !== isOverdueCard(b)) return late ? -1 : 1
  const byDue = (a.due_date?.slice(0, 10) ?? '9999-12-31').localeCompare(b.due_date?.slice(0, 10) ?? '9999-12-31')
  const byPriority = (b.priority ?? 0) - (a.priority ?? 0)
  return (late ? byDue || byPriority : byPriority || byDue) || (a.sort_order ?? 0) - (b.sort_order ?? 0)
}

/** 完了の列の並び: 完了したのが新しい順（日時の記録がない古いものは最後） */
export function compareDoneCards(a: Card, b: Card): number {
  return (b.completed_at ?? '').localeCompare(a.completed_at ?? '') || (a.sort_order ?? 0) - (b.sort_order ?? 0)
}

export function isRecentlyDone(todo: Pick<Todo, 'completed_at'>): boolean {
  return todo.completed_at != null && diffDaysFromToday(isoToDateKey(todo.completed_at)) > -RECENT_DONE_DAYS
}
