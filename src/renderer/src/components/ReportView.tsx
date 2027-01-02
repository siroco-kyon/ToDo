import { timerStopNotice } from '../lib/workLog'
import { LinkedText } from './LinkedText'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { copyMarkdownToClipboard, copyTextToClipboard } from '../lib/clipboard'
import { dateStamp, downloadCsv, toCsv } from '../lib/csv'
import { diffDaysFromToday, dueStateSuffix, formatShortDate as formatShortDateKey, getDueDateColor, isoToDateKey, toDateKey } from '../lib/dueDate'
import { MentionTextarea } from './MentionTextarea'
import { ProgressNoteHelpers, cleanProgressNote } from './ProgressNoteHelpers'
import { keepTyping, useComposerFocus } from '../hooks/useComposerFocus'
import { countPostponements } from '../lib/dueChanges'
import { periodProgress, shownProgress, type PeriodProgress } from '../lib/periodProgress'
import { behindDaysLabel, behindDaysOf, isBehindSchedule, isScheduleTracked, loadScheduleSettings } from '../lib/scheduleHealth'
import { ProgressNoteThread, discussionBadgeStyle } from './ProgressNoteThread'
import { ProgressSlider } from './ProgressSlider'
import { ReportSettingsPanel } from './ReportSettingsPanel'
import { tellUndone } from '../lib/recurrenceUndo'
import { guardedUndo, progressPatch, restoredStatus, scheduleMovedNote, subTaskUndo, undoTodoUpdate } from '../lib/undoTodo'
import { recurrenceDoneMessage } from '../lib/recurrence'
import { holdScheduleDraft } from '../lib/saveTodo'
import { changedScheduleText, latestScheduleText, scheduleOf, schedulePatchOf } from '../lib/scheduleNotice'
import { conflictMessage } from '../lib/ganttNotice'
import { isStepsCancelled } from '../lib/stepCompletion'
import type { MeetingGroup } from './MeetingMode'
import { useLeftMeetingNotes } from './LeftMeetingNotes'
import { ReportMeeting, initialMeetingView, type MeetingRecordRequest, type MeetingReturn, type MeetingView } from './ReportMeeting'
import type { MeetingOverview } from '../../../../server/src/shared/meetings'
import { useMeetingOverview } from '../hooks/useMeetingOverview'
import { useOffDays } from '../hooks/useOffDays'
import { useMeetingProgress } from '../hooks/useMeetingProgress'
import { getOnHoldInfo } from '../lib/onHold'
import {
  DEFAULT_REPORT_VIEW_SETTINGS,
  REPORT_SCOPE_OPTIONS,
  REPORT_STATUS_OPTIONS,
  loadReportViewSettings,
  saveReportViewSettings,
  statusesAreDefault,
  type ReportScope,
  type ReportStatusKey,
  type ReportSubTaskMode,
  type ReportViewSettings
} from '../lib/reportViewSettings'
import { itemPeriodText, repeatLabel } from '../lib/todoList'
import {
  digestListReport,
  groupSummaryText,
  itemCheckStatus,
  itemStatusText,
  MIN_PERIODS_FOR_RATE,
  rateText,
  splitListItems,
  type ListReportDigest,
  type RepeatGroupDigest
} from '../lib/todoListReport'
import type {
  Category,
  CreateSubTaskInput,
  CreateTodoInput,
  ProgressNote,
  ProgressNoteComment,
  PublicUser,
  SubTask,
  SubTaskCheckSummary,
  Todo,
  TodoChangeEntry,
  TodoReportActivity,
  TodoStatus,
  UpdateSubTaskInput,
  UpdateTodoInput
} from '../types'
import { dataInk } from '../lib/theme'
import { confirmAction } from '../lib/confirm'
import { useTodayKey } from '../hooks/useTodayKey'
import { pinHeld, useWritingHold } from '../hooks/useWritingHold'
import { useSessionDraft } from '../hooks/useSessionDraft'
import { DiscardDraft, DraftConflict } from './ProgressEditor'
import { useEditorFocus } from '../hooks/useEditorFocus'
import { DateInput, stopAtUnfinishedDate } from './DateInput'
import { mainButtonStyle } from '../lib/buttonStyles'
import { batchPendingScope, latestOwnNote } from '../lib/batchReport'
import { clearReportReturn, findReportRow, readReportReturn, type ReportReturn } from '../lib/reportReturn'
import { keepInPlace } from '../lib/taskOpener'
import { openOptionsOnKey } from '../lib/selectKeys'
import { ATTENTION_SECTIONS, attentionSectionOf, groupByAttention, missingInOtherSections, type AttentionSection } from '../lib/reportAttention'
import { readLocalCheckpoint, type LateOf } from '../lib/meetingChanges'
import { isAfterPeriodStart, isInPeriod, meetingPeriod, type ReportPeriod } from '../lib/meetingRange'
import { ReportAttentionRow, type AttentionRowView } from './ReportAttentionRow'
import { SettleButton } from './MeetingDiscussions'
import { BatchReport, canReopenBatch, type BatchReportRow } from './BatchReport'
import { AssigneeFilterPicker, moveBetweenRows } from './AssigneeFilterPicker'
import { HeaderPopover } from './HeaderPopover'
import { LineIcon } from './LineIcon'
import { PeriodPicker } from './PeriodPicker'
import { ViewHeader } from './ViewHeader'

// 定例ミーティング向けの「報告」タブ。
// 担当者ごとに、タスク・サブタスク・期限・進捗と、期間内の進捗ログ（返信込み）を全文で並べ、
// 報告が止まっているタスクを鮮度バッジで一目で分かるようにする。

interface Props {
  /** 画面表示中のタスク一覧（検索・カテゴリ・担当・レンズ適用済み） */
  todos: Todo[]
  subTasks: SubTask[]
  /** 表示設定のカテゴリの並び順と、小見出しの順に使う */
  categories: Category[]
  users: PublicUser[]
  currentUser: PublicUser | null
  /** 右のパネルで詳細を開く */
  onSelectTodo: (id: string) => void
  /** 全画面の詳細へ移る（定例モードは画面全体を覆うので、右のパネルが見えない） */
  onOpenTodoFull: (id: string) => void
  onUpdateTodo: (id: string, data: UpdateTodoInput) => Promise<Todo>
  /** 保存した直後のサブタスクを返す。ほかの行も一緒に変わって、元に戻しきれないときは null */
  onUpdateSubTask: (id: string, data: UpdateSubTaskInput) => Promise<SubTask | null>
  onCreateSubTask: (todoId: string, data: CreateSubTaskInput) => Promise<void>
  onShowToast: ShowToast
  /** タブの中の画面の切り替え（上の段のいちばん左に出す） */
  viewSwitch?: React.ReactNode
  /** タスク一覧の絞り込み（カテゴリ・検索）の表示。見出しの横に出す */
  listFilters?: React.ReactNode
  /** 定例モードで、決まったことをタスクにする */
  onCreateTodo?: (data: CreateTodoInput) => Promise<Todo>
  /** 開いたときに、この人の「報告なし」だけを出す（チームの数字から開いたとき。報告タブの担当の設定は書き換えない） */
  initialUnreportedAssigneeId?: string | null
  /** 「まとめて報告」の対象にするタスク（一覧の絞り込みをかけない。自分の担当だけを使う） */
  batchTodos?: Todo[]
  /** 定例の前日の通知から開いたとき。値が変わるたびに、直近7日の「まとめて報告」を開く */
  openBatchRequest?: number | null
  /** Ctrl+K の「記録」から開く、過去の定例のメモ。値が変わるたびに、定例モードの「過去の定例」で開く */
  openMeetingRecord?: MeetingRecordRequest | null
  /** 定例モードを出しているあいだ true にする（通知などから開いたタスクを、その裏のパネルに出さないため） */
  meetingOpenRef?: React.MutableRefObject<boolean>
}

type ShowToast = (message: string, type?: 'success' | 'error', action?: { label?: string; run: () => void; key?: string }) => void

interface DateRange {
  from: string
  to: string
}

const ORDER_LABEL: Record<ReportOrder, string> = { attention: '気になる順', assignee: '担当者順', category: 'カテゴリ順' }
const ORDER_TITLE: Record<ReportOrder, string> = {
  attention: '相談・期限超過・遅れ・報告なしの順に、1件を1行で並べます。行を押すと全文が開きます',
  assignee: '担当者ごとに、報告の全文を並べます',
  category: 'カテゴリごとに、報告の全文を並べます'
}
const SETTINGS_POPOVER_ID = 'report-view-settings'

type PeriodPreset = 'thisWeek' | 'lastWeek' | 'lastMonth' | '7' | '14' | '30' | 'custom'
/** 件数チップを押して絞り込む条件。myNeedsReport は「自分の未報告」の案内から使う */
type QuickFilter = 'all' | 'needsReport' | 'discussion' | 'onHold' | 'overdue' | 'behind' | 'postponed' | 'myNeedsReport'
type GroupMode = 'assignee' | 'category'
/** 画面の並び。気になる順でも、定例モード・Markdown・CSV は担当者順のまとまりを使う */
type ReportOrder = 'attention' | GroupMode
type AssigneeFilter = 'all' | 'mine' | 'mineWithSubTasks' | `user:${string}`
/** list: ToDoリスト（中の項目をチェックして使うタスク）。報告の有無では判定しない */
type Freshness = 'onHold' | 'fresh' | 'quiet' | 'stale' | 'none' | 'done' | 'notStarted' | 'later' | 'list'

interface ReportRow extends ChangeSummary {
  todo: Todo
  /** どのまとまり（担当・カテゴリ）に出すか。ふだんは todo と同じ。書いている途中は、書き始めたときの中身 */
  place: Todo
  subTasks: SubTask[]
  /** 期間内の進捗ログ（新しい順） */
  notes: ProgressNote[]
  lastReportAt: string | null
  lastMemoAt: string | null
  freshness: Freshness
  /** 人別の未報告は主担当だけに数える。報告した人の判定とは別。 */
  needsReport: boolean
  reportedInPeriod: boolean
  /** サブタスクごとの期間中の変化 */
  subTaskSummaries: Map<string, SubTaskChangeSummary>
  /** 未解決の「要相談」進捗ログ（期間に関係なく） */
  discussions: ProgressNote[]
  /** ToDoリストの繰り返しの項目ごとの、期間中の実施状況（項目のID → 状況） */
  checkSummaries: Map<string, SubTaskCheckSummary>
  /** 進捗が予定より遅れている日数（ガントの「遅れ」と同じ判定。遅れていない・判定しないときは null） */
  behind: { days: number; expectedProgress: number } | null
}

/** 期間中の進捗・期限の変化（タスク・サブタスク共通） */
interface ChangeSummary extends PeriodProgress {
  /** 期間中の期限の変更（古い順） */
  dueChanges: TodoChangeEntry[]
  /** 期間中に期限を後ろへずらした回数 */
  postponedCount: number
}

/** ある期間の進捗ログ・変更・ToDoリストの実施状況（タスクのID → 中身） */
interface PeriodSource {
  notesByTodo: Map<string, ProgressNote[]>
  changesByTodo: Map<string, TodoChangeEntry[]>
  checkSummariesByTodo: Map<string, Map<string, SubTaskCheckSummary>>
}

interface SubTaskChangeSummary extends ChangeSummary {
  addedInPeriod: boolean
}

interface ReportGroup {
  key: string
  label: string
  color: string | null
  isMe: boolean
  rows: ReportRow[]
}

/** 担当者の中のカテゴリ（カテゴリの中の担当者）の小見出し */
type SubGroupMode = 'category' | 'assignee'

interface ReportSubGroup {
  /** 畳んだ状態の保存キー（'category:<id>' / 'assignee:<id>'）。全員の同じ小見出しで共通 */
  key: string
  label: string
  color: string | null
  rows: ReportRow[]
}

/** この日数以上報告がなければ「止まっている」扱い（赤） */
const STALE_DAYS = 14

const PRESETS: Array<{ value: Exclude<PeriodPreset, 'custom'>; label: string; title: string }> = [
  { value: 'thisWeek', label: '今週', title: '今週の月曜日から今日まで' },
  { value: 'lastWeek', label: '先週', title: '先週の月曜日から日曜日まで' },
  { value: 'lastMonth', label: '先月', title: '先月の1日から末日まで' },
  { value: '7', label: '直近7日', title: '今日を含む直近7日間' },
  { value: '14', label: '直近14日', title: '今日を含む直近14日間' },
  { value: '30', label: '直近30日', title: '今日を含む直近30日間' }
]

const STORAGE_KEYS = {
  preset: 'report.periodPreset',
  groupMode: 'report.groupMode',
  onlyMine: 'report.onlyMine',
  assigneeFilter: 'report.assigneeFilter',
  excludeCoAssigned: 'report.excludeCoAssigned'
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


function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // localStorage が使えない環境では記憶しない
  }
}

function loadPreset(): Exclude<PeriodPreset, 'custom'> {
  const stored = readStorage(STORAGE_KEYS.preset)
  return PRESETS.some((preset) => preset.value === stored) ? stored as Exclude<PeriodPreset, 'custom'> : '7'
}

// タブを開いているあいだだけ覚えるもの（ほかの画面へ行って戻ったときに続きから見られるように）
const SESSION_KEYS = { quickFilter: 'report.quickFilter', view: 'report.view' }
const QUICK_FILTERS: readonly QuickFilter[] = ['all', 'needsReport', 'discussion', 'onHold', 'overdue', 'behind', 'postponed', 'myNeedsReport']

function loadSessionQuickFilter(): QuickFilter {
  try {
    const stored = window.sessionStorage.getItem(SESSION_KEYS.quickFilter)
    return QUICK_FILTERS.includes(stored as QuickFilter) ? stored as QuickFilter : 'all'
  } catch {
    return 'all'
  }
}

/** 全画面の詳細から戻ったときに、同じ所から続けるための様子 */
interface SessionView {
  scrollTop: number
  preset: PeriodPreset
  range: DateRange
  openRows: Array<[string, AttentionSection]>
  toggledSections: AttentionSection[]
  collapsedGroups: string[]
  batchOpen: boolean
  /** 定例モードを開いていたときの、その続き */
  meeting: MeetingReturn & { view: MeetingView } | null
}

// 続きから出すのは、報告タブから全画面の詳細へ移って戻ってきたときだけ（タブで開き直したときは先頭から。
// 以前は前回の位置で開き、題名や期間の選択が画面の外に隠れていた）
function loadReturningView(userId: string | null): (SessionView & { returning: ReportReturn }) | null {
  const returning = readReportReturn(userId)
  if (!returning) return null
  try {
    const view = JSON.parse(window.sessionStorage.getItem(SESSION_KEYS.view) ?? 'null') as SessionView | null
    // 前の版が覚えた形の違う値で、報告タブが開けなくなるのを防ぐ
    const readable = view != null
      && [view.openRows, view.toggledSections, view.collapsedGroups].every(Array.isArray) && view.openRows.every(Array.isArray)
      && (view.preset === 'custom' ? typeof view.range?.from === 'string' && typeof view.range.to === 'string' : PRESETS.some(({ value }) => value === view.preset))
    return readable ? { ...view, returning } : null
  } catch {
    return null
  }
}

/** 要相談の一覧から消えたもののうち、印が外れたもの（消された進捗ログ・見られなくなったタスクの分は除く） */
async function findSettled(gone: ProgressNote[]): Promise<ProgressNote[]> {
  const found = await Promise.all(gone.map((note) => window.api.progressNoteGetByTodo(note.todo_id)
    .then((notes) => notes.find((item) => item.id === note.id && item.needs_discussion !== 1) ?? null)
    // 確かめられなかったときは、書いている返信を消さないほうを選ぶ
    .catch(() => note)))
  return found.filter((note): note is ProgressNote => note != null)
}

/** 期間の日数（両端を含む） */
function rangeDays(range: DateRange): number {
  return Math.round((new Date(`${range.to}T00:00:00`).getTime() - new Date(`${range.from}T00:00:00`).getTime()) / 86400000) + 1
}

function loadAssigneeFilter(): AssigneeFilter {
  const stored = readStorage(STORAGE_KEYS.assigneeFilter)
  if (stored === 'all' || stored === 'mine' || stored === 'mineWithSubTasks') return stored
  if (stored?.startsWith('user:') && stored.length > 5) return stored as AssigneeFilter
  // 以前のチェックボックスの設定は、サブタスク担当を含む絞り込みとして引き継ぐ。
  return readStorage(STORAGE_KEYS.onlyMine) === '1' ? 'mineWithSubTasks' : 'all'
}

