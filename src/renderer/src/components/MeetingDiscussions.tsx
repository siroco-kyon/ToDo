import React, { useRef, useState } from 'react'
import { plainButtonStyle } from '../lib/buttonStyles'
import { discussionMeta } from '../lib/meetingChanges'
import type { ProgressNote, PublicUser } from '../types'
import { LinkedText } from './LinkedText'
import { MeetingTaskTitle, meetingDetailStyle, meetingRowStyle } from './MeetingTaskRow'

/** 「✓ 相談済みにする」。押しても行は消さず、その場で「相談済み・元に戻す」に変える */
export function SettleButton({ note, onSettle }: { note: ProgressNote; onSettle: (note: ProgressNote, settled: boolean) => Promise<void> }): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const settled = note.needs_discussion !== 1
  const press = async (event: React.MouseEvent): Promise<void> => {
    // 続けて2回押したときに、すぐ元に戻さない
    if (saving || event.detail > 1) return
    setSaving(true)
    await onSettle(note, !settled)
    setSaving(false)
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: settled ? 8 : 0 }}>
      <span role="status" style={{ color: 'var(--emerald-400)', fontWeight: 600, fontSize: 'var(--font-note)' }}>{settled ? '✓ 相談済み' : ''}</span>
      <button
        type="button" aria-disabled={saving} aria-label={settled ? `${note.todo_title}の相談を元に戻す` : undefined}
        title={settled ? '「要相談」に戻します' : '話し終えたら押します。「要相談」の印が外れます'}
        onClick={(event) => void press(event)}
        style={{ ...plainButtonStyle, padding: '3px 10px', fontSize: 'var(--font-note)' }}
      >
        {settled ? '元に戻す' : '✓ 相談済みにする'}
      </button>
    </span>
  )
}

/** まとめに出す、相談中のまま残った件。このページで相談済みにした行は、離れるまで残す */
export function MeetingLeftDiscussions({ notes, users, onSettle, onOpenTodo }: {
  notes: ProgressNote[]
  users: PublicUser[]
  onSettle: (note: ProgressNote, settled: boolean) => Promise<void>
  onOpenTodo: (id: string) => void
}): React.JSX.Element | null {
  const seen = useRef(new Set<string>()).current
  for (const note of notes) if (note.needs_discussion === 1) seen.add(note.id)
  const shown = notes.filter((note) => seen.has(note.id))
  if (shown.length === 0) return null
  const open = shown.filter((note) => note.needs_discussion === 1).length
  return (
    <section aria-label="相談中のまま残った件" style={{ marginBottom: 24 }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 'var(--font-title)', fontWeight: 700, color: 'var(--slate-50)' }}>
        相談中のまま残った件 <span style={{ color: 'var(--slate-400)', fontWeight: 500 }}>{open}件</span>
        {open > 0 && <span style={{ ...meetingDetailStyle, marginLeft: 12, fontWeight: 500 }}>次回の「決めたいこと」にも出ます</span>}
      </h2>
      <ul style={{ margin: 0, padding: 0 }}>
        {shown.map((note) => (
          <li key={note.id} style={{ ...meetingRowStyle, display: 'flex', alignItems: 'flex-start', gap: 16 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <MeetingTaskTitle title={note.todo_title} onOpen={() => onOpenTodo(note.todo_id)} />
              <div style={{ color: 'var(--slate-300)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><LinkedText text={note.body} /></div>
              <div style={meetingDetailStyle}>{discussionMeta(note, (id) => users.find((user) => user.id === id)?.display_name ?? null)}</div>
            </div>
            <SettleButton note={note} onSettle={onSettle} />
          </li>
        ))}
      </ul>
    </section>
  )
}
