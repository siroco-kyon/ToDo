import React, { useId, useRef, useState } from 'react'
import { mainButtonStyle, plainButtonStyle, segmentButtonStyle } from '../lib/buttonStyles'
import { formatShortDate, shiftDateKey, toDateKey } from '../lib/dueDate'
import { formatClock, type MinutesPerson } from '../lib/meetingMinutes'
import type { MeetingNoteView } from '../lib/meetingNotes'
import type { DecisionDraft } from '../lib/meetingProgress'
import type { Category, PublicUser } from '../types'
import { useComposerFocus } from '../hooks/useComposerFocus'
import { DateInput } from './DateInput'
import { MeetingTaskRow, meetingDetailStyle, meetingRowStyle } from './MeetingTaskRow'

const headingStyle: React.CSSProperties = { margin: 0, fontSize: 'var(--font-control)', fontWeight: 700, color: 'var(--slate-100)' }
const fieldStyle: React.CSSProperties = { padding: '7px 9px', borderRadius: 7, border: '1px solid var(--slate-700)', background: 'var(--c-0b1220)', color: 'var(--slate-200)', fontSize: 'var(--font-control)' }

const choiceStyle: React.CSSProperties = { ...meetingDetailStyle, flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }
const selectStyle: React.CSSProperties = { ...fieldStyle, flex: 1, minWidth: 0, padding: '4px 6px', fontSize: 'var(--font-note)' }

/** 決まったことの期限の近道（なし・今週金曜・来週金曜・2週間後） */
function dueChoices(today = new Date()): Array<{ label: string; value: string | null }> {
  const key = toDateKey(today)
  const thisFriday = shiftDateKey(key, (5 - today.getDay() + 7) % 7)
  const nextFriday = shiftDateKey(thisFriday, 7)
  const twoWeeks = shiftDateKey(key, 14)
  return [
    { label: 'なし', value: null },
    { label: `今週金曜 ${formatShortDate(thisFriday)}`, value: thisFriday },
    { label: `来週金曜 ${formatShortDate(nextFriday)}`, value: nextFriday },
    { label: `2週間後 ${formatShortDate(twoWeeks)}`, value: twoWeeks }
  ]
}

export const emptyDecision: DecisionDraft = { title: '', due: null }
export type NewDecision = Required<DecisionDraft>

/** 決まったことを、その場でタスクにする */
export function MeetingDecisions({ users, categories, initial, draft, onDraftChange, tasks, onCreate, onOpenTodo }: {
  /** 担当の選択肢。個人用は空で、担当の欄を出さない */
  users: PublicUser[]
  categories: Category[]
  /** 担当とカテゴリの初めの値 */
  initial: { assigneeId: string | null; categoryId: string | null }
  draft: DecisionDraft
  onDraftChange: (draft: DecisionDraft) => void
  tasks: MinutesPerson['tasks']
  /** 作れたら true */
  onCreate: (decision: NewDecision) => Promise<boolean>
  onOpenTodo: (id: string) => void
}): React.JSX.Element {
  const { inputRef, boxRef, focusForSend } = useComposerFocus<HTMLInputElement>()
  const [creating, setCreating] = useState(false)
  const [duePicks, setDuePicks] = useState(0)
  const { assigneeId, categoryId } = { ...initial, ...draft }
  const ready = draft.title.trim() !== '' && !creating
  const draftRef = useRef(draft)
  draftRef.current = draft
  const create = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!ready) return
    focusForSend()
    // 送信待ちに次の名前を打てるようにしておく。失敗しても元の名前が残る。
    if (document.activeElement === inputRef.current) inputRef.current?.select()
    setCreating(true)
    const created = await onCreate({ title: draft.title.trim(), due: draft.due, assigneeId, categoryId })
    setCreating(false)
    // 作っているあいだに次の題名を打ち始めていたら、消さない
    if (created && draftRef.current === draft) onDraftChange(emptyDecision)
  }
  const choices = dueChoices()
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h2 style={headingStyle}>決まったことをタスクにする</h2>
      <form onSubmit={(event) => void create(event)} style={{ display: 'contents' }}>
      <div ref={boxRef} style={{ display: 'flex', gap: 6 }}>
        <input
          ref={inputRef}
          value={draft.title}
          onChange={(event) => onDraftChange({ ...draft, title: event.target.value })}
          aria-label="決まったこと（タスク名）"
          placeholder="例: 見積書を再提出する"
          style={{ ...fieldStyle, flex: 1, minWidth: 0 }}
        />
        <button type="submit" disabled={!ready} style={mainButtonStyle(ready)}>{creating ? '追加中…' : '追加'}</button>
      </div>
      <div role="group" aria-label="期限" style={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ ...meetingDetailStyle, marginRight: 4 }}>期限</span>
        {choices.map((choice) => (
          <button key={choice.label} type="button" aria-pressed={draft.due === choice.value} onClick={() => { onDraftChange({ ...draft, due: choice.value }); setDuePicks((count) => count + 1) }} style={{ ...segmentButtonStyle(draft.due === choice.value), padding: '3px 8px', fontSize: 'var(--font-note)' }}>
            {choice.label}
          </button>
        ))}
        <DateInput draft dueFrom={null} aria-label="期限の日付" resetKey={duePicks} value={draft.due ?? ''} onDateChange={(due) => onDraftChange({ ...draft, due: due || null })} style={{ ...fieldStyle, padding: '3px 6px', fontSize: 'var(--font-note)' }} />
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        {users.length > 0 && (
          <label style={choiceStyle}>担当
            <select value={assigneeId ?? ''} onChange={(event) => onDraftChange({ ...draft, assigneeId: event.target.value || null })} style={selectStyle}>
              <option value="">なし</option>
              {users.filter((user) => user.is_active || user.id === assigneeId).map((user) => <option key={user.id} value={user.id}>{user.display_name}{user.is_active ? '' : '（無効）'}</option>)}
            </select>
          </label>
        )}
        <label style={choiceStyle}>カテゴリ
          <select value={categoryId ?? ''} onChange={(event) => onDraftChange({ ...draft, categoryId: event.target.value || null })} style={selectStyle}>
            <option value="">なし</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
      </div>
      </form>
      <div style={meetingDetailStyle}>開始日は今日</div>
      {tasks.length > 0 && (
        <ul aria-label="この定例で決まったこと" style={{ margin: 0, padding: 0 }}>
          {tasks.map(({ text, task }, index) => task ? <MeetingTaskRow key={task.todo_id} task={task} onOpen={onOpenTodo} /> : <li key={index} style={meetingRowStyle}>{text}</li>)}
        </ul>
      )}
    </section>
  )
}