function presetRange(preset: Exclude<PeriodPreset, 'custom'>, todayKey: string): DateRange {
  const today = new Date(todayKey + 'T00:00:00')
  if (preset === 'thisWeek' || preset === 'lastWeek') {
    // 週は月曜始まり（ガントの週表示と同じ）
    const monday = new Date(today)
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
    if (preset === 'thisWeek') return { from: toDateKey(monday), to: toDateKey(today) }
    const lastMonday = new Date(monday)
    lastMonday.setDate(lastMonday.getDate() - 7)
    const lastSunday = new Date(monday)
    lastSunday.setDate(lastSunday.getDate() - 1)
    return { from: toDateKey(lastMonday), to: toDateKey(lastSunday) }
  }
  if (preset === 'lastMonth') {
    return {
      from: toDateKey(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
      to: toDateKey(new Date(today.getFullYear(), today.getMonth(), 0))
    }
  }
  const from = new Date(today)
  from.setDate(from.getDate() - (Number(preset) - 1))
  return { from: toDateKey(from), to: toDateKey(today) }
}

function matchesQuickFilter(row: ReportRow, filter: QuickFilter, currentUserId: string | null): boolean {
  switch (filter) {
    case 'all': return true
    case 'needsReport': return row.needsReport
    case 'discussion': return row.discussions.length > 0
    case 'onHold': return row.todo.status === 'on_hold'
    case 'overdue': return isOverdue(row.todo)
    case 'behind': return row.behind != null
    case 'postponed': return row.postponedCount > 0
    case 'myNeedsReport': return currentUserId != null && row.todo.assignee_id === currentUserId && needsReport(row.freshness)
  }
}

function formatShortDate(dateKey: string | null): string {
  return dateKey ? formatShortDateKey(dateKey) : '未設定'
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

function weekdayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.slice(0, 10).split('-').map(Number)
  return WEEKDAYS[new Date(y, m - 1, d).getDay()]
}

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`
}

/** CSV の日時の列。年がないと、Excel が開いた年の日付にしてしまう */
function formatDateTimeWithYear(iso: string): string {
  const [year, month, day] = isoToDateKey(iso).split('-')
  return `${year}/${month}/${day} ${formatDateTime(iso).split(' ')[1]}`
}

function formatDaysAgo(iso: string): string {
  const days = -diffDaysFromToday(isoToDateKey(iso))
  if (days <= 0) return '今日'
  if (days === 1) return '昨日'
  return `${days}日前`
}

function formatDueLabel(dueDate: string | null, status: TodoStatus): string | null {
  if (!dueDate || status === 'done') return null
  const diff = diffDaysFromToday(dueDate)
  if (diff < 0) return `${Math.abs(diff)}日超過`
  if (diff === 0) return '今日が期限'
  return `あと${diff}日`
}

function latestIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

function isInRange(dateKey: string, range: DateRange): boolean {
  return range.from <= dateKey && dateKey <= range.to
}

function getAuthorName(authorName: string | null): string {
  return authorName?.trim() || '自分'
}

function isMyTask(todo: Todo, subTasks: SubTask[], userId: string): boolean {
  return todo.assignee_id === userId
    || (todo.co_assignees ?? []).some((assignee) => assignee.user_id === userId)
    || subTasks.some((subTask) => subTask.assignee_id === userId)
}

function groupByTodo<T extends { todo_id: string }>(items: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const list = map.get(item.todo_id)
    if (list) list.push(item)
    else map.set(item.todo_id, [item])
  }
  return map
}

/** 進捗ログをタスクごとに、新しい順で */
function groupNotes(notes: ProgressNote[]): Map<string, ProgressNote[]> {
  const map = groupByTodo(notes)
  for (const list of map.values()) list.sort((a, b) => b.created_at.localeCompare(a.created_at))
  return map
}

/** ToDoリストの実施状況を、タスク → 項目の順に引けるようにする */
function groupCheckSummaries(summaries: SubTaskCheckSummary[]): Map<string, Map<string, SubTaskCheckSummary>> {
  const map = new Map<string, Map<string, SubTaskCheckSummary>>()
  for (const summary of summaries) {
    const byItem = map.get(summary.todo_id)
    if (byItem) byItem.set(summary.subtask_id, summary)
    else map.set(summary.todo_id, new Map([[summary.subtask_id, summary]]))
  }
  return map
}

function needsReport(freshness: Freshness): boolean {
  return freshness === 'quiet' || freshness === 'stale' || freshness === 'none'
}

function isOverdue(todo: Todo): boolean {
  return todo.status !== 'done' && todo.due_date != null && diffDaysFromToday(todo.due_date) < 0
}

function sectionOfRow(row: ReportRow): AttentionSection {
  return attentionSectionOf({
    status: row.todo.status,
    isList: Boolean(row.todo.list_mode),
    hasDate: Boolean(row.todo.start_date || row.todo.due_date),
    hasOpenDiscussion: row.discussions.length > 0,
    isOverdue: isOverdue(row.todo),
    isDueToday: Boolean(row.todo.due_date && diffDaysFromToday(row.todo.due_date) === 0),
    isBehind: row.behind != null,
    needsReport: row.needsReport,
    isNotStarted: row.freshness === 'notStarted'
  })
}

function buildRow(
  todo: Todo,
  subTasks: SubTask[],
  notes: ProgressNote[],
  activity: TodoReportActivity | undefined,
  range: ReportPeriod,
  changes: TodoChangeEntry[],
  discussions: ProgressNote[],
  checkSummaries: Map<string, SubTaskCheckSummary>,
  behind: ReportRow['behind'],
  primaryId: string | null
): ReportRow {
  const lastNoteAt = activity?.last_note_at ?? null
  const lastMemoAt = activity?.last_memo_at ?? null
  const lastReportAt = latestIso(lastNoteAt, lastMemoAt)
  // 最終更新だけでは、過去の期間を選んだときに期間中の更新を見落とすので、期間中の変更履歴も見る
  const memoUpdatedInPeriod = (lastMemoAt != null && isInPeriod(lastMemoAt, range))
    || changes.some((change) => change.subtask_id == null && change.field === 'memo')
  // 「報告あり」は担当（主・サブ）の書いた進捗ログで数える。リーダーなどほかの人の書き込みだけでは、本人が報告したことにしない。
  // 担当がいないタスク・デスクトップ版（書いた人の記録がない）は、すべての書き込みを数える
  const memberIds = new Set([todo.assignee_id, ...(todo.co_assignees ?? []).map((item) => item.user_id)].filter((id): id is string => Boolean(id)))
  const memberNotes = memberIds.size === 0 ? notes : notes.filter((note) => note.user_id == null || memberIds.has(note.user_id))

  let freshness: Freshness
  if (todo.status === 'done') {
    freshness = 'done'
  } else if (todo.list_mode) {
    // ToDoリストは日々の項目のチェックで回すもので、進捗ログでの報告は求めない
    freshness = 'list'
  } else if (todo.status === 'on_hold') {
    freshness = 'onHold'
  } else if (memberNotes.length > 0 || memoUpdatedInPeriod) {
    freshness = 'fresh'
  } else if (todo.status === 'not_started' && (
    !todo.start_date
    || todo.start_date.slice(0, 10) > range.to
    // 今日から始めるタスクは、まだ報告がなくて当然なので「報告なし」にしない
    || diffDaysFromToday(todo.start_date) >= 0
  )) {
    freshness = 'notStarted'
  } else if (isoToDateKey(todo.created_at) > range.to) {
    // 過去の期間を選んだとき、そのころまだなかったタスクに報告は求めない
    freshness = 'later'
  } else if (!lastReportAt) {
    freshness = 'none'
  } else if (-diffDaysFromToday(isoToDateKey(lastReportAt)) >= STALE_DAYS) {
    freshness = 'stale'
  } else {
    freshness = 'quiet'
  }

  const summary = summarizeChanges(changes.filter((change) => change.subtask_id == null), todo, todo.status === 'done', range)
  const subTaskSummaries = new Map(subTasks.map((subTask) => [subTask.id, {
    ...summarizeChanges(changes.filter((change) => change.subtask_id === subTask.id), subTask, subTask.done === 1, range),
    addedInPeriod: isInPeriod(subTask.created_at, range)
  }]))

  const missing = needsReport(freshness) && (primaryId == null || todo.assignee_id === primaryId)
  return { todo, place: todo, subTasks, notes, lastReportAt, lastMemoAt, freshness, needsReport: missing, reportedInPeriod: memberNotes.length > 0 || memoUpdatedInPeriod, ...summary, subTaskSummaries, discussions, checkSummaries, behind }
}

function summarizeChanges(changes: TodoChangeEntry[], item: { progress: number; completed_at: string | null }, done: boolean, range: ReportPeriod): ChangeSummary {
  // 期間が終わったあとに完了したものは、期間中の変化には数えない
  const completion = done && item.completed_at != null && isoToDateKey(item.completed_at) <= range.to
    ? { progress: item.progress, inPeriod: isInPeriod(item.completed_at, range) } : null
  const dueChanges = changes.filter((change) => change.field === 'due_date')
  const postponedCount = countPostponements(dueChanges)
  return { ...periodProgress(changes.filter((change) => change.field === 'progress'), completion), dueChanges, postponedCount }
}

function groupRows(rows: ReportRow[], mode: GroupMode, users: PublicUser[], currentUserId: string | null, selectedUserId: string | null = null): ReportGroup[] {
  const groups = new Map<string, ReportGroup>()
  for (const row of rows) {
    const { place } = row
    const key = mode === 'assignee' ? (selectedUserId ?? place.assignee_id ?? '') : (place.category_id ?? '')
    const selectedUser = selectedUserId == null ? undefined : users.find((user) => user.id === selectedUserId)
    let group = groups.get(key)
    if (!group) {
      group = mode === 'assignee'
        ? {
            key,
            label: selectedUser?.display_name ?? place.assignee_name ?? '未割り当て',
            color: selectedUser?.color ?? place.assignee_color,
            isMe: key !== '' && key === currentUserId,
            rows: []
          }
        : { key, label: place.category_name ?? '未分類', color: place.category_color, isMe: false, rows: [] }
      groups.set(key, group)
    }
    group.rows.push(row)
  }

  const ordered = [...groups.values()]
  if (mode === 'assignee') {
    // 担当者はユーザー一覧の順（毎回同じ順で読み上げられるように）。未割り当ては最後
    const userOrder = new Map(users.map((user, index) => [user.id, index]))
    const rank = (group: ReportGroup): number => group.key === '' ? Number.MAX_SAFE_INTEGER : userOrder.get(group.key) ?? users.length
    return ordered.sort((a, b) => rank(a) - rank(b))
  }
  // カテゴリは一覧での初出順。未分類は最後
  return [...ordered.filter((group) => group.key !== ''), ...ordered.filter((group) => group.key === '')]
}

/** 小見出しで分ける。並びは毎回同じになるよう、カテゴリはカテゴリ一覧の順、担当者はユーザー一覧の順（空は最後） */
function subGroupRows(rows: ReportRow[], mode: SubGroupMode, categories: Category[], users: PublicUser[]): ReportSubGroup[] {
  const subGroups = new Map<string, ReportSubGroup & { id: string }>()
  for (const row of rows) {
    const { place } = row
    const id = (mode === 'category' ? place.category_id : place.assignee_id) ?? ''
    const key = `${mode}:${id}`
    let subGroup = subGroups.get(key)
    if (!subGroup) {
      subGroup = mode === 'category'
        ? { key, id, label: place.category_name ?? '未分類', color: place.category_color, rows: [] }
        : { key, id, label: place.assignee_name ?? '未割り当て', color: place.assignee_color, rows: [] }
      subGroups.set(key, subGroup)
    }
    subGroup.rows.push(row)
  }
  const ids = mode === 'category' ? categories.map((category) => category.id) : users.map((user) => user.id)
  const order = new Map(ids.map((id, index) => [id, index]))
  const rank = (id: string): number => id === '' ? Number.MAX_SAFE_INTEGER : order.get(id) ?? ids.length
  return [...subGroups.values()]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map(({ key, label, color, rows: subRows }) => ({ key, label, color, rows: subRows }))
}

function subGroupKeyOf(todo: Todo, mode: SubGroupMode): string {
  return `${mode}:${(mode === 'category' ? todo.category_id : todo.assignee_id) ?? ''}`
}

// ─── 表示設定による絞り込み ─────────────────────────────────────

function isDoneInOrAfterPeriod(todo: Todo, range: ReportPeriod): boolean {
  return todo.completed_at != null && isAfterPeriodStart(todo.completed_at, range)
}

function matchesStatusSetting(todo: Todo, statuses: Record<ReportStatusKey, boolean>, range: ReportPeriod): boolean {
  switch (todo.status) {
    case 'archived': return false
    // 完了日が分からないものは期間前の完了として扱う（以前の「期間前に完了したタスクも表示」と同じ）
    case 'done': return isDoneInOrAfterPeriod(todo, range) ? statuses.doneInPeriod : statuses.doneBeforePeriod
    default: return statuses[todo.status]
  }
}

function matchesScopeSetting(row: ReportRow, scope: ReportScope, range: ReportPeriod): boolean {
  if (scope === 'all') return true
  const { todo } = row
  if (scope === 'scheduled') {
    const start = todo.start_date?.slice(0, 10) ?? null
    let end = todo.due_date?.slice(0, 10) ?? null
    if (todo.status === 'done') {
      if (todo.completed_at) end = isoToDateKey(todo.completed_at)
    } else if (end != null) {
      // 期限を過ぎてまだ終わっていないものは、今日まで続いているとみなす
      const today = toDateKey(new Date())
      if (end < today) end = today
    }
    return (start == null || start <= range.to) && (end == null || end >= range.from)
  }
  const inRange = (iso: string | null): boolean => iso != null && isInPeriod(iso, range)
  return row.reportedInPeriod
    || row.discussions.length > 0
    || [...row.checkSummaries.values()].some((summary) => summary.checked_in_range > 0)
    || row.progressStart !== null
    || row.dueChanges.length > 0
    || inRange(todo.completed_at)
    || inRange(todo.created_at)
    || row.subTasks.some((subTask) => {
      const summary = row.subTaskSummaries.get(subTask.id)
      return inRange(subTask.completed_at)
        || (summary != null && (summary.addedInPeriod || summary.progressStart !== null || summary.dueChanges.length > 0))
    })
}

/** サブタスクの見せ方に応じて、そのまま出すものと畳むものに分ける */
function splitSubTasks(subTasks: SubTask[], mode: ReportSubTaskMode, periodFrom: string): { visible: SubTask[]; folded: SubTask[]; foldedLabel: string } {
  if (mode === 'hide') {
    return { visible: [], folded: subTasks, foldedLabel: `サブタスク ${subTasks.length}件を表示` }
  }
  // 完了日が不明なものは隠さず、期間より前に完了したものだけを折りたたむ。
  const isFolded = mode === 'openOnly'
    ? (subTask: SubTask) => subTask.done === 1
    : (subTask: SubTask) => subTask.done === 1 && subTask.completed_at != null && isoToDateKey(subTask.completed_at) < periodFrom
  const folded = subTasks.filter(isFolded)
  return {
    visible: subTasks.filter((subTask) => !isFolded(subTask)),
    folded,
    foldedLabel: mode === 'openOnly' ? `完了済み ${folded.length}件` : `完了済み ${folded.length}件（期間前）`
  }
}

/** 名前を数件だけ並べ、残りは件数にする */
function namesText(names: string[], limit: number): string {
  return names.length <= limit ? names.join('、') : `${names.slice(0, limit).join('、')} ほか${names.length - limit}件`
}

/** 報告用の ToDoリストの要約（数え方は lib/todoListReport.ts） */
function digestRow(row: ReportRow, period: DateRange): ListReportDigest {
  return digestListReport(row.subTasks, row.checkSummaries, period)
}

/** 取りこぼした繰り返しの項目の表記。終わった回がなければ null */
function missedText(digest: ListReportDigest, limit: number): string | null {
  if (!digest.groups.some((group) => group.periods > 0)) return null
  return digest.missed.length > 0
    ? `取りこぼし: ${namesText(digest.missed.map(({ item, checked, periods }) => `${item.title} ${checked}/${periods}回`), limit)}`
    : '取りこぼしなし'
}

/** Markdown・CSV に出すサブタスク。「完了済みは畳む」では未完了だけ、「すべて畳む」では出さない */
function subTasksForExport(subTasks: SubTask[], mode: ReportSubTaskMode): SubTask[] {
  if (mode === 'hide') return []
  if (mode === 'openOnly') return subTasks.filter((subTask) => subTask.done !== 1)
  return subTasks
}

function freshnessText(row: ReportRow): string {
  switch (row.freshness) {
    case 'onHold':
      return getOnHoldInfo(row.todo.on_hold_since).durationLabel
    case 'fresh':
      return '期間内に報告あり'
    case 'quiet':
      // 担当でない人（リーダーなど）の書き込みだけがあるときは、そう書く（「最終報告」の日付と食い違って見えないように）
      return row.notes.length > 0 ? '担当者の報告なし（ほかの人の書き込みだけ）' : '期間内の報告なし'
    case 'stale':
      return row.lastReportAt ? `${formatDaysAgo(row.lastReportAt).replace('前', '')}報告なし` : '報告なし'
    case 'none':
      return 'まだ報告なし'
    case 'done':
      return '完了'
    case 'notStarted':
      return '未着手'
    case 'later':
      return '期間のあとに作成'
    case 'list':
      return 'ToDoリスト'
  }
}

function freshnessTone(freshness: Freshness): { color: string; background: string; border: string } {
  if (freshness === 'onHold') return { color: 'var(--purple-200)', background: 'var(--purple-950)', border: 'var(--purple-500)' }
  if (freshness === 'fresh') return { color: 'var(--green-300)', background: 'var(--green-950)', border: 'var(--green-800)' }
  if (freshness === 'quiet') return { color: 'var(--amber-200)', background: 'var(--yellow-950)', border: 'var(--yellow-700)' }
  if (freshness === 'stale' || freshness === 'none') return { color: 'var(--red-200)', background: 'var(--red-950)', border: 'var(--red-700)' }
  if (freshness === 'done') return { color: 'var(--green-200)', background: 'var(--slate-900)', border: 'var(--slate-700)' }
  if (freshness === 'list') return { color: 'var(--indigo-200)', background: 'var(--indigo-950)', border: 'var(--indigo-700)' }
  return { color: 'var(--slate-400)', background: 'var(--slate-900)', border: 'var(--slate-700)' }
}

/** 状態と鮮度をまとめた表記。完了・未着手は状態だけで意味が伝わるので重ねない */
function statusSummary(row: ReportRow, separator: string): string {
  const status = STATUS_LABEL[row.todo.status]
  // ToDoリストの実施状況は別の行に出す（一覧の「今回 3/5」は今の回だけの数で、期間の報告と紛らわしいため使わない）
  if (row.freshness === 'list') return 'ToDoリスト'
  if (row.freshness === 'done' || row.freshness === 'notStarted') return status
  return `${status}${separator}${freshnessText(row)}`
}

/** 期間中の進捗の変化。変更がなければ null */
function progressDeltaText(summary: ChangeSummary): string | null {
  if (summary.progressStart === null || summary.progressEnd === null) return null
  const delta = summary.progressEnd - summary.progressStart
  const sign = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : '±0'
  return `${summary.progressStart}% → ${summary.progressEnd}%（${sign}）`
}

function progressDeltaColor(summary: ChangeSummary): string {
  if (summary.progressStart === null || summary.progressEnd === null) return 'var(--text-subtle)'
  const delta = summary.progressEnd - summary.progressStart
  if (delta > 0) return 'var(--green-300)'
  if (delta < 0) return 'var(--red-300)'
  return 'var(--slate-400)'
}

/** 期間中の期限の変更。変更がなければ null */
function dueChangeText(summary: ChangeSummary): string | null {
  if (summary.dueChanges.length === 0) return null
  // 期間の始めと終わりの期限。終わりは今の期限ではなく、期間中の最後の変更の値
  // （過去の期間を選んだとき、その後の変更と混ぜないため）
  const first = summary.dueChanges[0].old_value
  const end = summary.dueChanges[summary.dueChanges.length - 1].new_value
  const reason = summary.dueChanges.some((change) => change.change_reason === 'dependency') ? '・依存関係で連動' : ''
  const route = `${formatShortDate(first)} → ${formatShortDate(end)}${reason}`
  if (summary.postponedCount > 0) return `延期${summary.postponedCount}回（${route}）`
  // 入れてから外した・変えてから戻したなど、期間の始めと同じ期限に戻っているなら出さない
  if ((first?.slice(0, 10) ?? null) === (end?.slice(0, 10) ?? null)) return null
  if (first && end && end.slice(0, 10) < first.slice(0, 10)) return `前倒し（${route}）`
  if (!first && end) return `期限を設定（${formatShortDate(end)}${reason}）`
  if (first && !end) return `期限を外した（${formatShortDate(first)} → なし）`
  return `期限を変更（${route}）`
}

/** サブタスクの期間中の変化（追加・進捗・期限）。何もなければ null */
function subTaskChangeText(summary: SubTaskChangeSummary | undefined): string | null {
  if (!summary) return null
  const parts: string[] = []
  if (summary.addedInPeriod) parts.push('期間中に追加')
  const delta = progressDeltaText(summary)
  if (delta) parts.push(`期間中 ${delta}`)
  const due = dueChangeText(summary)
  if (due) parts.push(due)
  return parts.length > 0 ? parts.join('・') : null
}

const todoProgress = (todo: Todo): number => shownProgress({ progress: todo.progress, done: todo.status === 'done' })
const subTaskProgress = (subTask: SubTask): number => shownProgress({ progress: subTask.progress, done: subTask.done === 1 })

function assigneeText(todo: Todo): string {
  const co = (todo.co_assignees ?? []).map((assignee) => assignee.display_name)
  const main = todo.assignee_name ?? '未割り当て'
  return co.length > 0 ? `${main}（副: ${co.join('、')}）` : main
}

// ─── 出力 ─────────────────────────────────────────────────────

function indentLines(text: string, indent: string): string[] {
  return text.split(/\r?\n/).map((line) => `${indent}${line}`)
}

function commentsToMarkdown(comments: ProgressNoteComment[], depth: number): string[] {
  const lines: string[] = []
  for (const comment of comments) {
    const indent = '  '.repeat(depth)
    const [first, ...rest] = comment.body.split(/\r?\n/)
    lines.push(`${indent}- ↳ ${formatDateTime(comment.created_at)} ${getAuthorName(comment.author_name)}: ${first}`)
    for (const line of rest) lines.push(`${indent}  ${line}`)
    lines.push(...commentsToMarkdown(comment.replies ?? [], depth + 1))
  }
  return lines
}

function noteToMarkdown(note: ProgressNote, indent: string, withTask: boolean): string[] {
  const [first, ...rest] = note.body.split(/\r?\n/)
  const flag = note.needs_discussion === 1 ? '【要相談】' : ''
  const task = withTask ? `［${note.todo_title}］` : ''
  const lines = [`${indent}- ${flag}${task}${formatDateTime(note.created_at)} ${getAuthorName(note.author_name)}: ${first}`]
  for (const line of rest) lines.push(`${indent}  ${line}`)
  lines.push(...commentsToMarkdown(note.comments ?? [], indent.length / 2 + 1))
  return lines
}

interface MarkdownOptions {
  /** 報告の期間（ToDoリストの「期間中に済んだやること」に使う） */
  period: DateRange
  mode: GroupMode
  multiUser: boolean
  /** 小見出しで分けるとき、その分け方と並べ方 */
  subGroupMode: SubGroupMode | null
  categories: Category[]
  users: PublicUser[]
  subTaskMode: ReportSubTaskMode
}

function rowToMarkdown(row: ReportRow, heading: string, options: MarkdownOptions): string[] {
  const { todo } = row
  // ToDoリストは進捗率と期限を使わない
  const lines = [todo.list_mode
    ? `${heading} ${todo.title}（${statusSummary(row, '・')}）`
    : `${heading} ${todo.title}（${todoProgress(todo)}%・${statusSummary(row, '・')}）`]
  if (todo.status === 'on_hold') {
    const hold = getOnHoldInfo(todo.on_hold_since)
    lines.push(`- 保留開始: ${hold.sinceLabel} / ${hold.durationLabel}`)
  }
  lines.push(todo.list_mode && !todo.due_date
    ? `- 期間: 開始 ${todo.start_date?.slice(0, 10) ?? '未設定'}・期限なし`
    : `- 期間: 開始 ${todo.start_date?.slice(0, 10) ?? '未設定'} / 期限 ${todo.due_date?.slice(0, 10) ?? '未設定'}`)
  const delta = todo.list_mode ? null : progressDeltaText(row)
  if (delta) lines.push(`- 期間中の進捗: ${delta}`)
  const dueChange = dueChangeText(row)
  if (dueChange) lines.push(`- 期限の変更: ${dueChange}`)
  // 小見出しで分かることは繰り返さない
  if (options.mode === 'assignee') {
    if (options.subGroupMode !== 'category') lines.push(`- カテゴリ: ${todo.category_name ?? '未分類'}`)
  } else if (options.multiUser) {
    lines.push(`- 担当: ${assigneeText(todo)}`)
  }
  if (row.lastReportAt) lines.push(`- 最終報告: ${formatDateTime(row.lastReportAt)}`)
  if (todo.memo.trim()) {
    lines.push('- メモ:')
    lines.push(...indentLines(todo.memo.trim(), '  '))
  }
  const subTasks = todo.list_mode ? [] : subTasksForExport(row.subTasks, options.subTaskMode)
  if (todo.list_mode) {
    // 繰り返しの項目は周期ごとに1行にまとめ、取りこぼしたものだけ名前を出す（全部並べると長くなりすぎるため）
    const digest = digestRow(row, options.period)
    for (const group of digest.groups) lines.push(`- ${group.label}の項目 ${group.itemCount}件: ${groupSummaryText(group)}`)
    const missed = missedText(digest, 3)
    if (missed) lines.push(`- ${missed}`)
    if (digest.open.length > 0 || digest.doneInPeriod.length > 0) {
      const parts: string[] = []
      if (digest.overdue.length > 0) parts.push(`期限切れ ${digest.overdue.length}件（${namesText(digest.overdue.map((item) => item.title), 3)}）`)
      parts.push(`まだ ${digest.open.length}件`)
      if (digest.doneInPeriod.length > 0) parts.push(`期間中に済んだ ${digest.doneInPeriod.length}件（${namesText(digest.doneInPeriod.map((item) => item.title), 5)}）`)
      lines.push(`- やること: ${parts.join('・')}`)
    }
  }
  if (subTasks.length > 0) {
    lines.push('- サブタスク:')
    for (const subTask of subTasks) {
      const meta = [
        subTask.assignee_name,
        subTask.due_date ? `期限 ${subTask.due_date.slice(0, 10)}` : null,
        `${subTaskProgress(subTask)}%`,
        subTask.status === 'on_hold' ? '保留中' : null
      ].filter(Boolean).join('・')
      const change = subTaskChangeText(row.subTaskSummaries.get(subTask.id))
      lines.push(`  - [${subTask.done ? 'x' : ' '}] ${subTask.title}（${meta}${change ? `・${change}` : ''}）`)
    }
  }
  if (row.notes.length === 0) {
    lines.push('- 進捗: この期間の記録なし')
  } else {
    lines.push('- 進捗:')
    for (const note of row.notes) lines.push(...noteToMarkdown(note, '  ', false))
  }
  lines.push('')
  return lines
}

function reportToMarkdown(groups: ReportGroup[], range: DateRange, options: MarkdownOptions): string {
  const lines: string[] = [`# 報告 ${range.from} ～ ${range.to}`, '']
  const discussions = groups.flatMap((group) => group.rows.flatMap((row) => row.discussions))
  if (discussions.length > 0) {
    lines.push(`## 要相談（${discussions.length}件）`, '')
    for (const note of discussions) lines.push(...noteToMarkdown(note, '', true))
    lines.push('')
  }
  for (const group of groups) {
    lines.push(`## ${group.label}（${group.rows.length}件）`, '')
    if (options.subGroupMode) {
      for (const subGroup of subGroupRows(group.rows, options.subGroupMode, options.categories, options.users)) {
        lines.push(`### ${subGroup.label}（${subGroup.rows.length}件）`, '')
        for (const row of subGroup.rows) lines.push(...rowToMarkdown(row, '####', options))
      }
    } else {
      for (const row of group.rows) lines.push(...rowToMarkdown(row, '###', options))
    }
  }
  return lines.join('\n')
}

