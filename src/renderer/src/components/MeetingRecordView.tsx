import React from 'react'
import { formatMinutes, type Minutes } from '../lib/meetingMinutes'
import { LinkedText } from './LinkedText'
import { MeetingTaskRow, meetingDetailStyle, meetingRowStyle } from './MeetingTaskRow'

/** 定例の記録。担当者ごとに、決まったことと今の進み具合・メモを並べる */
export function MeetingRecordView({ minutes, arrivedKey, onOpenTodo }: { minutes: Minutes; /** 目印を付ける担当者（Ctrl+K の「記録」から開いたとき） */ arrivedKey?: string; onOpenTodo: (id: string) => void }): React.JSX.Element {
  const people = minutes.people.filter((person) => person.tasks.length > 0 || person.note.trim())
  if (people.length === 0) return <div style={{ color: 'var(--slate-400)' }}>メモと決まったことは、まだありません。</div>
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 24rem), 1fr))', gap: '24px 32px', alignItems: 'start' }}>
      {people.map(({ key, label, color, seconds = 0, tasks, note }) => (
        <section key={key} aria-label={label} style={{ minWidth: 0 }}>
          <h2 style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-title)', fontWeight: 700, color: 'var(--slate-50)' }}>
            {color !== undefined && <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: '50%', background: color ?? 'var(--slate-600)' }} />}
            {label}
            {seconds >= 1 && <span style={{ ...meetingDetailStyle, fontWeight: 500 }}>{formatMinutes(seconds)}</span>}
          </h2>
          {tasks.length > 0 && (
            <ul aria-label="決まったこと" style={{ margin: 0, padding: 0 }}>
              {tasks.map(({ text, task }, index) => task ? <MeetingTaskRow key={task.todo_id} task={task} onOpen={onOpenTodo} /> : <li key={index} style={meetingRowStyle}>{text}</li>)}
            </ul>
          )}
          {note.trim() && <div data-arrived={key === arrivedKey || undefined} style={{ ...(key === arrivedKey && { background: 'var(--blue-950)', borderRadius: 8, padding: '6px 10px' }), marginTop: 8, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.7, color: 'var(--slate-300)' }}><LinkedText text={note.trim()} /></div>}
        </section>
      ))}
    </div>
  )
}
