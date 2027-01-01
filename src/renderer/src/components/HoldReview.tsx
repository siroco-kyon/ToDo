import React, { useEffect, useReducer, useState } from 'react'
import type { Todo } from '../types'
import { shiftDateKey, toDateKey } from '../lib/dueDate'
import { DateInput } from './DateInput'
import { canReviewHold, HOLD_REVIEW_PREFIX, holdReviewDate, setHoldReviewDate, type ReviewUserId } from '../lib/holdReview'

/** ガントの別ウィンドウと、同じ画面の詳細のどちらからでも変更できる。 */
export function useHoldReviewRevision(): number {
  const [revision, refresh] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (!event.key || event.key.startsWith(HOLD_REVIEW_PREFIX)) refresh()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(HOLD_REVIEW_PREFIX, refresh)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(HOLD_REVIEW_PREFIX, refresh)
    }
  }, [])
  return revision
}

const control: React.CSSProperties = {
  padding: '5px 8px', borderRadius: 7, border: '1px solid var(--slate-700)',
  background: 'var(--hold-field, var(--slate-900))', color: 'var(--slate-200)', cursor: 'pointer', fontSize: 'var(--font-control)'
}

export function HoldReviewDate({ todo, currentUserId, onSaved }: {
  todo: Todo
  currentUserId: ReviewUserId
  onSaved?: (date: string | null) => void
}): React.JSX.Element | null {
  useHoldReviewRevision()
  const [failed, setFailed] = useState(false)
  if (!canReviewHold(todo, currentUserId)) return null
  const date = holdReviewDate(todo, currentUserId)
  const save = (next: string | null): void => {
    const saved = setHoldReviewDate(todo, currentUserId, next)
    setFailed(!saved)
    if (saved) onSaved?.(next)
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 'var(--font-control)', color: 'var(--slate-200)' }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        再確認日
        <DateInput clearable data-first-focus="" value={date ?? ''} onDateChange={(next) => save(next || null)} style={{ ...control, maxWidth: '100%', minWidth: 0 }} />
      </label>
      <button type="button" onClick={() => save(shiftDateKey(toDateKey(new Date()), 1))} style={control}>明日</button>
      {date && <button type="button" aria-label="再確認日を解除" onClick={() => save(null)} style={control}>解除</button>}
      <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>この端末の「今日の予定」に出ます</span>
      {failed && <span role="alert" style={{ color: 'var(--red-400)' }}>この端末に再確認日を保存できませんでした。</span>}
    </div>
  )
}