function commentsToPlainText(comments: ProgressNoteComment[], depth: number): string[] {
  const lines: string[] = []
  for (const comment of comments) {
    lines.push(`${'  '.repeat(depth)}↳ ${formatDateTime(comment.created_at)} ${getAuthorName(comment.author_name)}: ${comment.body}`)
    lines.push(...commentsToPlainText(comment.replies ?? [], depth + 1))
  }
  return lines
}

function notesToPlainText(notes: ProgressNote[]): string {
  return notes
    .map((note) => [
      `${note.needs_discussion === 1 ? '【要相談】' : ''}${formatDateTime(note.created_at)} ${getAuthorName(note.author_name)}: ${note.body}`,
      ...commentsToPlainText(note.comments ?? [], 1)
    ].join('\n'))
    .join('\n\n')
}

/** CSV の「期間中の進捗」欄に入れる ToDoリストの実施状況（周期ごと） */
function listProgressText(row: ReportRow, period: DateRange): string {
  return digestRow(row, period).groups.map((group) => `${group.label}: ${groupSummaryText(group)}`).join(' / ')
}

function reportToCsv(groups: ReportGroup[], subTaskMode: ReportSubTaskMode, period: DateRange): string {
  const headers = ['担当', 'カテゴリ', 'タスク', 'サブタスク', '状態', '保留開始', '保留期間', '開始', '期限', '進捗(%)', '期間中の進捗', '期限の変更', '最終報告', '要相談', '期間内の進捗ログ', 'メモ']
  const rows: Array<Array<string | number | null>> = []
  for (const group of groups) {
    for (const row of group.rows) {
      const { todo } = row
      rows.push([
        assigneeText(todo),
        todo.category_name ?? '未分類',
        todo.title,
        '',
        statusSummary(row, ' / '),
        todo.status === 'on_hold' ? getOnHoldInfo(todo.on_hold_since).sinceLabel : '',
        todo.status === 'on_hold' ? getOnHoldInfo(todo.on_hold_since).durationLabel : '',
        todo.start_date?.slice(0, 10) ?? '',
        todo.due_date?.slice(0, 10) ?? '',
        todo.list_mode ? '' : todoProgress(todo),
        todo.list_mode ? listProgressText(row, period) : progressDeltaText(row) ?? '',
        dueChangeText(row) ?? '',
        row.lastReportAt ? formatDateTimeWithYear(row.lastReportAt) : '',
        row.discussions.length > 0 ? `${row.discussions.length}件` : '',
        notesToPlainText(row.notes),
        todo.memo.trim()
      ])
      if (todo.list_mode) {
        const items = splitListItems(row.subTasks, period)
        for (const item of [...items.repeat, ...items.open, ...items.doneInPeriod]) {
          rows.push([
            item.assignee_name ?? '',
            todo.category_name ?? '未分類',
            todo.title,
            item.title,
            item.recurrence
              ? `${repeatLabel(item) ?? ''} ${itemStatusText(itemCheckStatus(item, row.checkSummaries.get(item.id))) ?? '期間中の対象なし'}`
              : item.done ? '済み' : 'まだ',
            '', '',
            item.start_date?.slice(0, 10) ?? '',
            item.due_date?.slice(0, 10) ?? '',
            '', '', '', '', '', '',
            item.description.trim()
          ])
        }
        continue
      }
      for (const subTask of subTasksForExport(row.subTasks, subTaskMode)) {
        const summary = row.subTaskSummaries.get(subTask.id)
        rows.push([
          subTask.assignee_name ?? '',
          todo.category_name ?? '未分類',
          todo.title,
          subTask.title,
          `${STATUS_LABEL[subTask.status]}${summary?.addedInPeriod ? '（期間中に追加）' : ''}`,
          '',
          '',
          subTask.start_date?.slice(0, 10) ?? '',
          subTask.due_date?.slice(0, 10) ?? '',
          subTaskProgress(subTask),
          summary ? progressDeltaText(summary) ?? '' : '',
          summary ? dueChangeText(summary) ?? '' : '',
          '',
          '',
          '',
          subTask.description.trim()
        ])
      }
    }
  }
  return toCsv(headers, rows)
}

// ─── 画面 ─────────────────────────────────────────────────────

