import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { Category, SubTask, SubTaskStatus, Todo } from '../types'
import type { ChecklistSummary } from '../lib/todoList'
import { RECENT_DONE_DAYS, isOverdueCard, isRecentlyDone } from '../lib/kanbanOrder'
import { KANBAN_GROUPINGS, canPlace, partLaneTodos, placeKey, todoCells, type KanbanGrouping, type KanbanItem, type KanbanPlace } from '../lib/kanbanLanes'
import { groupSubTasks } from '../lib/taskFilters'
import { COLUMNS, KanbanCard, KanbanSubTaskCard } from './KanbanCard'
import { KanbanLanes, type LaneBoard } from './KanbanLanes'
import { FilterPopover, type TaskFilterParts } from './TaskFilterBar'
import { ViewHeader } from './ViewHeader'
import { revealHiddenTask } from '../lib/taskOpener'
import { showNotice } from '../lib/notice'

/** 列の「＋」の書きかけと、開いている欄 */
export interface KanbanAddDraft {
  /** 開いている欄の場所（lib/kanbanLanes.ts の placeKey） */
  open: string | null
  titles: Record<string, string | undefined>
  /** Enter を押した順に並べた、まだ保存していない名前 */
  unsent: Array<{ title: string; place: KanbanPlace; label: string }>
}

/** カードを移す先。変わるものだけを入れる */
export interface KanbanChange {
  status?: SubTaskStatus
  /** null は未分類 */
  categoryId?: string | null
}

const GROUPING_KEY = 'hakobi-kanban-grouping'

function readGrouping(): KanbanGrouping {
  try {
    const saved = window.localStorage.getItem(GROUPING_KEY)
    return KANBAN_GROUPINGS.find((option) => option.value === saved)?.value ?? 'none'
  } catch { return 'none' }
}

interface Props {
  /** 右に詳細を開いているタスク。画面の外にあるカードなら、見える所まで送る */
  focusTodoId?: string | null
  singleAssignee: boolean
  todos: Todo[]
  /** 担当の絞り込みだけで外れたタスク。「タスクごと」で、people のサブタスクがあれば段にする */
  othersTodos: Todo[]
  /** 担当の絞り込みで選んだ人（lib/kanbanLanes.ts の subTaskPeople） */
  people: string[]
  /** タスクごとの段に並べるサブタスク（全タスク分） */
  subTasks: SubTask[]
  categories: Category[]
  runningTodoId: string | null
  /** 上の段に出す、タスク一覧・ガントと共通の絞り込み */
  filters: TaskFilterParts
  /** 書きかけの置き場所。ほかのタブへ移っても残るよう、親が持つ（打つたびに画面全体を描き直さないよう ref にしている） */
  addDraft: React.MutableRefObject<KanbanAddDraft>
  onSelectTodo: (id: string) => void
  onMoveTodo: (todo: Todo, change: KanbanChange) => void | Promise<void>
  onMoveSubTask: (subTask: SubTask, status: SubTaskStatus) => void | Promise<void>
  /** 作ったタスクかサブタスクの ID を返す */
  onCreate: (title: string, place: KanbanPlace) => Promise<string>
  /** 読み込み中は「タスクはありません」を出さない */
  dataLoading?: boolean
  /** 担当の絞り込みを外す。効いていないときは渡さない */
  onShowAll?: () => void
  onAddTodo?: () => void
  /** ToDoリスト（中の項目をチェックして使うタスク）の項目の進み具合 */
  checklistSummaries?: Map<string, ChecklistSummary>
}

const emptyActionStyle: React.CSSProperties = {
  padding: '6px 10px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'transparent',
  color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-control)'
}

