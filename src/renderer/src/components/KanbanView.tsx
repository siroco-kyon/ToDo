import { LineIcon } from './LineIcon'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { Category, Todo, TodoStatus } from '../types'
import { checklistBadgeText, checklistBadgeTitle, type ChecklistSummary } from '../lib/todoList'
import { dataInk } from '../lib/theme'
import { todoRecurrenceLabel } from '../lib/recurrence'
import { dueStateSuffix, formatShortDate, isoToDateKey } from '../lib/dueDate'
import { RECENT_DONE_DAYS, compareDoneCards, compareOpenCards, isOverdueCard, isRecentlyDone } from '../lib/kanbanOrder'
import { FilterPopover, type TaskFilterParts } from './TaskFilterBar'
import { ViewHeader } from './ViewHeader'
import { PersonMark } from './PersonMark'
import { revealHiddenTask } from '../lib/taskOpener'
import { showNotice } from '../lib/notice'

/** 列の「＋」の書きかけと、開いている欄 */
export interface KanbanAddDraft {
  open: TodoStatus | null
  titles: Partial<Record<TodoStatus, string>>
  /** Enter を押した順に並べた、まだ保存していない名前 */
  unsent: Array<{ title: string; status: TodoStatus }>
}

interface Props {
  /** 右に詳細を開いているタスク。画面の外にあるカードなら、見える所まで送る */
  focusTodoId?: string | null
  singleAssignee: boolean
  todos: Todo[]
  categories: Category[]
  runningTodoId: string | null
  /** 上の段に出す、タスク一覧・ガントと共通の絞り込み */
  filters: TaskFilterParts
  /** 書きかけの置き場所。ほかのタブへ移っても残るよう、親が持つ（打つたびに画面全体を描き直さないよう ref にしている） */
  addDraft: React.MutableRefObject<KanbanAddDraft>
  onSelectTodo: (id: string) => void
  onChangeStatus: (todo: Todo, status: TodoStatus) => void | Promise<void>
  onCreateInColumn: (title: string, status: TodoStatus) => void | Promise<void>
  /** 読み込み中は「タスクはありません」を出さない */
  dataLoading?: boolean
  /** 担当の絞り込みを外す。効いていないときは渡さない */
  onShowAll?: () => void
  onAddTodo?: () => void
  /** ToDoリスト（中の項目をチェックして使うタスク）の項目の進み具合 */
  checklistSummaries?: Map<string, ChecklistSummary>
}

const COLUMNS: { status: TodoStatus; label: string; accent: string }[] = [
  { status: 'not_started', label: '未着手', accent: 'var(--slate-500)' },
  { status: 'active', label: '進行中', accent: 'var(--blue-500)' },
  { status: 'on_hold', label: '保留中', accent: 'var(--purple-400)' },
  { status: 'done', label: '完了', accent: 'var(--green-500)' }
]

const emptyActionStyle: React.CSSProperties = {
  padding: '6px 10px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'transparent',
  color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-control)'
}

/** 日付のみの文字列（YYYY-MM-DD）をローカル日付の0時としてパースする */
function parseDateOnly(dateKey: string): Date {
  const [y, m, d] = dateKey.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}

function getDueColor(dueDate: string | null): string {
  if (!dueDate) return 'var(--text-subtle)'
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diffDays = (parseDateOnly(dueDate).getTime() - today.getTime()) / 86400000
  if (diffDays < 0) return 'var(--red-400)'
  if (diffDays < 1) return 'var(--orange-500)'
  if (diffDays <= 3) return 'var(--amber-500)'
  return 'var(--text-subtle)'
}

function progressColor(p: number): string {
  if (p >= 100) return 'var(--green-400)'
  if (p >= 70) return 'var(--indigo-500)'
  if (p >= 30) return 'var(--indigo-400)'
  return 'var(--slate-600)'
}

