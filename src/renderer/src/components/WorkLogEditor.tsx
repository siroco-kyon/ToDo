import React, { useMemo, useState } from 'react'
import type { Todo, WorkLog } from '../types'
import { WORKLOG_UNDO_ORDER } from '../../../../server/src/shared/worklog-undo-order'
import { toDateKey } from '../lib/dueDate'
import { workLogRange, workTime } from '../lib/workLog'
import { DateInput } from './DateInput'
import { DependencyPicker } from './DependencyPicker'
import { FlowPanel } from './FlowPanel'
import './flow.css'

type Log = Pick<WorkLog, 'id' | 'todo_id' | 'user_id' | 'start_time' | 'end_time' | 'edit_version'>
export type ShowLogToast = (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void }) => void

export function WorkLogEditor({ log, title, tasks, close, showToast }: {
  log: Log
  title: string
  /** 記録を移せるタスク（アーカイブしたものは候補から外す） */
  tasks: Todo[]
  close: () => void
  showToast: ShowLogToast
}): React.JSX.Element {
  const [from, setFrom] = useState(toDateKey(new Date(log.start_time)))
  const [to, setTo] = useState(toDateKey(new Date(log.end_time)))
  const [start, setStart] = useState(workTime(log.start_time))
  const [end, setEnd] = useState(workTime(log.end_time))
  const [todoId, setTodoId] = useState(log.todo_id)
  // 自分の担当を先に出す
  const candidates = useMemo(() => tasks.filter((task) => task.status !== 'archived' || task.id === log.todo_id)
    .sort((a, b) => Number(b.assignee_id === log.user_id) - Number(a.assignee_id === log.user_id)), [log, tasks])
  const moved = todoId !== log.todo_id
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const changed = moved || from !== toDateKey(new Date(log.start_time)) || to !== toDateKey(new Date(log.end_time))
    || start !== workTime(log.start_time) || end !== workTime(log.end_time)

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const { id, start_time, end_time, edit_version } = log
      const expected = { id, start_time, end_time, edit_version }
      const { token } = await window.api.worklogChange(deleting ? { kind: 'delete', expected } : {
        kind: 'edit', expected,
        start: new Date(`${from}T${start}:00`).toISOString(),
        end: new Date(`${to}T${end}:00`).toISOString(),
        ...(moved && { todoId })
      })
      close()
      const done = deleting ? '作業ログを削除しました' : moved ? `作業ログを「${tasks.find((task) => task.id === todoId)?.title ?? '別のタスク'}」に移しました` : '作業時間を直しました'
      const tell = (): void => showToast(done, 'success', token ? {
        label: '元に戻す',
        run: () => void window.api.worklogChange({ kind: 'undo', token }).then(
          () => showToast('作業ログを元に戻しました'),
          (e: unknown) => {
            const message = e instanceof Error ? e.message : '元に戻せませんでした'
            // あとの変更を戻してから押せるように、この「元に戻す」を出し直す
            if (message === WORKLOG_UNDO_ORDER) tell()
            showToast(message, 'error')
          }
        )
      } : undefined)
      tell()
    } catch (e) {
      setError(e instanceof Error ? e.message : '作業ログを更新できませんでした。')
      setSaving(false)
    }
  }

  return (
    <FlowPanel title="作業時間を直す" close={() => { if (!saving) close() }}>
      {deleting && <p>{title}</p>}
      <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        {deleting ? <p>{workLogRange(log, true)} の記録を削除しますか？</p> : <>
          <div className="flow-row">
            <span>タスク</span>
            <DependencyPicker label="記録するタスク" tasks={candidates} value={todoId} onChange={setTodoId} clearable={false} />
          </div>
          <div className="flow-row">
            <label>開始<DateInput aria-label="開始日" draft clearable={false} value={from} onDateChange={setFrom} /></label>
            <input type="time" aria-label="開始時刻" required value={start} onChange={(event) => setStart(event.target.value)} />
          </div>
          <div className="flow-row">
            <label>終了<DateInput aria-label="終了日" draft clearable={false} value={to} onDateChange={setTo} /></label>
            <input type="time" aria-label="終了時刻" required value={end} onChange={(event) => setEnd(event.target.value)} />
          </div>
          <p style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }}>変更しない時刻の秒は残ります。1分未満の重なりは隣の記録に合わせます。</p>
        </>}
        {error && <p role="alert" style={{ color: 'var(--red-400)' }}>{error}</p>}
        <div className="flow-row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          <button type="button" disabled={saving} onClick={() => { setDeleting(!deleting); setError('') }}
            style={{ color: deleting ? undefined : 'var(--red-400)' }}>{deleting ? '戻る' : '記録を削除'}</button>
          <button type="submit" className="primary" disabled={saving || (!deleting && (!changed || !from || !to))}>
            {saving ? '保存中…' : deleting ? '削除する' : '保存'}
          </button>
        </div>
      </form>
    </FlowPanel>
  )
}