export function ReportView({ viewSwitch, todos: listedTodos, subTasks, categories, users, currentUser, onSelectTodo, onOpenTodoFull, onUpdateTodo, onUpdateSubTask, onCreateSubTask, onShowToast, listFilters, onCreateTodo, initialUnreportedAssigneeId = null, batchTodos, openBatchRequest = null, openMeetingRecord = null, meetingOpenRef }: Props): React.JSX.Element {
  const multiUser = users.length > 0
  const settingsUserId = currentUser?.id ?? null
  // 書いている途中のタスクは、ほかの人が担当やカテゴリを変えても、フォーカスが外へ移るまで今の場所に留める
  const [writing, listedTodosRef] = useWritingHold<Todo>('data-hold')
  listedTodosRef.current = listedTodos
  const writingId = writing?.item.id
  const todos = useMemo(
    () => pinHeld(listedTodos, writing, (batchTodos ?? listedTodos).find((todo) => todo.id === writingId)),
    [batchTodos, listedTodos, writing, writingId]
  )
  // リマインドの通知から「まとめて報告」を開くときは、続きではなく先頭から出す
  const [returningView] = useState(() => openBatchRequest != null || initialUnreportedAssigneeId ? null : loadReturningView(settingsUserId))
  useEffect(() => clearReportReturn(), [])
  const [preset, setPreset] = useState<PeriodPreset>(() => initialUnreportedAssigneeId ? '7' : returningView?.preset ?? loadPreset())
  const todayKey = useTodayKey()
  const [customRange, setRange] = useState<DateRange>(() => returningView?.range ?? { from: todayKey, to: todayKey })
  const range = useMemo(() => preset === 'custom' ? customRange : presetRange(preset, todayKey), [preset, customRange, todayKey])
  // 並びを選んだことがない人は「気になる順」で始める。選んだ人は、その並びのまま
  const [order, setOrder] = useState<ReportOrder>(() => {
    const stored = readStorage(STORAGE_KEYS.groupMode)
    return stored === 'category' || stored === 'assignee' ? stored : 'attention'
  })
  // 1行表示で開いている行と、開いたときの区分（書いている途中に行が別の見出しへ動かないように留める）
  const [openRows, setOpenRows] = useState<ReadonlyMap<string, AttentionSection>>(() => new Map(returningView?.openRows))
  const [toggledSections, setToggledSections] = useState<ReadonlySet<AttentionSection>>(() => new Set(returningView?.toggledSections))
  const [assigneeFilter, setAssigneeFilter] = useState<AssigneeFilter>(() => initialUnreportedAssigneeId ? `user:${initialUnreportedAssigneeId}` : loadAssigneeFilter())
  const [excludeCoAssigned, setExcludeCoAssigned] = useState(() => readStorage(STORAGE_KEYS.excludeCoAssigned) === '1')
  const [quickFilter, setQuickFilter] = useState<QuickFilter>(() => initialUnreportedAssigneeId ? 'needsReport' : loadSessionQuickFilter())
  // この画面を開いてから進捗ログを書いたタスク（「報告なし」で絞っていても、書いた直後は残す）
  const [reportedNowIds, setReportedNowIds] = useState<Set<string>>(() => new Set())
  const quickFilterFromTeamRef = useRef(initialUnreportedAssigneeId != null)
  useEffect(() => {
    // チームの数字から開いたときの「報告なし」はその場だけ。自分で選び直すまでは覚えない
    if (quickFilterFromTeamRef.current) {
      if (quickFilter === 'needsReport') return
      quickFilterFromTeamRef.current = false
    }
    try { window.sessionStorage.setItem(SESSION_KEYS.quickFilter, quickFilter) } catch { /* 覚えられなくても絞り込みはできる */ }
  }, [quickFilter])
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const lastScrollTopRef = useRef(0)
  // 本文の幅が狭いとき（1440px で一覧を出したとき・大きい文字）は、1行表示の列を減らす
  const [narrow, setNarrow] = useState(false)
  // 表示設定（カテゴリ・状態・対象・サブタスク・個別に隠したタスク・小見出し）。見ている人ごとに保存する
  const [settingsState, setSettingsState] = useState(() => ({ userId: settingsUserId, settings: loadReportViewSettings(settingsUserId) }))
  const settings = settingsState.userId === settingsUserId ? settingsState.settings : loadReportViewSettings(settingsUserId)
  const [batchOpen, setBatchOpen] = useState(openBatchRequest != null || returningView?.batchOpen === true)
  const batchSendingRef = useRef(false)
  const batchStartRef = useRef(returningView?.batchOpen ? returningView.returning.todoId : undefined)
  // 定例モード（担当者を1人ずつ大きく表示する）。全画面の詳細から戻ったときは、続きから開く
  const [meeting, setMeeting] = useState<{ returning: MeetingReturn | null; view: MeetingView; record?: MeetingRecordRequest } | null>(() => returningView?.meeting ? { returning: returningView.meeting, view: returningView.meeting.view } : null)
  const meetingOpen = meeting != null
  useLayoutEffect(() => {
    if (!meetingOpenRef) return
    // 「まとめて報告」を出しているあいだは、定例モードは隠れている
    meetingOpenRef.current = meetingOpen && !batchOpen
    return () => { meetingOpenRef.current = false }
  }, [batchOpen, meetingOpen, meetingOpenRef])
  const [meetingProgress, updateMeetingProgress, previousMemo] = useMeetingProgress(settingsUserId)
  const meetingOverview = useMeetingOverview(multiUser, meetingOpen)
  const leftMeetingNotes = useLeftMeetingNotes(settingsUserId, meetingOverview.overview, meetingOpen ? meetingProgress?.meetingId ?? null : null, onShowToast)
  // 折りたたんだ担当者（カテゴリ）の見出しキー。定例で話し終えた人を畳んでおける
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(returningView?.collapsedGroups))
  // 画面を離れるとき（DOM が消える前）に、位置と見ていた様子を覚える
  const sessionViewRef = useRef<Omit<SessionView, 'scrollTop' | 'meeting'> | null>(null)
  sessionViewRef.current = { preset, range, openRows: [...openRows], toggledSections: [...toggledSections], collapsedGroups: [...collapsedGroups], batchOpen }
  const meetingViewRef = useRef(initialMeetingView)
  meetingViewRef.current = meeting?.view ?? initialMeetingView
  useLayoutEffect(() => () => {
    const scrollTop = scrollContainerRef.current?.scrollTop ?? lastScrollTopRef.current
    // 定例モードで見ていた所。過去の定例を読んでいたときは、その記録（data-meeting-scroll に ID が入る）と、下に残っているページの両方
    const pages = Array.from(document.querySelectorAll<HTMLElement>('[data-meeting-scroll]'))
    const page = pages.find((element) => !element.dataset.meetingScroll)
    const past = pages.find((element) => element.dataset.meetingScroll)
    const meeting = page
      ? { scrollTop: page.scrollTop, history: past ? { id: past.dataset.meetingScroll!, scrollTop: past.scrollTop } : null, view: meetingViewRef.current }
      : null
    try { window.sessionStorage.setItem(SESSION_KEYS.view, JSON.stringify({ ...sessionViewRef.current, scrollTop, meeting })) } catch { /* 位置は覚えなくてもよい */ }
  }, [])
  const [notes, setNotes] = useState<ProgressNote[]>([])
  const [activity, setActivity] = useState<Map<string, TodoReportActivity>>(() => new Map())
  const [changes, setChanges] = useState<TodoChangeEntry[]>([])
  const [discussions, setDiscussions] = useState<ProgressNote[]>([])
  // 定例で相談済みにした要相談。見ていた行を消さずに「元に戻す」を出すため、定例を閉じるまで控える
  const [settledNotes, setSettledNotes] = useState<ReadonlyMap<string, ProgressNote>>(() => new Map())
  useEffect(() => { if (!meetingOpen) setSettledNotes((previous) => previous.size > 0 ? new Map() : previous) }, [meetingOpen])
  const settledTodoIds = useMemo(() => new Set([...settledNotes.values()].map((note) => note.todo_id)), [settledNotes])
  const [checkSummaries, setCheckSummaries] = useState<SubTaskCheckSummary[]>([])
  // 定例モードでは、前回の定例からの報告も落とさないように、報告タブの期間より前から読む（報告タブ自身の期間と件数は変えない）
  const personalPreviousAt = useMemo(() => multiUser || !meetingOpen ? null : readLocalCheckpoint(), [meetingOpen, multiUser])
  // 終わったあとも、始まったときの前回・宿題を使い続ける（終えた定例そのものが「前回」になるので）
  const meetingBasisRef = useRef<MeetingOverview | null>(null)
  const { overview } = meetingOverview
  if (!meetingOpen) meetingBasisRef.current = null
  else if (overview && (meetingProgress?.meetingId == null || meetingProgress.meetingId === overview.current?.id)) meetingBasisRef.current = overview
  const meetingBasis = meetingBasisRef.current ?? overview
  const previousMeetingAt = !meetingOpen ? null : multiUser ? (meetingBasis?.previous ? Date.parse(meetingBasis.previous.started_at) : null) : personalPreviousAt
  const widePeriod = useMemo(() => {
    const period = meetingPeriod(range, previousMeetingAt, todayKey)
    return period === range ? null : period
  }, [previousMeetingAt, range, todayKey])
  const [wideData, setWideData] = useState<{ from: string; to: string; notes: ProgressNote[]; changes: TodoChangeEntry[]; checkSummaries: SubTaskCheckSummary[] } | null>(null)
  const [loadedPreset, setLoadedPreset] = useState<PeriodPreset | null>(null)
  const [loadedRangeKey, setLoadedRangeKey] = useState('')
  const loaded = loadedRangeKey === `${range.from}|${range.to}`
  const keepRows = loaded || (preset !== 'custom' && loadedPreset === preset)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  // デスクトップ版には担当者がいないのでカテゴリ別に固定する
  const effectiveOrder: ReportOrder = !multiUser && order === 'assignee' ? 'category' : order
  const effectiveGroupMode: GroupMode = !multiUser || order === 'category' ? 'category' : 'assignee'
  const unavailableAssignee = assigneeFilter.startsWith('user:') && !users.some((user) => user.id === assigneeFilter.slice(5))
  // 定例モードで「全員分を出す」を押したら、閉じるまで担当と件数の絞り込みを外す（選んだ設定は変えない）
  const everyone = meeting?.view.everyone === true
  const effectiveAssigneeFilter = multiUser && currentUser != null && !unavailableAssignee && !everyone ? assigneeFilter : 'all'
  const selectedUserId = effectiveAssigneeFilter.startsWith('user:')
    ? effectiveAssigneeFilter.slice(5)
    : effectiveAssigneeFilter === 'all' ? null : currentUser!.id

  const wideFrom = widePeriod?.from ?? null
  const wideTo = widePeriod?.to ?? null
  const openDiscussionsRef = useRef({ meetingOpen, discussions, settledNotes })
  openDiscussionsRef.current = { meetingOpen, discussions, settledNotes }
  const load = useCallback(async (): Promise<void> => {
    if (range.from > range.to) return
    const requestId = ++requestIdRef.current
    setLoading(true)
    try {
      const [nextNotes, nextActivity, nextChanges, nextDiscussions, nextCheckSummaries, nextWide] = await Promise.all([
        window.api.progressNoteGetByRange(range.from, range.to),
        window.api.progressNoteGetLastActivity(),
        window.api.todoChangeGetByRange(range.from, range.to),
        window.api.progressNoteGetOpenDiscussions(),
        window.api.subtaskCheckSummaryGetByRange(range.from, range.to),
        wideFrom == null || wideTo == null ? null : Promise.all([
          window.api.progressNoteGetByRange(wideFrom, wideTo),
          window.api.todoChangeGetByRange(wideFrom, wideTo),
          window.api.subtaskCheckSummaryGetByRange(wideFrom, wideTo)
        ])
      ])
      if (requestId !== requestIdRef.current) return
      // 定例を開いているあいだに、ほかの人が印を外した相談も、書いている返信ごと残す
      const watched = openDiscussionsRef.current
      const settledByOthers = watched.meetingOpen
        ? await findSettled(watched.discussions.filter((note) => !watched.settledNotes.has(note.id) && !nextDiscussions.some((item) => item.id === note.id)))
        : []
      if (requestId !== requestIdRef.current) return
      if (settledByOthers.length > 0) setSettledNotes((previous) => new Map([...settledByOthers.map((note) => [note.id, note] as const), ...previous]))
      setWideData(wideFrom != null && wideTo != null && nextWide ? { from: wideFrom, to: wideTo, notes: nextWide[0], changes: nextWide[1], checkSummaries: nextWide[2] } : null)
      setNotes(nextNotes)
      setActivity(new Map(nextActivity.map((item) => [item.todo_id, item])))
      setChanges(nextChanges)
      setDiscussions(nextDiscussions)
      setCheckSummaries(nextCheckSummaries)
      setLoadError(null)
      setLoadedRangeKey(`${range.from}|${range.to}`)
      setLoadedPreset(preset)
    } catch (error) {
      if (requestId !== requestIdRef.current) return
      setLoadError(error instanceof Error ? error.message : '報告データを読み込めませんでした')
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [range.from, range.to, preset, wideFrom, wideTo])

  useEffect(() => {
    void load()
  }, [load])

  // 読み込んだ内容はこの時点で描かれているので、見ていた位置へ戻す。離れたときと本文の幅が違うことがある
  // （右のパネルを開いていたなど）ので、開いたタスクの行が元の高さに来るように合わせる
  const restoredRef = useRef(false)
  useEffect(() => {
    const scroller = scrollContainerRef.current
    if (!loaded || !returningView || !scroller || restoredRef.current) return
    restoredRef.current = true
    scroller.scrollTop = returningView.scrollTop
    lastScrollTopRef.current = scroller.scrollTop
    const { offset, viewportTop } = returningView.returning
    const row = findReportRow(scroller, returningView.returning)
    if (row && offset != null) {
      const bounds = scroller.getBoundingClientRect()
      const top = viewportTop == null ? bounds.top + offset
        : Math.max(bounds.top, Math.min(viewportTop, bounds.bottom - row.offsetHeight))
      keepInPlace(row, top)
    }
  }, [loaded, returningView])

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      // 'todo' はメモの変更（最終報告日時）を反映するために必要
      // まとめて投稿している間の自分の知らせでは取り直さない（終わったときに1回だけ取り直す）
      if ((scope === 'progress' && !batchSendingRef.current) || scope === 'todo') void load()
      // ToDoリストの項目のチェックは実施状況だけを取り直す
      if (scope === 'subtask' && range.from <= range.to) {
        void window.api.subtaskCheckSummaryGetByRange(range.from, range.to).then(setCheckSummaries).catch(() => { /* 次の読み込みで取り直す */ })
        if (wideFrom != null && wideTo != null) {
          void window.api.subtaskCheckSummaryGetByRange(wideFrom, wideTo)
            .then((next) => setWideData((previous) => previous?.from === wideFrom && previous.to === wideTo ? { ...previous, checkSummaries: next } : previous)).catch(() => { /* 次の読み込みで取り直す */ })
        }
      }
    })
    return () => unsubscribe()
  }, [load])

  const applyPreset = (value: Exclude<PeriodPreset, 'custom'>): void => {
    setPreset(value)
    writeStorage(STORAGE_KEYS.preset, value)
  }

  // 通知の件数と合うように直近7日で開く（選んである期間の設定は書き換えない）
  useEffect(() => {
    if (openBatchRequest == null) return
    setPreset('7')
    setBatchOpen(true)
  }, [openBatchRequest])
  useEffect(() => {
    if (!openMeetingRecord) return
    setBatchOpen(false)
    setMeeting((previous) => ({ ...(previous ?? { returning: null, view: initialMeetingView }), record: openMeetingRecord }))
  }, [openMeetingRecord])

  const changeOrder = (mode: ReportOrder): void => {
    setOrder(mode)
    writeStorage(STORAGE_KEYS.groupMode, mode)
  }

  const changeAssigneeFilter = (value: AssigneeFilter): void => {
    setAssigneeFilter(value)
    writeStorage(STORAGE_KEYS.assigneeFilter, value)
  }

  // ログインし直して別の人になったら、その人の表示設定に切り替える
  useEffect(() => {
    if (settingsState.userId !== settingsUserId) {
      setSettingsState({ userId: settingsUserId, settings: loadReportViewSettings(settingsUserId) })
    }
  }, [settingsState.userId, settingsUserId])

  const updateSettings = useCallback((update: (previous: ReportViewSettings) => ReportViewSettings): void => {
    setSettingsState((previous) => {
      const base = previous.userId === settingsUserId ? previous.settings : loadReportViewSettings(settingsUserId)
      const next = update(base)
      saveReportViewSettings(settingsUserId, next)
      return { userId: settingsUserId, settings: next }
    })
  }, [settingsUserId])

  const setTodoHidden = useCallback((todo: Todo, hidden: boolean): void => {
    updateSettings((previous) => ({
      ...previous,
      hiddenTodoIds: hidden
        ? [...previous.hiddenTodoIds.filter((id) => id !== todo.id), todo.id]
        : previous.hiddenTodoIds.filter((id) => id !== todo.id)
    }))
    if (hidden) {
      onShowToast(`「${todo.title}」を報告に出さないようにしました`, 'success', { label: '元に戻す', run: () => setTodoHidden(todo, false) })
    }
  }, [onShowToast, updateSettings])

  const toggleSubGroupCollapsed = (key: string): void => {
    updateSettings((previous) => ({
      ...previous,
      collapsedSubGroupKeys: previous.collapsedSubGroupKeys.includes(key)
        ? previous.collapsedSubGroupKeys.filter((item) => item !== key)
        : [...previous.collapsedSubGroupKeys, key]
    }))
  }

  // 返信を書いている途中に、ほかの人がその進捗ログを消しても、書き終えるまで残す
  const [writingNote, listedNotesRef] = useWritingHold<ProgressNote>('data-hold-note')
  const notesByTodo = useMemo(
    () => groupNotes(pinHeld(notes, writingNote, notes.find((note) => note.id === writingNote?.item.id))),
    [notes, writingNote]
  )

  const subTasksByTodo = useMemo(() => {
    const map = new Map<string, SubTask[]>()
    for (const subTask of subTasks) {
      const list = map.get(subTask.todo_id)
      if (list) list.push(subTask)
      else map.set(subTask.todo_id, [subTask])
    }
    for (const list of map.values()) list.sort((a, b) => a.sort_order - b.sort_order)
    return map
  }, [subTasks])

  const changesByTodo = useMemo(() => groupByTodo(changes), [changes])
  // 要相談の欄で返信を書いている途中に、ほかの人が印を外しても、書き終えるまで残す
  const [writingTopic, listedTopicsRef] = useWritingHold<ProgressNote>('data-hold-topic')
  listedTopicsRef.current = discussions
  const discussionsByTodo = useMemo(
    () => groupByTodo(pinHeld(discussions, writingTopic, [...discussions, ...notes].find((note) => note.id === writingTopic?.item.id))),
    [discussions, notes, writingTopic]
  )
  const checkSummariesByTodo = useMemo(() => groupCheckSummaries(checkSummaries), [checkSummaries])

  // 進捗の遅れ（ガントの表示設定の「遅れとみなす日数」「土日・祝日を数えない」に合わせる）
  const [scheduleSettings] = useState(loadScheduleSettings)
  const { names: holidayNames } = useOffDays(scheduleSettings.workingDaysOnly)
  const behindOf = useCallback((todo: Todo): ReportRow['behind'] => {
    // 期限を過ぎたものは「期限超過」で出すので、ここでは期限前のものだけ
    if (!isScheduleTracked(todo) || !todo.start_date || !todo.due_date) return null
    const bar = { startDate: todo.start_date.slice(0, 10), endDate: todo.due_date.slice(0, 10) }
    if (bar.endDate < bar.startDate || todayKey > bar.endDate) return null
    const { behindDays, expectedProgress } = behindDaysOf(todo.progress, bar, todayKey, { ...scheduleSettings, holidayNames })
    return isBehindSchedule(expectedProgress, todo.progress, behindDays, scheduleSettings.behindThresholdDays) ? { days: behindDays, expectedProgress } : null
  }, [holidayNames, scheduleSettings, todayKey])

  const hiddenTodoIdSet = useMemo(() => new Set(settings.hiddenTodoIds), [settings.hiddenTodoIds])
  const hiddenCategoryKeySet = useMemo(() => new Set(settings.hiddenCategoryKeys), [settings.hiddenCategoryKeys])

  const rowsIn = useCallback((period: ReportPeriod, source: PeriodSource, inMeeting: boolean): ReportRow[] => todos
    .filter((todo) => !hiddenTodoIdSet.has(todo.id))
    .filter((todo) => todo.id === writingId || !hiddenCategoryKeySet.has(todo.category_id ?? ''))
    // 既定では、期間より前に完了したタスクは隠す（期間中・期間後に完了したものは報告対象）。
    // 定例では、要相談が付いたままのものは完了した日に関係なく出す（「決めたいこと」に出続けるのに、話すページがなかった）
    .filter((todo) => todo.id === writingId || matchesStatusSetting(todo, settings.statuses, period)
      || (inMeeting && todo.status === 'done' && (discussionsByTodo.has(todo.id) || settledTodoIds.has(todo.id))))
    .filter((todo) => todo.id === writingId || selectedUserId == null || isMyTask(todo,
      effectiveAssigneeFilter === 'mineWithSubTasks' ? subTasksByTodo.get(todo.id) ?? [] : [], selectedUserId))
    .filter((todo) => todo.id === writingId || selectedUserId == null || !excludeCoAssigned || todo.assignee_id === selectedUserId)
    .map((todo) => buildRow(
      todo,
      subTasksByTodo.get(todo.id) ?? [],
      source.notesByTodo.get(todo.id) ?? [],
      activity.get(todo.id),
      period,
      source.changesByTodo.get(todo.id) ?? [],
      discussionsByTodo.get(todo.id) ?? [],
      source.checkSummariesByTodo.get(todo.id) ?? new Map(),
      behindOf(todo),
      selectedUserId
    ))
    .map((row) => writing && row.todo.id === writingId ? { ...row, place: writing.item } : row)
    .filter((row) => row.todo.id === writingId || matchesScopeSetting(row, settings.scope, period) || settledTodoIds.has(row.todo.id)),
  [activity, behindOf, discussionsByTodo, effectiveAssigneeFilter, excludeCoAssigned, hiddenCategoryKeySet, hiddenTodoIdSet, selectedUserId, settings.scope, settings.statuses, settledTodoIds, subTasksByTodo, todos, writing, writingId])
  const periodSource = useMemo<PeriodSource>(() => ({ notesByTodo, changesByTodo, checkSummariesByTodo }), [changesByTodo, checkSummariesByTodo, notesByTodo])
  const baseRows = useMemo(() => rowsIn(range, periodSource, false), [periodSource, range, rowsIn])
  // 定例モードで使う期間と中身。前から読んだ分がまだなければ（読めなかったときも）、報告タブと同じもの
  const wideReady = widePeriod != null && wideData?.from === widePeriod.from && wideData.to === widePeriod.to
  const meetingRange: ReportPeriod = wideReady ? widePeriod : range
  listedNotesRef.current = wideReady ? wideData!.notes : notes
  const meetingSource = useMemo<PeriodSource>(() => wideReady ? {
    notesByTodo: groupNotes(pinHeld(
      wideData!.notes.filter((note) => isAfterPeriodStart(note.created_at, widePeriod)), writingNote, wideData!.notes.find((note) => note.id === writingNote?.item.id)
    )),
    changesByTodo: groupByTodo(wideData!.changes.filter((change) => isAfterPeriodStart(change.created_at, widePeriod))),
    checkSummariesByTodo: groupCheckSummaries(wideData!.checkSummaries)
  } : periodSource, [periodSource, wideData, widePeriod, wideReady, writingNote])
  const meetingDataReady = (!multiUser || overview != null || meetingOverview.failed) && (widePeriod == null || wideReady || loadError != null)

  // 表示設定のカテゴリの選択肢。検索などで今は出ていないカテゴリも選べるよう、カテゴリ一覧のすべてを並べる（未分類は最後）
  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const todo of todos) {
      if (todo.status === 'archived') continue
      const key = todo.category_id ?? ''
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [
      ...categories.map((category) => ({ key: category.id, label: category.name, color: category.color, count: counts.get(category.id) ?? 0 })),
      { key: '', label: '未分類', color: null, count: counts.get('') ?? 0 }
    ]
  }, [categories, todos])

  const hiddenTodos = useMemo(() => todos.filter((todo) => hiddenTodoIdSet.has(todo.id)), [hiddenTodoIdSet, todos])
  const hiddenCategoryCount = categoryOptions.filter((option) => hiddenCategoryKeySet.has(option.key)).length

  const currentUserId = currentUser?.id ?? null
  // 自分の未報告の案内はサーバー版でログインしているときだけ
  const effectiveQuickFilter: QuickFilter = everyone || (quickFilter === 'myNeedsReport' && !(multiUser && currentUserId)) ? 'all' : quickFilter
  const pickRows = useCallback((source: ReportRow[]): ReportRow[] => source
    // 「報告なし」で絞っているあいだに書いたタスクは、すぐに消さず残す（書いた内容を確かめ・直せるように）
    .filter((row) => matchesQuickFilter(row, effectiveQuickFilter, currentUserId)
      || row.todo.id === writingId
      || (effectiveQuickFilter === 'discussion' && settledTodoIds.has(row.todo.id))
      || (reportedNowIds.has(row.todo.id) && (
        (effectiveQuickFilter === 'needsReport' && (selectedUserId == null || row.todo.assignee_id === selectedUserId))
        || (effectiveQuickFilter === 'myNeedsReport' && row.todo.assignee_id === currentUserId))))
    // 保留中だけを見るときは、保留が長いものから並べる
    .sort((a, b) => effectiveQuickFilter === 'onHold' ? (a.todo.on_hold_since ?? '9999').localeCompare(b.todo.on_hold_since ?? '9999') : 0),
  [currentUserId, effectiveQuickFilter, reportedNowIds, selectedUserId, settledTodoIds, writingId])
  const rows = useMemo(() => pickRows(baseRows), [baseRows, pickRows])
  const meetingRows = useMemo(() => meetingOpen ? pickRows(rowsIn(meetingRange, meetingSource, true)) : [], [meetingOpen, meetingRange, meetingSource, pickRows, rowsIn])

  const groups = useMemo(
    () => groupRows(rows, effectiveGroupMode, users, currentUser?.id ?? null, selectedUserId),
    [currentUser, effectiveGroupMode, rows, selectedUserId, users]
  )

  const attentionSections = useMemo(() => {
    if (effectiveOrder !== 'attention') return []
    // 件数のボタンで絞っているときは、理由ごとに分けず1つにまとめる
    if (effectiveQuickFilter !== 'all') return rows.length > 0 ? [{ key: 'filtered' as const, title: '', folded: false, rows }] : []
    return groupByAttention(rows, (row) => row.todo.id, sectionOfRow, openRows).map((section) => section.key === 'onHold'
      ? { ...section, rows: [...section.rows].sort((a, b) => (a.todo.on_hold_since ?? '9999').localeCompare(b.todo.on_hold_since ?? '9999')) }
      : section)
  }, [effectiveOrder, effectiveQuickFilter, openRows, rows])
  const missingElsewhere = useMemo(() => missingInOtherSections(attentionSections), [attentionSections])
  const toggleRow = (row: ReportRow): void => {
    setOpenRows((previous) => {
      const next = new Map(previous)
      if (!next.delete(row.todo.id)) next.set(row.todo.id, sectionOfRow(row))
      return next
    })
  }
  const toggleSection = (key: AttentionSection): void => {
    setToggledSections((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  // 担当者別ではカテゴリ、カテゴリ別では担当者で小見出しを作る。カテゴリ別で一人に絞っているときは分けても同じなので分けない
  const subGroupMode: SubGroupMode | null = !settings.splitSubGroups
    ? null
    : effectiveGroupMode === 'assignee'
      ? 'category'
      : multiUser && selectedUserId == null ? 'assignee' : null
  const collapsedSubGroupSet = useMemo(() => new Set(settings.collapsedSubGroupKeys), [settings.collapsedSubGroupKeys])
  const visibleSubGroupKeys = useMemo(
    () => subGroupMode ? [...new Set(rows.map((row) => subGroupKeyOf(row.place, subGroupMode)))] : [],
    [rows, subGroupMode]
  )
  const anySubGroupCollapsed = visibleSubGroupKeys.some((key) => collapsedSubGroupSet.has(key))
  const toggleAllSubGroups = (): void => {
    updateSettings((previous) => ({
      ...previous,
      collapsedSubGroupKeys: anySubGroupCollapsed
        ? previous.collapsedSubGroupKeys.filter((key) => !visibleSubGroupKeys.includes(key))
        : [...new Set([...previous.collapsedSubGroupKeys, ...visibleSubGroupKeys])]
    }))
  }

  // 既定と違う表示設定。見出しの近くに出して、隠れているものがあると分かるようにする
  const settingsChips: Array<{ key: string; label: string; clear: () => void }> = [
    ...(hiddenCategoryCount > 0 ? [{ key: 'category', label: `カテゴリ ${hiddenCategoryCount}件を非表示`, clear: () => updateSettings((previous) => ({ ...previous, hiddenCategoryKeys: [] })) }] : []),
    ...(!statusesAreDefault(settings.statuses) ? [{
      key: 'status',
      label: `状態: ${REPORT_STATUS_OPTIONS.filter((option) => settings.statuses[option.key]).map((option) => option.label).join('・') || 'なし'}`,
      clear: () => updateSettings((previous) => ({ ...previous, statuses: { ...DEFAULT_REPORT_VIEW_SETTINGS.statuses } }))
    }] : []),
    ...(settings.scope !== 'all' ? [{
      key: 'scope',
      label: REPORT_SCOPE_OPTIONS.find((option) => option.value === settings.scope)?.label ?? '',
      clear: () => updateSettings((previous) => ({ ...previous, scope: 'all' }))
    }] : [])
  ]

  // 件数は絞り込みチップを押す前の対象から数える（押しても他のチップの件数が変わらないように）
  const countOf = (filter: QuickFilter): number => baseRows.filter((row) => matchesQuickFilter(row, filter, currentUserId)).length
  const reportedCount = baseRows.filter((row) => row.reportedInPeriod).length
  const noteCount = baseRows.reduce((sum, row) => sum + row.notes.length, 0)
  const myNeedsReportCount = multiUser && currentUserId ? countOf('myNeedsReport') : 0
  const myTaskCount = multiUser && currentUserId ? baseRows.filter((row) => row.todo.assignee_id === currentUserId).length : 0
  // まとめて報告は、報告の担当・検索・カテゴリの選び方に関係なく、主担当の未報告を数える。副担当は「報告済みも出す」で開く（「隠す」にしたものは除く）。
  // 今日を含まない期間では、今から書いてもその期間の報告にならないので出さない
  const canBatch = multiUser && currentUserId != null && (batchOpen || isInRange(todayKey, range))
  const showingBatch = Boolean(batchOpen && currentUserId && canBatch)
  useEffect(() => {
    const element = scrollContainerRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const update = (): void => {
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      // 文字の大きさで割った幅（100% のときの幅に直す）で決める
      setNarrow(element.clientWidth / (rootFont / 16) < 1100)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [showingBatch])
  const batchRows = useMemo<BatchReportRow[]>(() => {
    if (!canBatch || currentUserId == null) return []
    const rank = (row: BatchReportRow): number => row.overdue ? 0 : row.lateReasons.length > 0 ? 1 : 2
    return (batchTodos ?? todos)
      .filter((todo) => !todo.list_mode && isMyTask(todo, [], currentUserId) && !hiddenTodoIdSet.has(todo.id) && !hiddenCategoryKeySet.has(todo.category_id ?? ''))
      .map((todo) => {
        const row = buildRow(todo, subTasksByTodo.get(todo.id) ?? [], notesByTodo.get(todo.id) ?? [], activity.get(todo.id), range, changesByTodo.get(todo.id) ?? [], [], new Map(), behindOf(todo), currentUserId)
        const memberIds = new Set([todo.assignee_id, ...(todo.co_assignees ?? []).map((item) => item.user_id)])
        const others = row.notes.find((note) => note.user_id != null && note.user_id !== currentUserId && memberIds.has(note.user_id))
        const overdue = isOverdue(todo)
        return {
          todo,
          subTasks: row.subTasks,
          pending: row.needsReport,
          extra: row.freshness === 'fresh' || (todo.assignee_id !== currentUserId && needsReport(row.freshness)),
          overdue,
          lateReasons: overdue ? [`${-diffDaysFromToday(todo.due_date!)}日超過`] : row.behind ? [behindDaysLabel(row.behind.days)] : [],
          dueText: todo.due_date ? `期限 ${formatShortDate(todo.due_date)}` : '期限なし',
          dueColor: todo.status === 'done' ? undefined : getDueDateColor(todo.due_date) || undefined,
          isCoAssignee: todo.assignee_id !== currentUserId,
          othersReport: others ? `${getAuthorName(others.author_name)}さんが ${formatDateTime(others.created_at)} に報告しました` : null,
          ownReportAt: latestOwnNote(row.notes, currentUserId)?.created_at ?? null
        }
      })
      .sort((a, b) => rank(a) - rank(b))
  }, [activity, batchTodos, behindOf, canBatch, changesByTodo, currentUserId, hiddenCategoryKeySet, hiddenTodoIdSet, notesByTodo, range, subTasksByTodo, todos])
  // 「報告なし」など各ボタンが数えている一覧と同じ範囲で比べる。別の件数ボタンを押しても母数は変えない。
  const { total: batchPendingCount, outside: batchOutside } = useMemo(() => batchPendingScope(batchRows, baseRows), [batchRows, baseRows])
  const batchScopeNote = batchOutside > 0
    ? batchOutside === batchPendingCount ? '（すべて一覧の外）' : `（うち${batchOutside}件は一覧の外）`
    : ''
  const reminderCount = canBatch ? batchPendingCount : myNeedsReportCount
  const canReopen = canBatch && currentUserId != null && canReopenBatch(batchRows, currentUserId)
  const quickFilterChips: Array<{ value: QuickFilter; label: string; count: number; color: string; title: string }> = [
    { value: 'all', label: 'すべて', count: baseRows.length, color: 'var(--slate-300)', title: '絞り込まずに表示' },
    { value: 'needsReport', label: '報告なし', count: countOf('needsReport'), color: 'var(--amber-200)', title: multiUser ? '進行中、または開始日を過ぎた未着手で、主担当・副担当の進捗ログもメモの更新もないタスクです。担当で絞ると主担当の分だけ、すべてでは各タスクを1回数えます' : '進行中、または開始日を過ぎた未着手で、期間中に進捗ログもメモの更新もないタスクです' },
    { value: 'discussion', label: '要相談', count: countOf('discussion'), color: 'var(--c-d6b38a)', title: '「要相談」が付いた進捗ログがあるタスク（期間に関係なく）' },
    { value: 'onHold', label: '保留中', count: countOf('onHold'), color: 'var(--purple-300)', title: '保留中のタスク（保留が長い順）' },
    { value: 'overdue', label: '期限超過', count: countOf('overdue'), color: 'var(--red-300)', title: '期限を過ぎて完了していないタスク' },
    { value: 'behind', label: '進捗の遅れ', count: countOf('behind'), color: 'var(--amber-200)', title: `期限前だが、今日時点の予定の進捗より${scheduleSettings.behindThresholdDays}日分以上、または半分以上遅れているタスク（ガントの「遅れ」と同じ判定）` },
    { value: 'postponed', label: '期間中に延期', count: countOf('postponed'), color: 'var(--amber-200)', title: 'この期間に期限を後ろへずらしたタスク' }
  ]
  const toggleGroupCollapsed = (key: string): void => {
    setCollapsedGroups((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const groupDomId = (key: string): string => `report-group-${effectiveGroupMode}-${key || 'none'}`
  const jumpToGroup = (key: string): void => {
    setCollapsedGroups((previous) => {
      if (!previous.has(key)) return previous
      const next = new Set(previous)
      next.delete(key)
      return next
    })
    // スクロールに合わせてフォーカスも移す（キーボードで続けて、その担当者の欄の中を Tab で進めるように）
    window.requestAnimationFrame(() => {
      const section = document.getElementById(groupDomId(key))
      if (!section) return
      section.scrollIntoView({ behavior: 'smooth', block: 'start' })
      section.focus({ preventScroll: true })
    })
  }

  const canModifyNote = useCallback(
    (note: ProgressNote): boolean => currentUser == null || note.user_id === currentUser.id,
    [currentUser]
  )

  // 期間内の一覧と「要相談」一覧の両方に同じ進捗ログが載りうるので、両方を差し替える
  const patchNote = useCallback((updated: ProgressNote): void => {
    setNotes((previous) => previous.map((note) => note.id === updated.id ? updated : note))
    setWideData((previous) => previous && { ...previous, notes: previous.notes.map((note) => note.id === updated.id ? updated : note) })
    setSettledNotes((previous) => previous.has(updated.id) ? new Map(previous).set(updated.id, updated) : previous)
    setDiscussions((previous) => {
      const others = previous.filter((note) => note.id !== updated.id)
      if (updated.needs_discussion !== 1) return others
      return [...others, updated].sort((a, b) => b.created_at.localeCompare(a.created_at))
    })
  }, [])

  const createNote = useCallback(async (todo: Todo, body: string, needsDiscussion: boolean, requestId?: string): Promise<boolean> => {
    const trimmed = body.trim()
    if (!trimmed) return false
    try {
      const note = await window.api.progressNoteCreate(todo.id, trimmed, { needsDiscussion, requestId })
      // 応答が途切れて届いていた1件が返ってきたときも、いま選んだ「要相談」に合わせる（そのあと相談済みになった分は戻さない）
      if (Boolean(note.needs_discussion) !== needsDiscussion && !note.resolved_at) await window.api.progressNoteSetNeedsDiscussion(note.id, needsDiscussion)
      setReportedNowIds((previous) => new Set(previous).add(todo.id))
      await load()
      onShowToast('進捗ログを投稿しました')
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを投稿できませんでした', 'error')
      return false
    }
  }, [load, onShowToast])

  const updateNote = useCallback(async (noteId: string, body: string): Promise<boolean> => {
    try {
      patchNote(await window.api.progressNoteUpdate(noteId, body.trim()))
      onShowToast('進捗ログを更新しました')
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを更新できませんでした', 'error')
      return false
    }
  }, [onShowToast, patchNote])

  const deleteNote = useCallback(async (noteId: string): Promise<void> => {
    if (!(await confirmAction('この進捗ログを削除しますか？\n付いている返信も一緒に削除されます。元に戻せません。', { confirmLabel: '削除する', danger: true }))) return
    try {
      await window.api.progressNoteDelete(noteId)
      // 最終報告日時が変わることがあるので取り直す
      await load()
      onShowToast('進捗ログを削除しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを削除できませんでした', 'error')
    }
  }, [load, onShowToast])

  // 送信中のリアクション（対象と絵文字）。連打で toggle が交錯しないようガードする
  const pendingReactionsRef = useRef<Set<string>>(new Set())

  const toggleReaction = useCallback(async (
    id: string,
    emoji: string,
    action: (id: string, emoji: string) => Promise<ProgressNote>
  ): Promise<void> => {
    const key = `${id}:${emoji}`
    if (pendingReactionsRef.current.has(key)) return
    pendingReactionsRef.current.add(key)
    try {
      patchNote(await action(id, emoji))
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'リアクションを更新できませんでした', 'error')
    } finally {
      pendingReactionsRef.current.delete(key)
    }
  }, [onShowToast, patchNote])

  const replyNote = useCallback(async (noteId: string, body: string, parentCommentId: string | null): Promise<boolean> => {
    const trimmed = body.trim()
    if (!trimmed) return false
    try {
      patchNote(await window.api.progressNoteCommentCreate(noteId, trimmed, parentCommentId))
      onShowToast('返信しました')
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信できませんでした', 'error')
      return false
    }
  }, [onShowToast, patchNote])

  const toggleDiscussion = useCallback(async (noteId: string, value: boolean): Promise<void> => {
    const key = `discussion:${noteId}`
    if (pendingReactionsRef.current.has(key)) return
    pendingReactionsRef.current.add(key)
    try {
      patchNote(await window.api.progressNoteSetNeedsDiscussion(noteId, value))
      onShowToast(value ? '要相談にしました' : '要相談を外しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '要相談を切り替えられませんでした', 'error')
    } finally {
      pendingReactionsRef.current.delete(key)
    }
  }, [onShowToast, patchNote])

  const updateSubTask = useCallback(async (subTask: SubTask, data: UpdateSubTaskInput, successMessage: string): Promise<boolean> => {
    try {
      const saved = await onUpdateSubTask(subTask.id, data)
      // 進捗・期限は期間中の変化の表示に、期限は親タスクの期限延長にも影響するので取り直す
      await load()
      const undo = saved && subTaskUndo(subTask, data, saved)
      onShowToast(successMessage, 'success', undo ? {
        label: '元に戻す',
        key: `report-sub:${subTask.id}:${Object.keys(data).sort().join(',')}`,
        run: () => {
          void onUpdateSubTask(subTask.id, undo).then(
            async () => { await load(); onShowToast('元に戻しました') },
            (error: unknown) => { if (!isStepsCancelled(error)) onShowToast(conflictMessage(error, '元に戻せませんでした'), 'error') }
          )
        }
      } : undefined)
      return true
    } catch (error) {
      if (!isStepsCancelled(error)) onShowToast(error instanceof Error ? error.message : 'サブタスクを更新できませんでした', 'error')
      return false
    }
  }, [load, onShowToast, onUpdateSubTask])

  const createSubTask = useCallback(async (todo: Todo, data: CreateSubTaskInput): Promise<boolean> => {
    try {
      await onCreateSubTask(todo.id, data)
      // 親タスクの期限が自動で延びた場合の変更履歴を反映する
      await load()
      onShowToast(`サブタスク「${data.title}」を追加しました`)
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'サブタスクを追加できませんでした', 'error')
      return false
    }
  }, [load, onCreateSubTask, onShowToast])

  /** 報告タブで変えた値を戻す。あとからほかの人が変えていたら、戻さずに知らせる */
  const undoTask = useCallback((todo: Todo, undo: UpdateTodoInput, saved: Todo): void => {
    void undoTodoUpdate(saved, guardedUndo(undo, saved), (patch) => onUpdateTodo(todo.id, patch)).then(
      async () => { await load(); await tellUndone(todo, saved, '元に戻しました', onShowToast, load) }
    ).catch((error: unknown) => { if (!isStepsCancelled(error)) onShowToast(conflictMessage(error, '元に戻せませんでした'), 'error') })
  }, [load, onShowToast, onUpdateTodo])

  const updateTask = useCallback(async (todo: Todo, data: UpdateTodoInput, successMessage: string): Promise<Todo | null> => {
    if (data.progress !== undefined && data.status === undefined) data = { ...data, ...progressPatch(todo, data.progress) }
    // 変える前の値（「元に戻す」で戻す）。詳細・ガントの変更と同じく、報告タブの変更も戻せるようにする
    const fields = Object.keys(data).filter((key) => key !== 'expected_values')
    const previous = Object.fromEntries(fields.map((key) => [key, (todo as unknown as Record<string, unknown>)[key] ?? null])) as UpdateTodoInput
    // 進捗で状態も変わる（100%で完了、未着手から進行中）ので、戻すときは状態も一緒に戻す
    // 「進行中のまま100%」だったものも、状態を送らずに100%へ戻すと、完了になって次の回まで作られる
    if (data.progress !== undefined && data.status === undefined && (data.progress >= 100 || todo.progress >= 100 || todo.status === 'not_started')) previous.status = todo.status
    if (previous.status) Object.assign(previous, restoredStatus(todo))
    try {
      const saved = await onUpdateTodo(todo.id, data)
      // メモは最終報告日時に、進捗・期限は期間中の変化の表示に影響するので取り直す
      await load()
      const completed = saved.status === 'done' && todo.status !== 'done' && (data.status === 'done' || data.progress === 100)
      const next = completed ? recurrenceDoneMessage(saved) : null
      onShowToast((completed ? `「${saved.title}」を完了にしました` : successMessage) + timerStopNotice(saved) + scheduleMovedNote(saved) + (next ? `。${next}` : ''), 'success', {
        label: saved.steps_finished ? undefined : '元に戻す',
        // 同じタスクの同じ項目を続けて変えたときは、知らせを1枚にまとめる
        key: `report:${todo.id}:${fields.sort().join(',')}`,
        run: () => undoTask(todo, previous, saved)
      })
      return saved
    } catch (error) {
      if (!isStepsCancelled(error)) onShowToast(error instanceof Error ? error.message : 'タスクを更新できませんでした', 'error')
      return null
    }
  }, [load, onShowToast, onUpdateTodo, undoTask])

  const actions = useMemo<ReportCardActions>(() => ({
    userId: currentUser?.id ?? null,
    canModifyNote,
    onCreateNote: createNote,
    onUpdateNote: updateNote,
    onDeleteNote: (noteId) => void deleteNote(noteId),
    onToggleNoteReaction: (noteId, emoji) => void toggleReaction(noteId, emoji, (id, value) => window.api.progressNoteReactionToggle(id, value)),
    onToggleCommentReaction: (commentId, emoji) => void toggleReaction(commentId, emoji, (id, value) => window.api.progressNoteCommentReactionToggle(id, value)),
    onReply: replyNote,
    onToggleDiscussion: (noteId, value) => void toggleDiscussion(noteId, value),
    onUpdateTask: updateTask,
    onUpdateSubTask: updateSubTask,
    onCreateSubTask: createSubTask,
    onSelectTodo,
    onHideTodo: (todo) => setTodoHidden(todo, true),
    onShowToast,
    users
  }), [canModifyNote, createNote, createSubTask, currentUser, deleteNote, onSelectTodo, onShowToast, replyNote, setTodoHidden, toggleDiscussion, toggleReaction, updateNote, updateSubTask, updateTask, users])

  const settleNote = useCallback(async (note: ProgressNote, settled: boolean): Promise<void> => {
    if (settled) setSettledNotes((previous) => new Map(previous).set(note.id, note))
    try {
      patchNote(await window.api.progressNoteSetNeedsDiscussion(note.id, !settled))
    } catch (error) {
      if (settled) setSettledNotes((previous) => { const next = new Map(previous); next.delete(note.id); return next })
      onShowToast(error instanceof Error ? error.message : '要相談を切り替えられませんでした', 'error')
    }
  }, [onShowToast, patchNote])
  const meetingActions = useMemo<ReportCardActions>(() => ({
    ...actions,
    onSelectTodo: onOpenTodoFull,
    onToggleDiscussion: (noteId, value) => {
      const note = [...discussions, ...(wideData?.notes ?? notes)].find((item) => item.id === noteId)
      if (note) void settleNote(note, !value)
    }
  }), [actions, discussions, notes, onOpenTodoFull, settleNote, wideData])

  const handleCopyMarkdown = async (): Promise<void> => {
    try {
      await copyMarkdownToClipboard(reportToMarkdown(groups, range, {
        period: range,
        mode: effectiveGroupMode,
        multiUser,
        subGroupMode,
        categories,
        users,
        subTaskMode: settings.subTaskMode
      }))
      onShowToast('Markdownをコピーしました')
    } catch {
      onShowToast('クリップボードへのコピーに失敗しました', 'error')
    }
  }

  // 定例では、報告の並びに関係なく、チーム用は担当者を1人ずつ（個人用はカテゴリを1つずつ）見せる
  const meetingGroupMode: GroupMode = multiUser ? 'assignee' : 'category'
  const renderCard = (row: ReportRow, inMeeting = false): React.JSX.Element => (
    <ReportTaskCard
      key={row.todo.id}
      row={row}
      periodFrom={(inMeeting ? meetingRange : range).from}
      periodTo={(inMeeting ? meetingRange : range).to}
      groupMode={inMeeting ? meetingGroupMode : effectiveGroupMode}
      subGroupMode={effectiveOrder === 'attention' || inMeeting ? null : subGroupMode}
      subTaskMode={settings.subTaskMode}
      showAssignee={selectedUserId != null || (effectiveOrder === 'attention' && !inMeeting)}
      multiUser={multiUser}
      isMine={currentUser != null && isMyTask(row.todo, row.subTasks, currentUser.id)}
      showOnTrackHelper={!inMeeting}
      onSelectTodo={inMeeting ? onOpenTodoFull : onSelectTodo}
      actions={inMeeting ? meetingActions : actions}
    />
  )

  const rowView = (row: ReportRow, withAssignee: boolean, period: DateRange = range): AttentionRowView => {
    const { todo } = row
    const topic = row.discussions[0] ?? row.notes[0]
    const listText = todo.list_mode ? listProgressText(row, period) : ''
    const reasons = [
      row.discussions.length > 0 ? '要相談' : null,
      isOverdue(todo) ? `${-diffDaysFromToday(todo.due_date!)}日超過` : null,
      row.behind ? behindDaysLabel(row.behind.days) : null,
      row.needsReport || row.freshness === 'onHold' ? freshnessText(row) : null,
      dueChangeText(row)
    ].filter((text): text is string => text != null)
    return {
      title: todo.title,
      assignee: withAssignee && multiUser ? { name: todo.assignee_name ?? '担当なし', color: todo.assignee_color } : null,
      reasons,
      due: todo.status === 'done' ? '完了' : todo.due_date ? `期限 ${formatShortDate(todo.due_date)}` : '期限なし',
      dueColor: todo.status === 'done' ? undefined : getDueDateColor(todo.due_date),
      progress: todo.list_mode ? '' : `${todoProgress(todo)}%`,
      progressDelta: todo.list_mode || row.progressStart === null || row.progressEnd === null || row.progressStart === row.progressEnd ? null : `${row.progressEnd > row.progressStart ? '+' : ''}${row.progressEnd - row.progressStart}`,
      progressDeltaColor: progressDeltaColor(row),
      latest: topic
        ? { text: topic.body.trim().split('\n')[0], meta: `${getAuthorName(topic.author_name)} ${formatShortDate(isoToDateKey(topic.created_at))}` }
        : listText ? { text: listText.split('\n')[0], meta: '' } : null
    }
  }
  const renderRow = (row: ReportRow, withAssignee: boolean, inMeeting = false): React.JSX.Element => (
    <ReportAttentionRow
      key={row.todo.id}
      todoId={row.todo.id}
      view={rowView(row, withAssignee, inMeeting ? meetingRange : range)}
      open={inMeeting ? meetingOpenIds.has(row.todo.id) : openRows.has(row.todo.id)}
      narrow={narrow || inMeeting}
      onToggle={() => inMeeting ? toggleMeetingRow(row.todo.id) : toggleRow(row)}
      onSelect={() => (inMeeting ? onOpenTodoFull : onSelectTodo)(row.todo.id)}
    >
      {renderCard(row, inMeeting)}
    </ReportAttentionRow>
  )
  // 担当者順・カテゴリ順でも、この期間に話すことがないタスク（完了・これから・日付なし）は1行にする
  const renderCardOrRow = (row: ReportRow): React.JSX.Element => {
    const section = openRows.get(row.todo.id) ?? sectionOfRow(row)
    const quietSection = section === 'done' || section === 'upcoming' || (section === 'undated' && !row.todo.list_mode)
    // 開いたカードに書いている途中で、ほかの人が完了にしたときなども、1行に畳まない
    if (row.todo.id === writingId && !openRows.has(row.todo.id)) return renderCard(row)
    // 1行から開いた行は、中で報告を書いても閉じるまで1行の形に留める（入力が消えないように）
    return quietSection && (openRows.has(row.todo.id) || (row.notes.length === 0 && row.dueChanges.length === 0))
      ? renderRow(row, effectiveGroupMode === 'category')
      : renderCard(row)
  }

  // 定例の1人のページは、気になる順（報告タブと同じ区分）に話す。動きのないタスクは、下に1行ずつ畳む。
  // 話しながら直しても行が動かないよう、ページを開いたときの順に留める。開いたあとに増えたタスクは下に足す
  const [meetingOpenIds, setMeetingOpenIds] = useState<ReadonlySet<string>>(new Set())
  const toggleMeetingRow = (id: string): void => setMeetingOpenIds((previous) => {
    const next = new Set(previous)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const meetingPlanRef = useRef<{ key: string; talk: string[] } | null>(null)
  if (!meetingOpen) meetingPlanRef.current = null
  const meetingRowsOf = (group: ReportGroup): { talk: ReportRow[]; quiet: ReportRow[] } => {
    // 「全員分を出す」などで出す範囲を変えたときも決め直す（あとから出たタスクが、動きがあっても「ほかのタスク」に入っていた）
    const planKey = JSON.stringify([group.key, effectiveQuickFilter, selectedUserId, effectiveAssigneeFilter, meetingRange.from])
    if (meetingPlanRef.current?.key !== planKey) {
      const talk = group.rows.map((row) => ({ row, section: sectionOfRow(row) }))
        .filter(({ row, section }) => !(['onHold', 'upcoming', 'done', 'undated'] as AttentionSection[]).includes(section) || row.notes.length > 0 || row.dueChanges.length > 0)
        .map(({ row, section }) => ({ row, rank: ATTENTION_SECTIONS.findIndex((item) => item.key === section) }))
        .sort((a, b) => a.rank - b.rank || (isOverdue(a.row.todo) && isOverdue(b.row.todo)
          ? a.row.todo.due_date!.localeCompare(b.row.todo.due_date!) : (b.row.behind?.days ?? 0) - (a.row.behind?.days ?? 0)))
      meetingPlanRef.current = { key: planKey, talk: talk.map(({ row }) => row.todo.id) }
    }
    const planned = meetingPlanRef.current.talk
    const byId = new Map(group.rows.map((row) => [row.todo.id, row]))
    return { talk: planned.flatMap((id) => byId.get(id) ?? []), quiet: group.rows.filter((row) => !planned.includes(row.todo.id)) }
  }
  // 最初の画面の「遅れているもの」。判定は報告タブ・ガントと同じ
  // 「報告なし」は、担当などで絞る前の全部から判定する（「すべて出す」で出したほかの人のタスクにも付ける）
  const isReportMissing = useCallback((todo: Todo): boolean => buildRow(todo, [], meetingSource.notesByTodo.get(todo.id) ?? [], activity.get(todo.id), meetingRange,
    meetingSource.changesByTodo.get(todo.id) ?? [], [], new Map(), null, null).needsReport, [activity, meetingRange, meetingSource])
  const lateOf = useCallback<LateOf>((todo) => {
    const overdue = isOverdue(todo)
    const behind = overdue ? null : behindOf(todo)
    if (!overdue && !behind) return null
    const days = overdue ? -diffDaysFromToday(todo.due_date!) : behind!.days
    return { overdue, days, detail: [
      multiUser ? todo.assignee_name ?? '担当なし' : null, overdue ? `${days}日超過` : behindDaysLabel(days),
      todo.list_mode ? null : `${todo.progress}%`, todo.status === 'on_hold' ? '保留中' : null, isReportMissing(todo) ? '報告なし' : null
    ].filter(Boolean).join('・') }
  }, [behindOf, isReportMissing, multiUser])

  // 定例モードで見せるまとまりと、その中身（要相談 → タスクのカード）
  const meetingRowGroups = groupRows(meetingRows, meetingGroupMode, users, currentUserId, selectedUserId)
  const meetingPeriodText = `${formatShortDate(meetingRange.from)}${meetingRange.to < todayKey ? `〜${formatShortDate(meetingRange.to)}` : 'から'}`
  const meetingGroups = meetingRowGroups.map((group): MeetingGroup => {
    const needs = group.rows.filter((row) => row.needsReport).length
    const discussions = group.rows.reduce((sum, row) => sum + row.discussions.length, 0)
    return {
      key: group.key,
      label: group.label,
      color: group.color,
      summary: [meetingPeriodText, `${group.rows.length}件`, needs > 0 ? `報告なし ${needs}` : null, discussions > 0 ? `要相談 ${discussions}` : null].filter(Boolean).join('・')
    }
  })
  /** 要相談と、この定例で相談済みにした分（新しい順）。相談済みの中身は、控えたあとの返信も入るように読み直した方を使う */
  const talkedNotes = (open: ProgressNote[], isIncluded: (todoId: string) => boolean): ProgressNote[] => [
    ...open,
    ...[...settledNotes.values()].filter((note) => isIncluded(note.todo_id) && !open.some((item) => item.id === note.id))
      .map((note) => ({ ...((wideData?.notes ?? notes).find((item) => item.id === note.id) ?? note), needs_discussion: 0 }))
  ].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const renderMeetingBody = (groupKey: string): React.ReactNode => {
    if (!meetingDataReady) return <div role="status" style={emptyStyle}>読み込み中…</div>
    const group = meetingRowGroups.find((item) => item.key === groupKey)
    if (!group) return <div style={emptyStyle}>今の期間と絞り込みで出せるタスクはありません</div>
    const discussions = talkedNotes(group.rows.flatMap((row) => row.discussions), (todoId) => group.rows.some((row) => row.todo.id === todoId))
    const openCount = discussions.filter((note) => note.needs_discussion === 1).length
    const { talk, quiet } = meetingRowsOf(group)
    return (
      <>
        {discussions.length > 0 && (
          <div style={discussionBoxStyle}>
            <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-300)', fontWeight: 700 }}>要相談（{openCount}件{openCount < discussions.length ? `・相談済み ${discussions.length - openCount}件` : ''}）</div>
            {discussions.map((note) => (
              <div key={`meeting-discussion-${note.id}`} data-hold={note.todo_id} data-hold-topic={note.id}>
                <InteractiveNote note={note} actions={meetingActions} showTask extraAction={<SettleButton note={note} onSettle={settleNote} />} />
              </div>
            ))}
          </div>
        )}
        {talk.map((row) => renderCard(row, true))}
        {quiet.length > 0 && (
          <section aria-label="ほかのタスク" style={{ marginTop: talk.length > 0 ? 12 : 0 }}>
            <h2 style={{ margin: '0 0 4px', fontSize: 'var(--font-control)', fontWeight: 700, color: 'var(--slate-300)' }}>{talk.length > 0 ? 'ほかのタスク' : 'タスク'} {quiet.length}件<span style={{ marginLeft: 8, fontWeight: 400, color: 'var(--text-subtle)' }}>この期間に動きのないものは1行にしています</span></h2>
            {quiet.map((row) => renderRow(row, meetingGroupMode === 'category', true))}
          </section>
        )}
      </>
    )
  }
  // 定例の「前回から」に出すタスク。件数のボタンと状態の設定は、変わったことを隠してしまうので見ない
  const todoIds = useMemo(() => new Set(todos.map((todo) => todo.id)), [todos])
  const isShownInMeeting = useCallback((todo: Todo): boolean => {
    // 完了してアーカイブしたタスクは、一覧で絞り込んでいなければ出す
    if (!todoIds.has(todo.id) && (todo.status !== 'archived' || listFilters)) return false
    if (hiddenTodoIdSet.has(todo.id) || hiddenCategoryKeySet.has(todo.category_id ?? '')) return false
    if (selectedUserId == null) return true
    return isMyTask(todo, effectiveAssigneeFilter === 'mineWithSubTasks' ? subTasksByTodo.get(todo.id) ?? [] : [], selectedUserId)
      && (!excludeCoAssigned || todo.assignee_id === selectedUserId)
  }, [effectiveAssigneeFilter, excludeCoAssigned, hiddenCategoryKeySet, hiddenTodoIdSet, listFilters, selectedUserId, subTasksByTodo, todoIds])
  const meetingDiscussions = useMemo(() => {
    if (!meetingOpen) return []
    const shown = new Set(todos.filter((todo) => !todo.is_personal && !todo.legacy_excluded && isShownInMeeting(todo)).map((todo) => todo.id))
    return talkedNotes(discussions.filter((note) => shown.has(note.todo_id)), (todoId) => shown.has(todoId))
  }, [discussions, isShownInMeeting, meetingOpen, notes, settledNotes, todos, wideData])
  const meetingNarrowedBy = [
    effectiveAssigneeFilter === 'all' ? null : `担当 ${users.find((user) => user.id === selectedUserId)?.display_name ?? '自分'}`,
    effectiveQuickFilter === 'all' ? null : quickFilterChips.find((chip) => chip.value === effectiveQuickFilter)?.label ?? '自分の未報告'
  ].filter(Boolean).join('・') || null
  const currentMeetingId = meetingOverview.overview?.current?.id ?? null
  const joinedMeeting = multiUser ? currentMeetingId != null && meetingProgress?.meetingId === currentMeetingId : meetingProgress != null
  const meetingButton = (
    <button
      data-meeting-open=""
      onClick={() => setMeeting({ returning: null, view: initialMeetingView })}
      disabled={!loaded || (multiUser && !currentUser)}
      title={multiUser
        ? '担当者を1人ずつ大きく表示し、持ち時間を計りながら進めます。メモと決まったことは、全員が読める記録に残ります'
        : 'カテゴリを1つずつ大きく表示し、持ち時間を計りながら進めます。決まったことはその場でタスクにでき、終わったら議事録をコピーできます'}
      className="hakobi-head-button"
      style={{ borderColor: 'var(--indigo-600)', color: 'var(--indigo-200)' }}
    >
      {joinedMeeting ? '定例に戻る' : currentMeetingId != null ? '定例に入る' : '定例モード'}
    </button>
  )

  const handleDownloadCsv = (): void => {
    downloadCsv(`report-${range.from}_${range.to}-${dateStamp()}.csv`, reportToCsv(groups, settings.subTaskMode, range))
  }

  const closeBatch = (): void => {
    batchStartRef.current = undefined
    setBatchOpen(false)
    window.requestAnimationFrame(() => {
      scrollContainerRef.current?.scrollTo({ top: 0 })
      scrollContainerRef.current?.querySelector<HTMLElement>('[data-batch-open]')?.focus({ preventScroll: true })
    })
  }

  if (batchOpen && currentUserId && canBatch) {
    return (
      <div ref={scrollContainerRef} data-report-scroll="" style={{ height: '100%', overflowY: 'auto', background: 'var(--slate-900)' }}>
        <div style={{ padding: '18px 20px 0' }}>
          {!keepRows && !loadError && <div style={emptyStyle}>読み込み中…</div>}
          {!loaded && loadError && (
            <div role="alert" style={{ padding: '10px 14px', border: '1px solid var(--red-700)', borderRadius: 10, background: 'var(--red-950)', color: 'var(--red-200)', fontSize: 'var(--font-note)' }}>
              <p>報告データを読み込めませんでした。{loadError}</p>
              <button disabled={loading} onClick={() => void load()} style={{ ...secondaryButtonStyle, marginTop: 8 }}>再試行</button>
              <button onClick={closeBatch} style={{ ...secondaryButtonStyle, marginTop: 8, marginLeft: 8 }}>報告に戻る</button>
            </div>
          )}
          {keepRows && (
            <BatchReport
              rows={batchRows}
              startAt={batchStartRef.current}
              userId={currentUserId}
              mentionUsers={actions.users}
              periodFrom={range.from}
              periodText={`${formatShortDate(range.from)}（${weekdayLabel(range.from)}）～ ${formatShortDate(range.to)}（${weekdayLabel(range.to)}）`}
              onUpdateTask={updateTask}
              onUndoTask={undoTask}
              onSelectTodo={onSelectTodo}
              onSendingChange={(sending) => { batchSendingRef.current = sending }}
              onSent={(todoIds, failed) => {
                setReportedNowIds((previous) => new Set([...previous, ...todoIds]))
                void load()
                // 全部送れたことは画面の下の帯に出る（知らせを出すと、その帯のボタンに重なる）
                if (todoIds.length > 0 && failed > 0) onShowToast(`進捗ログを${todoIds.length}件投稿しました`)
                if (failed > 0) onShowToast(`${failed}件を送れませんでした。文は残っています`, 'error')
              }}
              onClose={closeBatch}
            />
          )}
        </div>
      </div>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--slate-900)' }}>
      <ViewHeader
        name="報告"
        end={(
          <>
            <button type="button" className="hakobi-head-button" onClick={() => void load()} disabled={loading}>{loading ? '更新中…' : '更新'}</button>
            <HeaderPopover name="ほかの操作" label={<LineIcon name="more" size="1rem" />} title="Markdownのコピー・CSVの保存" bare align="end">
              {(close) => (
                <div onClick={close} onKeyDown={moveBetweenRows}>
                  <div className="hakobi-pick-row"><button type="button" data-pick="" onClick={() => void handleCopyMarkdown()} disabled={loading || !loaded || Boolean(loadError)} title="表示中の内容をMarkdownでコピーします。メールや Word には、見出しと箇条書きのまま貼れます">Markdownをコピー</button></div>
                  <div className="hakobi-pick-row"><button type="button" data-pick="" onClick={handleDownloadCsv} disabled={loading || !loaded || Boolean(loadError)} title="表示中の内容をCSVで保存します（Excelで開けます）">CSVで保存</button></div>
                </div>
              )}
            </HeaderPopover>
            {meetingButton}
          </>
        )}
      >
        {viewSwitch}
        {multiUser && currentUser && (
          <AssigneeFilterPicker
            title="報告に出す担当を選びます。この画面だけの絞り込みで、ガントやタスク一覧の担当とは別です"
            value={selectedUserId == null ? null : [selectedUserId]}
            users={users}
            currentUserId={currentUser.id}
            onChange={(value) => changeAssigneeFilter(!value ? 'all' : value[0] === currentUser.id ? 'mine' : `user:${value[0]}`)}
            single
            peopleOnly
            footer={selectedUserId != null && (
              <div className="hakobi-filter-fields" style={{ gap: 6 }}>
                {selectedUserId === currentUser.id && (
                  <label>
                    <input type="checkbox" checked={assigneeFilter === 'mineWithSubTasks'} onChange={(event) => changeAssigneeFilter(event.target.checked ? 'mineWithSubTasks' : 'mine')} /> サブタスクだけ担当しているタスクも出す
                  </label>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={excludeCoAssigned}
                    onChange={(event) => {
                      setExcludeCoAssigned(event.target.checked)
                      writeStorage(STORAGE_KEYS.excludeCoAssigned, event.target.checked ? '1' : '0')
                    }}
                  /> 副担当のタスクを除く
                </label>
              </div>
            )}
          />
        )}
        <PeriodPicker
          name="報告期間"
          presets={PRESETS}
          selected={preset === 'custom' ? null : preset}
          range={range}
          onSelect={(value) => applyPreset(value as Exclude<PeriodPreset, 'custom'>)}
          onRangeChange={(next) => { setPreset('custom'); setRange(next) }}
        />
        <HeaderPopover id={SETTINGS_POPOVER_ID} name="表示設定" label="表示設定" title="並びと、報告に出すカテゴリ・状態・サブタスクの見せ方などを選びます" active={settingsChips.length > 0 || hiddenTodos.length > 0} width={34}>
          {() => (
            <ReportSettingsPanel
              orders={(multiUser ? ['attention', 'assignee', 'category'] as const : ['attention', 'category'] as const).map((value) => ({ value, label: ORDER_LABEL[value], title: ORDER_TITLE[value] }))}
              order={effectiveOrder}
              onOrderChange={(value) => changeOrder(value as ReportOrder)}
              settings={settings}
              onChange={updateSettings}
              categoryOptions={categoryOptions}
              hiddenTodos={hiddenTodos}
              onUnhideTodo={(todo) => setTodoHidden(todo, false)}
              subGroupLabel={effectiveOrder === 'attention' ? null : effectiveGroupMode === 'assignee' ? '担当者の中をカテゴリで分ける' : multiUser ? 'カテゴリの中を担当者で分ける' : null}
            />
          )}
        </HeaderPopover>
        {listFilters}
      </ViewHeader>
      <div ref={scrollContainerRef} data-report-scroll="" onScroll={(event) => { lastScrollTopRef.current = event.currentTarget.scrollTop }} style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
      {!meetingOpen && previousMemo && (
        <details style={{ margin: '12px 20px', fontSize: 'var(--font-control)', color: 'var(--slate-200)' }}>
          <summary style={{ cursor: 'pointer' }}>前の版の定例メモがこの端末に残っています</summary>
          <textarea aria-label="前の版の定例メモ" readOnly rows={5} value={previousMemo}
            style={{ width: '100%', margin: '8px 0', font: 'inherit', background: 'var(--slate-900)', color: 'inherit' }} />
          <button style={secondaryButtonStyle} onClick={() => {
            void copyTextToClipboard(previousMemo).then(
              () => onShowToast('前の版の定例メモをコピーしました'),
              () => onShowToast('コピーできませんでした。メモを選択してコピーしてください', 'error')
            )
          }}>メモをコピー</button>
        </details>
      )}
      {!meetingOpen && leftMeetingNotes}
      <div style={{ padding: '12px 16px 40px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {preset === 'thisWeek' && rangeDays(range) <= 2 && (
            <div role="note" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-control)', color: 'var(--amber-200)' }}>
              今週はまだ{rangeDays(range)}日分です。報告の有無は直近7日で見るのがおすすめです
              <button onClick={() => applyPreset('7')} style={secondaryButtonStyle}>直近7日にする</button>
            </div>
          )}
          {(settingsChips.length > 0 || hiddenTodos.length > 0) && (
            <div role="group" aria-label="表示設定で隠しているもの" style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              {settingsChips.map((chip) => (
                <button key={chip.key} onClick={chip.clear} title={`${chip.label} をやめる`} style={settingsChipStyle}>
                  {chip.label} ×
                </button>
              ))}
              {hiddenTodos.length > 0 && (
                <button {...{ popovertarget: SETTINGS_POPOVER_ID }} title="隠したタスクは表示設定から戻せます" style={settingsChipStyle}>
                  隠したタスク {hiddenTodos.length}件
                </button>
              )}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="件数で絞り込み">
            {quickFilterChips.map((chip) => {
              const active = effectiveQuickFilter === chip.value
              const muted = chip.value !== 'all' && chip.count === 0
              return (
                <button
                  key={chip.value}
                  onClick={() => setQuickFilter(active && chip.value !== 'all' ? 'all' : chip.value)}
                  disabled={!loaded || (muted && !active)}
                  aria-pressed={active}
                  title={muted ? `${chip.label}のタスクはありません` : chip.value === 'all' ? (active ? '絞り込まずに表示しています' : '絞り込みを外して、すべて表示します') : `${chip.title}${active ? '（もう一度押すと解除）' : '（押すと絞り込み）'}`}
                  style={quickFilterChipStyle(chip.color, active, muted)}
                >
                  {active && <span aria-hidden="true">✓ </span>}{chip.value === 'needsReport' && batchOutside > 0 ? 'この一覧の報告なし' : chip.label} <span style={{ fontVariantNumeric: 'tabular-nums' }}>{loaded ? chip.count : '…'}</span>
                </button>
              )
            })}
            {effectiveOrder !== 'attention' && !narrow && (
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginLeft: 4 }}>
                {loaded ? `期間内に報告あり ${reportedCount}件 ・ 進捗ログ ${noteCount}件` : loadError ? 'この期間の件数は未取得です' : 'この期間の報告を取得しています'}
              </span>
            )}
          </div>

          {loaded && reminderCount > 0 && effectiveQuickFilter !== 'myNeedsReport' && (
            <div role="status" style={myReminderStyle}>
              <span title={canBatch ? 'まとめて報告には、担当・カテゴリ・検索などで絞り込んだ一覧の外も含みます' : undefined}>
                この期間に自分が主担当の未報告は <strong>{reminderCount}件</strong> です{batchScopeNote}。
              </span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {myNeedsReportCount > 0 && <button title="自分が主担当で、まだ報告がないタスクを表示します" onClick={() => setQuickFilter('myNeedsReport')} style={secondaryButtonStyle}>自分の未報告だけ表示{batchOutside > 0 && `（${myNeedsReportCount}件）`}</button>}
                {canBatch && <button data-batch-open="" title="自分が主担当の未報告をまとめて書けます。副担当のタスクは「報告済みも出す」で選べます" onClick={() => setBatchOpen(true)} style={primaryButtonStyle(true)}>まとめて報告{batchPendingCount > 0 && `（${batchPendingCount}件）`}</button>}
              </span>
            </div>
          )}
          {/* 自分の報告が済んだら、注意が消えるだけでなく「済んだ」と出す（定例の前に安心できるように） */}
          {loaded && multiUser && currentUserId && reminderCount === 0 && (myTaskCount > 0 || canReopen) && effectiveQuickFilter !== 'myNeedsReport' && (
            <div role="status" style={myDoneStyle}>
              <span>✓ この期間に自分が主担当の未報告はありません</span>
              {canReopen && (
                <button data-batch-open="" title="自分が主担当の未報告をまとめて書けます。副担当のタスクは「報告済みも出す」で選べます" onClick={() => setBatchOpen(true)} style={secondaryButtonStyle}>まとめて報告</button>
              )}
              {effectiveOrder === 'assignee' && groups.some((group) => group.key === currentUserId) && (
                <button onClick={() => jumpToGroup(currentUserId)} style={{ ...secondaryButtonStyle, marginLeft: 'auto' }}>自分の欄へ</button>
              )}
            </div>
          )}
          {effectiveQuickFilter === 'myNeedsReport' && (
            <div role="status" style={myReminderStyle}>
              <span>一覧内で自分が主担当の未報告を表示しています。{loaded && batchScopeNote && `まとめて報告は全${batchPendingCount}件${batchScopeNote}です。`}</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button onClick={() => setQuickFilter('all')} style={secondaryButtonStyle}>すべて表示に戻す</button>
                {(batchPendingCount > 0 || canReopen) && <button data-batch-open="" title="自分が主担当の未報告をまとめて書けます。副担当のタスクは「報告済みも出す」で選べます" onClick={() => setBatchOpen(true)} style={primaryButtonStyle(true)}>まとめて報告{batchPendingCount > 0 && `（${batchPendingCount}件）`}</button>}
              </span>
            </div>
          )}

          {loaded && effectiveOrder !== 'attention' && (groups.length > 1 || visibleSubGroupKeys.length > 1) && (
            <nav aria-label={effectiveGroupMode === 'assignee' ? '担当者へ移動' : 'カテゴリへ移動'} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {groups.length > 1 && <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-control)', color: 'var(--text-subtle)' }}>
                {effectiveGroupMode === 'assignee' ? '担当者へ移動' : 'カテゴリへ移動'}
                <select value="" onKeyDown={openOptionsOnKey} onChange={(event) => { if (event.target.value.startsWith('group:')) jumpToGroup(event.target.value.slice(6)) }} style={{ ...inputStyle, maxWidth: 'min(360px, 100%)' }}>
                  <option value="">選んで移動…</option>
                  {groups.map((group) => <option key={group.key} value={`group:${group.key}`}>{group.label}（{group.rows.length}件・報告なし {group.rows.filter((row) => row.needsReport).length}件）</option>)}
                </select>
              </label>}
              {groups.length > 1 && (
                <button onClick={() => setCollapsedGroups(collapsedGroups.size > 0 ? new Set() : new Set(groups.map((group) => group.key)))} style={{ ...inlineActionStyle, marginLeft: 4 }}>
                  {collapsedGroups.size > 0 ? 'すべて開く' : 'すべて折りたたむ'}
                </button>
              )}
              {subGroupMode && visibleSubGroupKeys.length > 1 && (
                <button onClick={toggleAllSubGroups} style={{ ...inlineActionStyle, marginLeft: 4 }}>
                  {subGroupMode === 'category'
                    ? anySubGroupCollapsed ? 'カテゴリをすべて開く' : 'カテゴリをすべて折りたたむ'
                    : anySubGroupCollapsed ? '担当者をすべて開く' : '担当者をすべて折りたたむ'}
                </button>
              )}
            </nav>
          )}
        </div>

        {loadError && (
          <div role="alert" style={{ padding: '10px 14px', border: '1px solid var(--red-700)', borderRadius: 10, background: 'var(--red-950)', color: 'var(--red-200)', fontSize: 'var(--font-note)' }}>
            <p>報告データを読み込めませんでした。{loadError}</p>
            <p style={{ marginTop: 6 }}>{loaded ? '前回取得した内容を表示しています。' : 'この期間の報告はまだ取得できていません。'} 社内LANへの接続を確認して、もう一度お試しください。</p>
            <button disabled={loading} onClick={() => void load()} style={{ ...secondaryButtonStyle, marginTop: 8 }}>再試行</button>
          </div>
        )}

        {!loaded && !loadError && <div style={emptyStyle}>読み込み中…</div>}

        {loaded && groups.length === 0 && (
          <div style={emptyStyle}>
            {effectiveQuickFilter === 'myNeedsReport'
              ? <>この期間の自分の報告はすべて済んでいます。<button onClick={() => setQuickFilter('all')} style={{ ...inlineActionStyle, marginLeft: 8, fontSize: 'var(--font-note)' }}>すべて表示</button></>
              : effectiveQuickFilter !== 'all'
              ? <>条件に合うタスクはありません。<button onClick={() => setQuickFilter('all')} style={{ ...inlineActionStyle, marginLeft: 8, fontSize: 'var(--font-note)' }}>すべて表示</button></>
              : settingsChips.length > 0
                ? '表示できるタスクがありません。上に出ている、表示設定で隠しているものも確かめてください。'
                : '表示できるタスクがありません。上の「担当」と「絞り込み中」も確かめてください。'}
          </div>
        )}

        {meeting && keepRows && (
          <ReportMeeting
            users={users}
            categories={categories}
            currentUser={currentUser}
            groups={meetingGroups}
            renderBody={renderMeetingBody}
            isShown={isShownInMeeting}
            lateOf={lateOf}
            discussions={meetingDiscussions}
            onSettle={settleNote}
            narrowedBy={meetingNarrowedBy}
            view={meeting.view}
            onViewChange={(change) => setMeeting((previous) => previous && { ...previous, view: { ...previous.view, ...change } })}
            listFilters={listFilters}
            basis={meetingBasis}
            dataReady={meetingDataReady}
            periodFrom={meetingRange.from}
            periodLabel={`${formatShortDate(meetingRange.from)}（${weekdayLabel(meetingRange.from)}）〜${formatShortDate(meetingRange.to)}（${weekdayLabel(meetingRange.to)}）`}
            progress={meetingProgress}
            onProgressChange={updateMeetingProgress}
            overviewState={meetingOverview}
            leftNotes={leftMeetingNotes}
            onCreateTodo={onCreateTodo}
            onOpenTodo={onOpenTodoFull}
            onShowToast={onShowToast}
            returning={meeting.returning}
            openRecord={meeting.record ?? null}
            onClose={() => {
              setMeeting(null)
              // 閉じたら「定例モード（定例に戻る）」のボタンへ戻す（見出しの畳み方で、開いたボタンと別のボタンになることがある）。
              // 報告の途中を見ていたときに、先頭まで動かさない
              window.requestAnimationFrame(() => {
                const buttons = Array.from(document.querySelectorAll<HTMLElement>('[data-meeting-open]')).filter((element) => element.getClientRects().length > 0)
                buttons[0]?.focus({ preventScroll: true })
              })
            }}
          />
        )}

        {keepRows && attentionSections.map((section) => {
          const splitMissing = section.key === 'needsReport' && missingElsewhere > 0
          const title = section.key === 'filtered' ? quickFilterChips.find((chip) => chip.value === effectiveQuickFilter)?.label ?? '自分の未報告'
            : splitMissing ? 'その他の未報告' : section.title
          const sectionOpen = section.key === 'filtered' || section.folded === toggledSections.has(section.key)
          return (
            <section key={section.key} aria-label={`${title}（${section.rows.length}件）`}>
              <h2 style={{ margin: 0, borderBottom: '1px solid var(--slate-700)', fontSize: 'var(--font-control)', fontWeight: 700, color: 'var(--slate-100)' }}>
                {section.key === 'filtered'
                  ? <span style={{ display: 'block', padding: '6px 4px' }}>{title} <span style={{ color: 'var(--slate-400)', fontWeight: 400 }}>{section.rows.length}件</span></span>
                  : (
                    <button type="button" onClick={() => toggleSection(section.key as AttentionSection)} aria-expanded={sectionOpen} style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '6px 4px', border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left' }}>
                      <span aria-hidden="true" style={{ width: 18, textAlign: 'center', color: 'var(--slate-400)' }}>{sectionOpen ? '▾' : '▸'}</span>
                      {title}<span style={{ color: 'var(--slate-400)', fontWeight: 400 }}>{section.rows.length}件</span>
                      {splitMissing && <span style={{ color: 'var(--text-subtle)', fontWeight: 400, fontSize: 'var(--font-caption)' }}>ほかの区分に未報告 {missingElsewhere}件</span>}
                    </button>
                  )}
              </h2>
              {sectionOpen && section.rows.map((row) => renderRow(row, true))}
            </section>
          )
        })}

        {keepRows && effectiveOrder !== 'attention' && groups.map((group) => {
          const groupNeeds = group.rows.filter((row) => row.needsReport).length
          const groupReported = group.rows.filter((row) => row.reportedInPeriod).length
          const groupDiscussions = group.rows
            .flatMap((row) => row.discussions)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
          const collapsed = collapsedGroups.has(group.key)
          return (
            <section key={`${effectiveGroupMode}:${group.key}`} id={groupDomId(group.key)} tabIndex={-1} aria-label={`${group.label}（${group.rows.length}件）`} style={{ display: 'flex', flexDirection: 'column', gap: 10, scrollMarginTop: 4, outlineOffset: -2 }}>
              <div style={groupHeaderStyle}>
                <button
                  onClick={() => toggleGroupCollapsed(group.key)}
                  aria-expanded={!collapsed}
                  aria-label={collapsed ? `${group.label}を開く` : `${group.label}を折りたたむ`}
                  title={collapsed ? '開く' : '折りたたむ'}
                  style={collapseButtonStyle(collapsed)}
                >
                  ▾
                </button>
                <span style={{ width: 11, height: 11, borderRadius: '50%', background: group.color ?? 'var(--slate-600)', flexShrink: 0 }} />
                {/* 読み上げで担当者ごとに飛べるように見出しにする（見た目は変えない） */}
                <h2 style={{ margin: 0, fontSize: 'var(--font-title)', color: 'var(--slate-100)', fontWeight: 800 }}>{group.label}</h2>
                {group.isMe && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--indigo-200)', background: 'var(--indigo-900)', borderRadius: 999, padding: '1px 7px' }}>自分</span>}
                <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>{group.rows.length}件</span>
                <span style={{ fontSize: 'var(--font-control)', color: 'var(--green-300)' }}>報告あり {groupReported}</span>
                <span style={{ fontSize: 'var(--font-control)', color: groupNeeds > 0 ? 'var(--amber-200)' : 'var(--text-subtle)', fontWeight: groupNeeds > 0 ? 700 : 400 }}>
                  報告なし {groupNeeds}
                </span>
                {groupDiscussions.length > 0 && (
                  <span style={{ fontSize: 'var(--font-control)', color: 'var(--c-d6b38a)' }}>要相談 {groupDiscussions.length}</span>
                )}
              </div>
              {!collapsed && groupDiscussions.length > 0 && (
                <div style={discussionBoxStyle}>
                  <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-300)', fontWeight: 700 }}>
                    要相談（{groupDiscussions.length}件）
                    <span style={{ marginLeft: 8, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', fontWeight: 400 }}>相談が済んだら ⋯ から外します</span>
                  </div>
                  {groupDiscussions.map((note) => (
                    <div key={`discussion-${note.id}`} data-hold={note.todo_id} data-hold-topic={note.id}>
                      <InteractiveNote note={note} actions={actions} showTask />
                    </div>
                  ))}
                </div>
              )}
              {!collapsed && !subGroupMode && group.rows.map(renderCardOrRow)}
              {!collapsed && subGroupMode && subGroupRows(group.rows, subGroupMode, categories, users).map((subGroup) => {
                const subCollapsed = collapsedSubGroupSet.has(subGroup.key)
                const subNeeds = subGroup.rows.filter((row) => row.needsReport).length
                const subDiscussions = subGroup.rows.reduce((sum, row) => sum + row.discussions.length, 0)
                return (
                  <div key={subGroup.key} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={subGroupHeaderStyle(subGroup.color)}>
                      <button
                        onClick={() => toggleSubGroupCollapsed(subGroup.key)}
                        aria-expanded={!subCollapsed}
                        aria-label={subCollapsed ? `${group.label}の${subGroup.label}を開く` : `${group.label}の${subGroup.label}を折りたたむ`}
                        title={subCollapsed
                          ? '開く'
                          : `折りたたむ（ほかの${subGroupMode === 'category' ? '担当者' : 'カテゴリ'}の「${subGroup.label}」も一緒に折りたたみ、次に開いたときも折りたたんだままにします）`}
                        style={collapseButtonStyle(subCollapsed)}
                      >
                        ▾
                      </button>
                      <span style={{ width: 9, height: 9, borderRadius: subGroupMode === 'category' ? 2 : '50%', background: subGroup.color ?? 'var(--slate-600)', flexShrink: 0 }} />
                      <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)', fontWeight: 800 }}>{subGroup.label}</span>
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{subGroup.rows.length}件</span>
                      {subNeeds > 0 && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--amber-200)', fontWeight: 700 }}>報告なし {subNeeds}</span>}
                      {subDiscussions > 0 && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--c-d6b38a)' }}>要相談 {subDiscussions}</span>}
                    </div>
                    {!subCollapsed && subGroup.rows.map(renderCardOrRow)}
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
      </div>
    </div>
  )
}

interface ReportCardActions {
  userId: string | null
  canModifyNote: (note: ProgressNote) => boolean
  onCreateNote: (todo: Todo, body: string, needsDiscussion: boolean, requestId?: string) => Promise<boolean>
  onUpdateNote: (noteId: string, body: string) => Promise<boolean>
  onDeleteNote: (noteId: string) => void
  onToggleNoteReaction: (noteId: string, emoji: string) => void
  onToggleCommentReaction: (commentId: string, emoji: string) => void
  onReply: (noteId: string, body: string, parentCommentId: string | null) => Promise<boolean>
  onToggleDiscussion: (noteId: string, value: boolean) => void
  /** 変えられなかったときは null */
  onUpdateTask: (todo: Todo, data: UpdateTodoInput, successMessage: string) => Promise<Todo | null>
  onUpdateSubTask: (subTask: SubTask, data: UpdateSubTaskInput, successMessage: string) => Promise<boolean>
  onCreateSubTask: (todo: Todo, data: CreateSubTaskInput) => Promise<boolean>
  onSelectTodo: (id: string) => void
  /** このタスクを報告に出さない（見ている人の表示設定に入る） */
  onHideTodo: (todo: Todo) => void
  onShowToast: ShowToast
  /** サブタスクの担当の選択肢（デスクトップ版は空） */
  users: PublicUser[]
}

/** 報告タブ用に操作をすべて有効にした進捗ログ表示 */
function InteractiveNote({ note, actions, showTask = false, extraAction }: { note: ProgressNote; actions: ReportCardActions; showTask?: boolean; extraAction?: React.ReactNode }): React.JSX.Element {
  return (
    <ProgressNoteThread
      userId={actions.userId}
      note={note}
      showTask={showTask}
      onSelectTodo={actions.onSelectTodo}
      onToggleReaction={actions.onToggleNoteReaction}
      onToggleCommentReaction={actions.onToggleCommentReaction}
      mentionUsers={actions.users}
      onReply={actions.onReply}
      onToggleDiscussion={actions.onToggleDiscussion}
      canModify={actions.canModifyNote(note)}
      onUpdate={actions.onUpdateNote}
      onDelete={actions.onDeleteNote}
      extraAction={extraAction}
    />
  )
}

/** サブタスク1行。完了チェック・開始日・期限・進捗率（ドラッグ）をその場で変えられる */
function SubTaskRow({ subTask, summary, actions }: { subTask: SubTask; summary: SubTaskChangeSummary | undefined; actions: ReportCardActions }): React.JSX.Element {
  const [editingStart, setEditingStart] = useState(false)
  const start = useEditorFocus(editingStart)
  const [startDraft, setStartDraft] = useState('')
  const [editingDue, setEditingDue] = useState(false)
  const due = useEditorFocus(editingDue)
  const [dueDraft, setDueDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const done = subTask.done === 1
  const dueColor = done ? '' : getDueDateColor(subTask.due_date)
  const change = subTaskChangeText(summary)
  const changeColor = summary && summary.progressStart !== null
    ? progressDeltaColor(summary)
    : summary && summary.postponedCount > 0 ? 'var(--amber-200)' : 'var(--blue-300)'

  const run = async (data: UpdateSubTaskInput, successMessage: string): Promise<boolean> => {
    setSaving(true)
    const ok = await actions.onUpdateSubTask(subTask, data, successMessage)
    setSaving(false)
    return ok
  }

  const openDueEditor = (): void => {
    setEditingStart(false)
    setDueDraft(subTask.due_date?.slice(0, 10) ?? '')
    setEditingDue(true)
  }

  const openStartEditor = (): void => {
    setEditingDue(false)
    setStartDraft(subTask.start_date?.slice(0, 10) ?? '')
    setEditingStart(true)
  }

  const saveStart = async (): Promise<void> => {
    if (saving || stopAtUnfinishedDate(start.inputRef.current)) return
    const next = startDraft || null
    if (next && subTask.due_date && next > subTask.due_date.slice(0, 10)) {
      actions.onShowToast('サブタスクの開始日は期限以前にしてください', 'error')
      return
    }
    if (next === (subTask.start_date?.slice(0, 10) ?? null)) {
      setEditingStart(false)
      return
    }
    if (await run({ start_date: next }, 'サブタスクの開始日を更新しました')) setEditingStart(false)
  }

  const saveDue = async (): Promise<void> => {
    if (saving || stopAtUnfinishedDate(due.inputRef.current)) return
    const next = dueDraft || null
    if (next && subTask.start_date && subTask.start_date.slice(0, 10) > next) {
      actions.onShowToast('サブタスクの開始日は期限以前にしてください', 'error')
      return
    }
    if (next === (subTask.due_date?.slice(0, 10) ?? null)) {
      setEditingDue(false)
      return
    }
    if (await run({ due_date: next }, 'サブタスクの期限を更新しました')) setEditingDue(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <label style={{ display: 'flex', alignItems: 'baseline', gap: 7, fontSize: 'var(--font-control)', cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={done}
          disabled={saving}
          onChange={(event) => void run(
            { done: event.target.checked },
            event.target.checked ? `サブタスク「${subTask.title}」を完了にしました` : `サブタスク「${subTask.title}」を未完了に戻しました`
          )}
          style={{ width: 18, height: 18, accentColor: 'var(--green-500)', cursor: 'pointer', flexShrink: 0, margin: 3, transform: 'translateY(1px)' }}
        />
        <span style={{ flex: 1, minWidth: 0, color: done ? 'var(--text-subtle)' : 'var(--slate-300)', textDecoration: done ? 'line-through' : 'none', wordBreak: 'break-word' }}>
          {subTask.title}
          {subTask.status === 'on_hold' && <span style={{ marginLeft: 6, fontSize: 'var(--font-caption)', color: 'var(--purple-300)', display: 'inline-block' }}>保留中</span>}
          {subTask.assignee_name && (
            <span style={{ marginLeft: 6, fontSize: 'var(--font-caption)', color: dataInk(subTask.assignee_color ?? 'var(--slate-400)'), display: 'inline-block' }}>
              {subTask.assignee_name}
            </span>
          )}
        </span>
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 20, minHeight: 22, flexWrap: 'wrap' }}>
        {editingStart ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <DateInput
              draft
              ref={start.inputRef}
              value={startDraft}
              onDateChange={setStartDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void saveStart()
                if (event.key === 'Escape') setEditingStart(false)
              }}
              aria-label={`${subTask.title}の開始日`}
              style={{ ...inputStyle, padding: '2px 6px', fontSize: 'var(--font-caption)' }}
            />
            <button onClick={() => void saveStart()} disabled={saving} style={{ ...inlineActionStyle, color: 'var(--blue-300)' }}>保存</button>
            <button onClick={() => setEditingStart(false)} style={inlineActionStyle}>取消</button>
          </div>
        ) : (
          <button
            ref={start.buttonRef}
            onClick={openStartEditor}
            disabled={saving}
            title="開始日を変更"
            style={{ ...inlineActionStyle, textDecoration: 'none', color: 'var(--text-subtle)', flexShrink: 0 }}
          >
            {subTask.start_date ? `開始 ${formatShortDate(subTask.start_date)}` : '開始日なし'}
          </button>
        )}
        {editingDue ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <DateInput
              draft
              dueFrom={editingStart ? startDraft : subTask.start_date ?? null}
              ref={due.inputRef}
              value={dueDraft}
              onDateChange={setDueDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void saveDue()
                if (event.key === 'Escape') setEditingDue(false)
              }}
              aria-label={`${subTask.title}の期限`}
              style={{ ...inputStyle, padding: '2px 6px', fontSize: 'var(--font-caption)' }}
            />
            <button onClick={() => void saveDue()} disabled={saving} style={{ ...inlineActionStyle, color: 'var(--blue-300)' }}>保存</button>
            <button onClick={() => setEditingDue(false)} style={inlineActionStyle}>取消</button>
          </div>
        ) : (
          <button
            ref={due.buttonRef}
            onClick={openDueEditor}
            disabled={saving}
            title="期限を変更"
            style={{ ...inlineActionStyle, textDecoration: 'none', color: dueColor || 'var(--text-subtle)', fontWeight: dueColor ? 800 : 600, flexShrink: 0 }}
          >
            {subTask.due_date ? `期限 ${formatShortDate(subTask.due_date)}${dueStateSuffix(subTask.due_date, done)}` : '期限なし'}
          </button>
        )}
        <ProgressSlider
          value={subTaskProgress(subTask)}
          height={5}
          valueMinWidth={34}
          label={`${subTask.title}の進捗率`}
          onCommit={(progress) => run({ progress }, `サブタスクの進捗を${progress}%に更新しました`)}
        />
      </div>
      {change && (
        <div style={{ paddingLeft: 20, fontSize: 'var(--font-caption)', color: changeColor }}>{change}</div>
      )}
    </div>
  )
}

/** サブタスクの追加欄。追加後も開いたままにして、続けて入力できるようにする */
function AddSubTaskForm({ todo, actions }: { todo: Todo; actions: ReportCardActions }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [startDate, setStartDate] = useState(() => toDateKey(new Date()))
  const [dueDate, setDueDate] = useState('')
  const [saving, setSaving] = useState(false)
  const activeUsers = actions.users.filter((user) => user.is_active === 1)
  const canSave = !saving && title.trim().length > 0

  const openForm = (): void => {
    setTitle('')
    // 担当の初期値は親タスクの主担当（いなければ未割り当て）
    setAssigneeId(todo.assignee_id ?? '')
    setStartDate(toDateKey(new Date()))
    setDueDate('')
    setOpen(true)
  }

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSave) return
    if (startDate && dueDate && startDate > dueDate) {
      actions.onShowToast('サブタスクの開始日は期限以前にしてください', 'error')
      return
    }
    setSaving(true)
    const ok = await actions.onCreateSubTask(todo, {
      title: title.trim(),
      assignee_id: assigneeId || null,
      start_date: startDate || null,
      due_date: dueDate || null
    })
    setSaving(false)
    if (ok) {
      setTitle('')
      setStartDate(toDateKey(new Date()))
      setDueDate('')
    }
  }

  if (!open) {
    return (
      <button onClick={openForm} style={{ ...inlineActionStyle, textDecoration: 'none', alignSelf: 'flex-start', color: 'var(--text-subtle)' }}>
        ＋ サブタスクを追加
      </button>
    )
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) setOpen(false) }}
      style={{ display: 'flex', flexDirection: 'column', gap: 6, background: 'var(--gray-900)', border: '1px solid var(--slate-700)', borderRadius: 8, padding: 8 }}
    >
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="サブタスク名（Enterで追加）"
        aria-label="追加するサブタスク名"
        autoFocus
        style={{ ...inputStyle, width: '100%' }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {activeUsers.length > 0 && (
          <select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} aria-label="追加するサブタスクの担当" style={inputStyle}>
            <option value="">担当なし</option>
            {activeUsers.map((user) => <option key={user.id} value={user.id}>{user.display_name}</option>)}
          </select>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
          開始日
          <DateInput draft value={startDate} onDateChange={setStartDate} aria-label="追加するサブタスクの開始日" style={inputStyle} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
          期限
          <DateInput draft dueFrom={startDate} value={dueDate} onDateChange={setDueDate} aria-label="追加するサブタスクの期限" style={inputStyle} />
        </label>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button type="button" onClick={() => setOpen(false)} style={secondaryButtonStyle}>閉じる</button>
          <button type="submit" disabled={!canSave} style={primaryButtonStyle(canSave)}>{saving ? '追加中…' : '追加'}</button>
        </div>
      </div>
    </form>
  )
}

const WEEKDAY_SHORT = ['日', '月', '火', '水', '木', '金', '土']

function dayTone(done: number, total: number): string {
  if (total === 0) return 'var(--slate-800)'
  if (done >= total) return 'var(--green-500)'
  if (done === 0) return 'var(--red-900)'
  return done / total >= 0.5 ? 'var(--yellow-500)' : 'var(--orange-500)'
}

/** 終わった回の実施の色。全部済みは緑、8割以上は黄、それより下は赤 */
function rateTone(checked: number, periods: number): string {
  if (periods === 0) return 'var(--text-subtle)'
  if (checked >= periods) return 'var(--green-300)'
  return checked / periods >= 0.8 ? 'var(--amber-200)' : 'var(--red-300)'
}

/** 周期（毎日・毎週・毎月・毎年）ごとの1行。終わった回の実施と、今の回の進み具合を分けて出す */
function RepeatGroupLine({ group }: { group: RepeatGroupDigest }): React.JSX.Element {
  const muted: React.CSSProperties = { fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }
  const currentDone = group.current != null && group.current.checked >= group.current.total
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-control)' }}>
      <span style={{ color: 'var(--slate-400)' }}>{group.label} {group.itemCount}件</span>
      {group.periods > 0 && (
        <span
          title={`${group.doneLabel}の回のうち、チェックした回数。今日・今週・今月の分はまだ途中なので入れません。${MIN_PERIODS_FOR_RATE}回以上になると率（%）も出します`}
          style={{ color: rateTone(group.checked, group.periods), fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}
        >
          {group.doneLabel} {rateText(group.checked, group.periods)}
        </span>
      )}
      {group.current && (
        <span
          title="まだ途中の回です。チェックしても上の回数には入りません"
          style={{ color: currentDone ? 'var(--green-300)' : 'var(--indigo-200)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
        >
          {group.current.label} {group.current.checked}/{group.current.total}
        </span>
      )}
      {group.periods === 0 && <span style={muted}>{group.current ? `（${group.startsLabel}）` : '期間中の対象なし'}</span>}
    </div>
  )
}

/**
 * ToDoリストの、期間中の実施状況の要約。
 * 繰り返しの項目は周期ごとに1行（終わった回の実施・今の回）と、毎日の項目の日ごとのマス・取りこぼしたものの名前だけ。
 * やることは件数（期限切れは名前も）。項目ごとの内訳は折りたたんでおき、必要なときだけ開く。
 */
function ListItemsSummary({ row, period }: { row: ReportRow; period: DateRange }): React.JSX.Element {
  const digest = digestRow(row, period)
  const labelStyle: React.CSSProperties = { fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }
  const items = splitListItems(row.subTasks, period)
  const missed = missedText(digest, 3)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2, paddingTop: 8, borderTop: '1px dashed var(--slate-800)' }}>
      {row.subTasks.length === 0 && <div style={labelStyle}>まだ項目がありません</div>}
      {digest.groups.map((group) => (
        <React.Fragment key={group.kind}>
          <RepeatGroupLine group={group} />
          {group.kind === 'daily' && digest.days.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={labelStyle}>日ごと</span>
              <span role="img" aria-label="毎日の項目の日ごとの実施" style={{ display: 'inline-flex', gap: 2, flexWrap: 'wrap' }}>
                {digest.days.map(({ day, done, total, today }) => {
                  const [y, m, d] = day.split('-').map(Number)
                  const label = `${m}/${d}（${WEEKDAY_SHORT[new Date(y, m - 1, d).getDay()]}） ${done}/${total}${today ? '（今日・途中）' : ''}`
                  // 今日はまだ途中なので、済んでいなくても赤くせず、枠だけにする
                  const background = today && done < total ? (done > 0 ? 'color-mix(in srgb, var(--yellow-500) 40%, transparent)' : 'transparent') : dayTone(done, total)
                  return <span key={day} title={label} style={{ width: 11, height: 11, borderRadius: 2, background, boxSizing: 'border-box', border: today ? '1px solid var(--slate-400)' : 'none' }} />
                })}
              </span>
              <span style={{ ...labelStyle, fontSize: 'var(--font-caption)' }}>{formatShortDate(digest.days[0].day)}〜{formatShortDate(digest.days[digest.days.length - 1].day)}</span>
            </div>
          )}
        </React.Fragment>
      ))}
      {missed && (
        <div style={{ fontSize: 'var(--font-caption)', color: digest.missed.length > 0 ? 'var(--amber-200)' : 'var(--green-300)' }}>{missed}</div>
      )}
      {(digest.open.length > 0 || digest.doneInPeriod.length > 0) && (
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span>やること</span>
          {digest.overdue.length > 0 && (
            <span style={{ color: 'var(--red-300)', fontWeight: 700 }}>期限切れ {digest.overdue.length}件（{namesText(digest.overdue.map((item) => item.title), 2)}）</span>
          )}
          <span>まだ {digest.open.length}件</span>
          {digest.doneInPeriod.length > 0 && (
            <span title={digest.doneInPeriod.map((item) => item.title).join('\n')} style={{ color: 'var(--green-300)' }}>期間中に済んだ {digest.doneInPeriod.length}件</span>
          )}
        </div>
      )}
      {row.subTasks.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>項目ごとに見る</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 5 }}>
            {items.repeat.map((item) => (
              <div key={item.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--font-control)' }}>
                <span style={{ flex: 1, minWidth: 0, color: 'var(--slate-300)', overflowWrap: 'anywhere' }}>{item.title}</span>
                <span style={{ fontSize: 'var(--font-caption)', color: 'var(--indigo-300)', flexShrink: 0 }}>{repeatLabel(item)}</span>
                <span style={{ color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums', flexShrink: 0, minWidth: 40, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {itemStatusText(itemCheckStatus(item, row.checkSummaries.get(item.id))) ?? '—'}
                </span>
              </div>
            ))}
            {items.open.map((item) => (
              <div key={item.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--font-control)' }}>
                <span style={{ flex: 1, minWidth: 0, color: 'var(--slate-300)', overflowWrap: 'anywhere' }}>☐ {item.title}</span>
                {itemPeriodText(item) && <span style={{ fontSize: 'var(--font-caption)', color: getDueDateColor(item.due_date) || 'var(--text-subtle)', flexShrink: 0 }}>{itemPeriodText(item)}</span>}
              </div>
            ))}
            {items.doneInPeriod.map((item) => (
              <div key={item.id} style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', textDecoration: 'line-through', overflowWrap: 'anywhere' }}>☑ {item.title}</div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

function ReportTaskCard({
  row,
  periodFrom,
  periodTo,
  groupMode,
  subGroupMode,
  subTaskMode,
  showAssignee,
  multiUser,
  isMine,
  showOnTrackHelper,
  onSelectTodo,
  actions
}: {
  row: ReportRow
  periodFrom: string
  periodTo: string
  groupMode: GroupMode
  subGroupMode: SubGroupMode | null
  subTaskMode: ReportSubTaskMode
  showAssignee: boolean
  multiUser: boolean
  isMine: boolean
  showOnTrackHelper: boolean
  onSelectTodo: (id: string) => void
  actions: ReportCardActions
}): React.JSX.Element {
  const { todo, subTasks, notes, lastReportAt, lastMemoAt, freshness } = row
  const { visible: visibleSubTasks, folded: foldedSubTasks, foldedLabel } = splitSubTasks(subTasks, subTaskMode, periodFrom)
  const noteComposer = useComposerFocus()
  const postingRef = useRef(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const reportDraft = useSessionDraft(actions.userId, 'report', todo.id)
  const { text: draft, change: setDraft, discussion: draftNeedsDiscussion } = reportDraft
  const [posting, setPosting] = useState(false)
  const [editingSchedule, setEditingSchedule] = useState(false)
  const [scheduleBase, setScheduleBase] = useState(() => scheduleOf(todo))
  const [startDraft, setStartDraft] = useState('')
  const [dueDraft, setDueDraft] = useState('')
  // 保存できない日付は欄の下に出し、開始日の欄へフォーカスを移す
  const [scheduleError, setScheduleError] = useState('')
  const { inputRef: scheduleStartInputRef, buttonRef: scheduleButtonRef } = useEditorFocus(editingSchedule)
  const [editingMemo, setEditingMemo] = useState(false)
  const memoEditor = useSessionDraft(actions.userId, 'memo', todo.id, todo.memo ?? '')
  const { text: memoDraft, base: memoBase, change: setMemoDraft } = memoEditor
  // 欄を開いただけで書いていないうちは、タスクの詳細などで書き換わったメモに入れ替える
  // 完了にするときは日程の保存と重なるので、送っている数で持つ
  const [sending, setSending] = useState(0)
  const saving = sending > 0
  const tone = freshnessTone(freshness)
  const dueColor = todo.status === 'done' ? '' : getDueDateColor(todo.due_date)
  const dueLabel = formatDueLabel(todo.due_date, todo.status)
  const hold = getOnHoldInfo(todo.on_hold_since)
  const memo = todo.memo.trim()
  // ToDoリストは進捗率を使わないので、切り替える前の進捗の変化も出さない
  const progressDelta = todo.list_mode ? null : progressDeltaText(row)
  const dueChange = dueChangeText(row)
  const canPost = !posting && cleanProgressNote(draft).length > 0
  const memoChanged = memoEditor.dirty && !memoEditor.conflict

  const submitNote = async (): Promise<void> => {
    if (!canPost || postingRef.current) return
    noteComposer.focusForSend()
    postingRef.current = true
    setPosting(true)
    try {
      if (await actions.onCreateNote(todo, cleanProgressNote(draft), draftNeedsDiscussion, reportDraft.requestId)) {
        reportDraft.clear()
      }
    } finally {
      postingRef.current = false
      setPosting(false)
    }
  }

  const updateField = async (data: UpdateTodoInput, successMessage: string): Promise<boolean> => {
    setSending((count) => count + 1)
    const ok = await actions.onUpdateTask(todo, data, successMessage) !== null
    setSending((count) => count - 1)
    return ok
  }

  const openScheduleEditor = (): void => {
    const base = scheduleOf(todo)
    setScheduleBase(base)
    setStartDraft(base.start_date ?? '')
    setDueDraft(base.due_date ?? '')
    setScheduleError('')
    setEditingSchedule(true)
  }

  const scheduleFormRef = useRef<HTMLFormElement>(null)
  const sendSchedule = async (): Promise<boolean> => {
    if (stopAtUnfinishedDate(scheduleFormRef.current)) return false
    // 開いたときから自分が変えた欄だけを送る（開いているあいだに、詳細やほかの人が変えた日付を戻さない）
    const draft = { ...scheduleBase, start_date: startDraft || null, due_date: dueDraft || null }
    const data = schedulePatchOf(scheduleBase, draft, todo)
    const conflict = (now: string): string => `ほかの人か別の画面で変更されています。今は ${now} です。「キャンセル」を押して開き直すと、今の日程から変えられます`
    const { start_date: start, due_date: due } = { ...scheduleOf(todo), ...data }
    if (data.expected_values && start && due && start > due) {
      // 欄の中では合っているのに逆さになるのは、開いているあいだにほかで変わったとき
      const ownMistake = startDraft && dueDraft && startDraft > dueDraft
      setScheduleError(ownMistake ? '開始日は期限以前にしてください' : conflict(changedScheduleText(draft, scheduleBase, todo)))
      scheduleStartInputRef.current?.focus()
      return false
    }
    if (data.expected_values && !(await updateField(data, '日程を更新しました'))) {
      const now = await latestScheduleText(todo.id, data, scheduleBase)
      if (now) setScheduleError(conflict(now))
      // 右側の詳細などから完了にしたときも、直す所が見えるようにする
      scheduleFormRef.current?.scrollIntoView({ block: 'nearest' })
      return false
    }
    setEditingSchedule(false)
    return true
  }
  // 詳細と同じく、書きかけのまま完了にしたら先に保存する。送っているあいだに完了にしたときは、その結果を待つ
  const scheduleRequest = useRef<Promise<boolean> | null>(null)
  const saveSchedule = (): Promise<boolean> => scheduleRequest.current ??= sendSchedule().finally(() => { scheduleRequest.current = null })
  useEffect(() => editingSchedule ? holdScheduleDraft({ todoId: todo.id, place: '報告のカード', form: scheduleFormRef, onHold: todo.status === 'on_hold', save: saveSchedule }) : undefined)

  const openMemoEditor = (): void => {
    setEditingMemo(true)
  }

  const saveMemo = async (): Promise<void> => {
    if (saving || memoEditor.conflict) return
    if (!memoChanged) {
      setEditingMemo(false)
      return
    }
    if (await updateField({ memo: memoDraft, expected_values: { memo: memoBase } }, 'メモを保存しました')) {
      memoEditor.clear()
      setEditingMemo(false)
    }
  }

  return (
    <article
      data-hold={todo.id}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 16,
        background: 'var(--c-0b1220)',
        border: '1px solid var(--slate-800)',
        borderLeft: `4px solid ${tone.border}`,
        borderRadius: 12,
        padding: '14px 16px'
      }}
    >
      {/* ─── 左: タスク情報（状態・日程・進捗はその場で変更できる） ─── */}
      <div style={{ flex: '1 1 300px', maxWidth: 440, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 'inherit', fontWeight: 'inherit', minWidth: 0 }}>
            <button data-open-task={todo.id} onClick={() => onSelectTodo(todo.id)} title="タスク詳細を開く" style={taskTitleButtonStyle}>
              {todo.title}
            </button>
          </h3>
          {todo.priority >= 4 && (
            <span style={{ fontSize: 'var(--font-caption)', color: todo.priority === 5 ? 'var(--red-500)' : 'var(--amber-500)', fontWeight: 800, flexShrink: 0, marginTop: 2 }}>
              {'!'.repeat(todo.priority - 3)}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <select
            value={todo.status}
            disabled={saving}
            onKeyDown={openOptionsOnKey}
            onChange={(event) => void updateField({ status: event.target.value as TodoStatus }, '状態を変えました')}
            aria-label="状態"
            title="状態を変える"
            style={{ ...pillSelectStyle, color: STATUS_COLOR[todo.status], borderColor: `color-mix(in srgb, ${STATUS_COLOR[todo.status]} 50.2%, transparent)` }}
          >
            <option value="not_started">未着手</option>
            <option value="active">進行中</option><option value="on_hold">保留中</option>
            <option value="done">完了</option>
          </select>
          {groupMode === 'assignee' && subGroupMode !== 'category' ? (
            <span style={{ ...pillStyle, color: dataInk(todo.category_color ?? 'var(--slate-400)'), borderColor: `color-mix(in srgb, ${todo.category_color ?? 'var(--slate-600)'} 50.2%, transparent)` }}>
              {todo.category_name ?? '未分類'}
            </span>
          ) : null}
          {multiUser && (groupMode !== 'assignee' || showAssignee) && (
            <span style={{ ...pillStyle, color: 'var(--slate-300)' }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: todo.assignee_color ?? 'var(--slate-600)' }} />
              主: {todo.assignee_name ?? '未割り当て'}
            </span>
          )}
          {(todo.co_assignees ?? []).length > 0 && (
            <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
              副: {(todo.co_assignees ?? []).map((assignee) => assignee.display_name).join('、')}
            </span>
          )}
        </div>

        {todo.status === 'on_hold' && (
          <div style={{ background: 'var(--purple-950)', border: '1px solid var(--purple-500)', borderRadius: 10, padding: '12px 14px', color: 'var(--purple-200)', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <strong style={{ fontSize: 'var(--font-control)' }}>保留中 · {hold.durationLabel}</strong>
            <div style={{ fontSize: 'var(--font-control)' }}>保留開始: {hold.sinceLabel}</div>
            <div style={{ fontSize: 'var(--font-caption)', color: 'var(--purple-300)' }}>作業を停止しています。保留理由や再開の条件をメモに残せます。</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              <button onClick={() => void updateField({ status: 'active' }, '進行中に戻しました')} disabled={saving} style={secondaryButtonStyle}>進行中に戻す</button>
              <button onClick={openMemoEditor} style={secondaryButtonStyle}>{memo ? 'メモを編集' : '保留理由をメモする'}</button>
            </div>
          </div>
        )}

        {editingSchedule ? (
          <form
            ref={scheduleFormRef}
            onSubmit={(event) => { event.preventDefault(); if (!saving) void saveSchedule() }}
            onKeyDown={(event) => { if (event.key === 'Escape') setEditingSchedule(false) }}
            style={{ display: 'flex', flexDirection: 'column', gap: 6, background: 'var(--gray-900)', border: '1px solid var(--slate-700)', borderRadius: 8, padding: 8 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                開始
                <DateInput draft ref={scheduleStartInputRef} value={startDraft} onDateChange={(value) => { setStartDraft(value); setScheduleError('') }} aria-label="開始日" aria-invalid={scheduleError ? true : undefined} aria-describedby={scheduleError ? `schedule-error-${todo.id}` : undefined} style={inputStyle} />
              </label>
              <span style={{ color: 'var(--text-subtle)' }}>→</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                期限
                <DateInput draft dueFrom={startDraft} value={dueDraft} onDateChange={(value) => { setDueDraft(value); setScheduleError('') }} aria-label="期限" aria-invalid={scheduleError ? true : undefined} aria-describedby={scheduleError ? `schedule-error-${todo.id}` : undefined} style={inputStyle} />
              </label>
            </div>
            {scheduleError && <div id={`schedule-error-${todo.id}`} role="alert" style={{ fontSize: 'var(--font-control)', color: 'var(--red-300)', fontWeight: 600 }}>{scheduleError}</div>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', flex: 1 }}>依存関係のある後続タスクも再計算されます</span>
              <button type="button" onClick={() => setEditingSchedule(false)} style={secondaryButtonStyle}>キャンセル</button>
              <button type="submit" disabled={saving} style={primaryButtonStyle(!saving)}>{saving ? '保存中…' : '保存'}</button>
            </div>
          </form>
        ) : todo.list_mode && !todo.due_date ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 'var(--font-control)' }}>
            <span style={{ color: 'var(--slate-400)' }}>開始 {formatShortDate(todo.start_date)}</span>
            <span style={{ color: 'var(--indigo-300)' }} title="期限のない ToDoリストです。使い終えたら「リストを終える」を押します">→ 期限なし</span>
            <button ref={scheduleButtonRef} onClick={openScheduleEditor} title="開始日・期限を変更" aria-label={`「${todo.title}」の開始日・期限を変更`} style={inlineActionStyle}>変更</button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 'var(--font-control)' }}>
            <span style={{ color: 'var(--slate-400)' }}>開始 {formatShortDate(todo.start_date)}</span>
            <span style={{ color: 'var(--text-subtle)' }}>→</span>
            <span style={{ color: dueColor || 'var(--slate-300)', fontWeight: dueColor ? 700 : 400 }}>期限 {formatShortDate(todo.due_date)}</span>
            {dueLabel && <span style={{ color: dueColor || 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>（{dueLabel}）</span>}
            <button ref={scheduleButtonRef} onClick={openScheduleEditor} title="開始日・期限を変更" aria-label={`「${todo.title}」の開始日・期限を変更`} style={inlineActionStyle}>変更</button>
          </div>
        )}
        {!editingSchedule && dueChange && (
          <div style={{ fontSize: 'var(--font-caption)', color: row.postponedCount > 0 ? 'var(--amber-200)' : 'var(--slate-400)', fontWeight: row.postponedCount > 0 ? 700 : 400 }}>
            期間中の期限変更: {dueChange}
          </div>
        )}

        {!todo.list_mode && (
          <div>
            <ProgressSlider
              value={todoProgress(todo)}
              // 完了は100%で出すので、動かしても数字に出ない。直すときは状態を戻してから
              disabled={todo.status === 'done'}
              label={`${todo.title}の進捗率`}
              onCommit={(progress) => updateField({ progress }, `進捗を${progress}%に更新しました`)}
            />
            <div style={{ fontSize: 'var(--font-caption)', color: progressDeltaColor(row), marginTop: -2 }}>
              {progressDelta ? `期間中 ${progressDelta}` : '期間中の進捗の変更なし'}
            </div>
          </div>
        )}

        {todo.list_mode ? (
          <ListItemsSummary row={row} period={{ from: periodFrom, to: periodTo }} />
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2, paddingTop: 8, borderTop: '1px dashed var(--slate-800)' }}>
          {subTasks.length > 0 && (
            <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
              サブタスク {subTasks.filter((subTask) => subTask.done).length}/{subTasks.length} 完了
            </div>
          )}
          {visibleSubTasks.map((subTask) => (
            <SubTaskRow key={subTask.id} subTask={subTask} summary={row.subTaskSummaries.get(subTask.id)} actions={actions} />
          ))}
          {foldedSubTasks.length > 0 && (
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 'var(--font-control)', color: 'var(--slate-400)', padding: '5px 0' }}>
                {foldedLabel}
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 5 }}>
                {foldedSubTasks.map((subTask) => (
                  <SubTaskRow key={subTask.id} subTask={subTask} summary={row.subTaskSummaries.get(subTask.id)} actions={actions} />
                ))}
              </div>
            </details>
          )}
          <AddSubTaskForm todo={todo} actions={actions} />
        </div>
        )}
      </div>

      {/* ─── 右: 報告内容（メモ・進捗ログ） ─── */}
      <div style={{ flex: '2 1 420px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--font-caption)', fontWeight: 700, color: tone.color, background: tone.background, border: `1px solid ${tone.border}`, borderRadius: 999, padding: '2px 9px' }}>
            {freshnessText(row)}
          </span>
          {row.behind && (
            <span
              title={`今日時点の予定 ${row.behind.expectedProgress}% ／ 実績 ${todo.progress}%（ガントの「遅れ」と同じ判定）`}
              style={{ fontSize: 'var(--font-caption)', fontWeight: 700, color: 'var(--amber-200)', background: 'var(--amber-950)', border: '1px solid var(--amber-500)', borderRadius: 999, padding: '2px 9px' }}
            >
              進捗 {behindDaysLabel(row.behind.days)}
            </span>
          )}
          <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
            {/* 担当以外の人の書き込みだけのときは「最終報告」と書かない（「報告なし」と食い違って見えるため） */}
            {lastReportAt ? `${freshness === 'quiet' && notes.length > 0 ? '最後の書き込み（担当以外）' : '最終報告'} ${formatDateTime(lastReportAt)}（${formatDaysAgo(lastReportAt)}）` : '最終報告 なし'}
          </span>
          {row.discussions.length > 0 && (
            <span style={discussionBadgeStyle}>要相談 {row.discussions.length}</span>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            {!memo && !editingMemo && (
              <button onClick={openMemoEditor} style={reportButtonStyle(false)}>{memoEditor.dirty ? 'メモの続き' : '＋ メモを書く'}</button>
            )}
            {!composerOpen && (
              <button onClick={() => setComposerOpen(true)} style={reportButtonStyle(isMine)}>{reportDraft.dirty ? '報告の続き' : '＋ 進捗を報告'}</button>
            )}
            <button
              onClick={() => actions.onHideTodo(todo)}
              aria-label={`${todo.title}を報告に出さない`}
              title="このタスクを報告に出さない（自分の表示だけ。表示設定から戻せます）"
              style={{ ...inlineActionStyle, textDecoration: 'none', color: 'var(--text-subtle)', fontWeight: 700, padding: '0 2px' }}
            >
              隠す
            </button>
          </div>
        </div>

        {composerOpen && (
          <div ref={noteComposer.boxRef} style={{ background: 'var(--gray-900)', border: '1px solid var(--slate-700)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <MentionTextarea
              ref={noteComposer.inputRef}
              readOnly={posting}
              value={draft}
              onValueChange={setDraft}
              users={actions.users} userId={actions.userId}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  void submitNote()
                } else if (event.key === 'Escape') { event.preventDefault(); setComposerOpen(false) }
              }}
              placeholder="今週やったこと・次にやること・困っていることなど（@で名前を呼ぶと通知・Ctrl+Enterで投稿）"
              rows={3}
              autoFocus
              aria-label="進捗ログ"
              style={{ ...inputStyle, width: '100%', resize: 'vertical', lineHeight: 1.55, minHeight: 72 }}
            />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6 }}>
              <ProgressNoteHelpers
                draft={draft}
                disabled={posting}
                showOnTrack={showOnTrackHelper}
                inputRef={noteComposer.inputRef}
                onInsert={setDraft}
              />
              <label style={{ ...checkboxLabelStyle, marginRight: 'auto', color: draftNeedsDiscussion ? 'var(--c-d6b38a)' : 'var(--slate-400)' }}>
                <input type="checkbox" disabled={posting} checked={draftNeedsDiscussion} onChange={(event) => reportDraft.change(draft, event.target.checked)} style={{ accentColor: 'var(--indigo-500)' }} />
                要相談として投稿（定例で話したいこと）
              </label>
              {reportDraft.dirty && <DiscardDraft disabled={posting} onDiscard={() => { reportDraft.clear(); setComposerOpen(false) }} />}
              <button disabled={posting} onClick={() => setComposerOpen(false)} style={secondaryButtonStyle}>閉じる</button>
              <button onMouseDown={keepTyping} onClick={() => void submitNote()} disabled={!canPost} style={primaryButtonStyle(canPost)}>
                {posting ? '投稿中…' : '投稿'}
              </button>
            </div>
          </div>
        )}

        {editingMemo ? (
          <div style={{ background: 'var(--gray-900)', border: '1px solid var(--slate-700)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>メモ（現状・次にやること・引き継ぎなど。上書き保存）</div>
            {memoEditor.conflict && <DraftConflict original={todo.memo ?? ''} onAccept={memoEditor.acceptBase} />}
            <textarea
              data-writing=""
              readOnly={saving}
              value={memoDraft}
              onChange={(event) => setMemoDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                if (event.key === 'Escape') { event.preventDefault(); setEditingMemo(false) }
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  void saveMemo()
                }
              }}
              rows={Math.min(12, Math.max(3, memoDraft.split('\n').length + 1))}
              autoFocus
              aria-label="メモ"
              style={{ ...inputStyle, width: '100%', resize: 'vertical', lineHeight: 1.55 }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 'var(--font-caption)', color: memoChanged ? 'var(--blue-300)' : 'var(--text-subtle)', flex: 1 }}>
                {memoEditor.conflict ? '書きかけあり' : memoChanged ? '未保存（Ctrl+Enterで保存）' : '変更なし'}
              </span>
              {memoEditor.dirty && <DiscardDraft disabled={saving} onDiscard={() => { memoEditor.clear(); setEditingMemo(false) }} />}
              <button disabled={saving} onClick={() => setEditingMemo(false)} style={secondaryButtonStyle}>閉じる</button>
              <button onClick={() => void saveMemo()} disabled={saving || !memoChanged} style={primaryButtonStyle(!saving && memoChanged)}>
                {saving ? '保存中…' : 'メモを保存'}
              </button>
            </div>
          </div>
        ) : memo ? (
          <div style={{ background: 'var(--gray-900)', border: '1px dashed var(--slate-700)', borderRadius: 10, padding: '8px 11px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>メモ{lastMemoAt ? `（更新 ${formatDateTime(lastMemoAt)}）` : ''}</span>
              <button onClick={openMemoEditor} style={{ ...inlineActionStyle, marginLeft: 'auto' }}>{memoEditor.dirty ? 'メモの続き' : '編集'}</button>
            </div>
            <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 }}>
              <LinkedText text={memo} />
            </div>
          </div>
        ) : null}

        {notes.length === 0 ? (
          <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', padding: '4px 2px' }}>この期間の進捗ログはありません。</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {notes.map((note) => <div key={note.id} data-hold-note={note.id}><InteractiveNote note={note} actions={actions} /></div>)}
          </div>
        )}
      </div>
    </article>
  )
}

// ─── スタイル ───────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  padding: '6px 9px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 7,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
  outline: 'none'
}

const secondaryButtonStyle: React.CSSProperties = {
  padding: '6px 11px',
  background: 'var(--gray-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 7,
  color: 'var(--slate-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 700,
  whiteSpace: 'nowrap'
}

const primaryButtonStyle = mainButtonStyle

function reportButtonStyle(emphasized: boolean): React.CSSProperties {
  return {
    padding: '4px 10px',
    background: emphasized ? 'var(--blue-900)' : 'transparent',
    border: `1px solid ${emphasized ? 'var(--blue-600)' : 'var(--slate-700)'}`,
    borderRadius: 999,
    color: emphasized ? 'var(--blue-100)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    fontWeight: 700,
    whiteSpace: 'nowrap'
  }
}

// 選んでいるチップは色で塗って「✓」を付ける（色だけで選んでいるかを示さない）。0件のチップは点線の枠で、文字は読める濃さにする
function quickFilterChipStyle(color: string, active: boolean, muted: boolean): React.CSSProperties {
  return {
    fontSize: 'var(--font-control)',
    color: muted ? 'var(--text-subtle)' : active ? 'var(--slate-900)' : color,
    background: active ? color : 'var(--gray-900)',
    border: `${active ? 2 : 1}px ${muted && !active ? 'dashed' : 'solid'} ${active ? color : muted ? 'var(--slate-700)' : `color-mix(in srgb, ${color} 33.3%, transparent)`}`,
    borderRadius: 999,
    padding: '3px 11px',
    fontWeight: 700,
    cursor: muted && !active ? 'default' : 'pointer',
    whiteSpace: 'nowrap'
  }
}

const myReminderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap',
  padding: '5px 6px 5px 12px',
  borderRadius: 10,
  border: '1px solid var(--yellow-700)',
  background: 'var(--c-1c1408)',
  color: 'var(--amber-200)',
  fontSize: 'var(--font-control)'
}

const myDoneStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap',
  padding: '5px 6px 5px 12px',
  borderRadius: 10,
  border: '1px solid var(--green-700)',
  background: 'var(--green-950)',
  color: 'var(--green-200)',
  fontSize: 'var(--font-control)'
}

function collapseButtonStyle(collapsed: boolean): React.CSSProperties {
  return {
    width: 22,
    height: 22,
    borderRadius: 6,
    border: '1px solid var(--slate-700)',
    background: 'var(--gray-900)',
    color: 'var(--slate-400)',
    cursor: 'pointer',
    padding: 0,
    fontSize: 'var(--font-control)',
    lineHeight: 1,
    transform: collapsed ? 'rotate(-90deg)' : 'none',
    transition: 'transform 0.15s ease',
    flexShrink: 0
  }
}

const checkboxLabelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 'var(--font-control)',
  color: 'var(--slate-400)',
  cursor: 'pointer'
}

const groupHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap',
  padding: '8px 4px',
  borderBottom: '1px solid var(--slate-800)',
  position: 'sticky',
  top: 0,
  background: 'var(--slate-900)',
  zIndex: 1
}

const settingsChipStyle: React.CSSProperties = {
  maxWidth: 260,
  padding: '1px 7px',
  borderRadius: 999,
  border: '1px solid var(--indigo-600)',
  background: 'var(--indigo-950)',
  color: 'var(--indigo-200)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

// 担当者の中のカテゴリ（カテゴリの中の担当者）の小見出し。大見出しより控えめにし、左の色線で区別する
function subGroupHeaderStyle(color: string | null): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    padding: '5px 8px',
    marginLeft: 6,
    borderLeft: `3px solid ${color ?? 'var(--slate-600)'}`,
    borderRadius: 4,
    background: 'var(--c-0b1220)'
  }
}

const pillStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 'var(--font-caption)',
  border: '1px solid var(--slate-700)',
  borderRadius: 999,
  padding: '1px 8px'
}

const pillSelectStyle: React.CSSProperties = {
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 999,
  padding: '1px 6px',
  cursor: 'pointer',
  outline: 'none'
}

// 要相談のまとめ枠。ほかのカードと同じ落ち着いた配色にし、左端の細い線だけで区別する
const discussionBoxStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  background: 'var(--c-0b1220)',
  border: '1px solid var(--slate-800)',
  borderLeft: '3px solid var(--c-4b3b2c)',
  borderRadius: 12,
  padding: '10px 12px'
}

const inlineActionStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--slate-400)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 800,
  // 見た目は文字のリンクのまま、押せる範囲を 24px 以上にする
  padding: '0.3rem 0.25rem',
  margin: '-0.3rem -0.25rem',
  minHeight: 24,
  textDecoration: 'underline',
  textUnderlineOffset: 2
}

const taskTitleButtonStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  color: 'var(--slate-100)',
  fontSize: 'var(--font-title)',
  fontWeight: 800,
  textAlign: 'left',
  lineHeight: 1.45,
  wordBreak: 'break-word'
}

const emptyStyle: React.CSSProperties = {
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-control)',
  padding: '20px 4px'
}
