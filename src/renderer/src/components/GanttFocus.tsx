import React, { useMemo, useState } from 'react'
import type { ProgressNote, PublicUser, Todo, TodoDependency } from '../types'
import { FlowPanel } from './FlowPanel'
import { ProgressNoteThread } from './ProgressNoteThread'

type Focus = { people: string[]; states: string[]; flags: string[] }
const empty: Focus = { people: [], states: [], flags: [] }
type Saved = { name: string; focus: Focus }
type Options = {
  tasks: Todo[]
  visible: Todo[]
  users: PublicUser[]
  viewer?: string | null
  edges: TodoDependency[]
  ready: boolean
  notes: ProgressNote[]
  reports: Map<string, string>
  today: string
  signals: boolean
}
export function useGanttFocus({ tasks, visible, users, viewer, edges, ready, notes, reports, today, signals }: Options) {
  const [focus, setFocus] = useState(empty)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const key = 'hakobi-focus:' + (viewer ?? 'local')
  const [saved, setSaved] = useState<Saved[]>([])
  React.useEffect(() => {
    setFocus(empty)
    setName('')
    setOpen(false)
    try {
      const rows = JSON.parse(localStorage.getItem(key) || '[]')
      setSaved(
        Array.isArray(rows)
          ? rows.filter(
              (row) => typeof row?.name === 'string' && Object.keys(empty).every((k) => Array.isArray(row.focus?.[k]))
            )
          : []
      )
    } catch {
      setSaved([])
    }
  }, [key])
  function save(next: Saved[]): void {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setSaved(next)
      setName('')
      setMessage('')
    } catch {
      setMessage('条件を保存できませんでした')
    }
  }
  const index = useMemo(() => {
    const waiting = new Set<string>()
    const known = new Map(visible.map((task) => [task.id, task]))
    for (const edge of edges) {
      const prior = known.get(edge.predecessor_todo_id)
      if (prior?.status !== 'done') waiting.add(edge.successor_todo_id)
    }
    const mine = new Set(notes.filter((n) => viewer && n.responder === viewer).map((n) => n.todo_id))
    const discussions = new Set(notes.map((n) => n.todo_id))
    const date = Date.parse(today)
    const end = date + ((7 - new Date(date).getUTCDay()) % 7) * 86400000
    return tasks.map((t) => {
      const flags: string[] = []
      const due = Date.parse(t.due_date?.slice(0, 10) ?? '')
      if (t.status !== 'done' && due < date) flags.push('期限超過')
      if (due >= date && due <= end) flags.push('今週の残り')
      if (t.status !== 'done' && ready) flags.push(waiting.has(t.id) ? '先行未完了' : '先行未完了なし')
      if (signals && discussions.has(t.id)) flags.push('要相談')
      if (signals && mine.has(t.id)) flags.push('自分の回答待ち')
      if (signals && Math.max(Date.parse(t.updated_at), Date.parse(reports.get(t.id) ?? '') || 0) < date - 7 * 86400000)
        flags.push('7日以上更新なし')
      return {
        t,
        flags,
        states: [t.status] as string[],
        people: [t.assignee_id || '-', ...(t.co_assignees ?? []).map((p) => p.user_id)]
      }
    })
  }, [tasks, visible, edges, ready, notes, reports, today, viewer, signals])
  const match = (row: (typeof index)[number], except?: keyof Focus): boolean =>
    (['people', 'states', 'flags'] as const).every(
      (k) =>
        except === k ||
        !focus[k].length ||
        (k === 'flags'
          ? focus[k].every((value) => row[k].includes(value))
          : focus[k].some((value) => row[k].includes(value)))
    )
  const active = focus.states.length + focus.people.length + focus.flags.length
  const result = useMemo(
    () => (active ? index.filter((row) => match(row)).map((row) => row.t) : tasks),
    [index, focus, tasks]
  )
  function group(k: keyof Focus, options: string[][]): React.ReactNode {
    return (
      <div className="flow-row">
        {options.map(([id, label]) => {
          const selected = focus[k].includes(id)
          const count = index.filter((row) => match(row, k === 'flags' ? undefined : k) && row[k].includes(id)).length
          return (
            <button
              key={id}
              aria-pressed={selected}
              onClick={() => setFocus({ ...focus, [k]: selected ? focus[k].filter((x) => x !== id) : [...focus[k], id] })}
            >
              {label ?? id} {count}
            </button>
          )
        })}
      </div>
    )
  }
  const controls = (
    <>
      <button className="flow-chip" aria-pressed={!!active} onClick={() => setOpen(true)}>
        条件{active ? ' ' + result.length + '件' : ''}
      </button>
      {!!active && (
        <button className="flow-chip" aria-label="追加条件を解除" onClick={() => setFocus(empty)}>
          解除
        </button>
      )}
      {open && (
        <FlowPanel title={'ガントの条件　' + result.length + ' / ' + tasks.length + '件'} close={() => setOpen(false)}>
          <small>一覧の担当・検索などで絞り込んだ範囲が対象です。ガントの期間や表示設定は別に適用されます。</small>
          {!!users.length && (
            <>
              <h4>担当（いずれか）</h4>
              {group('people', [...users.map((u) => [u.id, u.display_name]), ['-', '未割り当て']])}
            </>
          )}
          <h4>状態（いずれか）</h4>
          {group('states', [
            ['not_started', '未着手'],
            ['active', '進行中'],
            ['on_hold', '保留中'],
            ['done', '完了']
          ])}
          <h4>確認したいこと（すべて満たす）</h4>
          {group(
            'flags',
            [
              '期限超過',
              '今週の残り',
              '先行未完了',
              '先行未完了なし',
              '要相談',
              ...(viewer ? ['自分の回答待ち'] : []),
              '7日以上更新なし'
            ].map((t) => [t])
          )}
          {!signals && <p>相談と更新情報を確認できません。</p>}
          {!ready && <p>先行作業を確認できません。</p>}
          <div className="flow-row">
            <button onClick={() => setFocus(empty)}>追加条件を解除</button>
            <button className="primary" onClick={() => setOpen(false)}>
              ガントを見る
            </button>
          </div>
          <h4>この端末に保存した条件</h4>
          {saved.map((s, i) => (
            <div className="flow-row" key={i}>
              <button onClick={() => setFocus(s.focus)}>{s.name}</button>
              <button onClick={() => save(saved.filter((row) => row !== s))}>削除</button>
            </div>
          ))}
          <div className="flow-row">
            <input aria-label="条件名" placeholder="条件名" value={name} onChange={(e) => setName(e.target.value)} />
            <button
              onClick={() => save([...saved, { name: name.trim(), focus }])}
              disabled={!active || !name.trim() || saved.some((s) => s.name === name.trim())}
            >
              条件を保存
            </button>
          </div>
          {message && <div role="alert">{message}</div>}
        </FlowPanel>
      )}
    </>
  )
  return { controls, result, reset: () => setFocus(empty) }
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
  note,
  users,
  refresh
}: {
  note: ProgressNote
  users: PublicUser[]
  refresh: () => void
}): React.JSX.Element {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function answer(resolve: boolean): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (!note.needs_discussion) await window.api.progressNoteSetNeedsDiscussion(note.id, true)
      else if (resolve) await window.api.discussionResolve(note.id, value)
      else await window.api.progressNoteCommentCreate(note.id, value)
      setValue('')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '返信できませんでした')
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset className="flow-item" aria-busy={busy} disabled={busy}>
      <ProgressNoteThread note={note} />
      {note.needs_discussion ? (
        <>
          <Responder note={note} users={users} />
          <textarea
            aria-label="相談に返信"
            value={value}
            rows={2}
            placeholder="回答を入力"
            onChange={(e) => setValue(e.target.value)}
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
  todo,
  users,
  edges,
  visible,
  close
}: {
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
          <Answer note={n} users={users} key={n.id} refresh={refresh} />
        ))}
      {notes.some((n) => !n.needs_discussion) && (
        <details>
          <summary>解決済み</summary>
          {notes
            .filter((n) => !n.needs_discussion)
            .map((n) => (
              <Answer note={n} users={users} key={n.id} refresh={refresh} />
            ))}
        </details>
      )}
    </FlowPanel>
  )
}
