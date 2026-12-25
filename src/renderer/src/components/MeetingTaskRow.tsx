import React from 'react'
import type { MeetingTask } from '../../../../server/src/shared/meetings'
import { formatShortDate, getDueDateColor } from '../lib/dueDate'

/** 押すと詳細を開くタスク名（文字のまま見せて、マウスを乗せると下線を出す） */
export function MeetingTaskTitle({ title, onOpen }: { title: string; onOpen: () => void }): React.JSX.Element {
  return (
    <button type="button" className="hakobi-meeting-title" onClick={onOpen} title="詳細を開く" style={{ padding: 0, border: 'none', background: 'none', color: 'var(--slate-100)', font: 'inherit', textAlign: 'left', cursor: 'pointer', overflowWrap: 'anywhere' }}>
      {title}
    </button>
  )
}

export const meetingRowStyle: React.CSSProperties = { padding: '8px 0', borderBottom: '1px solid var(--slate-800)', listStyle: 'none', lineHeight: 1.5 }
export const meetingDetailStyle: React.CSSProperties = { fontSize: 'var(--font-note)', color: 'var(--slate-400)', overflowWrap: 'anywhere' }

/** 定例で決まったタスク。済みか・まだかを、今のタスクの様子から出す */
export function MeetingTaskRow({ task, onOpen }: { task: MeetingTask; onOpen: (id: string) => void }): React.JSX.Element {
  const done = task.completed_at != null
  const state = done ? { label: '済み', color: 'var(--emerald-400)' }
    : task.cancelled ? { label: '取りやめ', color: 'var(--slate-400)' }
      : task.status === 'on_hold' ? { label: '保留', color: 'var(--purple-300)' } : { label: 'まだ', color: 'var(--amber-400)' }
  return (
    <li style={meetingRowStyle}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <span style={{ flexShrink: 0, color: state.color, fontWeight: 600 }}>{state.label}</span>
        <span style={{ minWidth: 0 }}>
          <MeetingTaskTitle title={task.title} onOpen={() => onOpen(task.todo_id)} />
          {!done && task.progress > 0 && <span style={{ color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums' }}> {task.progress}%</span>}
        </span>
      </div>
      <div style={meetingDetailStyle}>
        {task.assignee_name ?? '担当なし'}
        {task.due_date && <>・<span style={done ? undefined : { color: getDueDateColor(task.due_date) || undefined }}>期限 {formatShortDate(task.due_date)}</span></>}
      </div>
    </li>
  )
}
