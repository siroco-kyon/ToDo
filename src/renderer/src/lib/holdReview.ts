import type { Todo } from '../types'
import { parseDateOnly, toDateKey } from './dueDate'

// この端末の本人用。タスク名やメモは残さず、同じ保留期間のときだけ日付を使う。
export const HOLD_REVIEW_PREFIX = 'hakobi-hold-review:'

/** null は個人用、undefined はチームでユーザーの読み込み中。 */
export type ReviewUserId = string | null | undefined

export function canReviewHold(todo: Todo, userId: ReviewUserId): boolean {
  return userId !== undefined && todo.status === 'on_hold'
    && (!todo.personal_owner_id || todo.personal_owner_id === userId)
}

function storageKey(todo: Todo, userId: ReviewUserId): string {
  return `${HOLD_REVIEW_PREFIX}${userId === null ? 'local' : `user:${userId}`}:${todo.id}`
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateKey(parseDateOnly(value)) === value
}

export function holdReviewDate(todo: Todo, userId: ReviewUserId): string | null {
  if (!canReviewHold(todo, userId)) return null
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(todo, userId)) ?? 'null')
    // 旧データの保留開始日時は null のことがある。再保留時には新しい日時が入る。
    return saved && saved.since === todo.on_hold_since && validDate(saved.date) ? saved.date : null
  } catch { return null }
}

export function setHoldReviewDate(todo: Todo, userId: ReviewUserId, date: string | null): boolean {
  if (!canReviewHold(todo, userId) || (date !== null && !validDate(date))) return false
  const key = storageKey(todo, userId)
  try {
    if (date === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify({ since: todo.on_hold_since, date }))
  } catch { return false }
  // 同じウィンドウのガントと詳細には storage イベントが届かない。
  window.dispatchEvent(new Event(HOLD_REVIEW_PREFIX))
  return true
}

/** 絞り込み後のタスクから、再確認日を過ぎたものも今日の計画に残す。 */
export function dueHoldReviews(todos: Todo[], userId: ReviewUserId, planDate: string, today: string): { todo: Todo; date: string }[] {
  if (planDate !== today) return []
  return todos.flatMap((todo) => {
    const date = holdReviewDate(todo, userId)
    return date && date <= today ? [{ todo, date }] : []
  }).sort((a, b) => a.date.localeCompare(b.date))
}
