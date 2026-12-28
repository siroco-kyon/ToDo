import React, { useCallback, useEffect, useRef, useState } from 'react'
import { shiftDateKey, toDateKey } from '../lib/dueDate'
import { dateTimeAt, reminderChoices, reminderTime } from '../lib/reminder'
import { DateInput, stopAtUnfinishedDate } from './DateInput'
import { FlowPanel } from './FlowPanel'
import { LineIcon } from './LineIcon'
import './flow.css'

type ShowToast = (message: string, type?: 'success' | 'error') => void

/** 「あとで知らせる」の日時を選ぶ小窓（詳細の「⋯」と Ctrl+K で共通） */
export function ReminderDialog({ todo, onClose, onSaved, onShowToast }: {
  todo: { id: string; title: string }
  onClose: () => void
  onSaved?: (at: string | null) => void
  onShowToast: ShowToast
}): React.JSX.Element {
  const [choices] = useState(() => reminderChoices())
  const [date, setDate] = useState(() => shiftDateKey(toDateKey(new Date()), 1))
  const [time, setTime] = useState('09:00')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => { first.current?.focus() }, [])

  const save = async (at: Date): Promise<void> => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const saved = await window.api.todoReminderSet(todo.id, at.toISOString())
      // 決めたのに届かないことがないよう、受け取り方を「なし」にしている人には書き添える
      const levels = await window.api.notificationPreferencesGet().catch(() => ({} as Record<string, string>))
      onSaved?.(saved)
      onShowToast(`「${todo.title}」を ${reminderTime(at)} に知らせます${levels.reminder === 'off' ? '。通知の受け取り方が「なし」なので、このままでは届きません' : ''}`)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存できませんでした')
      setSaving(false)
    }
  }

  return (
    <FlowPanel title="あとで知らせる" close={onClose}>
      <div style={{ color: 'var(--slate-300)', marginBottom: 10 }}>「{todo.title}」を、自分だけに知らせます</div>
      <div style={{ display: 'grid', gap: 6 }}>
        {choices.map((choice, index) => (
          <button key={choice.label} ref={index === 0 ? first : undefined} type="button" disabled={saving} onClick={() => void save(choice.at)} style={{ textAlign: 'left', padding: '8px 12px' }}>{choice.label}</button>
        ))}
      </div>
      <form
        className="flow-row"
        style={{ marginTop: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          if (!date || !time || stopAtUnfinishedDate(event.currentTarget)) return
          void save(dateTimeAt(date, time))
        }}
      >
        <DateInput draft aria-label="知らせる日" value={date} onDateChange={(value) => { setDate(value); setError('') }} />
        <input type="time" required aria-label="知らせる時刻" value={time} onChange={(event) => { setTime(event.target.value); setError('') }} />
        <button type="submit" disabled={saving || !date || !time}>この日時に知らせる</button>
      </form>
      {error && <p role="alert" style={{ color: 'var(--red-300)', margin: '8px 0 0' }}>{error}</p>}
    </FlowPanel>
  )
}

/** このタスクに決めてある、知らせる日時（自分の分だけ） */
export function useReminder(todoId: string | null, team: boolean): [string | null, (at: string | null) => void] {
  const [reminder, setReminder] = useState<{ todoId: string; at: string | null } | null>(null)
  const request = useRef(0)
  const put = useCallback((at: string | null): void => {
    request.current += 1
    if (todoId) setReminder({ todoId, at })
  }, [todoId])
  useEffect(() => {
    if (!todoId) return
    const load = (): void => {
      const id = ++request.current
      void window.api.todoReminderGet(todoId).then((at) => { if (id === request.current) setReminder({ todoId, at }) })
        .catch((error) => console.error('Failed to load reminder', error))
    }
    load()
    // 知らせたあとと、ほかの窓で変えたとき（チーム用は通知の合図、個人用は変更の合図で分かる）
    const stop = team ? window.api.onNotificationsChanged(load) : window.api.onDataChanged((scope) => { if (scope === 'todo') load() })
    return () => { request.current += 1; stop() }
  }, [team, todoId])
  return [reminder?.todoId === todoId ? reminder.at : null, put]
}

/** 詳細に小さく出す、知らせる日時と取り消し */
export function ReminderNote({ todoId, at, onCleared, onShowToast }: {
  todoId: string
  at: string
  onCleared: () => void
  onShowToast: ShowToast
}): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const cancel = async (): Promise<void> => {
    setSaving(true)
    try {
      await window.api.todoReminderSet(todoId, null)
      onCleared()
      onShowToast('知らせるのを取り消しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '取り消せませんでした', 'error')
      setSaving(false)
    }
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
      <LineIcon name="bell" size="0.875rem" />
      <span>{reminderTime(at)} に知らせます</span>
      <button type="button" className="hakobi-detail-link" disabled={saving} onClick={() => void cancel()} aria-label="知らせるのを取り消す">取り消す</button>
    </div>
  )
}
