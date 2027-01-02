import React, { useEffect, useMemo, useState } from 'react'
import type { Category, SubTask, SubTaskStatus, Todo } from '../types'
import { dueStateSuffix, formatShortDate } from '../lib/dueDate'
import { isOverdueCard } from '../lib/kanbanOrder'
import { categoryLanes, placeKey, shownItems, taskLanes, type KanbanGrouping, type KanbanItem, type KanbanLane, type KanbanPlace } from '../lib/kanbanLanes'
import { revealHiddenTask } from '../lib/taskOpener'
import { dataInk } from '../lib/theme'
import { COLUMNS, getDueColor } from './KanbanCard'
import { LineIcon } from './LineIcon'
import { PersonMark } from './PersonMark'
import { TaskStateIcon } from './TaskStateIcon'

/** KanbanView が持つ、カードの操作と追加欄 */
export interface LaneBoard {
  dragged: KanbanItem | null
  dragOver: string | null
  dropProps: (key: string, place: Partial<KanbanPlace>) => React.HTMLAttributes<HTMLElement>
  renderCard: (item: KanbanItem, columnLabel: string, lane?: { hideCategory?: boolean; onMoveLane?: (direction: -1 | 1) => void }) => React.JSX.Element
  renderAddButton: (place: KanbanPlace, label: string, what: string, className?: string) => React.JSX.Element
  renderAddForm: (place: KanbanPlace, label: string, what: string) => React.JSX.Element | null
  moveByKeyboard: (item: KanbanItem, place: Partial<KanbanPlace>) => void
  focusAfterMoveId: string | null
  /** 多いマスでも隠さないカード（最後に移した・詳細を開いた・ここで足したもの） */
  keepIds: ReadonlyArray<string | null>
  releaseCards: (ids: readonly string[]) => void
  focusTodoId: string | null
  runningTodoId: string | null
  onSelectTodo: (id: string) => void
}

interface Props {
  grouping: Exclude<KanbanGrouping, 'none'>
  todos: Todo[]
  /** 担当の絞り込みでは外れるが、people のサブタスクがあるので段にするタスク */
  partTodos: Todo[]
  people: string[]
  categories: Category[]
  /** カテゴリの絞り込み。効いているときは、その段だけにする */
  categoryIds: string[]
  subTasksByTodo: Map<string, SubTask[]>
  board: LaneBoard
  header: (tools: React.ReactNode) => React.JSX.Element
  message: React.ReactNode
}

const FOLDED_KEY = 'hakobi-kanban-folded'
const HIDE_EMPTY_KEY = 'hakobi-kanban-hide-empty'
/** 覚えておく畳んだ段の数（消えたタスクの分がたまり続けないように） */
const FOLDED_LIMIT = 300

function readFolded(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []
  } catch { return [] }
}

function remember(key: string, value: string): void {
  try { window.localStorage.setItem(key, value) } catch { /* 覚えられなくても、今の画面では使える */ }
}

/** 期限を過ぎたカードの数 */
function countOverdue(items: readonly KanbanItem[]): number {
  return items.filter((item) => isOverdueCard(item.kind === 'sub' ? item.sub : item.todo)).length
}

/** タスクの段の見出しに出す、親タスクのカテゴリ・期限・担当など */
function TaskFacts({ todo, done, total, isRunning }: { todo: Todo; done: number; total: number; isRunning: boolean }): React.JSX.Element {
  const isDone = todo.status === 'done'
  return (
    <>
      {todo.category_name && <span className="hakobi-kanban-chip" style={{ background: `color-mix(in srgb, ${todo.category_color ?? 'var(--indigo-500)'} 18.8%, transparent)`, color: dataInk(todo.category_color ?? 'var(--indigo-500)') }}>{todo.category_name}</span>}
      {Boolean(todo.is_personal) && <span title="自分だけのタスク" className="hakobi-kanban-chip" style={{ border: '1px solid var(--slate-700)' }}><LineIcon name="lock" size="0.875rem" inline /> 自分だけ</span>}
      {isRunning && <span className="hakobi-kanban-chip" style={{ background: 'color-mix(in srgb, var(--green-400) 12.5%, transparent)', color: 'var(--green-200)' }}>計測中</span>}
      <span>サブタスク {done}/{total} 完了</span>
      {todo.due_date && !isDone && <span title={`期限 ${todo.due_date.slice(0, 10)}`} style={{ color: getDueColor(todo.due_date) }}>期限 {formatShortDate(todo.due_date)}{dueStateSuffix(todo.due_date, false)}</span>}
      {todo.assignee_name && <span title={`主担当: ${todo.assignee_name}`} style={{ display: 'inline-flex' }}><PersonMark name={todo.assignee_name} color={todo.assignee_color} /></span>}
    </>
  )
}

