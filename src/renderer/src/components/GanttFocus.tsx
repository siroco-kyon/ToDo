import { changeReplyDraft, replyDraftKey, replyStorageKey, useStoredDrafts } from '../hooks/useStoredDrafts'
import React, { useMemo, useState } from 'react'
import type { Category, ProgressNote, PublicUser, Todo, TodoDependency } from '../types'
import { keepKnownAssignees, type AssigneeFilterValue } from '../lib/assigneeFilter'
import { keepKnownCategories } from '../lib/categoryFilter'
import type { GanttFilters, GanttPreview } from '../lib/savedGanttFilters'
import { openOptionsOnKey } from '../lib/selectKeys'
import { ganttStatesLabel, GANTT_STATE_LABELS, GANTT_STATES, OPEN_STATES, toggleGanttState, type GanttState } from '../lib/ganttStates'
import { moveBetweenRows } from './AssigneeFilterPicker'
import { FlowPanel } from './FlowPanel'
import { SavedGanttFilters } from './SavedGanttFilters'
import type { TaskFilterParts } from './TaskFilterBar'
import { ProgressNoteThread } from './ProgressNoteThread'
import { TaskStateIcon } from './TaskStateIcon'

type Options = {
  tasks: Todo[]
  /** 条件から外れても残すタスク（表の欄を直しているあいだの行） */
  keep?: string
  visible: Todo[]
  viewer?: string | null
  edges: TodoDependency[]
  ready: boolean
  notes: ProgressNote[]
  reports: Map<string, string>
  today: string
  signals: boolean
  states: GanttState[]
  onStatesChange: (states: GanttState[]) => void
  users: PublicUser[]
  assigneeFilter: AssigneeFilterValue
  onApplyAssignee: (filter: AssigneeFilterValue) => void
}

