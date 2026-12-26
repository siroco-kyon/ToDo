import React, { useEffect, useRef, useState } from 'react'
import { saveTodoTemplate, type TodoTemplate } from '../lib/taskEditorStorage'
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
      const [account, children] = await Promise.all([window.api.authGetCurrentUser(), window.api.subtaskGetByTodo(todoId)])
      if (!field.current) return
      if (userId !== (account?.id ?? null)) throw new Error('利用者が変わりました。画面を読み込み直してください。')
      const existing = saveTodoTemplate(userId, {
        name: trimmed,
        todo,
        subTasks: children.map(({ title, description, start_date, due_date, recurrence, recurrence_workdays, recurrence_day }) =>
          ({ title, description, start_date, due_date, recurrence, recurrence_workdays, recurrence_day }))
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
      setError(reason instanceof DOMException ? 'この端末に保存できません。空き容量と保存設定を確認してください。'
        : reason instanceof Error ? reason.message : 'テンプレートを保存できませんでした。')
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
