import '../styles/kanban.css'
import { LineIcon } from './LineIcon'
import React, { useEffect, useRef } from 'react'
import type { SubTask, SubTaskStatus, Todo } from '../types'
import { checklistBadgeText, checklistBadgeTitle, type ChecklistSummary } from '../lib/todoList'
import { dataInk } from '../lib/theme'
import { todoRecurrenceLabel } from '../lib/recurrence'
import { dueStateSuffix, formatShortDate, isoToDateKey } from '../lib/dueDate'
import { PersonMark } from './PersonMark'

export const COLUMNS: { status: SubTaskStatus; label: string; accent: string }[] = [
  { status: 'not_started', label: '未着手', accent: 'var(--slate-500)' },
  { status: 'active', label: '進行中', accent: 'var(--blue-500)' },
  { status: 'on_hold', label: '保留中', accent: 'var(--purple-400)' },
  { status: 'done', label: '完了', accent: 'var(--green-500)' }
]

/** 日付のみの文字列（YYYY-MM-DD）をローカル日付の0時としてパースする */
function parseDateOnly(dateKey: string): Date {
  const [y, m, d] = dateKey.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function getDueColor(dueDate: string | null): string {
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

/** カードを動かす操作。列はマウスとキーボード、段はカテゴリごとのときだけ */
export interface CardActions {
  /** 右に詳細を開いているカード */
  isOpen: boolean
  /** 列や段を移した直後のカード。移った先でもフォーカスを保つ */
  autoFocus: boolean
  onFocused: () => void
  onSelect: () => void
  /** キーボードで隣の列へ移す（-1 は左、1 は右） */
  onMove: (direction: -1 | 1) => void
  /** キーボードで上下の段へ移す。段を移せないときは渡さない */
  onMoveLane?: (direction: -1 | 1) => void
  onDragStart: () => void
  onDragEnd: () => void
}

function CardShell({ todoId, label, isOpen, isRunning = false, isPrivate = false, autoFocus, onFocused, onSelect, onMove, onMoveLane, onDragStart, onDragEnd, children }: CardActions & {
  /** 前後のタスクへ移る順に数えるカードだけ、タスクの ID を付ける */
  todoId?: string
  label: string
  isRunning?: boolean
  isPrivate?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    cardRef.current?.focus()
    onFocused()
  }, [autoFocus, onFocused])
  return (
    <div
      ref={cardRef}
      data-open-task={todoId}
      data-open-card=""
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      // キーボードでも開ける・列を移せるようにする（ドラッグはマウスだけなので）
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-keyshortcuts={`Enter Alt+ArrowLeft Alt+ArrowRight${onMoveLane ? ' Alt+ArrowUp Alt+ArrowDown' : ''}`}
      title={`Enter で開く・Alt+← / Alt+→ で隣の列へ${onMoveLane ? '・Alt+↑ / Alt+↓ で上下の段へ' : ''}移す`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          onMove(event.key === 'ArrowLeft' ? -1 : 1)
        } else if (onMoveLane && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          onMoveLane(event.key === 'ArrowUp' ? -1 : 1)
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
      {children}
    </div>
  )
}

/** カードの名前と、進捗の細いバー */
function CardTitle({ title, isDone, progress }: { title: string; isDone: boolean; progress: number }): React.JSX.Element {
  return (
    <>
      <div style={{
        fontSize: 'var(--font-note)',
        color: isDone ? 'var(--text-subtle)' : 'var(--slate-200)',
        textDecoration: isDone ? 'line-through' : 'none',
        lineHeight: 1.4, wordBreak: 'break-word'
      }}>
        {title}
      </div>

      {progress > 0 && (
        <div style={{ height: 3, background: 'var(--slate-800)', borderRadius: 99, marginTop: 7, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${progress}%`, background: progressColor(progress) }} />
        </div>
      )}
    </>
  )
}

/** 期限（完了していれば終えた日）と進捗率 */
function CardDates({ dueDate, isDone, doneText, prog }: { dueDate: string | null; isDone: boolean; doneText: string | null; prog: number }): React.JSX.Element {
  return (
    <>
      {doneText ? (
        <span title={dueDate ? `期限 ${dueDate.slice(0, 10)}` : undefined} style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{doneText}</span>
      ) : dueDate && (
        <span title={`期限 ${dueDate.slice(0, 10)}`} style={{ fontSize: 'var(--font-caption)', color: isDone ? 'var(--text-subtle)' : getDueColor(dueDate) }}>
          期限 {formatShortDate(dueDate)}{dueStateSuffix(dueDate, isDone)}
        </span>
      )}
      {prog > 0 && (
        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums' }}>{prog}%</span>
      )}
    </>
  )
}

/** 完了したカードは、期限ではなく終えた日を出す */
function doneDate(card: Pick<Todo, 'completed_at'> & { status: Todo['status'] }): string | null {
  return card.status === 'done' && card.completed_at ? `${formatShortDate(isoToDateKey(card.completed_at))} 完了` : null
}

export function KanbanCard({ todo, isRunning, isPrivate, singleAssignee, checklist, subTasks = [], columnLabel, hideCategory = false, ...actions }: CardActions & {
  todo: Todo; isRunning: boolean; isPrivate: boolean; singleAssignee: boolean
  /** このタスクのサブタスク。カードにはせず、何件済んだかだけを出す */
  subTasks?: readonly SubTask[]
  checklist?: ChecklistSummary
  columnLabel: string
  /** カテゴリの段の中では、同じ名前を1枚ずつ繰り返さない */
  hideCategory?: boolean
}): React.JSX.Element {
  // ToDoリストは進捗率を使わない（中の項目のチェックで見る）
  // 完了したタスクは進捗率を出さない（完了の前の 40% などが残って紛らわしいため）
  const prog = todo.list_mode || todo.status === 'done' ? 0 : todo.progress ?? 0
  const isDone = todo.status === 'done'
  const doneText = doneDate(todo)
  const coAssignees = todo.co_assignees ?? []
  // ToDoリストの項目は、上の ☑ の印で今回の分を出している
  const subTotal = todo.list_mode ? 0 : subTasks.length
  const subDone = subTasks.filter((sub) => sub.status === 'done').length
  // 読み上げ用のカードの名前。見た目の記号（!・繰り返し・担当の頭文字）ではなく言葉で伝える
  const cardLabel = [
    `${todo.title}（${columnLabel}）`,
    todo.priority >= 4 ? `優先度 ${todo.priority === 5 ? '最高' : '高'}` : null,
    todo.category_name ? `カテゴリ ${todo.category_name}` : null,
    todo.recurrence ? `繰り返し ${todoRecurrenceLabel(todo) ?? ''}`.trim() : null,
    doneText ?? (todo.due_date ? `期限 ${formatShortDate(todo.due_date)}${dueStateSuffix(todo.due_date, isDone)}` : null),
    prog > 0 ? `進捗 ${prog}%` : null,
    subTotal > 0 ? `サブタスク ${subTotal}件中${subDone}件完了` : null,
    todo.assignee_name ? `担当 ${todo.assignee_name}` : null,
    isPrivate ? '自分だけ' : null,
    ...coAssignees.map((person) => `サブ担当 ${person.display_name}`),
    isRunning ? '計測中' : null
  ].filter(Boolean).join('、')

  return (
    <CardShell {...actions} todoId={todo.id} label={cardLabel} isRunning={isRunning} isPrivate={isPrivate}>
      <div className="hakobi-kanban-badges">
        {todo.category_name && !hideCategory && (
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

      <CardTitle title={todo.title} isDone={isDone} progress={prog} />

      <div className="hakobi-kanban-card-foot">
        <CardDates dueDate={todo.due_date} isDone={isDone} doneText={doneText} prog={prog} />
        {subTotal > 0 && (
          <span className="hakobi-kanban-subs" title={`サブタスク: ${COLUMNS.map((column) => [column.label, subTasks.filter((sub) => sub.status === column.status).length] as const).filter(([, count]) => count > 0).map(([name, count]) => `${name} ${count}件`).join('・')}`}>
            サブタスク {subDone}/{subTotal}
          </span>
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
    </CardShell>
  )
}

/** タスクごとの段に並べる、サブタスクのカード。押すと親のタスクの詳細を開く */
export function KanbanSubTaskCard({ subTask, columnLabel, ...actions }: CardActions & { subTask: SubTask; columnLabel: string }): React.JSX.Element {
  const isDone = subTask.status === 'done'
  const prog = isDone ? 0 : subTask.progress ?? 0
  const doneText = doneDate(subTask)
  const label = [
    `${subTask.title}（${columnLabel}）`,
    'サブタスク',
    doneText ?? (subTask.due_date ? `期限 ${formatShortDate(subTask.due_date)}${dueStateSuffix(subTask.due_date, isDone)}` : null),
    prog > 0 ? `進捗 ${prog}%` : null,
    subTask.assignee_name ? `担当 ${subTask.assignee_name}` : null
  ].filter(Boolean).join('、')
  return (
    <CardShell {...actions} label={label}>
      <CardTitle title={subTask.title} isDone={isDone} progress={prog} />
      {(doneText || subTask.due_date || prog > 0 || subTask.assignee_name) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <CardDates dueDate={subTask.due_date} isDone={isDone} doneText={doneText} prog={prog} />
          {subTask.assignee_name && (
            <span title={`担当: ${subTask.assignee_name}`} style={{ display: 'flex', marginLeft: 'auto' }}><PersonMark name={subTask.assignee_name} color={subTask.assignee_color} /></span>
          )}
        </div>
      )}
    </CardShell>
  )
}
