import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Step, StepAction } from '../../../../server/src/shared/steps'
import type { SubTask, Todo } from '../types'
import { toDateKey } from '../lib/dueDate'
import { isPlannable } from '../lib/planAgenda'
import { revealAboveAddBar } from '../lib/addBar'
import { isFocusLost } from '../lib/focusKeeper'
import { openOptionsOnKey } from '../lib/selectKeys'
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
  // 操作は押した順に1つずつ送り、前の結果を次の「今の中身」に使う。応答を待たずに続けてチェックしても、2つ目が断られない
  const latest = useRef(byTodo)
  useEffect(() => { latest.current = byTodo }, [byTodo])
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const edit = (todoId: string, sub: string | null, action: StepAction | StepShift): Promise<Step[]> => {
    const apply = (updated: Step[]): Step[] => {
      latest.current = new Map(latest.current).set(todoId, updated)
      accept(todoId, updated)
      return updated
    }
    const saved = queue.current.then(async () => {
      const now = latest.current.get(todoId) ?? []
      const next = 'by' in action ? shifted(now.filter((row) => row.subtask_id === sub), action) : action
      return next ? apply(await window.api.stepsEdit({ todo: todoId, sub, expected: JSON.stringify(now), action: next })) : now
    })
    // 断られたら、次の操作のために今の中身を取り直す
    queue.current = saved.catch(async () => {
      try { apply(await window.api.stepsGet(todoId)) } catch { refresh((n) => n + 1) }
    })
    return saved
  }
  return { byTodo, error, edit, reload: () => refresh((n) => n + 1) }
}

/** となりの項目と入れ替える。続けて押したときに同じ相手と2回入れ替えて元へ戻らないよう、相手は送るときの並びから決める */
type StepShift = { kind: 'order'; id: string; by: -1 | 1 }
function shifted(rows: Step[], { id, by }: StepShift): StepAction | null {
  const index = rows.findIndex((row) => row.id === id)
  const to = index < 0 ? undefined : rows[index + by]
  return to ? { kind: 'order', id, to: to.id } : null
}

type Display = {
  store: ReturnType<typeof useSteps>
  todo: Todo
  childrenList: SubTask[]
  sub?: string
  compact?: boolean
  viewer?: string | null
  tabIndex?: number
}
export function StepButton(props: Display): React.JSX.Element | null {
  const steps = useStepButton(props)
  return steps && <>{steps.button}{steps.panel}</>
}