/** まとめ方が「カテゴリごと」「タスクごと」のときの、横の段に分けたカンバン */
export function KanbanLanes({ grouping, todos, partTodos, people, categories, categoryIds, subTasksByTodo, board, header, message }: Props): React.JSX.Element {
  const byTask = grouping === 'task'
  const [folded, setFolded] = useState(() => new Set(readFolded()))
  const [hideEmpty, setHideEmpty] = useState(() => { try { return window.localStorage.getItem(HIDE_EMPTY_KEY) === '1' } catch { return false } })
  const [showDoneTasks, setShowDoneTasks] = useState(false)
  // 「ほか N件」を開いたマス
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  // 担当の分だけの段のうち、全部のサブタスクを出しているタスク
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set())
  const { focusTodoId, focusAfterMoveId, keepIds } = board

  const allLanes = useMemo(() => byTask ? null : categoryLanes(todos, categories, categoryIds), [byTask, categories, categoryIds, todos])
  const tasks = useMemo(
    () => byTask ? taskLanes(todos, subTasksByTodo, { todos: partTodos, people, keepIds, showAll }) : null,
    [byTask, keepIds, partTodos, people, showAll, subTasksByTodo, todos]
  )
  const showWholeLane = (todoId: string, whole: boolean): void => {
    setShowAll((previous) => {
      const next = new Set(previous)
      if (whole) next.add(todoId)
      else next.delete(todoId)
      return next
    })
    // 戻したときは、直前に動かしたほかの人のカードも残さない
    if (!whole) board.releaseCards((subTasksByTodo.get(todoId) ?? []).filter((sub) => !people.includes(sub.assignee_id ?? '')).map((sub) => sub.id))
  }
  const emptyCount = allLanes?.filter((lane) => lane.count === 0).length ?? 0
  const lanes: KanbanLane[] = tasks
    // 完了したタスクの段は隠しておく。詳細を開いているタスクだけは出す
    ? [...tasks.open, ...tasks.done.filter((lane) => showDoneTasks || lane.todo?.id === focusTodoId), ...(tasks.rest ? [tasks.rest] : [])]
    : (allLanes ?? []).filter((lane) => !hideEmpty || lane.count > 0)
  const shownLaneKeys = lanes.map((lane) => lane.key)

  const fold = (keys: string[], close: boolean): void => {
    const next = new Set(folded)
    for (const key of keys) {
      next.delete(key)
      if (close) next.add(key)
    }
    setFolded(next)
    remember(FOLDED_KEY, JSON.stringify([...next].slice(-FOLDED_LIMIT)))
  }
  // 詳細を開いたカードや、キーボードで移したカードが畳んだ段にあれば、開いて見せる（タスクの段は見出しがその目印になる）
  const holds = (lane: KanbanLane, id: string | null): boolean => Boolean(id) && Object.values(lane.cells).some((items) => items.some((item) => item.id === id))
  const openFor = lanes.find((lane) => folded.has(lane.key) && (holds(lane, focusTodoId) || holds(lane, focusAfterMoveId)))?.key
  const focusLoaded = lanes.some((lane) => holds(lane, focusTodoId))
  useEffect(() => {
    if (openFor) fold([openFor], false)
    // 開いているあいだに自分で畳んだ段は、畳んだままにする。タスクの一覧があとから届いたときは、届いてから開く
  }, [focusTodoId, focusAfterMoveId, focusLoaded])
  // 開いた段が画面の外なら、カードが描かれてから見える所まで送る
  const focusFolded = lanes.some((lane) => folded.has(lane.key) && holds(lane, focusTodoId))
  useEffect(() => {
    if (focusTodoId && !focusFolded) revealHiddenTask(focusTodoId)
  }, [focusFolded, focusTodoId])

  const allFolded = lanes.length > 0 && lanes.every((lane) => folded.has(lane.key))
  const overdueTotals = Object.fromEntries(COLUMNS.map(({ status }) => [status, lanes.reduce((sum, lane) => sum + countOverdue(lane.cells[status]), 0)])) as Record<SubTaskStatus, number>
  const totals = Object.fromEntries(COLUMNS.map(({ status }) => [status, lanes.reduce((sum, lane) => sum + lane.cells[status].length, 0)])) as Record<SubTaskStatus, number>

  return (
    <>
      {header(
        <>
          <button type="button" className="hakobi-head-button" disabled={lanes.length === 0} onClick={() => fold(shownLaneKeys, !allFolded)}>{allFolded ? 'すべて開く' : 'すべてたたむ'}</button>
          {byTask
            ? (tasks?.done.length ?? 0) > 0 && <label className="hakobi-kanban-check"><input type="checkbox" checked={showDoneTasks} onChange={(event) => setShowDoneTasks(event.target.checked)} />完了したタスクも出す（{tasks?.done.length}件）</label>
            : (emptyCount > 0 || hideEmpty) && <label className="hakobi-kanban-check"><input type="checkbox" checked={hideEmpty} onChange={(event) => { setHideEmpty(event.target.checked); remember(HIDE_EMPTY_KEY, event.target.checked ? '1' : '0') }} />空の段を隠す{emptyCount > 0 && `（${emptyCount}段）`}</label>}
        </>
      )}
      {message}
      <div className="hakobi-kanban-lanes">
        <div className="hakobi-kanban-columns">
          {COLUMNS.map((column) => (
            <div key={column.status}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: column.accent, flexShrink: 0 }} />
              <h2>{column.label}</h2>
              <span className="hakobi-kanban-count">{totals[column.status]}</span>
              {overdueTotals[column.status] > 0 && <span title="期限を過ぎたカード。段の中では上に出ます" style={{ fontSize: 'var(--font-caption)', color: 'var(--red-400)', whiteSpace: 'nowrap' }}>超過 {overdueTotals[column.status]}</span>}
            </div>
          ))}
        </div>
        {byTask && tasks && tasks.open.length + tasks.done.length === 0 && todos.length > 0 && (
          <p className="hakobi-kanban-hint">サブタスクのあるタスクがありません。タスクの詳細でサブタスクを足すと、ここに段で並びます。</p>
        )}
        {lanes.map((lane, index) => (
          <Lane
            key={lane.key}
            lane={lane}
            board={board}
            byTask={byTask}
            isFolded={folded.has(lane.key)}
            onFold={(close) => fold([lane.key], close)}
            onShowWhole={(whole) => { if (lane.todo) showWholeLane(lane.todo.id, whole) }}
            expanded={expanded}
            onExpand={(key) => setExpanded((previous) => {
              const next = new Set(previous)
              if (!next.delete(key)) next.add(key)
              return next
            })}
            onMoveLane={byTask ? undefined : (item, direction) => {
              const next = lanes[index + direction]
              if (next) board.moveByKeyboard(item, next.at)
            }}
          />
        ))}
      </div>
    </>
  )
}

