import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Step, StepAction } from '../../../../server/src/shared/steps'
import type { SubTask, Todo } from '../types'
import { toDateKey } from '../lib/dueDate'
import { isPlannable } from '../lib/planAgenda'
import { useDraftGuard } from '../hooks/useDraftGuard'
import { FlowPanel } from './FlowPanel'

export function useSteps(todo?: string) {
  const today = toDateKey(new Date())
  const [revision, refresh] = useState(0)
  const [rows, setRows] = useState<Step[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let request = 0
    const load = async (): Promise<void> => {
      const id = ++request
      try {
        const data = await window.api.stepsGet(todo)
        if (id === request) {
          setRows(data)
          setError('')
        }
      } catch {
        if (id === request) setError('チェックリストを取得できませんでした')
      }
    }
    void load()
    let timer: number | undefined
    const off = window.api.onDataChanged((scope) => {
      if (scope !== 'subtask' && scope !== 'todo') return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void load(), 40)
    })
    return () => {
      request++
      window.clearTimeout(timer)
      off()
    }
  }, [todo, revision, today])
  const byTodo = useMemo(() => {
    const map = new Map<string, Step[]>()
    for (const row of rows) {
      if (!map.has(row.todo_id)) map.set(row.todo_id, [])
      map.get(row.todo_id)!.push(row)
    }
    return map
  }, [rows])
  const accept = (todoId: string, updated: Step[]): void => {
    setRows((previous) => [...previous.filter((s) => s.todo_id !== todoId), ...updated])
    refresh((n) => n + 1)
  }
  return { byTodo, error, accept, reload: () => refresh((n) => n + 1) }
}

type Display = {
  store: ReturnType<typeof useSteps>
  todo: Todo
  childrenList: SubTask[]
  sub?: string
  compact?: boolean
  viewer?: string | null
}
export function StepButton(props: Display): React.JSX.Element | null {
  const { store, todo, sub, compact, viewer } = props
  const [open, setOpen] = useState(false)
  if (todo.personal_owner_id && todo.personal_owner_id !== viewer) return null
  const items = (store.byTodo.get(todo.id) ?? []).filter((row) => row.subtask_id === (sub ?? null))
  if (todo.list_mode && !sub && !items.length) return null
  const count = items.filter((row) => row.done).length
  const label = 'チェックリスト ' + (sub ? props.childrenList.find((t) => t.id === sub)?.title : todo.title)
  return (
    <>
      <button
        type="button"
        className={'flow-chip steps' + (!items.length && compact && !todo.list_mode ? ' flow-step-empty' : '')}
        title={label}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
      >
        {items.length
          ? '☑ ' + count + '/' + items.length + (items[0].auto ? ' 自動' : '')
          : compact
            ? '☑＋'
            : '＋ チェックリスト'}
      </button>
      {open && <StepPanel {...props} close={() => setOpen(false)} />}
    </>
  )
}