function KanbanCard({
  todo, isRunning, isPrivate, singleAssignee, checklist, columnLabel, isOpen, autoFocus, onFocused, onSelect, onMove, onDragStart, onDragEnd
}: {
  todo: Todo; isRunning: boolean; isPrivate: boolean; singleAssignee: boolean
  checklist?: ChecklistSummary
  columnLabel: string
  /** 右に詳細を開いているカード */
  isOpen: boolean
  /** 列を移した直後のカード。移った先でもフォーカスを保つ */
  autoFocus: boolean
  onFocused: () => void
  onSelect: () => void
  /** キーボードで隣の列へ移す（-1 は左、1 は右） */
  onMove: (direction: -1 | 1) => void
  onDragStart: () => void; onDragEnd: () => void
}): React.JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    cardRef.current?.focus()
    onFocused()
  }, [autoFocus, onFocused])
  // ToDoリストは進捗率を使わない（中の項目のチェックで見る）
  // 完了したタスクは進捗率を出さない（完了の前の 40% などが残って紛らわしいため）
  const prog = todo.list_mode || todo.status === 'done' ? 0 : todo.progress ?? 0
  const isDone = todo.status === 'done'
  // 完了したカードは、期限ではなく終えた日を出す
  const doneText = isDone && todo.completed_at ? `${formatShortDate(isoToDateKey(todo.completed_at))} 完了` : null
  const coAssignees = todo.co_assignees ?? []
  // 読み上げ用のカードの名前。見た目の記号（!・繰り返し・担当の頭文字）ではなく言葉で伝える
  const cardLabel = [
    `${todo.title}（${columnLabel}）`,
    todo.priority >= 4 ? `優先度 ${todo.priority === 5 ? '最高' : '高'}` : null,
    todo.category_name ? `カテゴリ ${todo.category_name}` : null,
    todo.recurrence ? `繰り返し ${todoRecurrenceLabel(todo) ?? ''}`.trim() : null,
    doneText ?? (todo.due_date ? `期限 ${formatShortDate(todo.due_date)}${dueStateSuffix(todo.due_date, isDone)}` : null),
    prog > 0 ? `進捗 ${prog}%` : null,
    todo.assignee_name ? `担当 ${todo.assignee_name}` : null,
    isPrivate ? '自分だけ' : null,
    ...coAssignees.map((person) => `サブ担当 ${person.display_name}`),
    isRunning ? '計測中' : null
  ].filter(Boolean).join('、')

  return (
    <div
      ref={cardRef}
      data-open-task={todo.id}
      data-open-card=""
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      // キーボードでも開ける・列を移せるようにする（ドラッグはマウスだけなので）
      role="button"
      tabIndex={0}
      aria-label={cardLabel}
      aria-keyshortcuts="Enter Alt+ArrowLeft Alt+ArrowRight"
      title="Enter で開く・Alt+← / Alt+→ で隣の列へ移す"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          onMove(event.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
      style={{
        background: isOpen ? 'var(--open-task-background)' : 'var(--gray-900)',
        // 集計外のカードは薄くせず（文字が読みにくくなる）、枠を点線にして区別する
        border: `1px ${isPrivate ? 'dashed' : 'solid'} ${isOpen ? 'var(--open-task-line)' : isRunning ? 'var(--green-900)' : isPrivate ? 'var(--slate-600)' : 'var(--slate-800)'}`,
        ...(isRunning && { borderLeft: '3px solid var(--green-400)' }),
        borderRadius: 8,
        padding: '8px 10px',
        cursor: 'grab'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, flexWrap: 'wrap' }}>
        {todo.category_name && (
          <span style={{
            fontSize: 'var(--font-caption)', padding: '1px 6px', borderRadius: 99,
            background: `color-mix(in srgb, ${todo.category_color ?? 'var(--indigo-500)'} 18.8%, transparent)`, color: dataInk(todo.category_color ?? 'var(--indigo-500)')
          }}>
            {todo.category_name}
          </span>
        )}
        {todo.priority >= 4 && (
          <span title={`優先度 ${todo.priority === 5 ? '最高' : '高'}`} style={{ fontSize: 'var(--font-caption)', color: todo.priority === 5 ? 'var(--red-500)' : 'var(--amber-500)' }}>
            {'!'.repeat(todo.priority - 3)}
          </span>
        )}
        {todo.recurrence && (
          <span title={`繰り返し: ${todoRecurrenceLabel(todo) ?? todo.recurrence}`} style={{ fontSize: 'var(--font-caption)', color: 'var(--indigo-400)' }}><LineIcon name="repeat" size="0.875rem" /></span>
        )}
        {todo.list_mode === 1 && checklist && (
          <span title={checklistBadgeTitle(checklist)} style={{ fontSize: 'var(--font-caption)', color: 'var(--indigo-300)', border: '1px solid var(--indigo-700)', borderRadius: 99, padding: '0 5px' }}>
            ☑ {checklistBadgeText(checklist)}
          </span>
        )}
        {isPrivate && (
          <span title="自分だけのタスク" style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', border: '1px solid var(--slate-700)', borderRadius: 99, padding: '0 5px' }}><LineIcon name="lock" size="0.875rem" inline /> 自分だけ</span>
        )}
        {isRunning && (
          <span style={{ fontSize: 'var(--font-caption)', background: 'color-mix(in srgb, var(--green-400) 12.5%, transparent)', color: 'var(--green-200)', padding: '1px 5px', borderRadius: 99 }}>計測中</span>
        )}
      </div>

      <div style={{
        fontSize: 'var(--font-note)',
        color: isDone ? 'var(--text-subtle)' : 'var(--slate-200)',
        textDecoration: isDone ? 'line-through' : 'none',
        lineHeight: 1.4, wordBreak: 'break-word'
      }}>
        {todo.title}
      </div>

      {prog > 0 && (
        <div style={{ height: 3, background: 'var(--slate-800)', borderRadius: 99, marginTop: 7, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${prog}%`, background: progressColor(prog) }} />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 7 }}>
        {doneText ? (
          <span title={todo.due_date ? `期限 ${todo.due_date.slice(0, 10)}` : undefined} style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{doneText}</span>
        ) : todo.due_date && (
          <span title={`期限 ${todo.due_date.slice(0, 10)}`} style={{ fontSize: 'var(--font-caption)', color: isDone ? 'var(--text-subtle)' : getDueColor(todo.due_date) }}>
            期限 {formatShortDate(todo.due_date)}{dueStateSuffix(todo.due_date, isDone)}
          </span>
        )}
        {prog > 0 && (
          <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums' }}>{prog}%</span>
        )}
        {((!singleAssignee && todo.assignee_name) || coAssignees.length > 0) && (
          <span style={{ display: 'inline-flex', alignItems: 'center', marginLeft: 'auto', gap: 2 }}>
            {todo.assignee_name && (
              <span title={`主担当: ${todo.assignee_name}`} style={{ display: 'flex' }}>
                <PersonMark name={todo.assignee_name} color={todo.assignee_color} />
              </span>
            )}
            {coAssignees.slice(0, 3).map((ca) => (
              <span key={ca.user_id} title={`サブ担当: ${ca.display_name}`} style={{ display: 'flex' }}>
                <PersonMark name={ca.display_name} color={ca.color} />
              </span>
            ))}
            {coAssignees.length > 3 && (
              <span title={coAssignees.slice(3).map((ca) => ca.display_name).join('、')} style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>+{coAssignees.length - 3}</span>
            )}
          </span>
        )}
      </div>
    </div>
  )
}

export function KanbanView({
  todos, runningTodoId, singleAssignee, focusTodoId = null, filters, addDraft, onSelectTodo, onChangeStatus, onCreateInColumn, dataLoading = false, onShowAll, onAddTodo, checklistSummaries
}: Props): React.JSX.Element {
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverStatus, setDragOverStatus] = useState<TodoStatus | null>(null)
  // 書きかけがあった列だけ、戻ったときに欄を開いておく
  const [addingStatus, setAddingStatus] = useState(() => {
    const { open, titles } = addDraft.current
    return open && titles[open]?.trim() ? open : null
  })
  // 残っていた書きかけで開いたときは、ほかの操作からフォーカスを奪わない
  const reopened = useRef(addingStatus)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const addTitle = addingStatus ? addDraft.current.titles[addingStatus] ?? '' : ''
  const setDraft = (status: TodoStatus, title: string): void => {
    addDraft.current.titles[status] = title
    redraw()
  }
  const addInputRef = useRef<HTMLTextAreaElement>(null)
  const addButtonsRef = useRef(new Map<TodoStatus, HTMLButtonElement>())

  const byStatus = useMemo(() => {
    const map: Record<TodoStatus, Todo[]> = { not_started: [], active: [], on_hold: [], done: [], archived: [] }
    for (const todo of todos) {
      if (todo.status === 'archived') continue
      map[todo.status].push(todo)
    }
    for (const status of Object.keys(map) as TodoStatus[]) map[status].sort(status === 'done' ? compareDoneCards : compareOpenCards)
    return map
  }, [todos])

  const [showOlderDone, setShowOlderDone] = useState(false)
  // Ctrl+K や通知から開いたカードが画面の外なら、見える所まで送る
  const focusCardShown = Boolean(focusTodoId && todos.some((todo) => todo.id === focusTodoId))
  useEffect(() => {
    if (focusTodoId && focusCardShown) revealHiddenTask(focusTodoId)
  }, [focusCardShown, focusTodoId])

  const handleDrop = (status: TodoStatus): void => {
    const todo = todos.find((t) => t.id === draggedId)
    setDraggedId(null)
    setDragOverStatus(null)
    if (todo && todo.status !== status) void onChangeStatus(todo, status)
  }

  // キーボードで列を移したカードは、移った先で再びフォーカスする
  const [focusAfterMoveId, setFocusAfterMoveId] = useState<string | null>(null)
  const clearFocusAfterMove = useCallback(() => setFocusAfterMoveId(null), [])
  const moveByKeyboard = (todo: Todo, direction: -1 | 1): void => {
    const index = COLUMNS.findIndex((column) => column.status === todo.status)
    const next = COLUMNS[index + direction]
    if (index < 0 || !next) return
    // 移した先の列に描き直されてから、そのカードへフォーカスを戻す
    void Promise.resolve(onChangeStatus(todo, next.status)).then(() => setFocusAfterMoveId(todo.id))
  }

  // 追加欄を開いている間は、列を行き来しても書きかけを列ごとに残す。
  const openAdd = (status: TodoStatus): void => {
    if (status === addingStatus) {
      addInputRef.current?.focus()
      return
    }
    reopened.current = null
    addDraft.current.open = status
    setAddingStatus(status)
  }
  const closeAdd = (status: TodoStatus): void => {
    addDraft.current.open = null
    setAddingStatus(null)
    setDraft(status, '')
    addButtonsRef.current.get(status)?.focus()
  }

  // 応答を待つあいだも次の名前を打てるよう、欄はすぐに空け、1つずつ順に送る。ほかのタブへ移っても送り終える
  const submitAdd = async (status: TodoStatus): Promise<void> => {
    const draft = addDraft.current
    const titles = (draft.titles[status] ?? '').split(/\r?\n/).map((title) => title.trim()).filter(Boolean)
    if (!titles.length) return
    setDraft(status, '')
    addInputRef.current?.focus()
    const sending = draft.unsent.length > 0
    draft.unsent.push(...titles.map((title) => ({ title, status })))
    if (sending) return
    try {
      while (draft.unsent.length) {
        await onCreateInColumn(draft.unsent[0].title, draft.unsent[0].status)
        draft.unsent.shift()
      }
    } catch (error) {
      // 送れなかった名前は、それぞれの列の打ちかけの前に、1行ずつ戻す（最後も改行し、これから打つ名前とつなげない）
      const unsent = draft.unsent.splice(0)
      const columns = COLUMNS.filter((column) => unsent.some((item) => item.status === column.status))
      for (const column of columns) {
        setDraft(column.status, [...unsent.filter((item) => item.status === column.status).map((item) => item.title), draft.titles[column.status] ?? ''].join('\n'))
      }
      draft.open ??= unsent[0].status
      const reason = error instanceof Error ? error.message : 'タスクを追加できませんでした'
      showNotice(`${reason}（名前は${columns.map((column) => `「${column.label}」`).join('')}の追加欄に残しています）`, 'error')
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
      <ViewHeader name="カンバン">{filters.assignee}<FilterPopover parts={filters} /></ViewHeader>
      {!dataLoading && COLUMNS.every((column) => byStatus[column.status].length === 0) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '12px 12px 0', fontSize: 'var(--font-control)', color: 'var(--slate-300)' }}>
          <span>{onShowAll || filters.labels.length > 0 ? 'この条件で出せるタスクはありません。' : 'まだタスクがありません。'}</span>
          {filters.labels.length > 0 && <button type="button" onClick={filters.clear} style={emptyActionStyle}>絞り込みを外す</button>}
          {onShowAll && <button type="button" onClick={onShowAll} style={emptyActionStyle}>全員のタスクを出す</button>}
          {onAddTodo && <button type="button" onClick={onAddTodo} style={emptyActionStyle}>＋ タスクを追加</button>}
        </div>
      )}
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 10, padding: 12, overflowX: 'auto', boxSizing: 'border-box' }}>
      {COLUMNS.map((col) => {
        const items = byStatus[col.status]
        const isOver = dragOverStatus === col.status
        const overdueCount = items.filter(isOverdueCard).length
        // 完了は最近の分だけ出す。列を移した直後のカードと詳細を開いたカードは、必ず出す
        const recent = col.status === 'done' ? items.filter((todo) => isRecentlyDone(todo) || todo.id === focusAfterMoveId || todo.id === focusTodoId) : items
        const olderCount = items.length - recent.length
        const shown = showOlderDone ? items : recent
        return (
          <div
            key={col.status}
            onDragOver={(e) => { e.preventDefault(); if (draggedId) setDragOverStatus(col.status) }}
            onDragLeave={() => setDragOverStatus((prev) => (prev === col.status ? null : prev))}
            onDrop={(e) => { e.preventDefault(); handleDrop(col.status) }}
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
              <button
                ref={(element) => { if (element) addButtonsRef.current.set(col.status, element); else addButtonsRef.current.delete(col.status) }}
                onClick={() => openAdd(col.status)}
                aria-expanded={addingStatus === col.status}
                title={`「${col.label}」の列にタスクを追加`}
                aria-label={`${col.label}にタスクを追加`}
                style={{ marginLeft: 'auto', background: 'transparent', border: '1px solid var(--slate-700)', borderRadius: 6, color: 'var(--slate-400)', cursor: 'pointer', fontSize: 'var(--font-control)', lineHeight: 1, padding: '3px 7px' }}
              >
                ＋
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {addingStatus === col.status && (
                <form aria-label={`${col.label}にタスクを追加`} onSubmit={(event) => { event.preventDefault(); void submitAdd(col.status) }} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <textarea
                  ref={addInputRef}
                  autoFocus={reopened.current !== col.status}
                  aria-label="タスク名"
                  value={addTitle}
                  onChange={(e) => setDraft(col.status, e.target.value)}
                  onKeyDown={(e) => {
                    // 日本語変換の確定の Enter では追加しない
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      if (!e.repeat) void submitAdd(col.status)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      closeAdd(col.status)
                    }
                  }}
                  placeholder="タスク名を入力して Enter"
                  title="Enterで続けて追加・Shift+Enterで改行（複数行は1行ずつ追加します）・Escで閉じる"
                  rows={Math.min(8, addTitle.split('\n').length)}
                  wrap="off"
                  style={{ width: '100%', padding: '7px 9px', background: 'var(--slate-900)', border: '1px solid var(--blue-500)', borderRadius: 8, color: 'var(--slate-200)', fontSize: 'var(--font-note)', outline: 'none', boxSizing: 'border-box', resize: 'none', overflow: 'hidden auto' }}
                />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="submit" disabled={!addTitle.trim()} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--blue-500)', background: 'var(--blue-900)', color: 'var(--blue-100)', cursor: 'pointer' }}>追加</button>
                  <button type="button" onClick={() => { closeAdd(col.status) }} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'transparent', color: 'var(--slate-300)', cursor: 'pointer' }}>{addTitle ? 'キャンセル' : '閉じる'}</button>
                </div>
                </form>
              )}

              {shown.map((todo) => (
                <KanbanCard
                  key={todo.id}
                  todo={todo}
                  isRunning={runningTodoId === todo.id}
                  checklist={checklistSummaries?.get(todo.id)}
                  isPrivate={Boolean(todo.is_personal)}
                  singleAssignee={singleAssignee}
                  columnLabel={col.label}
                  isOpen={focusTodoId === todo.id}
                  autoFocus={focusAfterMoveId === todo.id}
                  onFocused={clearFocusAfterMove}
                  onMove={(direction) => moveByKeyboard(todo, direction)}
                  onSelect={() => onSelectTodo(todo.id)}
                  onDragStart={() => setDraggedId(todo.id)}
                  onDragEnd={() => { setDraggedId(null); setDragOverStatus(null) }}
                />
              ))}

              {olderCount > 0 && (
                <button type="button" aria-expanded={showOlderDone} onClick={() => setShowOlderDone((previous) => !previous)} title={`${RECENT_DONE_DAYS}日より前に完了したタスク`} style={{ flexShrink: 0, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--slate-800)', background: 'transparent', color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-control)' }}>
                  {showOlderDone ? '以前の完了を隠す' : `以前の完了 ${olderCount}件を表示`}
                </button>
              )}

              {items.length === 0 && addingStatus !== col.status && (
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
