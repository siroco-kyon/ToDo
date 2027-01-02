import { LineIcon } from './LineIcon'
import { plainButtonStyle } from '../lib/buttonStyles'
import { LinkedText } from './LinkedText'
import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { useBackdropClose } from '../hooks/useBackdropClose'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { confirmAction } from '../lib/confirm'
import { copyMarkdownToClipboard } from '../lib/clipboard'
import { writeTaskReportSnapshot } from '../lib/taskReportSnapshot'
import { recurrenceKindLabel } from '../lib/recurrence'
import { changeFieldLabel } from '../lib/changeFields'
import { formatShortDate } from '../lib/dueDate'
import { shownProgress } from '../lib/periodProgress'
import { PeriodInputs } from './DateInput'
import type {
  ProgressDigest,
  ProgressDigestNote,
  ProgressDigestQuery,
  ProgressDigestTaskChange,
  ProgressDigestUser,
  ProgressNote,
  ProgressNoteComment,
  PublicUser,
  SubTask,
  Todo,
  TodoStatus
} from '../types'

interface Props {
  users: PublicUser[]
  onClose: () => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
  /** true のとき自分の活動だけを集計する個人サマリーとして動く（メンバー選択を隠す） */
  selfOnly?: boolean
  currentUser?: PublicUser | null
  /** false のときプライベートカテゴリのタスクを集計から除外（全体レンズ） */
  includePrivate?: boolean
  /** 現在のタスク一覧（フィルタ・ソート済み）。タスク別レポートをこの並び順で出す */
  visibleTodos: Todo[]
  /** 一覧の絞り込みに関係ない、すべてのタスク。一覧で絞っていても、集計したメンバーのタスクは載せる */
  allTodos?: Todo[]
}

const STATUS_LABEL: Record<TodoStatus, string> = {
  not_started: '未着手',
  active: '進行中',
  on_hold: '保留中',
  done: '完了',
  archived: 'アーカイブ'
}

const STATUS_COLOR: Record<TodoStatus, string> = {
  not_started: 'var(--slate-500)',
  active: 'var(--blue-500)',
  on_hold: 'var(--purple-400)',
  done: 'var(--green-500)',
  archived: 'var(--slate-600)'
}



interface TaskActivityEvent {
  id: string
  kind: 'change' | 'note'
  created_at: string
  change?: ProgressDigestTaskChange
  note?: ProgressDigestNote
}

interface TaskActivityGroup {
  todo_id: string
  todo_title: string
  category_name: string | null
  category_color: string | null
  events: TaskActivityEvent[]
}