/** ガントの「絞り込み」のうち、状態・確認したいこと・保存した条件。担当・カテゴリ・検索は App がほかの画面と共通で持つ */
export function useGanttFocus({ tasks, keep, visible, viewer, edges, ready, notes, reports, today, signals, states, onStatesChange, users, assigneeFilter, onApplyAssignee }: Options) {
  const [flags, setFlags] = useState<string[]>([])
  const [previous, setPrevious] = useState<GanttFilters | null>(null)
  React.useEffect(() => {
    setFlags([])
    setPrevious(null)
  }, [viewer])
  const flagsById = useMemo(() => {
    const waiting = new Set<string>()
    const known = new Map(visible.map((task) => [task.id, task]))
    for (const edge of edges) {
      const prior = known.get(edge.predecessor_todo_id)
      // アーカイブした先行は終わったものとして数える（始められる後続の知らせと同じ）
      if (prior?.status !== 'done' && prior?.status !== 'archived') waiting.add(edge.successor_todo_id)
    }
    const mine = new Set(notes.filter((n) => viewer && n.responder === viewer).map((n) => n.todo_id))
    const discussions = new Set(notes.map((n) => n.todo_id))
    const date = Date.parse(today)
    const end = date + ((7 - new Date(date).getUTCDay()) % 7) * 86400000
    return new Map(visible.map((task) => {
      const flags: string[] = []
      const due = Date.parse(task.due_date?.slice(0, 10) ?? '')
      if (task.status !== 'done' && due < date) flags.push('期限超過')
      if (due >= date && due <= end) flags.push('今週の残り')
      if (task.status !== 'done' && ready) flags.push(waiting.has(task.id) ? '先行未完了' : '先行未完了なし')
      if (signals && discussions.has(task.id)) flags.push('要相談')
      if (signals && mine.has(task.id)) flags.push('自分の回答待ち')
      if (signals && Math.max(Date.parse(task.updated_at), Date.parse(reports.get(task.id) ?? '') || 0) < date - 7 * 86400000)
        flags.push('7日以上更新なし')
      return [task.id, flags] as const
    }))
  }, [visible, edges, ready, notes, reports, today, viewer, signals])
  const index = useMemo(() => tasks.map((task) => ({ task, flags: flagsById.get(task.id) ?? [] })), [tasks, flagsById])
  const result = useMemo(
    () => (flags.length ? index.filter((row) => row.task.id === keep || flags.every((flag) => row.flags.includes(flag))).map((row) => row.task) : tasks),
    [index, flags, keep, tasks]
  )
  const stateLabel = ganttStatesLabel(states)
  const fields = (filters: TaskFilterParts, categories: Category[], view: Pick<GanttPreview, 'subTasksByTodo' | 'selectedTodoIds' | 'showTodoLists' | 'showSubtasks'>): React.ReactNode => {
    const current = { assignee: assigneeFilter, categoryIds: filters.categoryIds, query: filters.query, states, flags }
    const apply = (next: GanttFilters): void => {
      onApplyAssignee(keepKnownAssignees(next.assignee, users.map((user) => user.id)))
      filters.apply(keepKnownCategories(next.categoryIds, categories.map((item) => item.id)), next.query)
      onStatesChange(next.states)
      setFlags(next.flags)
    }
    return (
      <>
        <section aria-label="状態">
          <h2>状態</h2>
          <div className="hakobi-pick-columns" onKeyDown={moveBetweenRows}>
            {GANTT_STATES.map((state) => {
              const only = states.length === 1 && states[0] === state
              return (
                <div key={state} className="hakobi-pick-row">
                  <input type="checkbox" aria-label={`${GANTT_STATE_LABELS[state]}も出す`} title="ほかの状態と一緒に出す" checked={states.includes(state)} onChange={() => onStatesChange(toggleGanttState(states, state))} />
                  <button type="button" data-pick="" title={only ? '未完了のタスクをすべて出す' : `${GANTT_STATE_LABELS[state]}だけを出す`} onClick={() => onStatesChange(only ? [...OPEN_STATES] : [state])}>
                    <TaskStateIcon decorative status={state} />
                    <span>{GANTT_STATE_LABELS[state]} {result.filter((task) => task.status === state).length}</span>
                  </button>
                </div>
              )
            })}
          </div>
        </section>
        <section aria-label="確認したいこと">
          <h2 title="2つ以上選ぶと、すべてに当てはまるタスクだけを出します">確認したいこと</h2>
          <div className="hakobi-filter-chips">
            {['期限超過', '今週の残り', '先行未完了', '先行未完了なし', '要相談', ...(viewer ? ['自分の回答待ち'] : []), '7日以上更新なし'].map((flag) => {
              const selected = flags.includes(flag)
              const count = index.filter((row) => states.includes(row.task.status as GanttState) && row.flags.includes(flag) && flags.every((other) => row.flags.includes(other))).length
              return (
                <button key={flag} type="button" aria-pressed={selected} onClick={() => setFlags(selected ? flags.filter((value) => value !== flag) : [...flags, flag])}>
                  {flag === '自分の回答待ち' ? 'この一覧で自分の回答待ち' : flag} {count}
                </button>
              )
            })}
          </div>
          {!signals && <p>相談と更新情報を確認できません。</p>}
          {!ready && <p>先行作業を確認できません。</p>}
        </section>
        <SavedGanttFilters key={viewer ?? 'local'} viewer={viewer} users={users} categories={categories} current={current}
          preview={{ ...view, visible, flagsById, showArchived: filters.showArchived }} ready={ready}
          onApply={(next) => { setPrevious(current); apply(next) }}
          onRestore={previous ? () => { apply(previous); setPrevious(null) } : undefined}
        />
      </>
    )
  }
  return {
    fields,
    result,
    flags,
    /** 選んでいる「確認したいこと」のすべてに当てはまるか（担当などで隠れているタスクも判定できる） */
    matchesFlags: (todo: Todo): boolean => flags.every((flag) => flagsById.get(todo.id)?.includes(flag)),
    labels: [...(stateLabel ? [stateLabel] : []), ...flags],
    /** 出すタスクを減らす条件があるか（「完了も表示」は増やす側なので数えない） */
    narrowed: flags.length > 0 || !OPEN_STATES.every((state) => states.includes(state)),
    reset: () => { setFlags([]); onStatesChange([...OPEN_STATES]) }
  }
}