type Template = { name: string; titles: string[] }
const templateKey = 'workStepTemplates'
function StepPanel({ todo, sub, childrenList, store, close }: Display & { close: () => void }): React.JSX.Element {
  const all = store.byTodo.get(todo.id) ?? []
  const items = all.filter((s) => s.subtask_id === (sub ?? null))
  const children = childrenList.filter((s) => s.todo_id === todo.id)
  const recovered = !!todo.list_mode && !sub
  const child = children.find((s) => s.id === sub)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<Step | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [name, setName] = useState('')
  const [ready, setReady] = useState(false)
  const addRef = useRef<HTMLTextAreaElement>(null)
  const today = toDateKey(new Date())
  const [remove, setRemove] = useState('')
  const completed = items.filter((s) => s.done).length
  useDraftGuard(Boolean(draft.trim()) || (editing !== null && editing.title !== items.find((s) => s.id === editing.id)?.title))
  useEffect(() => {
    window.api
      .settingsGet(templateKey)
      .then((value) => {
        if (value) {
          const parsed: unknown = JSON.parse(value)
          if (!Array.isArray(parsed) || !parsed.every(t => typeof t?.name === 'string' && Array.isArray(t.titles) &&
            t.titles.every((title: unknown) => typeof title === 'string'))) throw new Error()
          setTemplates(parsed)
        }
        setReady(true)
      })
      .catch(() => setError('テンプレートを読み込めませんでした'))
  }, [])
  async function saveTemplates(next: Template[]): Promise<void> {
    setBusy(true)
    try {
      await window.api.settingsSet(templateKey, JSON.stringify(next))
      setTemplates(next)
      setName('')
    } catch {
      setError('テンプレートを保存できませんでした')
    } finally {
      setBusy(false)
    }
  }
  async function run(action: StepAction): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await window.api.stepsEdit({ todo: todo.id, sub: sub ?? null, expected: JSON.stringify(all), action })
      store.accept(todo.id, updated)
      if (action.kind === 'add') {
        setDraft('')
        requestAnimationFrame(() => addRef.current?.focus())
      }
      if (action.kind === 'demote') close()
      setEditing(null)
      setRemove('')
    } catch (e) {
      store.reload()
      setError(e instanceof Error ? e.message : '保存できませんでした')
    } finally {
      setBusy(false)
    }
  }
  const add = (): void => {
    if (draft.trim())
      void run({
        kind: 'add',
        titles: draft
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
      })
  }
  return (
    <FlowPanel
      title={'チェックリスト　' + (child?.title ?? todo.title)}
      close={() => {
        if (!busy) close()
      }}
    >
      {(error || store.error) && <p role="alert">{error || store.error}</p>}
      <fieldset aria-busy={busy} disabled={busy || !!store.error}>
        <div className="flow-row">
          <strong>
            {completed}/{items.length} 完了
          </strong>
          {!todo.list_mode && sub && items.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={!!items[0].auto}
                onChange={(e) => void run({ kind: 'auto', enabled: e.target.checked })}
              />
              進捗率を自動計算
            </label>
          )}
        </div>
        {items.length > 0 && (
          <progress
            aria-label="チェックの進み具合"
            max={items.length}
            value={completed}
            style={{ width: '100%', height: 6, accentColor: 'var(--blue-500)' }}
          />
        )}
        {!!todo.list_mode && (
          <small>
            {recovered
              ? '削除した項目の手順です。各手順の「•••」から別の項目に移動できます。'
              : child?.recurrence
                ? '次の周期にチェックだけが戻ります。項目自体は別にチェックしてください。'
                : 'すべての手順が済んだら、項目自体もチェックしてください。'}
          </small>
        )}
        {items.map((s, i) => (
          <div
            className="flow-item"
            key={s.id}
            draggable={!editing}
            onDragStart={(e) => {
              e.stopPropagation()
              e.dataTransfer.setData('application/x-step', s.id)
            }}
            onDragOver={(e) => {
              e.stopPropagation()
              e.preventDefault()
            }}
            onDrop={(e) => {
              e.stopPropagation()
              e.preventDefault()
              const id = e.dataTransfer.getData('application/x-step')
              if (id && id !== s.id) void run({ kind: 'order', id, to: s.id })
            }}
          >
            <div className="flow-row">
              <label style={{ flex: 1, minWidth: 90 }}>
                <input
                  type="checkbox"
                  checked={!!s.done}
                  onChange={(e) => void run({ kind: 'check', id: s.id, done: e.target.checked })}
                />
                <span style={{ textDecoration: s.done ? 'line-through' : 'none' }}>{s.title}</span>
              </label>
              <button
                aria-pressed={s.today === today}
                onClick={() => void run({ kind: 'pin', id: s.id, date: s.today === today ? null : today })}
              >
                今日やる
              </button>
              <button
                aria-label={s.title + 'の操作'}
                onClick={() => {
                  setRemove('')
                  setEditing(editing?.id === s.id ? null : s)
                }}
              >
                •••
              </button>
            </div>
            {editing?.id === s.id && (
              <div className="flow-row">
                <input
                  aria-label="項目名"
                  value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                />
                <button
                  disabled={!editing.title.trim()}
                  onClick={() => void run({ kind: 'rename', id: s.id, title: editing.title })}
                >
                  名前を保存
                </button>
                {([-1, 1] as const).map((delta) => (
                  <button
                    key={delta}
                    disabled={!items[i + delta]}
                    onClick={() => void run({ kind: 'order', id: s.id, to: items[i + delta].id })}
                  >
                    {delta < 0 ? '↑' : '↓'}
                  </button>
                ))}
                <select
                  value=""
                  aria-label="移動先"
                  onChange={(e) =>
                    void run({ kind: 'move', id: s.id, target: e.target.value === 'parent' ? null : e.target.value })
                  }
                >
                  <option value="" disabled>
                    移動先…
                  </option>
                  {!todo.list_mode && sub && <option value="parent">タスク直下</option>}
                  {children
                    .filter((t) => t.id !== sub)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                </select>
                {!todo.list_mode && <button onClick={() => void run({ kind: 'promote', id: s.id })}>サブタスクに昇格</button>}
                <button onClick={() => (remove === s.id ? void run({ kind: 'remove', id: s.id }) : setRemove(s.id))}>
                  {remove === s.id ? '削除を確定' : '削除'}
                </button>
              </div>
            )}
          </div>
        ))}
        {!recovered && (
          <>
            <textarea
              ref={addRef}
              autoFocus={!items.length}
              aria-label="チェック項目を追加"
              rows={2}
              placeholder="項目を入力してEnterで追加・複数行の貼り付けもできます"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  add()
                }
              }}
            />
            <div className="flow-row">
              <button className="primary" disabled={!draft.trim()} onClick={add}>
                {busy ? '保存中…' : '追加'}
              </button>
              {completed < items.length && <button onClick={() => void run({ kind: 'finish' })}>まとめて完了</button>}
            </div>
            <details>
              <summary>自分のテンプレート</summary>
              {templates.map((t, i) => (
                <div key={i} className="flow-row">
                  <button onClick={() => setDraft([draft, ...t.titles].filter(Boolean).join('\n'))}>
                    {t.name}（{t.titles.length}件）を入力
                  </button>
                  <button onClick={() => void saveTemplates(templates.filter((x) => x !== t))}>削除</button>
                </div>
              ))}
              <div className="flow-row">
                <input
                  aria-label="テンプレート名"
                  placeholder="テンプレート名"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button
                  disabled={!ready || !name.trim() || !items.length || templates.some((t) => t.name === name.trim())}
                  onClick={() => void saveTemplates([...templates, { name: name.trim(), titles: items.map((s) => s.title) }])}
                >
                  項目名を保存
                </button>
              </div>
            </details>
          </>
        )}
        {!todo.list_mode && child && !items.length && (
          <details>
            <summary>タスク直下のチェック項目に変換</summary>
            日程・担当・説明・途中の進捗・履歴がない場合のみ、サブタスクを項目に置き換えます。
            <button onClick={() => void run({ kind: 'demote', title: child.title })}>変換する</button>
          </details>
        )}
      </fieldset>
    </FlowPanel>
  )
}

