import React, { useEffect, useRef, useState } from 'react'
import { saveTodoTemplate, templateFailure, type TodoTemplate } from '../lib/taskEditorStorage'
import { FlowPanel } from './FlowPanel'
import './flow.css'

interface Props {
  userId: string | null
  todoId: string
  todo: TodoTemplate['todo']
  onClose: () => void
  onSaved: (name: string) => void
}

/** ブラウザと個人用・チーム用のデスクトップ版で同じ名前入力を使う。 */
export function SaveTemplateDialog({ userId, todoId, todo, onClose, onSaved }: Props): React.JSX.Element {
  const field = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  const [name, setName] = useState(todo.title)
  const [duplicate, setDuplicate] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])

  const save = async (replace?: string): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed || busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const [account, children, steps] = await Promise.all([window.api.authGetCurrentUser(), window.api.subtaskGetByTodo(todoId), window.api.stepsGet(todoId)])
      if (!field.current) return
      const stepsOf = (id: string | null): { steps?: string[] } => {
        const titles = steps.filter((step) => step.subtask_id === id).map((step) => step.title)
        return titles.length ? { steps: titles } : {}
      }
      if (userId !== (account?.id ?? null)) throw new Error('利用者が変わりました。画面を読み込み直してください。')
      const existing = saveTodoTemplate(userId, {
        name: trimmed,
        todo,
        ...(!todo.list_mode && stepsOf(null)),
        subTasks: children.map(({ id, title, description, assignee_id, start_date, due_date, recurrence, recurrence_workdays, recurrence_day }) =>
          ({ title, description, assignee_id, start_date, due_date, recurrence, recurrence_workdays, recurrence_day, ...stepsOf(id) }))
      }, replace)
      if (existing !== null) {
        if (replace !== undefined) setError('確認後に元の内容が変わりました。上書きするか、もう一度確認してください。')
        setDuplicate(existing)
        field.current.focus()
        field.current.select()
        return
      }
      onSaved(trimmed)
    } catch (reason) {
      setError(templateFailure(reason))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return (
    <FlowPanel title="テンプレートとして保存" close={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!duplicate) void save() }}>
        <label>名前
          <input
            ref={field} aria-label="テンプレート名" value={name} readOnly={saving}
            onChange={(event) => { setName(event.target.value); setDuplicate(null); setError('') }}
            onKeyDown={(event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault() }}
            style={{ flex: 1 }}
          />
        </label>
        <p style={{ margin: '8px 0 0', color: 'var(--slate-400)' }}>
          説明・{userId ? '担当・' : ''}日程・{todo.list_mode ? '項目' : 'サブタスク'}・チェックリストも入ります。使うと、今日から始まる日程に直し、すべて未完了で作ります。保存先はこの端末です。
        </p>
        {error && <p role="alert">{error}</p>}
        {duplicate && !error && <p role="alert">同じ名前が使われています。名前を変えるか、上書きしてください。</p>}
        <div className="flow-row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          {duplicate
            ? <button type="button" disabled={saving} onClick={() => void save(duplicate)}>上書きする</button>
            : <button type="submit" className="primary" style={{ color: 'var(--on-fill-white)' }} disabled={saving || !name.trim()}>{saving ? '保存中…' : '保存'}</button>}
        </div>
      </form>
    </FlowPanel>
  )
}