export function Responder({ note, users }: { note: ProgressNote; users: PublicUser[] }): React.JSX.Element | null {
  const [error, setError] = useState('')
  if (!users.length || !note.needs_discussion) return null
  return (
    <div className="flow-row">
      <label>
        回答者
        <select
          className="flow-chip"
          value={note.responder || ''}
          onKeyDown={openOptionsOnKey}
          onChange={(e) => {
            setError('')
            void window.api.discussionAssign(note.id, e.target.value || null).catch((err) => setError(err.message))
          }}
        >
          <option value="">指定なし</option>
          {users
            .filter((u) => u.is_active)
            .map((u) => (
              <option value={u.id} key={u.id}>
                {u.display_name}
              </option>
            ))}
        </select>
      </label>
      {error && <div role="alert">{error}</div>}
    </div>
  )
}

function Answer({
  userId,
  note,
  users,
  refresh
}: {
  userId: string | null
  note: ProgressNote
  users: PublicUser[]
  refresh: () => void
}): React.JSX.Element {
  const [drafts, setDrafts] = useStoredDrafts(replyStorageKey(userId))
  const key = replyDraftKey(note.id, null)
  const value = drafts[key] ?? ''
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function answer(resolve: boolean): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (!note.needs_discussion) await window.api.progressNoteSetNeedsDiscussion(note.id, true)
      else if (resolve) await window.api.discussionResolve(note.id, value)
      else await window.api.progressNoteCommentCreate(note.id, value)
      if (note.needs_discussion) setDrafts((previous) => changeReplyDraft(previous, key, '', value))
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '返信できませんでした')
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset className="flow-item" aria-busy={busy} disabled={busy}>
      <ProgressNoteThread note={note} userId={userId} />
      {note.needs_discussion ? (
        <>
          <Responder note={note} users={users} />
          <textarea
            aria-label="相談に返信"
            value={value}
            rows={2}
            placeholder="回答を入力"
            onChange={(e) => {
              const text = e.target.value
              setDrafts((previous) => changeReplyDraft(previous, key, text))
            }}
          />
          <div className="flow-row">
            <button disabled={!value.trim()} onClick={() => void answer(false)}>
              返信のみ
            </button>
            <button className="primary" disabled={!value.trim()} onClick={() => void answer(true)}>
              {busy ? '送信中…' : '返信して解決'}
            </button>
          </div>
        </>
      ) : (
        <button onClick={() => void answer(false)}>要相談に戻す</button>
      )}
      {error && <div role="alert">{error}</div>}
    </fieldset>
  )
}

export function Discussions({
  userId,
  todo,
  users,
  edges,
  visible,
  close
}: {
  userId: string | null
  todo: Todo
  users: PublicUser[]
  edges: TodoDependency[]
  visible: Todo[]
  close: () => void
}): React.JSX.Element {
  const [notes, setNotes] = useState<ProgressNote[]>([])
  const [error, setError] = useState('')
  const [revision, reload] = useState(0)
  const refresh = (): void => reload((n) => n + 1)
  React.useEffect(() => {
    let active = true
    window.api
      .progressNoteGetByTodo(todo.id)
      .then((rows) => {
        if (active) setNotes(rows.filter((n) => n.needs_discussion || n.resolved_at))
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    const off = window.api.onDataChanged((scope) => {
      if (scope === 'progress') refresh()
    })
    return () => {
      active = false
      off()
    }
  }, [todo.id, revision])
  const next = visible.filter((t) =>
    edges.some((edge) => edge.predecessor_todo_id === todo.id && edge.successor_todo_id === t.id)
  )
  return (
    <FlowPanel title={'相談　' + todo.title} close={close}>
      <div>期限 {todo.due_date?.slice(0, 10) ?? '未定'}</div>
      {next.map((t) => (
        <div key={t.id}>
          後続　{t.title}　開始 {t.start_date?.slice(0, 10) ?? '未定'}
        </div>
      ))}
      {error && <div role="alert">{error}</div>}
      {notes
        .filter((n) => n.needs_discussion)
        .map((n) => (
          <Answer userId={userId} note={n} users={users} key={n.id} refresh={refresh} />
        ))}
      {notes.some((n) => !n.needs_discussion) && (
        <details>
          <summary>解決済み</summary>
          {notes
            .filter((n) => !n.needs_discussion)
            .map((n) => (
              <Answer userId={userId} note={n} users={users} key={n.id} refresh={refresh} />
            ))}
        </details>
      )}
    </FlowPanel>
  )
}