/** 「今日やる」の印を付けたチェック項目。印は人ごとに付くので担当では絞らない。終えた・保留中のタスクのものは出さない */
export function todayStepRows(byTodo: Map<string, Step[]>, todos: Todo[], today: string): Array<{ todo: Todo; item: Step }> {
  return todos.filter(isPlannable).flatMap((todo) =>
    (byTodo.get(todo.id) ?? []).filter((item) => item.today === today).map((item) => ({ todo, item }))
  )
}

export function TodaySteps({
  store,
  rows,
  childrenList,
  onError,
  compact = false
}: {
  store: ReturnType<typeof useSteps>
  rows: ReturnType<typeof todayStepRows>
  childrenList: SubTask[]
  /** チェックを保存できなかったときの知らせ */
  onError: (message: string) => void
  /** 計画の「今日のToDo」の中に、ToDoリストの項目と同じ大きさで続ける。読み込みの失敗は計画側で知らせる */
  compact?: boolean
}): React.JSX.Element | null {
  const { byTodo, error, accept, reload } = store
  const shownError = compact ? '' : error
  if (!rows.length && !shownError) return null
  return (
    <section className={compact ? 'flow-item flow-item-compact' : 'flow-item'}>
      <strong>今日やるチェック項目</strong>
      {shownError && <div role="alert">{shownError}</div>}
      {rows.map(({ todo, item }) => (
        <div key={item.id} className="flow-row">
          <label>
            <input
              type="checkbox"
              checked={!!item.done}
              onChange={(e) => {
                void window.api
                  .stepsEdit({
                    todo: todo.id,
                    sub: item.subtask_id,
                    expected: JSON.stringify(byTodo.get(todo.id)),
                    action: { kind: 'check', id: item.id, done: e.target.checked }
                  })
                  .then((updated) => accept(todo.id, updated))
                  .catch((err) => {
                    reload()
                    onError(err.message)
                  })
              }}
            />
            {item.title}
          </label>
          <small>
            {[todo.title, childrenList.find((t) => t.id === item.subtask_id)?.title].filter(Boolean).join(' › ')}
          </small>
        </div>
      ))}
    </section>
  )
}