function toDateInput(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

function formatMinutes(min: number): string {
  if (min <= 0) return '0分'
  const h = Math.floor(min / 60)
  const m = min % 60
  if (h > 0) return m > 0 ? `${h}時間${m}分` : `${h}時間`
  return `${m}分`
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const m = date.getMonth() + 1
  const d = date.getDate()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${m}/${d} ${hh}:${mm}`
}

/** 日付のみの文字列（YYYY-MM-DD）をローカル日付の0時としてパースする */
function parseDateOnly(dateKey: string): Date {
  const [y, m, d] = dateKey.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** タスク一覧と同じ配色規約: 期限切れは赤、当日は橙、3日以内は黄。時刻ではなく暦日で比較する */
function getDueDateColor(dueDate: string | null): string {
  if (!dueDate) return ''
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diffDays = (parseDateOnly(dueDate).getTime() - today.getTime()) / 86400000
  if (diffDays < 0) return 'var(--red-500)'
  if (diffDays < 1) return 'var(--orange-500)'
  if (diffDays <= 3) return 'var(--amber-500)'
  return ''
}

function compactText(value: string | null): string {
  if (!value) return '未設定'
  const compact = value.replace(/\s+/g, ' ').trim()
  return compact.length > 120 ? `${compact.slice(0, 117)}…` : compact
}

function formatChangeValue(field: string, value: string | null): string {
  if (field === 'status' && value) return STATUS_LABEL[value as TodoStatus] ?? value
  if (field === 'progress' && value) return `${value}%`
  if (field === 'priority' && value) return `レベル${value}`
  if (field === 'recurrence' && value) return recurrenceKindLabel(value) ?? value
  if (field === 'recurrence_copy_subtasks') return value === '1' ? 'する' : 'しない'
  if (field === 'list_mode') return value === '1' ? 'ToDoリスト' : 'タスク'
  return compactText(value)
}

function formatTaskChange(change: ProgressDigestTaskChange): string {
  const label = changeFieldLabel(change.field)
  return `${label}: ${formatChangeValue(change.field, change.old_value)} → ${formatChangeValue(change.field, change.new_value)}`
}

// 完了してからアーカイブしたタスクも 100% で出す（completed_at は完了とアーカイブのときだけ残る）
const progressText = (todo: { progress: number; completed_at: string | null; status: TodoStatus }): string =>
  `${shownProgress({ progress: todo.progress, done: todo.status === 'done' || (todo.status === 'archived' && todo.completed_at !== null) })}%`

/** 本文は切らずに出す。2行目からは字下げして、同じ項目の続きとして読めるようにする（報告タブと同じ） */
function bodyLines(lead: string, body: string, indent = ''): string[] {
  const [first, ...rest] = body.split(/\r?\n/)
  return [`${indent}- ${lead}${first}`, ...rest.map((line) => `${indent}  ${line}`)]
}

function buildTaskActivityGroups(user: ProgressDigestUser): TaskActivityGroup[] {
  const groups = new Map<string, TaskActivityGroup>()
  const ensureGroup = (
    todoId: string,
    todoTitle: string,
    categoryName: string | null = null,
    categoryColor: string | null = null
  ): TaskActivityGroup => {
    const existing = groups.get(todoId)
    if (existing) {
      if (!existing.category_name && categoryName) existing.category_name = categoryName
      if (!existing.category_color && categoryColor) existing.category_color = categoryColor
      return existing
    }
    const created: TaskActivityGroup = { todo_id: todoId, todo_title: todoTitle, category_name: categoryName, category_color: categoryColor, events: [] }
    groups.set(todoId, created)
    return created
  }

  for (const change of user.task_changes ?? []) {
    ensureGroup(change.todo_id, change.todo_title, change.category_name, change.category_color).events.push({
      id: `change:${change.id}`,
      kind: 'change',
      created_at: change.created_at,
      change
    })
  }
  for (const note of user.notes) {
    ensureGroup(note.todo_id, note.todo_title).events.push({
      id: `note:${note.id}`,
      kind: 'note',
      created_at: note.created_at,
      note
    })
  }

  return [...groups.values()]
    .map((group) => ({ ...group, events: group.events.sort((a, b) => a.created_at.localeCompare(b.created_at)) }))
    .sort((a, b) => {
      const aLatest = a.events[a.events.length - 1]?.created_at ?? ''
      const bLatest = b.events[b.events.length - 1]?.created_at ?? ''
      return bLatest.localeCompare(aLatest)
    })
}

export interface TaskReportRow {
  todo: Todo
  notes: ProgressNote[]
  subTasks: SubTask[]
}

function filterCommentsByAuthors(comments: ProgressNoteComment[], authorIds: Set<string>): ProgressNoteComment[] {
  // 対象外の人の返信は、その下に付いた返信ごと外す（相手の発言が消えた返信だけが残らないように）
  return comments
    .filter((comment) => comment.user_id != null && authorIds.has(comment.user_id))
    .map((comment) => ({ ...comment, replies: filterCommentsByAuthors(comment.replies, authorIds) }))
}

/**
 * 集計対象のメンバーが書いた進捗ログ・返信だけを残す。副担当など他の人のログが
 * 自分の報告に混ざらないようにするため。authorIds が空（デスクトップ版）なら絞らない。
 */
function filterNotesByAuthors(notes: ProgressNote[], authorIds: Set<string>): ProgressNote[] {
  if (authorIds.size === 0) return notes
  return notes
    .filter((note) => note.user_id != null && authorIds.has(note.user_id))
    .map((note) => ({ ...note, comments: filterCommentsByAuthors(note.comments, authorIds) }))
}

/** タスク一覧の表示順そのままに、各タスクの進捗ノート（コメント込み）とサブタスクを紐付ける */
function buildPerTaskReport(todos: Todo[], notes: ProgressNote[], subTasks: SubTask[]): TaskReportRow[] {
  return todos
    .filter((todo) => todo.status !== 'archived')
    .map((todo) => ({
      todo,
      notes: notes.filter((note) => note.todo_id === todo.id),
      subTasks: subTasks
        .filter((sub) => sub.todo_id === todo.id)
        .sort((a, b) => a.sort_order - b.sort_order)
    }))
}

export interface TaskReportCategoryGroup {
  category_name: string | null
  category_color: string | null
  rows: TaskReportRow[]
}

/** カテゴリごとに見出しでまとめる。初出順を保ち、未分類は最後に回す */
export function groupPerTaskReportByCategory(rows: TaskReportRow[]): TaskReportCategoryGroup[] {
  const groups = new Map<string, TaskReportCategoryGroup>()
  let uncategorized: TaskReportCategoryGroup | null = null

  for (const row of rows) {
    const key = row.todo.category_id
    if (!key) {
      if (!uncategorized) uncategorized = { category_name: '未分類', category_color: null, rows: [] }
      uncategorized.rows.push(row)
      continue
    }
    let group = groups.get(key)
    if (!group) {
      group = { category_name: row.todo.category_name, category_color: row.todo.category_color, rows: [] }
      groups.set(key, group)
    }
    group.rows.push(row)
  }

  const ordered = [...groups.values()]
  if (uncategorized) ordered.push(uncategorized)
  return ordered
}

/** 書いた人の名前。個人用（team が false）は自分しか書かないので出さない */
function authorLabel(name: string | null, team: boolean): string {
  return team ? name ?? '不明' : ''
}

function renderCommentThread(comments: ProgressNoteComment[], depth: number, team: boolean): string[] {
  const lines: string[] = []
  for (const comment of comments) {
    lines.push(...bodyLines(`↳ ${team ? `${authorLabel(comment.author_name, team)}: ` : ''}`, comment.body, '  '.repeat(depth)))
    lines.push(...renderCommentThread(comment.replies, depth + 1, team))
  }
  return lines
}

/** 担当・サブ担当をまとめて「担当: X（副: Y、Z）」の形にする。誰もいなければ null */
function formatAssignees(todo: Todo): string | null {
  const co = (todo.co_assignees ?? []).map((c) => c.display_name)
  if (!todo.assignee_name && co.length === 0) return null
  const main = todo.assignee_name ? `担当: ${todo.assignee_name}` : '担当: 未割り当て'
  return co.length > 0 ? `${main}（副: ${co.join('、')}）` : main
}

/** 集計結果を日報・週報に貼れる Markdown に変換する */
/** タスク別レポートの行をMarkdownに変換する（別ウィンドウのコピー機能でも使う） */
export function perTaskReportToMarkdown(rows: TaskReportRow[], team: boolean): string {
  const lines: string[] = []
  for (const group of groupPerTaskReportByCategory(rows)) {
    lines.push(`### ${group.category_name ?? '未分類'}`)
    for (const row of group.rows) {
      const due = row.todo.due_date ? `期限 ${row.todo.due_date.slice(0, 10)}` : '期限なし'
      const priority = row.todo.priority >= 4 ? `・${'!'.repeat(row.todo.priority - 3)}` : ''
      const assignees = formatAssignees(row.todo)
      lines.push(`#### ${row.todo.title}（${progressText(row.todo)}・${due}${priority}）`)
      if (assignees) lines.push(`- ${assignees}`)
      if (row.todo.memo) {
        lines.push(`> ${row.todo.memo.replace(/\r?\n/g, ' ')}`)
      }
      if (row.subTasks.length > 0) {
        for (const sub of row.subTasks) {
          const subDue = sub.due_date ? `期限 ${sub.due_date.slice(0, 10)}` : ''
          lines.push(`- [${sub.done ? 'x' : ' '}] ${sub.title}（${sub.done ? 100 : sub.progress}%${sub.status === 'on_hold' ? '・保留中' : ''}${subDue ? `・${subDue}` : ''}）`)
        }
      }
      if (row.notes.length === 0) {
        lines.push('- 進捗記録なし')
      } else {
        for (const note of row.notes) {
          lines.push(...bodyLines(`${`${formatDateTime(note.created_at)} ${authorLabel(note.author_name, team)}`.trim()}: `, note.body))
          lines.push(...renderCommentThread(note.comments, 1, team))
        }
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}

function digestToMarkdown(digest: ProgressDigest, perTaskReport: TaskReportRow[], team: boolean): string {
  const lines: string[] = [`# 進捗レポート ${digest.from} ～ ${digest.to}`, '']

  if (perTaskReport.length > 0) {
    lines.push('## タスク別レポート')
    lines.push(perTaskReportToMarkdown(perTaskReport, team))
  }

  for (const user of digest.users) {
    const taskChangeCount = user.task_changes?.length ?? 0
    lines.push(`## ${user.display_name}`)
    lines.push(
      `- 追加タスク: ${user.added_todos.length}件 / 完了タスク: ${user.completed_todos.length}件 / サブタスク: ${user.added_subtasks.length}件 / 変更: ${taskChangeCount}件 / 進捗ログ: ${user.notes.length}件 / コメント: ${user.comments.length}件 / 作業時間: ${formatMinutes(user.work_minutes)}（${user.work_log_count}回）`
    )
    lines.push('')

    if (user.added_todos.length > 0) {
      lines.push('### 追加したタスク')
      for (const todo of user.added_todos) {
        const category = todo.category_name ? `［${todo.category_name}］` : ''
        lines.push(`- [${STATUS_LABEL[todo.status]}] ${category}${todo.title}（${progressText(todo)}）`)
      }
      lines.push('')
    }

    if (user.completed_todos.length > 0) {
      lines.push('### 完了したタスク')
      for (const todo of user.completed_todos) {
        const category = todo.category_name ? `［${todo.category_name}］` : ''
        // 完了したあとにアーカイブしたものも、完了として出す
        lines.push(`- [${STATUS_LABEL[todo.status]}] ${category}${todo.title}（100%）`)
      }
      lines.push('')
    }

    if (user.added_subtasks.length > 0) {
      lines.push('### 追加したサブタスク')
      for (const sub of user.added_subtasks) {
        lines.push(`- ${sub.done ? '[x]' : '[ ]'} ${sub.todo_title} › ${sub.title}`)
      }
      lines.push('')
    }

    const activityGroups = buildTaskActivityGroups(user)
    if (activityGroups.length > 0) {
      lines.push('### タスク別の活動ログ')
      for (const group of activityGroups) {
        const category = group.category_name ? `［${group.category_name}］` : ''
        lines.push(`#### ${category}${group.todo_title}`)
        for (const event of group.events) {
          if (event.kind === 'change' && event.change) {
            lines.push(`- ${formatDateTime(event.created_at)} 変更: ${formatTaskChange(event.change)}`)
          } else if (event.note) {
            lines.push(...bodyLines(`${formatDateTime(event.created_at)} 進捗ログ: `, event.note.body))
          }
        }
      }
      lines.push('')
    }

    if (user.comments.length > 0) {
      lines.push('### コメント・返信')
      for (const comment of user.comments) {
        const label = comment.parent_comment_id ? '返信' : 'コメント'
        lines.push(...bodyLines(`${formatDateTime(comment.created_at)} ${label}［${comment.todo_title}］`, comment.body))
      }
      lines.push('')
    }
  }

  return lines.join('\n')
}

export function ProgressReportModal({ users, onClose, onShowToast, selfOnly = false, currentUser = null, includePrivate = true, visibleTodos, allTodos }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const backdrop = useBackdropClose(onClose)
  const today = new Date()
  const [from, setFrom] = useState(() => toDateInput(addDays(today, -6)))
  const [to, setTo] = useState(() => toDateInput(today))
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(users.filter((u) => u.is_active === 1).map((u) => u.id))
  )
  const [digest, setDigest] = useState<ProgressDigest | null>(null)
  const [includePersonal, setIncludePersonal] = useState(false)
  const canIncludeTeamPersonal = !selfOnly && currentUser?.role === 'admin'
  const allowedPersonalScope: ProgressDigestQuery['personalTaskScope'] = selfOnly ? 'own' : canIncludeTeamPersonal ? 'team' : undefined
  const canIncludePersonal = allowedPersonalScope !== undefined
  // 最後に集計した時刻（「集計し直す」を押したことが分かるように）
  const [digestAt, setDigestAt] = useState<Date | null>(null)
  const [taskNotes, setTaskNotes] = useState<ProgressNote[] | null>(null)
  const [taskSubTasks, setTaskSubTasks] = useState<SubTask[] | null>(null)
  const [loading, setLoading] = useState(false)
  const requestVersion = useRef(0)
  const reportReady = useRef(false)
  const lastQuery = useRef<ProgressDigestQuery | null>(null)
  // サーバー版の個人サマリーでは、自分のログがないタスクを既定で出さない
  const [showOnlyActiveTasks, setShowOnlyActiveTasks] = useState(() => selfOnly && currentUser != null)

  const loadDigest = useCallback(async (query: ProgressDigestQuery, background = false): Promise<void> => {
    const version = ++requestVersion.current
    reportReady.current = false
    // 同じ条件での同期中は表示位置を保つ。条件・公開範囲を変えた場合は以前の結果を引き継がない
    if (!background) {
      setDigest(null)
      setDigestAt(null)
      setTaskNotes(null)
      setTaskSubTasks(null)
    }
    setLoading(true)
    try {
      const [result, notes, subTasks] = await Promise.all([
        window.api.progressDigestGet(query),
        window.api.progressNoteGetByRange(query.from, query.to),
        window.api.subtaskGetAll()
      ])
      if (version !== requestVersion.current) return
      setDigest(result)
      setTaskNotes(notes)
      setTaskSubTasks(subTasks)
      setDigestAt(new Date())
      reportReady.current = true
    } catch (err) {
      if (version === requestVersion.current) onShowToast(err instanceof Error ? err.message : '進捗レポートの取得に失敗しました', 'error')
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }, [onShowToast])

  const fetchDigest = useCallback(async (include = includePersonal): Promise<void> => {
    if (from > to) {
      onShowToast('開始日は終了日以前にしてください', 'error')
      return
    }
    if (!selfOnly && selectedIds.size === 0) {
      onShowToast('メンバーを1人以上選択してください', 'error')
      return
    }
    const userIds = selfOnly ? (currentUser ? [currentUser.id] : undefined) : Array.from(selectedIds)
    const personalTaskScope = include ? allowedPersonalScope : undefined
    const query = { from, to, userIds, includePrivate, personalTaskScope }
    lastQuery.current = query
    await loadDigest(query)
  }, [from, to, selectedIds, selfOnly, currentUser, includePrivate, includePersonal, allowedPersonalScope, loadDigest, onShowToast])

  const togglePersonal = (checked: boolean): void => {
    setIncludePersonal(checked)
    if (from && to && from <= to && (selfOnly || selectedIds.size > 0)) {
      void fetchDigest(checked)
    } else if (lastQuery.current) {
      // 日付欄を編集中でも、切り替える前の結果を表示し続けない。
      const personalTaskScope = checked ? allowedPersonalScope : undefined
      const query = { ...lastQuery.current, personalTaskScope }
      lastQuery.current = query
      void loadDigest(query)
    }
  }

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      if ((scope === 'todo' || scope === 'user' || scope === 'progress' || scope === 'subtask') && lastQuery.current) void loadDigest(lastQuery.current, true)
    })
    return () => { unsubscribe(); requestVersion.current++; reportReady.current = false }
  }, [loadDigest])

  // 実際に集計したメンバー（digest.users）が書いたものだけをタスク別レポートに載せる
  const reportAuthorIds = useMemo(
    () => new Set((digest?.users ?? []).map((user) => user.user_id).filter((id): id is string => id != null)),
    [digest]
  )
  const authorFiltered = reportAuthorIds.size > 0
  const reportNotes = useMemo(() => filterNotesByAuthors(taskNotes ?? [], reportAuthorIds), [taskNotes, reportAuthorIds])
  // タスク別レポートは一覧の表示順。一覧で絞り込んでいても、集計したメンバーの担当タスク・書き込みのあるタスクは後ろに足す
  const reportTodos = useMemo(() => {
    if (!allTodos) return visibleTodos
    const visibleIds = new Set(visibleTodos.map((todo) => todo.id))
    // 個人用（利用者がいない）では、すべてが自分のタスク
    if (reportAuthorIds.size === 0) return [...visibleTodos, ...allTodos.filter((todo) => !visibleIds.has(todo.id) && todo.status !== 'archived')]
    const notedTodoIds = new Set(reportNotes.map((note) => note.todo_id))
    const relevant = (todo: Todo): boolean => (todo.assignee_id != null && reportAuthorIds.has(todo.assignee_id))
      || (todo.co_assignees ?? []).some((item) => reportAuthorIds.has(item.user_id))
      || notedTodoIds.has(todo.id)
    return [...visibleTodos.filter(relevant), ...allTodos.filter((todo) => !visibleIds.has(todo.id) && relevant(todo))]
  }, [allTodos, reportAuthorIds, reportNotes, visibleTodos])
  const reportIncludesPersonal = canIncludePersonal && includePersonal
  const inScope = (todo: Todo): boolean => !todo.legacy_excluded && (
    !todo.is_personal || (reportIncludesPersonal && (canIncludeTeamPersonal || (todo.personal_owner_id ?? null) === (currentUser?.id ?? null)))
  )
  const perTaskReport = buildPerTaskReport(reportTodos.filter(inScope), reportNotes, taskSubTasks ?? [])
  // 同期中・失敗時にも、共有を外したタスクを前回のメンバー別集計に残さない
  const allowed = !reportReady.current && allTodos && new Set(allTodos.filter(inScope).map((todo) => todo.id))
  const displayedUsers = allowed ? digest?.users.map((user) => {
    const visible = (entry: { todo_id: string }): boolean => allowed.has(entry.todo_id)
    return {
      ...user,
      added_todos: user.added_todos.filter((todo) => allowed.has(todo.id)),
      completed_todos: user.completed_todos.filter((todo) => allowed.has(todo.id)),
      added_subtasks: user.added_subtasks.filter(visible),
      task_changes: user.task_changes.filter(visible),
      notes: user.notes.filter(visible),
      comments: user.comments.filter(visible)
    }
  }) : digest?.users
  const displayedTaskReport = showOnlyActiveTasks ? perTaskReport.filter((row) => row.notes.length > 0) : perTaskReport

  const handleCopyMarkdown = useCallback(async (): Promise<void> => {
    if (!digest || !reportReady.current) return
    const version = requestVersion.current
    if (reportIncludesPersonal && !(await confirmAction('「自分だけ」のタスクを含むレポートをコピーします。週報などに貼り付ける前に、共有する内容を確認してください。', { confirmLabel: 'コピーする' }))) return
    if (version !== requestVersion.current || !reportReady.current) return
    try {
      await copyMarkdownToClipboard(digestToMarkdown(digest, displayedTaskReport, users.length > 0))
      onShowToast('Markdownをコピーしました')
    } catch {
      onShowToast('クリップボードへのコピーに失敗しました', 'error')
    }
  }, [digest, displayedTaskReport, reportIncludesPersonal, onShowToast])

  const handleOpenTaskReportWindow = useCallback(async (): Promise<void> => {
    if (!digest || !reportReady.current || reportIncludesPersonal) return
    try {
      // from/to（入力欄の現在値）ではなく digest.from/to（実際に集計した範囲）を使う。
      // 集計後に日付欄だけ変更して再集計せずにこのボタンを押した場合、
      // perTaskReport はまだ古い期間のデータのままなので、ラベルもそれに揃える。
      writeTaskReportSnapshot(currentUser?.id ?? null, {
        version: 1,
        from: digest.from,
        to: digest.to,
        showOnlyActiveTasks,
        generatedAt: new Date().toISOString(),
        rows: perTaskReport
      })
    } catch {
      onShowToast('レポートの保存に失敗しました', 'error')
      return
    }
    await window.api.windowOpenTaskReport()
  }, [digest, showOnlyActiveTasks, perTaskReport, reportIncludesPersonal, currentUser?.id, onShowToast])

  // 初回オープン時に直近7日・全員で自動集計する。
  useEffect(() => {
    void fetchDigest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const applyPreset = (days: number): void => {
    const end = new Date()
    setFrom(toDateInput(addDays(end, -(days - 1))))
    setTo(toDateInput(end))
  }

  const applyLastWeek = (): void => {
    // 週は月曜始まり（報告タブの「先週」と同じ）
    const now = new Date()
    const monday = addDays(now, -((now.getDay() + 6) % 7))
    setFrom(toDateInput(addDays(monday, -7)))
    setTo(toDateInput(addDays(monday, -1)))
  }

  const applyCalendarPreset = (period: 'month' | 'lastMonth' | 'year'): void => {
    const now = new Date()
    const year = now.getFullYear()
    const month = now.getMonth() - (period === 'lastMonth' ? 1 : 0)
    setFrom(toDateInput(new Date(year, period === 'year' ? 0 : month, 1)))
    setTo(toDateInput(new Date(year, period === 'year' ? 12 : month + 1, 0)))
  }

  const toggleMember = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allActiveIds = users.filter((u) => u.is_active === 1).map((u) => u.id)
  const allSelected = allActiveIds.length > 0 && allActiveIds.every((id) => selectedIds.has(id))

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'var(--backdrop)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100
      }}
      {...backdrop}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="進捗レポート" style={{
        background: 'var(--surface-overlay)', borderRadius: 12, padding: 28, width: 680,
        maxHeight: '88vh', overflowY: 'auto', overflowWrap: 'anywhere',
        boxShadow: 'var(--shadow-overlay)', border: '1px solid var(--slate-700)',
        display: 'flex', flexDirection: 'column', gap: 22
      }}>
        {/* 見出しはスクロールしても上に残す（長いレポートを読み進めても、閉じる・コピーを押せるように） */}
        <div style={{ position: 'sticky', top: -28, zIndex: 2, margin: '-28px -28px 0', padding: '18px 28px 12px', background: 'var(--surface-overlay)', borderBottom: '1px solid var(--slate-700)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <h2 style={{ fontSize: 'var(--font-title)', color: 'var(--slate-200)', margin: 0 }}>
            {selfOnly ? '自分の進捗レポート' : '進捗レポート'}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {digest && (
              <button disabled={!reportReady.current} onClick={() => void handleCopyMarkdown()} style={copyBtn}>
                <LineIcon name="copy" size="0.875rem" />
                {reportReady.current ? 'Markdownをコピー' : loading ? '更新中…' : '更新後にコピーできます'}
              </button>
            )}
            <button onClick={onClose} aria-label="閉じる" title="閉じる（Esc）" style={closeBtnStyle}><LineIcon name="close" /></button>
          </div>
        </div>

        {/* ─── 期間 ─── */}
        <section>
          <h3 style={sectionHead}>期間</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <PeriodInputs name="レポートの期間" range={{ from, to }} onChange={(range) => { setFrom(range.from); setTo(range.to) }} style={dateInputStyle} />
            <div style={{ display: 'flex', gap: 6, marginLeft: 4, flexWrap: 'wrap' }}>
              <button onClick={() => applyPreset(1)} style={presetBtn}>今日</button>
              <button onClick={() => applyPreset(7)} style={presetBtn}>7日間</button>
              <button onClick={() => applyPreset(30)} style={presetBtn}>30日間</button>
              <button onClick={applyLastWeek} style={presetBtn}>先週</button>
              <button onClick={() => applyCalendarPreset('lastMonth')} style={presetBtn}>先月</button>
              <button onClick={() => applyCalendarPreset('month')} style={presetBtn}>今月</button>
              <button onClick={() => applyCalendarPreset('year')} style={presetBtn}>今年</button>
            </div>
          </div>
        </section>

        {canIncludePersonal && (
          <label style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, color: 'var(--slate-300)', fontSize: 'var(--font-note)' }}>
            <input type="checkbox" checked={includePersonal} onChange={(event) => togglePersonal(event.target.checked)} />
            {selfOnly ? '自分だけのタスクも含める' : 'メンバーの「自分だけ」タスクも含める'}
            <span style={{ color: 'var(--text-subtle)' }}>このレポートの集計だけに反映します</span>
          </label>
        )}

        {/* ─── メンバー（個人サマリーでは非表示） ─── */}
        {!selfOnly && (
          <section>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={sectionHead}>メンバー（{selectedIds.size}人選択中）</h3>
              <button
                onClick={() => setSelectedIds(allSelected ? new Set() : new Set(allActiveIds))}
                style={linkBtn}
              >
                {allSelected ? '全解除' : '全員選択'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              {users.map((user) => {
                const selected = selectedIds.has(user.id)
                const inactive = user.is_active !== 1
                return (
                  <button
                    key={user.id}
                    onClick={() => toggleMember(user.id)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 7,
                      padding: '5px 12px', borderRadius: 99, cursor: 'pointer',
                      border: `1px solid ${selected ? user.color : 'var(--slate-700)'}`,
                      background: selected ? `color-mix(in srgb, ${user.color} 14.9%, transparent)` : 'var(--slate-900)',
                      color: selected ? 'var(--slate-200)' : 'var(--text-subtle)',
                      fontSize: 'var(--font-note)', opacity: inactive ? 0.6 : 1
                    }}
                  >
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: user.color, flexShrink: 0 }} />
                    {user.display_name}{inactive ? '（無効）' : ''}
                  </button>
                )
              })}
            </div>
          </section>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => void fetchDigest()} disabled={loading} style={primaryBtn}>
            {loading ? '集計中…' : digest ? '集計し直す' : '集計する'}
          </button>
          {digest && !loading && !reportReady.current && <span role="status" className="hakobi-head-text">更新できなかったため前回の集計を表示しています</span>}
          {digestAt && !loading && (
            <span role="status" style={{ alignSelf: 'center', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
              {digestAt.getHours()}:{String(digestAt.getMinutes()).padStart(2, '0')} に集計しました
            </span>
          )}
        </div>

        {/* ─── タスク別レポート ─── */}
        {digest && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={sectionHead} title="集計したメンバーのタスクを一覧の順に表示します">タスク別レポート</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-caption)', color: 'var(--slate-400)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={showOnlyActiveTasks}
                    onChange={(e) => setShowOnlyActiveTasks(e.target.checked)}
                    style={{ accentColor: 'var(--indigo-500)' }}
                  />
                  活動があったタスクのみ表示
                </label>
                {!reportIncludesPersonal && (
                  <button disabled={!reportReady.current} onClick={() => void handleOpenTaskReportWindow()} style={copyBtn}>
                    <LineIcon name="newWindow" size="0.875rem" />別ウィンドウで開く
                  </button>
                )}
              </div>
            </div>
            {authorFiltered && (
              <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>
                {selfOnly
                  ? '自分が書いた進捗ログ・返信だけを載せています（副担当など他の人のログは含みません）。'
                  : '選択したメンバーが書いた進捗ログ・返信だけを載せています。'}
              </div>
            )}
            {displayedTaskReport.length === 0 ? (
              <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }}>
                {showOnlyActiveTasks
                  ? selfOnly && authorFiltered
                    ? 'この期間に自分が書いた進捗ログがあるタスクはありません。'
                    : 'この期間に進捗記録があるタスクがありません。'
                  : '表示中のタスクがありません。'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {groupPerTaskReportByCategory(displayedTaskReport).map((group) => (
                  <div key={group.category_name ?? '未分類'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {group.category_color && (
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: group.category_color, flexShrink: 0 }} />
                      )}
                      <span style={groupLabel}>{group.category_name}</span>
                    </div>
                    {group.rows.map((row) => (
                      <TaskReportCard key={row.todo.id} row={row} team={users.length > 0} />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ─── 結果 ─── */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h3 style={sectionHead}>{users.length > 0 ? 'メンバー別の活動集計' : '活動集計'}</h3>
          {loading && !digest && (
            <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }}>読み込み中…</div>
          )}
          {digest && digest.users.length === 0 && (
            <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }}>対象メンバーがいません。</div>
          )}
          {displayedUsers?.map((user) => (
            <UserDigestCard key={user.user_id ?? user.display_name} user={user} />
          ))}
        </section>
      </div>
    </div>
  )
}

export function TaskReportCard({ row, team }: { row: TaskReportRow; team: boolean }): React.JSX.Element {
  const { todo, notes, subTasks } = row
  const assignees = formatAssignees(todo)
  const dueColor = todo.status === 'done' ? '' : getDueDateColor(todo.due_date)
  return (
    <div style={{ borderRadius: 8, background: 'var(--slate-900)', padding: '10px 12px', overflowWrap: 'anywhere' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)', fontWeight: 700 }}>{todo.title}</span>
        {todo.priority >= 4 && (
          <span style={{ fontSize: 'var(--font-caption)', color: todo.priority === 5 ? 'var(--red-500)' : 'var(--amber-500)', fontWeight: 700 }}>
            {'!'.repeat(todo.priority - 3)}
          </span>
        )}
        <span style={{ ...statBadge, marginLeft: 'auto' }}>{progressText(todo)}</span>
        <span style={{ ...statBadge, ...(dueColor ? { color: dueColor, borderColor: `color-mix(in srgb, ${dueColor} 37.6%, transparent)` } : {}) }}>
          {todo.due_date ? `期限 ${formatShortDate(todo.due_date)}` : '期限なし'}
        </span>
      </div>
      {assignees && (
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--blue-300)', marginTop: 4 }}>{assignees}</div>
      )}
      {todo.memo && (
        <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)', marginTop: 6, whiteSpace: 'pre-wrap' }}><LinkedText text={todo.memo} /></div>
      )}
      {subTasks.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 3 }}>
          {subTasks.map((sub) => (
            <div key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 'var(--font-caption)' }}>
              <span style={{ color: sub.done ? 'var(--green-500)' : 'var(--slate-600)', flexShrink: 0 }}>{sub.done ? '✓' : '○'}</span>
              <span style={{ color: sub.done ? 'var(--text-subtle)' : 'var(--slate-300)', textDecoration: sub.done ? 'line-through' : 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                {sub.title}
              </span>
              <span style={rowMeta}>{sub.done ? 100 : sub.progress}%{sub.status === 'on_hold' && <span style={{ color: 'var(--purple-300)' }}>・保留中</span>}{sub.due_date ? `・期限 ${formatShortDate(sub.due_date)}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {notes.length === 0 ? (
          <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>進捗記録なし</div>
        ) : (
          notes.map((note) => (
            <div key={note.id} style={{ background: 'var(--slate-800)', borderRadius: 8, padding: '7px 9px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginBottom: 3 }}>
                <span>{formatDateTime(note.created_at)}</span>
                {team && <span style={{ color: 'var(--blue-300)' }}>{authorLabel(note.author_name, team)}</span>}
              </div>
              <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', whiteSpace: 'pre-wrap' }}><LinkedText text={note.body} /></div>
              {note.comments.length > 0 && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <CommentThread comments={note.comments} depth={0} team={team} />
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

function CommentThread({ comments, depth, team }: { comments: ProgressNoteComment[]; depth: number; team: boolean }): React.JSX.Element {
  return (
    <>
      {comments.map((comment) => (
        <div key={comment.id} style={{ marginLeft: depth * 16, fontSize: 'var(--font-caption)', color: 'var(--slate-300)' }}>
          <span style={{ color: 'var(--violet-400)' }}>↳ {team && `${authorLabel(comment.author_name, team)}: `}</span>
          <LinkedText text={comment.body} />
          {comment.replies.length > 0 && <CommentThread comments={comment.replies} depth={depth + 1} team={team} />}
        </div>
      ))}
    </>
  )
}

function UserDigestCard({ user }: { user: ProgressDigestUser }): React.JSX.Element {
  const taskActivityGroups = buildTaskActivityGroups(user)
  const taskChangeCount = user.task_changes?.length ?? 0
  const hasActivity =
    user.added_todos.length > 0 ||
    user.completed_todos.length > 0 ||
    user.added_subtasks.length > 0 ||
    taskChangeCount > 0 ||
    user.notes.length > 0 ||
    user.comments.length > 0 ||
    user.work_minutes > 0

  return (
    <div style={{ borderRadius: 8, background: 'var(--slate-900)', padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ width: 12, height: 12, borderRadius: '50%', background: user.color, flexShrink: 0 }} />
        <span style={{ fontSize: 'var(--font-title)', color: 'var(--slate-200)', fontWeight: 700 }}>{user.display_name}</span>
        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
          <span style={statBadge} title="この期間に追加したタスクの数">追加 {user.added_todos.length}</span>
          <span style={statBadge}>完了 {user.completed_todos.length}</span>
          <span style={statBadge}>サブタスク {user.added_subtasks.length}</span>
          <span style={statBadge}>変更 {taskChangeCount}</span>
          <span style={statBadge}>進捗ログ {user.notes.length}</span>
          <span style={statBadge}>返信 {user.comments.length}</span>
          <span style={statBadge}>作業 {formatMinutes(user.work_minutes)}</span>
        </div>
      </div>

      {!hasActivity ? (
        <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', marginTop: 10 }}>この期間の活動はありません。</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>
          {user.added_todos.length > 0 && (
            <div>
              <div style={groupLabel}>追加したタスク</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {user.added_todos.map((todo) => (
                  <div key={todo.id} style={rowStyle}>
                    <span style={{ ...statusPill, background: `color-mix(in srgb, ${STATUS_COLOR[todo.status]} 14.9%, transparent)`, color: STATUS_COLOR[todo.status] }}>
                      {STATUS_LABEL[todo.status]}
                    </span>
                    {todo.category_name && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: todo.category_color ?? 'var(--slate-500)' }} />
                        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{todo.category_name}</span>
                      </span>
                    )}
                    <span style={rowTitle}>{todo.title}</span>
                    <span style={rowMeta}>{progressText(todo)}・{formatDateTime(todo.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {user.completed_todos.length > 0 && (
            <div>
              <div style={groupLabel}>完了したタスク</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {user.completed_todos.map((todo) => (
                  <div key={todo.id} style={rowStyle}>
                    <span style={{ ...statusPill, background: `color-mix(in srgb, ${STATUS_COLOR[todo.status]} 14.9%, transparent)`, color: STATUS_COLOR[todo.status] }}>
                      {STATUS_LABEL[todo.status]}
                    </span>
                    {todo.category_name && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: todo.category_color ?? 'var(--slate-500)' }} />
                        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{todo.category_name}</span>
                      </span>
                    )}
                    <span style={rowTitle}>{todo.title}</span>
                    <span style={rowMeta}>100%・{formatDateTime(todo.completed_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {user.added_subtasks.length > 0 && (
            <div>
              <div style={groupLabel}>追加したサブタスク</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {user.added_subtasks.map((sub) => (
                  <div key={sub.id} style={rowStyle}>
                    <span style={{ color: sub.done ? 'var(--green-500)' : 'var(--slate-600)', fontSize: 'var(--font-note)', flexShrink: 0 }}>
                      {sub.done ? '✓' : '○'}
                    </span>
                    <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', flexShrink: 0, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {sub.todo_title}
                    </span>
                    <span style={{ color: 'var(--text-subtle)', flexShrink: 0 }}>›</span>
                    <span style={rowTitle}>{sub.title}</span>
                    <span style={rowMeta}>{formatDateTime(sub.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {taskActivityGroups.length > 0 && (
            <div>
              <div style={groupLabel}>タスク別の活動ログ</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {taskActivityGroups.map((group) => (
                  <div key={group.todo_id} style={{ background: 'var(--slate-800)', borderRadius: 8, padding: '9px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6, flexWrap: 'wrap' }}>
                      {group.category_name && (
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: group.category_color ?? 'var(--slate-500)' }} />
                      )}
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--blue-300)', fontWeight: 700 }}>{group.todo_title}</span>
                      {group.category_name && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{group.category_name}</span>}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {group.events.map((event) => (
                        <div key={event.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 'var(--font-caption)', lineHeight: 1.45 }}>
                          <span style={{ color: 'var(--text-subtle)', flexShrink: 0 }}>{formatDateTime(event.created_at)}</span>
                          <span style={{ color: event.kind === 'change' ? 'var(--amber-400)' : 'var(--green-400)', flexShrink: 0 }}>
                            {event.kind === 'change' ? '変更' : '進捗'}
                          </span>
                          <span style={{ color: 'var(--slate-300)', whiteSpace: 'pre-wrap' }}>
                            {event.change ? formatTaskChange(event.change) : event.note?.body}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {user.comments.length > 0 && (
            <div>
              <div style={groupLabel}>コメント・返信</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {user.comments.map((comment) => (
                  <div key={comment.id} style={{ background: 'var(--slate-800)', borderRadius: 8, padding: '8px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 'var(--font-caption)', color: comment.parent_comment_id ? 'var(--violet-400)' : 'var(--sky-400)', fontWeight: 800 }}>
                        {comment.parent_comment_id ? '返信' : 'コメント'}
                      </span>
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--blue-300)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 360 }}>
                        {comment.todo_title}
                      </span>
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{formatDateTime(comment.created_at)}</span>
                    </div>
                    <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}><LinkedText text={comment.body} /></div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const sectionHead: React.CSSProperties = {
  fontSize: 'var(--font-control)', color: 'var(--slate-200)',
  fontWeight: 700, margin: 0
}

const closeBtnStyle: React.CSSProperties = {
  background: 'none', border: 'none', color: 'var(--text-subtle)',
  cursor: 'pointer', padding: 8
}

const primaryBtn: React.CSSProperties = {
  padding: '8px 18px', background: 'var(--blue-600)', border: 'none',
  borderRadius: 8, color: 'var(--on-fill-white)', cursor: 'pointer', fontSize: 'var(--font-control)',
  fontWeight: 'bold', whiteSpace: 'nowrap', alignSelf: 'flex-start'
}

const copyBtn: React.CSSProperties = { ...plainButtonStyle, display: 'inline-flex', alignItems: 'center', gap: 6 }

const presetBtn: React.CSSProperties = { ...plainButtonStyle, padding: '5px 10px', fontSize: 'var(--font-note)' }

const linkBtn: React.CSSProperties = {
  background: 'none', border: 'none', color: 'var(--indigo-400)',
  cursor: 'pointer', fontSize: 'var(--font-caption)', padding: 0
}

const dateInputStyle: React.CSSProperties = {
  padding: '6px 10px', background: 'var(--slate-900)', border: '1px solid var(--slate-700)',
  borderRadius: 7, color: 'var(--slate-200)', fontSize: 'var(--font-control)', outline: 'none', colorScheme: 'var(--native-scheme)'
}

const statBadge: React.CSSProperties = {
  fontSize: 'var(--font-caption)', color: 'var(--slate-300)', background: 'var(--slate-800)',
  border: '1px solid var(--slate-700)', borderRadius: 6, padding: '2px 8px', whiteSpace: 'nowrap'
}

const groupLabel: React.CSSProperties = {
  fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 700, marginBottom: 6
}

const rowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-note)'
}

const rowTitle: React.CSSProperties = {
  color: 'var(--slate-200)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0
}

const rowMeta: React.CSSProperties = {
  fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', whiteSpace: 'nowrap', flexShrink: 0
}

const statusPill: React.CSSProperties = {
  fontSize: 'var(--font-caption)', fontWeight: 700, padding: '1px 7px', borderRadius: 99, flexShrink: 0
}