export function KanbanView({
  todos, othersTodos, people, subTasks, categories, runningTodoId, singleAssignee, focusTodoId = null, filters, addDraft, onSelectTodo, onMoveTodo, onMoveSubTask, onCreate, dataLoading = false, onShowAll, onAddTodo, checklistSummaries
}: Props): React.JSX.Element {
  const [grouping, setGrouping] = useState(readGrouping)
  const chooseGrouping = (next: KanbanGrouping): void => {
    setGrouping(next)
    try { window.localStorage.setItem(GROUPING_KEY, next) } catch { /* 覚えられなくても切り替える */ }
  }
  const [dragged, setDragged] = useState<KanbanItem | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  // 動かしているカードをほかの人の変更で描き直すと、カードに dragend が届かない。ドラッグ中はマウスの移動が届かないので、届いたら終わっている
  useEffect(() => {
    if (!dragged) return
    const end = (event: PointerEvent): void => {
      if (event.buttons !== 0) return
      setDragged(null)
      setDragOver(null)
    }
    window.addEventListener('pointermove', end)
    return () => window.removeEventListener('pointermove', end)
  }, [dragged])
  // 書きかけがあった欄だけ、戻ったときに開いておく
  const [addingKey, setAddingKey] = useState(() => {
    const { open, titles } = addDraft.current
    return open && titles[open]?.trim() ? open : null
  })
  // 残っていた書きかけで開いたときは、ほかの操作からフォーカスを奪わない
  const reopened = useRef(addingKey)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const setDraft = (key: string, title: string): void => {
    addDraft.current.titles[key] = title
    redraw()
  }
  const addInputRef = useRef<HTMLTextAreaElement>(null)
  const addButtonsRef = useRef(new Map<string, HTMLButtonElement>())

  const byStatus = useMemo(() => todoCells(todos), [todos])
  const subTasksByTodo = useMemo(() => groupSubTasks(subTasks), [subTasks])

  const [showOlderDone, setShowOlderDone] = useState(false)
  // 最後に移したカードは、並びの後ろのほうに入っても「ほか N件」に隠さない
  const [movedId, setMovedId] = useState<string | null>(null)
  // この画面で「＋」から足したカードも、多いマスの「ほか N件」に隠さない
  const [addedIds, setAddedIds] = useState<string[]>([])
  // 押して詳細を開いたサブタスクは、詳細で担当を変えても、開いているあいだは段から消さない
  const [openedSub, setOpenedSub] = useState<SubTask | null>(null)
  const openedSubId = openedSub && openedSub.todo_id === focusTodoId ? openedSub.id : null
  const keepIds = useMemo(() => [movedId, focusTodoId, openedSubId, ...addedIds], [addedIds, focusTodoId, movedId, openedSubId])
  /** 隠さずに残していたカードを、残すのをやめる */
  const releaseCards = (ids: readonly string[]): void => {
    setMovedId((previous) => (previous && ids.includes(previous) ? null : previous))
    setAddedIds((previous) => previous.filter((id) => !ids.includes(id)))
    setOpenedSub((previous) => (previous && ids.includes(previous.id) ? null : previous))
  }
  // 選ぶ人を変えたら、前の人で動かした・足したサブタスクのために、関係のない段を残さない
  useEffect(() => { releaseCards(subTasks.map((sub) => sub.id)) }, [people])
  // 見出しを押して詳細を開いた段と、追加欄を開いている段は、ほかの人が担当を変えて選んだ人の分がなくなっても、そのあいだは残す
  const [openedLaneId, setOpenedLaneId] = useState<string | null>(null)
  const openLaneId = openedLaneId === focusTodoId ? openedLaneId : null
  const addingLaneId = addingKey?.startsWith('t:') ? addingKey.slice(2, addingKey.lastIndexOf('|')) : null
  const partTodos = useMemo(
    () => (grouping === 'task' ? partLaneTodos(othersTodos, subTasksByTodo, people, keepIds, [openLaneId, addingLaneId]) : []),
    [addingLaneId, grouping, keepIds, openLaneId, othersTodos, people, subTasksByTodo]
  )

  // Ctrl+K や通知から開いたカードが画面の外なら、見える所まで送る
  const focusCardShown = Boolean(focusTodoId && [...todos, ...partTodos].some((todo) => todo.id === focusTodoId))
  useEffect(() => {
    if (focusTodoId && focusCardShown) revealHiddenTask(focusTodoId)
  }, [focusCardShown, focusTodoId])

  /** place へ移す。動かしているあいだにほかの人が変えていても、いまの状態と比べて、変わるものだけを送る */
  const move = (held: KanbanItem, place: Partial<KanbanPlace>): void | Promise<void> => {
    const sub = held.kind === 'sub' ? subTasks.find((candidate) => candidate.id === held.id) : undefined
    const todo = [...todos, ...partTodos].find((candidate) => candidate.id === held.todo.id)
    if (!todo || (held.kind === 'sub' && !sub)) return undefined
    setMovedId(held.id)
    const item: KanbanItem = sub ? { kind: 'sub', id: sub.id, sub, todo } : { kind: 'todo', id: todo.id, todo }
    if (item.kind === 'sub') return place.status && place.status !== item.sub.status ? onMoveSubTask(item.sub, place.status) : undefined
    // カテゴリの一覧がまだ届いていないと、付いているカテゴリのカードも未分類の段に出る。列だけを移したときに消さないよう、見えていた段と比べる
    const shownCategory = categories.some((category) => category.id === item.todo.category_id) ? item.todo.category_id : null
    const change: KanbanChange = {
      ...(place.status && place.status !== item.todo.status && { status: place.status }),
      ...(place.categoryId !== undefined && place.categoryId !== shownCategory && { categoryId: place.categoryId })
    }
    return Object.keys(change).length > 0 ? onMoveTodo(item.todo, change) : undefined
  }

  /** マスと段の見出し（status なし）に、カードを落とせるようにする */
  const dropProps = (key: string, place: Partial<KanbanPlace>): React.HTMLAttributes<HTMLElement> => ({
    onDragOver: (event) => {
      if (dragged && !canPlace(dragged, place)) return
      event.preventDefault()
      if (dragged) setDragOver(key)
    },
    onDragLeave: () => setDragOver((previous) => (previous === key ? null : previous)),
    onDrop: (event) => {
      event.preventDefault()
      setDragged(null)
      setDragOver(null)
      if (dragged && canPlace(dragged, place)) void move(dragged, place)
    }
  })

  // キーボードで移したカードは、移った先で再びフォーカスする
  const [focusAfterMoveId, setFocusAfterMoveId] = useState<string | null>(null)
  const clearFocusAfterMove = useCallback(() => setFocusAfterMoveId(null), [])
  // 移した先が隠れて出てこないカード（親ごと完了にしたサブタスクなど）は、あとで出たときにフォーカスを奪わないよう待つのをやめる
  useEffect(() => {
    if (!focusAfterMoveId) return
    const timer = window.setTimeout(clearFocusAfterMove, 1000)
    return () => window.clearTimeout(timer)
  }, [clearFocusAfterMove, focusAfterMoveId])
  // 移した先に描き直されてから、そのカードへフォーカスを戻す
  const moveByKeyboard = (item: KanbanItem, place: Partial<KanbanPlace>): void => {
    void Promise.resolve(move(item, place)).then(() => setFocusAfterMoveId(item.id))
  }
  const moveColumn = (item: KanbanItem, direction: -1 | 1): void => {
    const status = item.kind === 'sub' ? item.sub.status : item.todo.status
    const index = COLUMNS.findIndex((column) => column.status === status)
    const next = COLUMNS[index + direction]
    if (index >= 0 && next) moveByKeyboard(item, { status: next.status })
  }

  const renderCard = (item: KanbanItem, columnLabel: string, lane?: { hideCategory?: boolean; onMoveLane?: (direction: -1 | 1) => void }): React.JSX.Element => {
    const actions = {
      isOpen: item.kind === 'todo' && focusTodoId === item.id,
      autoFocus: focusAfterMoveId === item.id,
      onFocused: clearFocusAfterMove,
      onSelect: () => {
        if (item.kind === 'sub') setOpenedSub(item.sub)
        onSelectTodo(item.todo.id)
      },
      onMove: (direction: -1 | 1) => moveColumn(item, direction),
      onMoveLane: lane?.onMoveLane,
      onDragStart: () => setDragged(item),
      onDragEnd: () => { setDragged(null); setDragOver(null) }
    }
    return item.kind === 'sub'
      ? <KanbanSubTaskCard key={item.id} subTask={item.sub} columnLabel={columnLabel} {...actions} />
      : (
        <KanbanCard
          key={item.id}
          todo={item.todo}
          isRunning={runningTodoId === item.id}
          checklist={checklistSummaries?.get(item.id)}
          subTasks={subTasksByTodo.get(item.id)}
          isPrivate={Boolean(item.todo.is_personal)}
          singleAssignee={singleAssignee}
          columnLabel={columnLabel}
          hideCategory={lane?.hideCategory}
          {...actions}
        />
      )
  }

  // 追加欄を開いている間は、ほかの欄へ移っても書きかけを場所ごとに残す。
  const openAdd = (key: string): void => {
    if (key === addingKey) {
      addInputRef.current?.focus()
      return
    }
    reopened.current = null
    addDraft.current.open = key
    setAddingKey(key)
  }
  const closeAdd = (key: string): void => {
    addDraft.current.open = null
    setAddingKey(null)
    setDraft(key, '')
    const button = addButtonsRef.current.get(key)
    button?.focus()
    // 段の中の「＋」は、欄を閉じて描き直されてから出る
    if (button && document.activeElement !== button) window.requestAnimationFrame(() => button.focus())
  }

  // 応答を待つあいだも次の名前を打てるよう、欄はすぐに空け、1つずつ順に送る。ほかのタブへ移っても送り終える
  const submitAdd = async (place: KanbanPlace, label: string): Promise<void> => {
    const draft = addDraft.current
    const key = placeKey(place)
    const titles = (draft.titles[key] ?? '').split(/\r?\n/).map((title) => title.trim()).filter(Boolean)
    if (!titles.length) return
    setDraft(key, '')
    addInputRef.current?.focus()
    const sending = draft.unsent.length > 0
    draft.unsent.push(...titles.map((title) => ({ title, place, label })))
    if (sending) return
    try {
      while (draft.unsent.length) {
        const createdId = await onCreate(draft.unsent[0].title, draft.unsent[0].place)
        draft.unsent.shift()
        setAddedIds((previous) => [...previous, createdId])
      }
    } catch (error) {
      // 送れなかった名前は、それぞれの欄の打ちかけの前に、1行ずつ戻す（最後も改行し、これから打つ名前とつなげない）
      const unsent = draft.unsent.splice(0)
      const places = new Map(unsent.map((item) => [placeKey(item.place), item.label]))
      for (const placed of places.keys()) {
        setDraft(placed, [...unsent.filter((item) => placeKey(item.place) === placed).map((item) => item.title), draft.titles[placed] ?? ''].join('\n'))
      }
      draft.open ??= placeKey(unsent[0].place)
      const reason = error instanceof Error ? error.message : '追加できませんでした'
      showNotice(`${reason}（名前は${[...places.values()].map((name) => `「${name}」`).join('')}の追加欄に残しています）`, 'error')
    }
  }

  /** 場所ごとの「＋」。開いているあいだは renderAddForm の欄を出す */
  const renderAddButton = (place: KanbanPlace, label: string, what: string, className?: string): React.JSX.Element => {
    const key = placeKey(place)
    return (
      <button
        ref={(element) => { if (element) addButtonsRef.current.set(key, element); else addButtonsRef.current.delete(key) }}
        type="button"
        className={`hakobi-kanban-add${className ? ` ${className}` : ''}`}
        onClick={() => openAdd(key)}
        aria-expanded={addingKey === key}
        title={`「${label}」に${what}を追加`}
        aria-label={`${label}に${what}を追加`}
      >
        ＋
      </button>
    )
  }

  const renderAddForm = (place: KanbanPlace, label: string, what: string): React.JSX.Element | null => {
    const key = placeKey(place)
    if (addingKey !== key) return null
    const title = addDraft.current.titles[key] ?? ''
    return (
      <form aria-label={`${label}に${what}を追加`} onSubmit={(event) => { event.preventDefault(); void submitAdd(place, label) }} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <textarea
          ref={addInputRef}
          autoFocus={reopened.current !== key}
          aria-label={`${what}名`}
          value={title}
          onChange={(e) => setDraft(key, e.target.value)}
          onKeyDown={(e) => {
            // 日本語変換の確定の Enter では追加しない
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (!e.repeat) void submitAdd(place, label)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              closeAdd(key)
            }
          }}
          placeholder={`${what}名を入力して Enter`}
          title="Enterで続けて追加・Shift+Enterで改行（複数行は1行ずつ追加します）・Escで閉じる"
          rows={Math.min(8, title.split('\n').length)}
          wrap="off"
          style={{ width: '100%', padding: '7px 9px', background: 'var(--slate-900)', border: '1px solid var(--blue-500)', borderRadius: 8, color: 'var(--slate-200)', fontSize: 'var(--font-note)', outline: 'none', boxSizing: 'border-box', resize: 'none', overflow: 'hidden auto' }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="submit" disabled={!title.trim()} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--blue-500)', background: 'var(--blue-900)', color: 'var(--blue-100)', cursor: 'pointer' }}>追加</button>
          <button type="button" onClick={() => { closeAdd(key) }} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'transparent', color: 'var(--slate-300)', cursor: 'pointer' }}>{title ? 'キャンセル' : '閉じる'}</button>
        </div>
      </form>
    )
  }

  const board: LaneBoard = { dragged, dragOver, dropProps, renderCard, renderAddButton, renderAddForm, moveByKeyboard, focusAfterMoveId, keepIds, releaseCards, focusTodoId, runningTodoId, onSelectTodo: (id) => { setOpenedLaneId(id); onSelectTodo(id) } }
  const header = (tools?: React.ReactNode): React.JSX.Element => (
    <ViewHeader name="カンバン">
      {filters.assignee}<FilterPopover parts={filters} />
      <div role="group" aria-label="まとめ方" className="hakobi-kanban-grouping">
        <span className="hakobi-head-text">まとめ方</span>
        <span className="hakobi-head-segment">
          {KANBAN_GROUPINGS.map((option) => (
            <button key={option.value} type="button" title={option.title} aria-pressed={grouping === option.value} onClick={() => chooseGrouping(option.value)}>{option.label}</button>
          ))}
        </span>
      </div>
      {tools}
    </ViewHeader>
  )
  const emptyMessage = !dataLoading && partTodos.length === 0 && COLUMNS.every((column) => byStatus[column.status].length === 0) && (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '12px 12px 0', fontSize: 'var(--font-control)', color: 'var(--slate-300)' }}>
      <span>{onShowAll || filters.labels.length > 0 ? 'この条件で出せるタスクはありません。' : 'まだタスクがありません。'}</span>
      {filters.labels.length > 0 && <button type="button" onClick={filters.clear} style={emptyActionStyle}>絞り込みを外す</button>}
      {onShowAll && <button type="button" onClick={onShowAll} style={emptyActionStyle}>全員のタスクを出す</button>}
      {onAddTodo && <button type="button" onClick={onAddTodo} style={emptyActionStyle}>＋ タスクを追加</button>}
    </div>
  )

  if (grouping !== 'none') {
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
        <KanbanLanes key={grouping} grouping={grouping} todos={todos} partTodos={partTodos} people={people} categories={categories} categoryIds={filters.categoryIds} subTasksByTodo={subTasksByTodo} board={board} header={header} message={emptyMessage} />
      </div>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
      {header()}
      {emptyMessage}
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 10, padding: 12, overflowX: 'auto', boxSizing: 'border-box' }}>
      {COLUMNS.map((col) => {
        const items = byStatus[col.status]
        const isOver = dragOver === col.status
        const overdueCount = items.filter((item) => item.kind === 'todo' && isOverdueCard(item.todo)).length
        // 完了は最近の分だけ出す。列を移した直後のカードと詳細を開いたカードは、必ず出す
        const recent = col.status === 'done' ? items.filter(({ todo }) => isRecentlyDone(todo) || todo.id === movedId || todo.id === focusTodoId) : items
        const olderCount = items.length - recent.length
        const shown = showOlderDone ? items : recent
        return (
          <div
            key={col.status}
            {...dropProps(col.status, { status: col.status })}
            style={{
              flex: '1 1 0', minWidth: 200, display: 'flex', flexDirection: 'column',
              background: isOver ? 'var(--c-13203b)' : 'var(--c-0b1220)',
              border: `1px solid ${isOver ? 'var(--blue-500)' : 'var(--slate-800)'}`,
              borderRadius: 12, overflow: 'hidden'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid var(--slate-800)' }}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: col.accent, flexShrink: 0 }} />
              <h2 style={{ margin: 0, fontSize: 'var(--font-note)', fontWeight: 700, color: 'var(--slate-200)', whiteSpace: 'nowrap' }}>{col.label}</h2>
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', background: 'var(--slate-900)', border: '1px solid var(--slate-800)', borderRadius: 99, padding: '1px 7px' }}>
                {items.length}
              </span>
              {overdueCount > 0 && <span title="期限を過ぎたタスク。列のいちばん上に出ます" style={{ fontSize: 'var(--font-caption)', color: 'var(--red-400)', whiteSpace: 'nowrap' }}>超過 {overdueCount}</span>}
              {renderAddButton({ status: col.status }, col.label, 'タスク')}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {renderAddForm({ status: col.status }, col.label, 'タスク')}

              {shown.map((item) => renderCard(item, col.label))}

              {olderCount > 0 && (
                <button type="button" aria-expanded={showOlderDone} onClick={() => setShowOlderDone((previous) => !previous)} title={`${RECENT_DONE_DAYS}日より前に完了したタスク`} style={{ flexShrink: 0, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--slate-800)', background: 'transparent', color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-control)' }}>
                  {showOlderDone ? '以前の完了を隠す' : `以前の完了 ${olderCount}件を表示`}
                </button>
              )}

              {items.length === 0 && addingKey !== col.status && (
                <div style={{ padding: '16px 8px', textAlign: 'center', color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>
                  カードをここにドラッグ（キーボードは Alt+← / Alt+→）
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
    </div>
  )
}