/** メモの欄。入力が止まると保存し、ほかの人が先に書き換えていたら、両方の文を見せて選んでもらう */
export function MeetingNoteEditor({ title, label, view, help, onEdit, onSave, onResolve }: {
  title: string
  /** 読み上げ用の名前（「佐藤の定例メモ」） */
  label: string
  view: MeetingNoteView
  /** 欄の下の説明 */
  help: string
  onEdit: (body: string) => void
  onSave?: () => void
  onResolve?: (choice: 'theirs' | 'mine' | 'both') => void
}): React.JSX.Element {
  const { body, status, saved, theirs, error, refused } = view
  const conflictId = useId()
  const writer = theirs?.updated_by_name ?? 'ほかの人'
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h2 style={headingStyle}>{title}</h2>
      <textarea value={body} onChange={(event) => onEdit(event.target.value)} aria-label={label} aria-describedby={status === 'conflict' ? conflictId : undefined} rows={8} placeholder="話したこと・決まったこと" style={{ ...fieldStyle, padding: '8px 10px', lineHeight: 1.6, resize: 'vertical' }} />
      {status === 'conflict' && theirs && (
        <div id={conflictId} role="alert" style={{ padding: 10, borderRadius: 8, border: '1px solid var(--amber-700)', background: 'var(--c-0b1220)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div>{writer}さんが先に書き換えていたので、まだ保存していません。</div>
          <div style={{ ...meetingDetailStyle, whiteSpace: 'pre-wrap', color: 'var(--slate-300)', maxHeight: '12rem', overflowY: 'auto' }}>{theirs.body || '（空にしました）'}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => onResolve?.('both')} title="どちらが書いた行も残して、1つにまとめます" style={mainButtonStyle()}>両方を残す</button>
            <button type="button" onClick={() => onResolve?.('mine')} style={plainButtonStyle}>自分の文にする</button>
            <button type="button" onClick={() => onResolve?.('theirs')} style={plainButtonStyle}>{writer}さんの文にする</button>
          </div>
        </div>
      )}
      <div style={{ ...meetingDetailStyle, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <span>{help}</span>
        <span role="status" style={{ marginLeft: 'auto', color: status === 'failed' ? 'var(--red-300)' : undefined }}>
          {status === 'saving' ? '保存中…' : status === 'waiting' ? '入力が止まると保存します' : status === 'failed' ? error
            : status === 'saved' && saved ? `保存済み・${saved.updated_by_name ? `${saved.updated_by_name} ` : ''}${formatClock(Date.parse(saved.updated_at))}` : ''}
          {status === 'failed' && !refused && onSave && <button type="button" onClick={onSave} style={{ ...plainButtonStyle, padding: '2px 8px', marginLeft: 6 }}>再試行</button>}
        </span>
      </div>
    </section>
  )
}