/** 狭いガントでは別のボタンから開く。メニューを閉じたり列幅を変えたりしても入力中の小窓は残す。 */
export function useStepButton(props: Display) {
  const { store, todo, sub, compact, viewer } = props
  const [open, setOpen] = useState(false)
  if (todo.personal_owner_id && todo.personal_owner_id !== viewer) return null
  const items = (store.byTodo.get(todo.id) ?? []).filter((row) => row.subtask_id === (sub ?? null))
  if (todo.list_mode && !sub && !items.length) return null
  const count = items.filter((row) => row.done).length
  const label = 'チェックリスト ' + (sub ? props.childrenList.find((t) => t.id === sub)?.title : todo.title)
  const progress = items.length ? count + '/' + items.length : ''
  const show = (): void => setOpen(true)
  return {
    progress,
    show,
    button: (
      <button
        type="button"
        tabIndex={props.tabIndex}
        className={'flow-chip steps' + (!items.length && compact ? ' flow-step-empty' : '')}
        title={label}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation()
          show()
        }}
      >
        {items.length
          ? '☑ ' + progress + (items[0].auto ? ' 自動' : '')
          : compact
            ? '☑＋'
            : '＋ チェックリスト'}
      </button>
    ),
    panel: open && <StepPanel {...props} close={() => setOpen(false)} />
  }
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
  // 送っている操作の数。待つあいだも、ほかの操作や入力を止めない
  const [waiting, setWaiting] = useState(0)
  const busy = waiting > 0
  // 押したチェック。応答を待たずに見せる
  const [checks, setChecks] = useState<Array<{ id: string; done: boolean }>>([])
  const [error, setError] = useState('')
  // 「•••」を開いている項目。from は打ち始める前の名前、title は打った名前
  const [editing, setEditing] = useState<{ id: string; from: string; title: string } | null>(null)
  const editingRef = useRef(editing)
  editingRef.current = editing
  const [templates, setTemplates] = useState<Template[]>([])
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [name, setName] = useState('')
  const [ready, setReady] = useState(false)
  const addRef = useRef<HTMLTextAreaElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const lastRef = useRef<HTMLDivElement>(null)
  const additions = useRef<string[][]>([])
  const today = toDateKey(new Date())
  const [remove, setRemove] = useState('')
  const completed = items.filter((s) => s.done).length
  // 続けて足したときだけ、足した行を見せる（開いたときは先頭から見せる）
  const shownCount = useRef(items.length)
  useEffect(() => {
    if (items.length > shownCount.current && document.activeElement === addRef.current) revealAboveAddBar(lastRef.current, barRef.current)
    shownCount.current = items.length
  }, [items.length])
  const [confirmClose, setConfirmClose] = useState(false)
  // 打っていないあいだは、ほかの人が直した名前をそのまま見せる（開いたときの名前で上書きしない）
  const renamed = editing !== null && editing.title !== editing.from && items.some((s) => s.id === editing.id && s.title !== editing.title)
  const dirty = Boolean(draft.trim() || name.trim()) || renamed
  const menuButtons = useRef(new Map<string, HTMLButtonElement>())
  useDraftGuard(busy || dirty)
  useEffect(() => {
    if (!editing || items.some((s) => s.id === editing.id)) return
    setEditing(null)
    if (editing.title !== editing.from) setError(`名前を直していた項目は、ほかの人が削除したか移しました。書いていた名前:「${editing.title}」`)
  }, [items])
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
    setSavingTemplate(true)
    try {
      await window.api.settingsSet(templateKey, JSON.stringify(next))
      setTemplates(next)
      setName('')
    } catch {
      setError('テンプレートを保存できませんでした')
    } finally {
      setSavingTemplate(false)
    }
  }
  const send = (action: StepAction | StepShift): Promise<Step[]> => store.edit(todo.id, sub ?? null, action)
  /** この一覧からなくなる操作を送っている項目。応答を待つあいだに続けて押しても、二度送らない */
  const leaving = useRef(new Set<string>())
  async function run(action: StepAction | StepShift): Promise<boolean> {
    if (store.error) return false
    const leaves = action.kind === 'remove' || action.kind === 'promote' || action.kind === 'move' ? action.id : action.kind === 'demote' ? sub : null
    if (leaves && leaving.current.has(leaves)) return false
    if (leaves) leaving.current.add(leaves)
    const pressed = editing
    // 名前を打ちかけたままほかの操作をしたら、打った名前を捨てずに先に保存する
    const typed = pressed && renamed && pressed.title.trim() && !(action.kind === 'remove' && action.id === pressed.id) ? pressed : null
    const check = action.kind === 'check' ? { id: action.id, done: action.done } : null
    if (check) setChecks((before) => [...before, check])
    setWaiting((count) => count + 1)
    setError('')
    try {
      const saves = [...(typed && action.kind !== 'rename' ? [send({ kind: 'rename', id: typed.id, title: typed.title })] : []), send(action)]
      const updated = (await Promise.all(saves)).pop()!
      if (action.kind === 'demote') close()
      setEditing((now) => {
        // 待つあいだに開いた別の項目の欄は閉じない
        if (!now || now.id !== pressed?.id) return now
        const row = updated.find((s) => s.id === now.id)
        if (row && now.title !== pressed.title) return { ...now, from: row.title }
        // 続けて何段でも動かせるよう、並べ替えでは閉じない
        return row && action.kind === 'order' ? { id: row.id, from: row.title, title: row.title } : null
      })
      setRemove('')
      return true
    } catch (e) {
      const lost = typed && editingRef.current?.id !== typed.id ? `　書いていた名前:「${typed.title}」` : ''
      setError((e instanceof Error ? e.message : '保存できませんでした') + lost)
      return false
    } finally {
      if (leaves) leaving.current.delete(leaves)
      if (check) setChecks((before) => before.filter((item) => item !== check))
      setWaiting((count) => count - 1)
    }
  }
  /** 名前を保存して閉じる。欄が消えるので、フォーカスはその項目の「•••」へ戻す */
  async function saveName(): Promise<void> {
    if (!editing) return
    const { id, title } = editing
    if (!renamed) setEditing(null)
    else if (!title.trim() || !(await run({ kind: 'rename', id, title }))) return
    if (isFocusLost()) menuButtons.current.get(id)?.focus()
  }
  /** 「•••」を開く・閉じる。別の項目を開くときも、打ちかけた名前は保存する */
  function toggleMenu(s: Step): void {
    setRemove('')
    if (editing && renamed && editing.title.trim()) void run({ kind: 'rename', id: editing.id, title: editing.title })
    setEditing(editing?.id === s.id ? null : { id: s.id, from: s.title, title: s.title })
  }
  // 追加は応答を待たずに次を入力できる。失敗したら、まだの分をまとめて欄へ戻す
  async function add(): Promise<void> {
    const titles = draft.split(/\r?\n/).map((t) => t.trim()).filter(Boolean)
    if (!titles.length || store.error) return
    setDraft('')
    addRef.current?.focus({ preventScroll: true })
    setError('')
    setRemove('')
    additions.current.push(titles)
    if (additions.current.length > 1) return
    setWaiting((count) => count + 1)
    try {
      while (additions.current.length) {
        await send({ kind: 'add', titles: additions.current[0] })
        additions.current.shift()
      }
    } catch (e) {
      const unsaved = additions.current.splice(0).flat()
      setDraft((next) => [...unsaved, next].filter(Boolean).join('\n'))
      setError(e instanceof Error ? e.message : '保存できませんでした')
    } finally {
      setWaiting((count) => count - 1)
    }
  }
  // 保存の途中で閉じようとしたら、終わってから閉じる。失敗したら、理由を見せるために閉じない
  const closeWhenSaved = useRef(false)
  const requestClose = (): void => {
    if (busy) closeWhenSaved.current = true
    else if (dirty) setConfirmClose(true)
    else close()
  }
  useEffect(() => {
    if (busy || !closeWhenSaved.current) return
    closeWhenSaved.current = false
    if (!error) requestClose()
  }, [busy])
  return (
    <FlowPanel
      title={'チェックリスト　' + (child?.title ?? todo.title)}
      close={requestClose}
    >
      {/* 親の dialog より手前に表示し、Esc で確認だけを取り消せるようにする。 */}
      {confirmClose && (
        <FlowPanel title="書きかけの変更を破棄しますか？" close={() => setConfirmClose(false)}>
          <div className="flow-row">
            <button type="button" data-first-focus="" onClick={() => setConfirmClose(false)}>編集を続ける</button>
            <button type="button" onClick={close}>破棄する</button>
          </div>
        </FlowPanel>
      )}
      {recovered && (error || store.error) && <p role="alert">{error || store.error}</p>}
      <fieldset className="hakobi-add-area" aria-busy={busy} disabled={!!store.error}>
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
            ref={i === items.length - 1 ? lastRef : undefined}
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
                  checked={checks.filter((check) => check.id === s.id).pop()?.done ?? !!s.done}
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
                ref={(element) => { if (element) menuButtons.current.set(s.id, element); else menuButtons.current.delete(s.id) }}
                aria-label={s.title + 'の操作'}
                aria-expanded={editing?.id === s.id}
                onClick={() => toggleMenu(s)}
              >
                •••
              </button>
            </div>
            {editing?.id === s.id && (
              <div className="flow-row">
                <input
                  aria-label="項目名"
                  value={renamed ? editing.title : s.title}
                  onChange={(e) => setEditing({ id: s.id, from: renamed ? editing.from : s.title, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                    e.preventDefault()
                    if (!e.repeat) void saveName()
                  }}
                />
                <button
                  disabled={renamed && !editing.title.trim()}
                  onClick={() => void saveName()}
                >
                  名前を保存
                </button>
                {([-1, 1] as const).map((delta) => (
                  <button
                    key={delta}
                    // 前の並べ替えの返事を待つあいだは、画面の並びがまだ古いので、端の項目も押せるようにする
                    disabled={!busy && !items[i + delta]}
                    onClick={() => void run({ kind: 'order', id: s.id, by: delta })}
                  >
                    {delta < 0 ? '↑' : '↓'}
                  </button>
                ))}
                <select
                  value=""
                  aria-label="移動先"
                  onKeyDown={openOptionsOnKey}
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
      </fieldset>
      {!recovered && (
        <div className="hakobi-add-bar flow-step-add" ref={barRef}>
          {(error || store.error) && <div role="alert">{error || store.error}</div>}
          <div className="flow-row">
            <textarea
              ref={addRef}
              data-first-focus=""
              aria-label="チェック項目を追加"
              rows={Math.min(5, draft.split('\n').length)}
              placeholder="＋ チェック項目を追加"
              title="Enterで追加・Shift+Enterで改行（複数行は1行ずつ追加します）"
              disabled={!!store.error}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault()
                  if (!e.repeat) void add()
                }
              }}
            />
            <button className="primary" disabled={!!store.error || !draft.trim()} aria-busy={busy} onClick={() => void add()}>
              追加
            </button>
          </div>
        </div>
      )}
      <fieldset aria-busy={busy} disabled={!!store.error}>
        {!recovered && (
          <>
            {completed < items.length && <button onClick={() => void run({ kind: 'finish' })}>まとめて完了</button>}
            <details>
              <summary>自分のテンプレート</summary>
              {templates.map((t, i) => (
                <div key={i} className="flow-row">
                  <button onClick={() => setDraft([draft, ...t.titles].filter(Boolean).join('\n'))}>
                    {t.name}（{t.titles.length}件）を入力
                  </button>
                  <button disabled={savingTemplate} onClick={() => void saveTemplates(templates.filter((x) => x !== t))}>削除</button>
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
                  disabled={savingTemplate || !ready || !name.trim() || !items.length || templates.some((t) => t.name === name.trim())}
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
  const { error, edit } = store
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
                void edit(todo.id, item.subtask_id, { kind: 'check', id: item.id, done: e.target.checked })
                  .catch((err) => onError(err.message))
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