function Lane({ lane, board, byTask, isFolded, onFold, onShowWhole, expanded, onExpand, onMoveLane }: {
  lane: KanbanLane
  board: LaneBoard
  byTask: boolean
  isFolded: boolean
  onFold: (close: boolean) => void
  /** 担当の分だけの段で、全部のサブタスクを出す・戻す */
  onShowWhole: (whole: boolean) => void
  expanded: ReadonlySet<string>
  onExpand: (key: string) => void
  onMoveLane?: (item: KanbanItem, direction: -1 | 1) => void
}): React.JSX.Element {
  const { todo, part, progress } = lane
  const { dragged } = board
  const headKey = `head:${lane.key}`
  const overdue = countOverdue(Object.values(lane.cells).flat())
  const what = todo ? 'サブタスク' : 'タスク'
  // 動かしているカードを置けない段は薄くして、置ける所を分かるようにする
  const blocked = dragged !== null && byTask && (dragged.kind === 'sub' ? todo?.id !== dragged.sub.todo_id : Boolean(todo))
  const isOpen = Boolean(todo) && board.focusTodoId === todo?.id
  const foldLabel = `${lane.title}の段を${isFolded ? '開く' : 'たたむ'}`
  // 段の中にタスクを開くボタンが1つだけのとき（タスクの段）は article にして、中のカードにいても親のタスクを相手にできるようにする
  const Tag = todo ? 'article' : 'section'
  return (
    <Tag className="hakobi-kanban-lane" aria-label={todo ? `タスク ${lane.title}` : lane.title} data-folded={isFolded || undefined} data-blocked={blocked || undefined}>
      <div
        className="hakobi-kanban-lane-head"
        data-open={isOpen || undefined}
        data-over={board.dragOver === headKey || undefined}
        // 畳んだ段や長い段にも移せるよう、カテゴリの見出しに落とすと、列はそのままでカテゴリだけを変える
        {...(byTask ? {} : board.dropProps(headKey, lane.at))}
      >
        <button type="button" className="hakobi-kanban-fold" aria-expanded={!isFolded} aria-label={foldLabel} title={foldLabel} onClick={() => onFold(!isFolded)}>
          <span style={{ display: 'flex', transform: isFolded ? 'rotate(-90deg)' : 'none' }}><LineIcon name="down" size="0.875rem" /></span>
        </button>
        {todo ? <TaskStateIcon status={todo.status} progress={todo.progress} />
          : lane.at.categoryId !== undefined && <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, flexShrink: 0, background: lane.color ?? 'transparent', border: lane.color ? 'none' : '1px dashed var(--slate-500)' }} />}
        {todo
          ? <h3><button type="button" data-open-task={todo.id} title="押すとタスクの詳細を開きます" onClick={() => board.onSelectTodo(todo.id)} style={todo.status === 'done' ? { color: 'var(--text-subtle)', textDecoration: 'line-through' } : undefined}>{lane.title}</button></h3>
          : <h3 title={lane.key === 'rest' ? 'サブタスクのないタスクと ToDoリストは、タスクのカードのまま並べます' : undefined}>{lane.title}</h3>}
        <div className="hakobi-kanban-facts">
          {todo && part && progress && part.own < progress.total && (
            <span className="hakobi-kanban-part">
              {!part.all && <span title="タスクの担当は別の人です。絞り込みで選んだ人が担当のサブタスクだけを出しています">担当の分だけ {part.own}件</span>}
              {!isFolded && (
                <button type="button" aria-label={part.all ? `「${lane.title}」を担当の分だけに戻す` : `「${lane.title}」のサブタスクを全部出す`} title={part.all ? '絞り込みで選んだ人のサブタスクだけにします' : `ほかの人の分も、${progress.total}件すべてを出します`} onClick={() => onShowWhole(!part.all)}>
                  {part.all ? '担当の分だけに戻す' : '全部出す'}
                </button>
              )}
            </span>
          )}
          {todo ? <TaskFacts todo={todo} done={progress?.done ?? 0} total={progress?.total ?? 0} isRunning={board.runningTodoId === todo.id} /> : <span>{lane.count}件</span>}
          {isFolded && <span>{COLUMNS.filter(({ status }) => lane.cells[status].length > 0 && !(todo && status === 'done')).map(({ status, label }) => `${label} ${lane.cells[status].length}`).join('・')}</span>}
          {overdue > 0 && <span style={{ color: 'var(--red-400)' }}>超過 {overdue}</span>}
        </div>
      </div>
      {!isFolded && (
        <div className="hakobi-kanban-cells">
          {COLUMNS.map((column) => {
            const place: KanbanPlace = { ...lane.at, status: column.status }
            const cellKey = `cell:${lane.key}|${column.status}`
            const label = `${lane.title}の${column.label}`
            const items = lane.cells[column.status]
            const isExpanded = expanded.has(cellKey)
            const { shown, hidden } = shownItems(items, isExpanded, board.keepIds)
            return (
              <div key={column.status} className="hakobi-kanban-cell" role="group" aria-label={label} data-over={board.dragOver === cellKey || undefined} data-place={placeKey(place)} {...board.dropProps(cellKey, place)}>
                {shown.map((item) => board.renderCard(item, column.label, { hideCategory: lane.at.categoryId !== undefined, onMoveLane: onMoveLane && ((direction) => onMoveLane(item, direction)) }))}
                {hidden > 0 && <button type="button" className="hakobi-kanban-more" aria-expanded={isExpanded} onClick={() => onExpand(cellKey)}>{isExpanded ? '少なく表示' : `ほか ${hidden}件を表示`}</button>}
                {board.renderAddForm(place, label, what)}
                {board.renderAddButton(place, label, what, 'is-cell')}
              </div>
            )
          })}
        </div>
      )}
    </Tag>
  )
}
