import { japanDateTime } from '../../../shared/japanTime'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { useOffDays } from '../hooks/useOffDays'
import { Discussions, useGanttFocus } from './GanttFocus'
import { groupSubTasks } from '../lib/taskFilters'
import { hasTerms, searchTerms, todoSearchText } from '../lib/textSearch'
import { lazyView } from '../lib/lazyView'
import { ViewBoundary } from './ViewBoundary'
import { FlowPanel } from './FlowPanel'
import { GanttDependencyLines, type DependencyPath } from './GanttDependencyLines'
import { GanttDayMarkLabels, GanttDayMarkLines, useGanttDayMarks } from './GanttDayMarks'
import { BatchPanel } from './BatchPanel'
import { isFocusLost } from '../lib/focusKeeper'
import { isStepsCancelled, withSteps } from '../lib/stepCompletion'
import { createSubtaskQueue, useSubtaskQueue } from '../hooks/useSubtaskQueue'
import { finishSaveQueues, trackSave, useSaveQueue } from '../hooks/useSaveQueue'
import { FailedAdds } from './FailedAdds'
import { focusGanttTitle, GanttRowActions } from './GanttRowActions'
import { StepButton, useSteps } from './WorkSteps'
import { LineIcon } from './LineIcon'
import { TaskStateIcon, taskStateColor } from './TaskStateIcon'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Category, ProgressNote, PublicUser, SubTask, Todo, TodoDependency, UpdateSubTaskInput, UpdateTodoInput } from '../types'
import { discussionBadgeStyle } from './ProgressNoteThread'
import { HoldReviewDate } from './HoldReview'
import { blockedReason, buildPreview } from '../lib/ganttPreview'
import { canReviewHold } from '../lib/holdReview'
import { buildChecklistSummaries, checklistBadgeText, checklistBadgeTitle, checklistCountText } from '../lib/todoList'
import { autoScrollNearEdge, dropPositionOf, moveIdBy, moveIdTo, type DropPosition } from '../lib/reorder'
import { dataInk } from '../lib/theme'
import type { AssigneeFilterValue } from '../lib/assigneeFilter'
import { ganttRowFor, GANTT_STATES, OPEN_STATES, readGanttStates, showsGanttSubTask, type GanttState } from '../lib/ganttStates'
import { dependencyCandidates } from '../lib/dependencyCandidates'
import { DependencyPicker } from './DependencyPicker'
import { DateInput, stopAtUnfinishedDate } from './DateInput'
import { isPeriodDate } from '../lib/typedDate'
import { HeaderDisclosure, HeaderPopover } from './HeaderPopover'
import { personInitial, personMarkStyle } from './PersonMark'
import { moveBetweenRows } from './AssigneeFilterPicker'
import { FilterPopover, type TaskFilterParts } from './TaskFilterBar'
import { ViewHeader } from './ViewHeader'
import { GANTT_ORDERS, compareGanttRows, keepGanttOrderKeys, readGanttOrder, type GanttOrder, type GanttOrderKey } from '../lib/ganttOrder'
import { addDays, addUnits, barSpan, diffCalendarDays, diffUnits, draggedDates, dueAfterStart, endOfUnit, newSubTaskDates, parseDateKey, shiftDateByScale, startOfUnit, unitPosition, type TimeScale } from '../lib/ganttScale'
import { barTextWidth, clamp, formatUnitLabels, getListTodoBar, getScheduleHealth, getSubTaskBar, getTodoBar, HEALTH_BAR_TONE, intersectsRange, NO_DUE_BAR_TONE, OVERDUE_HATCH, shortDateLabel, STATUS_TONE, UNIT_WIDTH, type ScheduleHealthInfo, type ScheduleHealthStatus, type TodoBar, type ZoomMode } from '../lib/ganttBars'
import { PERIOD_END, PERIOD_START, scrollLeftToShowBar, STEP_UNITS, timelineRoom } from '../lib/ganttScroll'
import { GANTT_VIEW_EVENT, type GanttViewRequest } from '../lib/appEvents'
import { batchNotice, batchUndoNotice, cascadeNotice, conflictMessage, followersNote, movedTasks, noticeDate, scheduleNotice } from '../lib/ganttNotice'
import { recurrenceDoneMessage } from '../lib/recurrence'
import { guardedUndo, progressPatch, restoredStatus, scheduleMovedNote, undoTodoUpdate } from '../lib/undoTodo'
import { suggestedDependencyLag } from '../lib/dependencyLag'
import { joinLatest } from '../lib/joinLatest'
import { isDialogOpen } from '../lib/openDialog'
import { notifyReopenedRecurrence } from '../lib/recurrenceUndo'
import { timerStopNotice } from '../lib/workLog'
import type { BatchPreview, BatchRequest } from '../../../../server/src/shared/batch'
import type { Step } from '../../../../server/src/shared/steps'
import { BEHIND_THRESHOLD_OPTIONS, DEFAULT_BEHIND_THRESHOLD_DAYS, GANTT_VIEW_SETTINGS_STORAGE_KEY } from '../lib/scheduleHealth'

const GanttSharePanel = lazyView(() => import('./GanttSharePanel'), (module) => module.GanttSharePanel)

interface Props {
  todos: Todo[]
  /** 一覧で絞る前の、表示を許されたタスク。依存先の確認に使う。 */
  visibleTodos?: Todo[]
  categories: Category[]
  users?: PublicUser[]
  currentUserId?: string | null
  onSelectTodo: (id: string) => void
  onUpdateTodo: (id: string, data: UpdateTodoInput) => Promise<Todo>
  addSession?: ReturnType<typeof createGanttAddSession>
  /** 並べ替えを始める。switched は、ガントの並びもこのとき「一覧と同じ」に変えたか */
  onStartReorder?: (switched: boolean) => void
  onReorderTodos?: (orderedIds: string[]) => Promise<void>
  onOpenSeparateWindow?: () => void
  /** タスク追加画面を開く。見出しの「＋」から開くときは、そのカテゴリ・担当を初期値にする */
  onAddTodo?: (defaults?: { categoryId?: string | null; assigneeId?: string | null }) => void
  /** 上の段に出す、タスク一覧・カンバンと共通の絞り込み */
  filters: TaskFilterParts
  /** 保存した条件に担当を含め、呼び出したときに App の絞り込みへ戻すために使う */
  assigneeFilter: AssigneeFilterValue
  onApplyAssignee: (filter: AssigneeFilterValue) => void
  standalone?: boolean
  groupByCategory?: boolean
  /** 絞り込む前にタスクが1件でもあるか。1件もないときは、絞り込みの案内ではなく最初のタスクを作る案内を出す */
  hasAnyTodos?: boolean
  /** 右に詳細を開いているタスク。ガントが狭くなっても、このタスクのバーが見えるように横へ送る */
  focusTodoId?: string | null
  /** タスクをまだ読み込んでいる（「まだタスクがありません」を出さない） */
  dataLoading?: boolean
  /** 文字の大きさの倍率（設定の文字の大きさ。1 = 100%）。大きいときは左の表の幅も広げる */
  textScale?: number
  /** 知らせを出す（キーで日程を変えたときに「元に戻す」付きで知らせる） */
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info', action?: { label?: string; run?: () => void; key?: string; about?: string }) => void
  /** 開いたときにかける「期限超過」「遅れ」の絞り込み（チームの数字から開いたとき） */
  initialHealthFilter?: 'overdue' | 'behind' | null
  /** その数字の人。押した数とそろえて、その人が主担当のタスクだけを、状態の絞り込みによらず出す */
  initialHealthAssigneeId?: string | null
  /** ガントだけの絞り込み（状態・「期限超過」など）で、そのタスクが出るか。追加したタスクが隠れることを App が知らせるのに使う */
  showsRef?: React.MutableRefObject<((todo: Todo) => boolean) | null>
}

/** チャートの最小の高さ（これより低い窓では、ガントの画面ごとスクロールする） */
const CHART_MIN_HEIGHT = 320

interface DatedSubTask {
  subTask: SubTask
  bar: TodoBar
  /** 日付を両方消した行を、直し終わるまで残している（バーは出さない） */
  undated?: boolean
}

interface ChartGroup {
  todo: Todo
  todoBar: TodoBar | null
  allSubTasks: SubTask[]
  datedSubTasks: DatedSubTask[]
  undatedSubTaskCount: number
  subTaskCount: number
  anchorDate: string | null
}

interface ChartCategorySection {
  /** 期限超過と遅れの件数。畳んでいても見出しで分かるように出す */
  late: { overdue: number; behind: number }
  key: CategoryFilterKey
  label: string
  color: string
  groups: ChartGroup[]
  totalCount: number
  allDone: boolean
  collapsed: boolean
}

interface InteractionState {
  targetType: 'todo' | 'subtask'
  targetId: string
  ownerTodoId: string
  mode: 'move' | 'resizeStart' | 'resizeEnd'
  originClientX: number
  /** つかんだときの横のスクロール位置と、時間軸の左端。動かしながら横に送っても、つかんだ所の日付からずれないように */
  originScrollLeft: number
  originTimelineStart: string
  /** つかんだときの日付。離すまでにほかの人が変えていたら、上書きせずに知らせる */
  grabbedDates?: { start_date: string | null; due_date: string | null }
  originalStartDate: string
  originalEndDate: string
  previewStartDate: string
  previewEndDate: string
  moved: boolean
}

type DatesAfter = Map<string, { after: { start_date: string | null; due_date: string | null } }>
/** バーを離してから、保存と読み直しが終わるまでの置き場所。離した瞬間に元の位置へ戻って見えないようにする */
interface SettlingDrag { tasks: DatesAfter; children: DatesAfter }

interface GanttBaselineSnapshot {
  capturedAt: string
  todos: Record<string, TodoBar>
  subTasks: Record<string, TodoBar>
}

interface DependencyDragState {
  predecessorTodoId: string
  originX: number
  originY: number
  pointerX: number
  pointerY: number
  hoverSuccessorTodoId: string | null
}

interface PanDragState {
  originClientX: number
  originScrollLeft: number
}

export function createGanttAddSession() {
  return {
    parent: null as string | null,
    draft: { title: '', startDate: '', dueDate: '' },
    queue: createSubtaskQueue()
  }
}

interface NewSubTaskDraft {
  title: string
  startDate: string
  dueDate: string
}

interface UndoEntry {
  label: string
  /** 戻す。全部は戻せなかったときは、知らせる文を返す。戻したことを自分で知らせたときは false を返す */
  run: () => Promise<string | null | void | false>
  /** この変更の知らせの key（「1つ戻る」で戻したら、その知らせを「元に戻しました」で置き換える） */
  toastKey: string
  /** 何を変えたか。同じものを変えられなかった知らせを片付けるのに使う（なければ toastKey と同じ） */
  about?: string
}
/** 日程を続けて変えたとき、知らせはいちばん新しい1枚だけにする */
const SCHEDULE_TOAST_KEY = 'gantt-schedule'
const DEPENDENCY_TOAST_KEY = 'gantt-dependency'

type EditableTodoField = 'start_date' | 'due_date' | 'progress' | 'assignee_id'
type EditableSubTaskField = 'title' | 'start_date' | 'due_date' | 'progress' | 'done' | 'assignee_id'
type GanttLeftColumnKey = 'title' | 'start' | 'due' | 'progress' | 'assignee'
/** 左の表で出し入れできる列（タスク名はいつも出す） */
type GanttOptionalColumnKey = Exclude<GanttLeftColumnKey, 'title'>
type GroupMode = 'category' | 'assignee'
type DayKind = 'weekend' | 'holiday' | null
type RangePreset = '14d' | '30d' | '90d' | null
type CategoryFilterKey = string | '__uncategorized__'
const NO_CATEGORY_KEY = '__uncategorized__'
/** 担当者別に並べるときのセクションのキーの接頭辞（カテゴリIDと混ざらないようにする） */
const ASSIGNEE_SECTION_PREFIX = 'assignee:'
/** 最新の進捗ログをツールチップに出すために読む期間（日） */
const PROGRESS_NOTE_LOOKBACK_DAYS = 60
const COLLAPSED_TODO_STORAGE_KEY = 'gantt-collapsed-todo-ids'
const COLLAPSED_SECTIONS_STORAGE_KEY = 'hakobi-gantt-collapsed-sections'
const GANTT_UNSCHEDULED_OPEN_STORAGE_KEY = 'hakobi-gantt-unscheduled-open'
/** この幅以上のガントでは、列幅を変えていない人のタスク名の列を WIDE_TITLE_COLUMN_WIDTH まで広げる */
const WIDE_CHART_WIDTH = 1000
const GANTT_COLUMNS_CUSTOMIZED_STORAGE_KEY = 'hakobi-gantt-columns-customized'
const WIDE_TITLE_COLUMN_WIDTH = 320
const GANTT_BASELINE_STORAGE_KEY = 'gantt-baseline-snapshot'
const GANTT_SCROLL_STATE_STORAGE_KEY = 'gantt-scroll-state'
const GANTT_LEFT_COLUMN_WIDTHS_STORAGE_KEY = 'gantt-left-column-widths'
const GANTT_LEFT_VISIBLE_COLUMNS_STORAGE_KEY = 'gantt-left-visible-columns'
const OPTIONAL_LEFT_COLUMNS: GanttOptionalColumnKey[] = ['start', 'due', 'progress', 'assignee']
const PARENT_ROW_HEIGHT = 38
const SUBTASK_ROW_HEIGHT = 28
const SUBTASK_ADD_ROW_HEIGHT = 70
const CATEGORY_HEADER_HEIGHT = 34
const PARENT_BAR_HEIGHT = 20
const SUBTASK_BAR_HEIGHT = 14
const DEPENDENCY_HANDLE_SIZE = 10
const DEPENDENCY_TARGET_HANDLE_SIZE = 14
const DEPENDENCY_TARGET_INSET = 2
const RANGE_PADDING_DAYS = 5
/** 伸ばした期間を描くマスの上限（日表示で約1年半） */
const MAX_EXTENDED_UNITS = 550
const LEFT_COLUMN_GAP = 8
const LEFT_TABLE_HORIZONTAL_PADDING = 32
const LEFT_TABLE_CATEGORY_STRIPE_WIDTH = 3
const LEFT_COLUMN_DEFS: Array<{ key: GanttLeftColumnKey; label: string; min: number; max: number }> = [
  { key: 'title', label: 'タスク', min: 120, max: 520 },
  { key: 'start', label: '開始', min: 54, max: 140 },
  { key: 'due', label: '期限', min: 54, max: 140 },
  { key: 'progress', label: '進捗', min: 44, max: 120 },
  { key: 'assignee', label: '担当', min: 56, max: 220 }
]
const DEFAULT_LEFT_COLUMN_WIDTHS: GanttLeftColumnWidths = {
  // 既定では左の表にタスク名だけを出すので、名前が読める幅にする（行の「保留」「＋」のボタンの分も見込む）
  title: 220,
  start: 64,
  due: 64,
  progress: 46,
  assignee: 62
}
/** 見出しの −／＋ で1段ずつ動かすズームの順番 */
const ZOOM_ORDER: ZoomMode[] = ['compact', 'normal', 'detail', 'focus']
const ZOOM_LABELS: Record<ZoomMode, string> = {
  compact: 'コンパクト',
  normal: '標準',
  detail: '詳細',
  focus: '集中'
}
const SCALE_LABELS: Record<TimeScale, string> = {
  day: '日',
  week: '週',
  month: '月',
  year: '年'
}
/** ◀▶ の1回で送る量（lib/ganttScroll の STEP_UNITS） */
const STEP_LABELS: Record<TimeScale, string> = { day: '1週間', week: '4週間', month: '3か月', year: '1年' }
const RANGE_PRESETS: Array<{ key: Exclude<RangePreset, null>; label: string; startOffset: number; endOffset: number }> = [
  { key: '14d', label: '14日', startOffset: -7, endOffset: 7 },
  { key: '30d', label: '30日', startOffset: -15, endOffset: 15 },
  { key: '90d', label: '90日', startOffset: -45, endOffset: 45 }
]
const GANTT_SURFACE = 'var(--slate-900)'
const GANTT_CATEGORY_SURFACE = 'var(--gantt-heading)'
const GANTT_LINE = 'color-mix(in srgb, var(--c-a3b1c6) 22%, transparent)'
const GANTT_TEXT = 'var(--c-edf2f7)'
const GANTT_MUTED = 'var(--c-bac5d8)'
const TODAY_LINE_COLOR = 'var(--blue-400)'
/** 土日・祝日の見出しの塗り。赤は期限超過だけに使うので、曜日には色を付けない */
const NON_WORKING_HEADER = 'color-mix(in srgb, var(--slate-400) 13%, transparent)'
/** 「遅れ」と判定する日数の選択肢（予定より何日分以上遅れていたら遅れにするか） */
/** 親タスクの行の上に引く区切り線（タスクのまとまりが分かるように、サブタスク間より濃くする） */
const TASK_DIVIDER_COLOR = 'var(--c-3b4258)'
const SUBTASK_DIVIDER_COLOR = 'var(--c-23283a)'

function getTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

interface PersistedGanttViewSettings {
  zoom: ZoomMode
  timeScale: TimeScale
  groupMode: GroupMode
  order: GanttOrder
  behindThresholdDays: number
  workingDaysOnly: boolean
  states: GanttState[]
  showTodoLists: boolean
  showBarNames: boolean
  showSubtasks: boolean
  showOutOfRange: boolean
  showUnscheduled: boolean
  showScheduleSignals: boolean
  showBaseline: boolean
  rangeMode: 'auto' | 'manual'
  manualStart: string
  manualEnd: string
  manualPreset: RangePreset
}

interface PersistedGanttScrollState {
  timeScale: TimeScale
  leftDate: string | null
  leftOffset: number
  scrollLeft: number
  scrollTop: number
  unitWidth?: number
  /** 見えている左端から今日の線までの幅。表示単位やズームを変えたとき、今日が見えていたら見えたままにする */
  todayOffset?: number | null
  /** 覚えた日。日が変わって初めて開いたときは、前に見ていた所ではなく今日から始める */
  savedOn?: string
}

interface EditingTodoCell {
  original: string | number | null | undefined
  /** 開始を期限より後ろにしたときの、一緒に動かす期限 */
  due?: string
  todoId: string
  field: EditableTodoField
  initial: string
  value: string
}

interface EditingSubTaskCell {
  original: string | number | boolean | null | undefined
  due?: string
  subTaskId: string
  field: EditableSubTaskField
  initial: string
  value: string
}

interface GanttLeftColumnWidths {
  title: number
  start: number
  due: number
  progress: number
  assignee: number
}

interface LeftColumnResizeState {
  column: GanttLeftColumnKey
  originClientX: number
  originalWidth: number
  /** つかんだときの文字の大きさの倍率（画面上の移動量を 100% の幅に直す） */
  scale: number
}

function leftColumnDef(key: GanttLeftColumnKey): { key: GanttLeftColumnKey; label: string; min: number; max: number } {
  return LEFT_COLUMN_DEFS.find((column) => column.key === key) ?? LEFT_COLUMN_DEFS[0]
}

function clampLeftColumnWidth(key: GanttLeftColumnKey, width: number): number {
  const column = leftColumnDef(key)
  return clamp(Math.round(width), column.min, column.max)
}

function loadGanttLeftColumnWidths(): GanttLeftColumnWidths {
  const defaults: GanttLeftColumnWidths = { ...DEFAULT_LEFT_COLUMN_WIDTHS }

  try {
    const raw = window.localStorage.getItem(GANTT_LEFT_COLUMN_WIDTHS_STORAGE_KEY)
    if (!raw) return defaults

    const parsed = JSON.parse(raw) as Partial<Record<GanttLeftColumnKey, unknown>>
    const next: GanttLeftColumnWidths = { ...defaults }
    for (const column of LEFT_COLUMN_DEFS) {
      const value = parsed[column.key]
      next[column.key] = typeof value === 'number' && Number.isFinite(value)
        ? clampLeftColumnWidth(column.key, value)
        : defaults[column.key]
    }
    return next
  } catch {
    return defaults
  }
}

// 左の表に出す列（開始・期限・進捗・担当）。既定はタスク名だけ（バーの上にも名前・担当・進捗が出るので、時間軸を広く見せる）
function loadVisibleLeftColumns(): GanttOptionalColumnKey[] {
  try {
    const raw = window.localStorage.getItem(GANTT_LEFT_VISIBLE_COLUMNS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return OPTIONAL_LEFT_COLUMNS.filter((key) => parsed.includes(key))
  } catch {
    return []
  }
}

/** 進捗の欄に打った数。全角の数字と % も読む。空なら null */
function typedProgress(typed: string): number | null {
  const text = typed.normalize('NFKC').replace(/[%\s]/g, '')
  return text ? /^\d+(\.\d+)?$/.test(text) ? Math.round(Number(text)) : NaN : null
}

/** 進捗の欄に 0〜100 でない数を打ったときの知らせ。黙って丸めると、500 のような打ち間違いが 100%（完了）になる */
function progressRangeProblem(typed: string, current: string): string | null {
  const progress = typedProgress(typed)
  return progress === null || (progress >= 0 && progress <= 100) ? null : `進捗は0〜100で入力してください（${current}%のまま変えていません）`
}

/**
 * 表の進捗の欄。前の数字を選んでおき、打つと置き換わるようにする（20% に 50 と打つと 2050、つまり 100% で完了になっていた）。
 * number の欄は、日本語入力のまま打った全角の数字を捨てるので、文字の欄にする
 */
function ProgressCellInput({ value, initial, onValueChange, onBlur, onKeyDown }: {
  value: string
  initial: string
  onValueChange: (value: string) => void
  onBlur: () => void
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
}): React.JSX.Element {
  return (
    <input
      autoFocus
      inputMode="numeric"
      aria-label="進捗（%）"
      value={value}
      onFocus={({ currentTarget }) => {
        // 行が別の見出しへ移ると、打っている途中で欄が作り直される。打ちかけを選ぶと、次の数字で置き換わってしまう
        if (value === initial) currentTarget.select()
        else currentTarget.setSelectionRange(value.length, value.length)
      }}
      onChange={(event) => onValueChange(event.target.value)}
      onBlur={onBlur}
      onKeyDown={(event) => {
        const step = event.nativeEvent.isComposing ? 0 : event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
        const progress = typedProgress(value)
        if (step && progress !== null && progress >= 0) {
          event.preventDefault()
          onValueChange(String(clamp(progress + step, 0, 100)))
        }
        onKeyDown(event)
      }}
      style={{ ...tableInputStyle, width: '100%' }}
    />
  )
}

/** 表の欄を Enter・Esc で閉じたら、フォーカスを同じセルへ戻す（本文へ外れると、続けて Enter で直せない） */
function returnToCell(editor: HTMLElement): void {
  const row = editor.parentElement
  const index = row ? Array.from(row.children).indexOf(editor) : -1
  window.requestAnimationFrame(() => {
    if (!row || !isFocusLost()) return
    const cell = row.children[index]
    const button = cell?.matches('button') ? cell : cell?.querySelector('button') ?? row.querySelector('button')
    if (button instanceof HTMLButtonElement) button.focus({ preventScroll: true })
  })
}

/** 端の欄の Tab。移る途中で欄が消えるとフォーカスが画面の先頭へ飛ぶので、ブラウザーが選んだ行き先へ移し直す */
function keepTabTarget(editor: HTMLElement): void {
  editor.addEventListener('blur', ({ relatedTarget }) => {
    window.requestAnimationFrame(() => {
      if (relatedTarget instanceof HTMLElement && relatedTarget.isConnected && isFocusLost()) relatedTarget.focus()
    })
  }, { once: true })
}

/** 左の表の何列目の部品か。表の外なら -1 */
const cellColumnOf = (target: Element): number =>
  Array.from(target.closest('.tarbo-gantt-left-grid')?.children ?? []).findIndex((cell) => cell.contains(target))

/** Tab・Shift+Tab で移る、同じ行のとなりの欄のボタン。押すと直せない欄（タスク名・ToDoリストの進捗）は飛ばす */
function nextCellButton(editor: HTMLElement, back: boolean, hasEditableTitle: boolean): HTMLButtonElement | null {
  const cells = Array.from(editor.closest('.tarbo-gantt-left-grid')?.children ?? [])
  const here = cells.findIndex((cell) => cell.contains(editor))
  const rest = back ? cells.slice(hasEditableTitle ? 0 : 1, here).reverse() : cells.slice(here + 1)
  for (const cell of rest) {
    const button = cell instanceof HTMLButtonElement ? cell : cell.querySelector('button')
    if (button && button.offsetWidth > 0) return button
  }
  return null
}

function visibleLeftColumnDefsFor(visibleColumns: GanttOptionalColumnKey[]): typeof LEFT_COLUMN_DEFS {
  return LEFT_COLUMN_DEFS.filter((column) => column.key === 'title' || visibleColumns.includes(column.key))
}

function leftGridTemplateFor(widths: GanttLeftColumnWidths, visibleColumns: GanttOptionalColumnKey[]): string {
  return visibleLeftColumnDefsFor(visibleColumns).map((column) => `${widths[column.key]}px`).join(' ')
}

function leftTableWidthFor(widths: GanttLeftColumnWidths, visibleColumns: GanttOptionalColumnKey[]): number {
  const columns = visibleLeftColumnDefsFor(visibleColumns)
  const columnTotal = columns.reduce((total, column) => total + widths[column.key], 0)
  return columnTotal
    + LEFT_COLUMN_GAP * (columns.length - 1)
    + LEFT_TABLE_HORIZONTAL_PADDING
    + LEFT_TABLE_CATEGORY_STRIPE_WIDTH
}

function defaultGanttViewSettings(): PersistedGanttViewSettings {
  return {
    zoom: 'detail',
    timeScale: 'day',
    groupMode: 'category',
    order: readGanttOrder(undefined, window.localStorage.getItem('task-list-sort')),
    behindThresholdDays: DEFAULT_BEHIND_THRESHOLD_DAYS,
    workingDaysOnly: false,
    states: [...OPEN_STATES],
    showTodoLists: true,
    showBarNames: false,
    showSubtasks: true,
    showOutOfRange: true,
    showUnscheduled: true,
    showScheduleSignals: true,
    showBaseline: true,
    rangeMode: 'auto',
    manualStart: '',
    manualEnd: '',
    manualPreset: null
  }
}

function loadGanttViewSettings(): PersistedGanttViewSettings {
  const defaults = defaultGanttViewSettings()

  try {
    const raw = window.localStorage.getItem(GANTT_VIEW_SETTINGS_STORAGE_KEY)
    if (!raw) return defaults

    // statusFilter は、状態を1つだけ選べた頃の値
    const parsed = JSON.parse(raw) as Partial<PersistedGanttViewSettings> & { statusFilter?: unknown }
    return {
      zoom: parsed.zoom === 'compact' || parsed.zoom === 'normal' || parsed.zoom === 'detail' || parsed.zoom === 'focus'
        ? parsed.zoom
        : defaults.zoom,
      timeScale: parsed.timeScale === 'day' || parsed.timeScale === 'week' || parsed.timeScale === 'month' || parsed.timeScale === 'year'
        ? parsed.timeScale
        : defaults.timeScale,
      groupMode: parsed.groupMode === 'assignee' ? 'assignee' : defaults.groupMode,
      order: parsed.order ? readGanttOrder(parsed.order, null) : defaults.order,
      behindThresholdDays: typeof parsed.behindThresholdDays === 'number' && BEHIND_THRESHOLD_OPTIONS.includes(parsed.behindThresholdDays)
        ? parsed.behindThresholdDays
        : defaults.behindThresholdDays,
      workingDaysOnly: typeof parsed.workingDaysOnly === 'boolean' ? parsed.workingDaysOnly : defaults.workingDaysOnly,
      states: readGanttStates(parsed.states, parsed.statusFilter),
      showTodoLists: typeof parsed.showTodoLists === 'boolean' ? parsed.showTodoLists : defaults.showTodoLists,
      showBarNames: typeof parsed.showBarNames === 'boolean' ? parsed.showBarNames : defaults.showBarNames,
      showSubtasks: typeof parsed.showSubtasks === 'boolean' ? parsed.showSubtasks : defaults.showSubtasks,
      showOutOfRange: typeof parsed.showOutOfRange === 'boolean' ? parsed.showOutOfRange : defaults.showOutOfRange,
      showUnscheduled: typeof parsed.showUnscheduled === 'boolean' ? parsed.showUnscheduled : defaults.showUnscheduled,
      showScheduleSignals: typeof parsed.showScheduleSignals === 'boolean'
        ? parsed.showScheduleSignals
        : defaults.showScheduleSignals,
      showBaseline: typeof parsed.showBaseline === 'boolean' ? parsed.showBaseline : defaults.showBaseline,
      rangeMode: parsed.rangeMode === 'manual' && isPeriodDate(parsed.manualStart) && isPeriodDate(parsed.manualEnd)
        ? 'manual' : 'auto',
      manualStart: isPeriodDate(parsed.manualStart) ? parsed.manualStart : defaults.manualStart,
      manualEnd: isPeriodDate(parsed.manualEnd) ? parsed.manualEnd : defaults.manualEnd,
      manualPreset: parsed.manualPreset === '14d' || parsed.manualPreset === '30d' || parsed.manualPreset === '90d'
        ? parsed.manualPreset
        : null
    }
  } catch {
    return defaults
  }
}

function loadStringList(storageKey: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string')
  } catch {
    return []
  }
}

function normalizeBar(startDate: string, endDate: string): TodoBar {
  return startDate <= endDate ? { startDate, endDate } : { startDate: endDate, endDate: startDate }
}

function interactionAt(drag: InteractionState, clientX: number, width: number, scale: TimeScale, scrollLeft: number, timelineStart: string): InteractionState {
  const scrolled = scrollLeft - drag.originScrollLeft + diffUnits(timelineStart, drag.originTimelineStart, scale) * width
  const units = Math.round((clientX - drag.originClientX + scrolled) / width)
  const { originalStartDate: start, originalEndDate: end, mode } = drag
  const { startDate: previewStartDate, endDate: previewEndDate } = draggedDates(mode, start, end, scale, units)
  if (drag.previewStartDate === previewStartDate && drag.previewEndDate === previewEndDate) return drag
  return { ...drag, previewStartDate, previewEndDate, moved: true }
}

/** ドラッグで変わるサブタスクの日付。動かすだけなら、入れていないほうの日付は空のままにする（親と同じ。端を引いたときは、その端の日付を入れる） */
function subTaskDragDates({ grabbedDates, mode, previewStartDate, previewEndDate }: InteractionState): Pick<SubTask, 'start_date' | 'due_date'> {
  return {
    start_date: mode !== 'resizeStart' && !grabbedDates?.start_date ? null : previewStartDate,
    due_date: mode !== 'resizeEnd' && !grabbedDates?.due_date ? null : previewEndDate
  }
}

const cellRowId = (cell: EditingTodoCell | EditingSubTaskCell): string => 'todoId' in cell ? cell.todoId : cell.subTaskId

const DUE_MOVED = '期限も一緒に動かしました'

type CellEdit = EditingTodoCell | EditingSubTaskCell
const isDateField = (field: CellEdit['field']): boolean => field === 'start_date' || field === 'due_date'
/** 片方を変えると、もう片方も変わる */
const isProgressField = (field: CellEdit['field']): boolean => field === 'progress' || field === 'done'
/**
 * Alt+矢印で動かした日程。Alt を離すまでの分を1つにまとめる。plan は、保存が終わるまでバーと表に出しておく日程。
 * origin は、押し始めたときに見えていた期限（なければ開始日）。from は、そのときの日程で、ほかの人の変更と照合する（自分の前の変更でどこまで動くか分からないときは空）
 */
interface KeyMove { todoId: string; whole: boolean; start: string | null; due: string | null; plan: SettlingDrag; origin: string | null; from?: Pick<Todo, 'start_date' | 'due_date'> }
type PendingEdit = CellEdit | KeyMove
/** 保存を待っている分。離したばかりのバーも入れる */
type WaitingEdit = CellEdit | Pick<KeyMove, 'plan'>
const keyDrag = ({ todoId, whole, start, due }: Pick<KeyMove, 'todoId' | 'whole' | 'start' | 'due'>): Parameters<typeof buildPreview>[3] =>
  ({ targetId: todoId, mode: whole ? 'move' : 'resizeEnd', previewStartDate: (start ?? due)!, previewEndDate: (due ?? start)! })
/** 何を直した欄か（知らせの about。開始と期限は、どちらも日程） */
const cellAbout = (cell: CellEdit): string =>
  `${isDateField(cell.field) ? 'dates' : cell.field === 'assignee_id' ? 'assignee' : cell.field}:${cellRowId(cell)}`
/** 欄の保存に失敗した知らせ。次の行を直しているあいだに出るので、どの行のことかを書く */
const cellFailure = (title: string, error: unknown): string => `「${title}」を変えられませんでした。${conflictMessage(error, '')}`
/** 動かしたバーを保存できなかった知らせ。返事を待つあいだに別の行へ移れるので、どの行のことかを書く */
const moveFailure = (title: string | undefined, reason: string): string => `${title ? `「${title}」の` : ''}日程を変えられませんでした。${reason}`
/** 保存を待っている分に、この行のこの欄の値があれば返す（空にする分は ''、なければ undefined） */
function waitingValue(field: CellEdit['field'], rowId: string, saving: WaitingEdit[]): string | undefined {
  for (const edit of [...saving].reverse()) {
    if ('plan' in edit) {
      const after = edit.plan.tasks.get(rowId)?.after ?? edit.plan.children.get(rowId)?.after
      if (after && (field === 'start_date' || field === 'due_date')) return after[field] ?? ''
    } else if (cellRowId(edit) === rowId) {
      if (edit.field === field) return edit.value
      if (field === 'due_date' && edit.due) return edit.due
    }
  }
  return undefined
}
/** その行の今の日付。保存を待っている分があれば、そちら（期限を延ばしてすぐ開始を直したときに、古い期限と比べない） */
function currentDate(field: 'start_date' | 'due_date', row: Pick<Todo | SubTask, 'id' | 'start_date' | 'due_date'>, saving: WaitingEdit[]): string | null {
  return (waitingValue(field, row.id, saving) ?? row[field]?.slice(0, 10)) || null
}
/** 打った期限が開始日より前のときの知らせ（開いただけの欄は、先行に合わせて開始が動いたあとでも、そのまま閉じられる）。開始を期限より後ろにしたときは、期間を保って期限も動かす（dueAfterStart） */
function dueProblem(edit: CellEdit | null, row: Todo | SubTask | undefined, saving: WaitingEdit[]): string | null {
  const start = edit?.field === 'due_date' && edit.value && edit.value !== edit.initial && row ? currentDate('start_date', row, saving) : null
  return start && start > edit!.value ? `期限は開始日（${shortDateLabel(start)}）以降にしてください。Esc で元の期限に戻せます` : null
}
/**
 * 欄を開いたときの値。同じ欄の保存を待っていれば、待っている値から直す。
 * 自分の前の変更でこの欄が動くかもしれないあいだ（changing）は、original を空けておき、送る時点の値と比べる
 */
function openedCell(field: CellEdit['field'], row: Todo | SubTask, saving: WaitingEdit[], changing: boolean): Pick<EditingSubTaskCell, 'value' | 'initial' | 'original'> {
  const saved = (row as Partial<Record<CellEdit['field'], string | number | null>>)[field]
  const done = 'done' in row ? Boolean(row.done) : (row as Todo).status === 'done'
  const waiting = waitingValue(field, row.id, saving)
  const value = field === 'start_date' || field === 'due_date' ? currentDate(field, row, saving) ?? ''
    : field === 'progress' ? String(waiting === undefined ? clamp(done ? 100 : row.progress ?? 0, 0, 100) : typedProgress(waiting))
    : waiting !== undefined ? waiting.trim()
    : field === 'done' ? done ? 'done' : 'active' : String(saved ?? '')
  return { value, initial: value, original: changing ? undefined : saved }
}
/** 保存する中身。開始を期限より後ろにしたら、一緒に動かす期限を添える */
function withShiftedDue<T extends CellEdit>(edit: T, row: Todo | SubTask, saving: WaitingEdit[]): T {
  const due = edit.field === 'start_date' && dueAfterStart(edit.value, { start: currentDate('start_date', row, saving), due: currentDate('due_date', row, saving) })
  return due ? { ...edit, due } : edit
}

function previewBar(dates: { start_date: string | null; due_date: string | null } | undefined): TodoBar | null {
  if (!dates || (!dates.start_date && !dates.due_date)) return null
  return normalizeBar(dates.start_date ?? dates.due_date!, dates.due_date ?? dates.start_date!)
}

function isTodoBar(value: unknown): value is TodoBar {
  if (!value || typeof value !== 'object') return false

  const candidate = value as Partial<TodoBar>
  return typeof candidate.startDate === 'string' && typeof candidate.endDate === 'string'
}

function loadBaselineSnapshot(): GanttBaselineSnapshot | null {
  try {
    const raw = window.localStorage.getItem(GANTT_BASELINE_STORAGE_KEY)
    if (!raw) return null

    const parsed = JSON.parse(raw) as Partial<GanttBaselineSnapshot>
    if (typeof parsed.capturedAt !== 'string') return null

    const todos = Object.fromEntries(
      Object.entries(parsed.todos ?? {}).filter((entry): entry is [string, TodoBar] => isTodoBar(entry[1]))
    )
    const subTasks = Object.fromEntries(
      Object.entries(parsed.subTasks ?? {}).filter((entry): entry is [string, TodoBar] => isTodoBar(entry[1]))
    )

    return { capturedAt: parsed.capturedAt, todos, subTasks }
  } catch {
    return null
  }
}

function dragDateLabel(drag: InteractionState): string {
  const { previewStartDate: start, previewEndDate: end } = drag
  const days = drag.mode === 'resizeEnd'
    ? diffCalendarDays(end, drag.originalEndDate)
    : diffCalendarDays(start, drag.originalStartDate)
  return `${shortDateLabel(start)} → ${shortDateLabel(end)}（${days > 0 ? '+' : ''}${days}日）`
}

function isCurrentUnit(unitStart: string, todayKey: string, scale: TimeScale): boolean {
  return startOfUnit(unitStart, scale) === startOfUnit(todayKey, scale)
}

function getUnitBackground(unitStart: string, todayKey: string, scale: TimeScale, dayKind: DayKind): string {
  if (isCurrentUnit(unitStart, todayKey, scale)) return 'var(--blue-950)'
  if (dayKind) return NON_WORKING_HEADER
  return 'transparent'
}

function getDraftSubTaskBar(draft: NewSubTaskDraft): TodoBar | null {
  const start = draft.startDate || null
  const end = draft.dueDate || null
  if (!start && !end) return null
  if (start && end) return normalizeBar(start, end)
  const singleDay = start ?? end!
  return { startDate: singleDay, endDate: singleDay }
}

function outOfRangeDirection(bar: TodoBar, rangeStart: string, rangeEnd: string): 'before' | 'after' | null {
  if (bar.endDate < rangeStart) return 'before'
  if (bar.startDate > rangeEnd) return 'after'
  return null
}

function isDateKeyFormat(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function loadGanttScrollState(): PersistedGanttScrollState | null {
  try {
    const raw = window.localStorage.getItem(GANTT_SCROLL_STATE_STORAGE_KEY)
    if (!raw) return null

    const parsed = JSON.parse(raw) as Partial<PersistedGanttScrollState>
    const timeScale = parsed.timeScale === 'day' || parsed.timeScale === 'week' || parsed.timeScale === 'month' || parsed.timeScale === 'year'
      ? parsed.timeScale
      : null
    if (!timeScale) return null
    if (typeof parsed.savedOn === 'string' && parsed.savedOn !== getTodayKey()) return null

    const leftDate = typeof parsed.leftDate === 'string' && isDateKeyFormat(parsed.leftDate)
      ? parsed.leftDate
      : null
    const leftOffset = typeof parsed.leftOffset === 'number' && Number.isFinite(parsed.leftOffset)
      ? Math.max(0, parsed.leftOffset)
      : 0
    const scrollLeft = typeof parsed.scrollLeft === 'number' && Number.isFinite(parsed.scrollLeft)
      ? Math.max(0, parsed.scrollLeft)
      : 0
    const scrollTop = typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop)
      ? Math.max(0, parsed.scrollTop)
      : 0
    const unitWidth = typeof parsed.unitWidth === 'number' && Number.isFinite(parsed.unitWidth) && parsed.unitWidth > 0
      ? parsed.unitWidth
      : undefined

    return {
      timeScale,
      leftDate,
      leftOffset,
      scrollLeft,
      scrollTop,
      unitWidth
    }
  } catch {
    return null
  }
}

function parentTone(todo: Todo): { background: string; border: string; text: string; fill: string; label: string } {
  return STATUS_TONE[todo.status] ?? STATUS_TONE.active
}

function subTaskTone(subTask: SubTask, todayKey: string): {
  background: string
  border: string
  text: string
  statusLabel: string
  borderStyle: 'solid' | 'dashed'
} {
  if (Boolean(subTask.done)) {
    return {
      background: 'linear-gradient(90deg, var(--gantt-sub-done-from), var(--gantt-sub-done-to))',
      border: 'var(--green-300)',
      text: 'var(--green-50)',
      statusLabel: '完了',
      borderStyle: 'solid'
    }
  }

  // 開始日だけのサブタスクは、開始日を過ぎても期限超過にしない（タスクと同じ）
  const overdue = Boolean(subTask.due_date) && getSubTaskBar(subTask)!.endDate < todayKey

  return overdue
    ? {
      background: 'var(--c-3f1d1d)',
      border: 'var(--red-300)',
      text: 'var(--red-50)',
      statusLabel: '期限超過',
      borderStyle: 'solid'
    }
    : {
      background: 'color-mix(in srgb, var(--blue-900) 50.2%, transparent)',
      border: 'var(--blue-400)',
      text: 'var(--blue-50)',
      statusLabel: subTask.status === 'on_hold' ? '保留中' : subTask.status === 'not_started' ? '未着手' : '進行中',
      borderStyle: 'solid'
    }
}

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}

/** ◀▶・「今日」・ホイールで流れている途中なら、その場で止める */
function stopScrolling(container: HTMLDivElement): void {
  container.scrollTo({ left: container.scrollLeft, behavior: 'instant' })
}

function rowTimelineStyle(height: number, unitWidth: number, timelineWidth: number, nonWorkingBackground: string | null): React.CSSProperties {
  const gridLines = `repeating-linear-gradient(to right, transparent 0, transparent ${unitWidth - 1}px, ${GANTT_LINE} ${unitWidth - 1}px, ${GANTT_LINE} ${unitWidth}px)`
  return {
    // 文字の選択が残ると、次にバーをつかんだときに文字のドラッグが始まり、日程が動かない
    userSelect: 'none',
    position: 'relative',
    width: timelineWidth,
    minWidth: timelineWidth,
    height,
    backgroundColor: GANTT_SURFACE,
    // 罫線を上に、土日祝の塗り（1枚の SVG）を下に重ねる
    backgroundImage: nonWorkingBackground ? `${gridLines}, ${nonWorkingBackground}` : gridLines,
    backgroundSize: nonWorkingBackground ? `auto, ${timelineWidth}px 100%` : undefined,
    backgroundRepeat: nonWorkingBackground ? 'repeat, no-repeat' : undefined,
    cursor: 'grab'
  }
}

function formatNoteDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10)
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** バーにマウスを乗せたときのツールチップ。担当・進捗・予定との差・最新の進捗ログ・要相談をまとめる */
function buildTodoBarTooltip(options: {
  todo: Todo
  bar: TodoBar
  outside: 'before' | 'after' | null
  health: ScheduleHealthInfo | null
  progress: number
  latestNote: ProgressNote | null
  lastReportAt: string | null
  discussionCount: number
  /** ToDoリストの項目の進み具合（例: 今回 3/5・残り2） */
  checklistText?: string
  /** 担当を書くか（個人用に担当はない） */
  multiUser: boolean
}): string {
  const { todo, bar, outside, health, progress, latestNote, lastReportAt, discussionCount } = options
  const assignees = [todo.assignee_name, ...(todo.co_assignees ?? []).map((item) => item.display_name)].filter(Boolean)
  const owner = options.multiUser && `担当: ${assignees.length > 0 ? assignees.join('、') : '未割り当て'}`
  const lines = todo.list_mode
    ? [
      todo.title,
      'ToDoリスト。詳細かリストの画面で項目をチェックします',
      ...[[owner, options.checklistText].filter(Boolean).join(' ・ ')].filter(Boolean),
      todo.status === 'done'
        ? `期間: ${shortDateLabel(bar.startDate)} → ${shortDateLabel(bar.endDate)}（終えたリスト）`
        : todo.due_date ? `期間: ${shortDateLabel(bar.startDate)} → ${shortDateLabel(bar.endDate)}` : `開始: ${shortDateLabel(bar.startDate)}・期限なし`
    ]
    : [
      todo.title,
      `状態: ${STATUS_TONE[todo.status].label}`,
      [owner, `進捗 ${progress}%`, health?.label].filter(Boolean).join(' ・ '),
      `${todo.due_date ? `期間: ${shortDateLabel(bar.startDate)} → ${shortDateLabel(bar.endDate)}` : `開始: ${shortDateLabel(bar.startDate)}・期限なし`}${outside ? `（${outside === 'before' ? '表示期間より前' : '表示期間より後'}）` : ''}`
    ]
  if (health && health.status !== 'done' && health.status !== 'future') {
    // 「順調」と判定した差（遅れとみなす日数未満）は「遅れ」と書かない
    const gapDays = (value: number): number => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10
    const gap = health.status === 'behind' || (health.status === 'overdue' && health.behindDays >= 0.5)
      ? `（約${gapDays(health.behindDays)}日分の遅れ）`
      : health.status === 'ahead' ? `（約${gapDays(-health.behindDays)}日分の先行）`
        : Math.abs(health.behindDays) >= 0.5 ? `（予定より約${gapDays(Math.abs(health.behindDays))}日分${health.behindDays > 0 ? '少なめ。遅れとみなす日数には届いていません' : '多め'}）` : ''
    lines.push(`今日時点の予定 ${health.expectedProgress}% ／ 実績 ${progress}%${gap}`)
  }
  lines.push('')
  if (latestNote) {
    const body = latestNote.body.replace(/\s+/g, ' ').trim()
    lines.push(`最新の進捗ログ（${formatNoteDateTime(latestNote.created_at)} ${latestNote.author_name ?? '自分'}）`)
    lines.push(body.length > 160 ? `${body.slice(0, 157)}…` : body)
  } else if (lastReportAt) {
    lines.push(`最終報告: ${formatNoteDateTime(lastReportAt)}`)
  } else {
    lines.push('進捗ログ: まだありません')
  }
  if (discussionCount > 0) lines.push(`要相談: ${discussionCount}件`)
  return lines.join('\n')
}

function barStartLabel(dateStr: string, scale: TimeScale): string {
  if (scale === 'month') return String(parseDateKey(dateStr).getMonth() + 1)
  if (scale === 'year') return String(parseDateKey(dateStr).getFullYear())
  return shortDateLabel(dateStr)
}

function buildDependencyPath(startX: number, startY: number, endX: number, endY: number): string {
  const endHookX = endX - 10
  const endBendOffset = 12
  const horizontalGap = endX - startX

  const bendY = endY + (startY <= endY ? -endBendOffset : endBendOffset)
  const laneX = horizontalGap >= 36
    ? Math.max(startX + 22, endHookX + 10, startX + 22 + Math.abs(endY - startY) * 0.12)
    : Math.max(startX + 10, endHookX + 10)

  // 終端手前で一度Yをずらしてから右向きに入ることで、終端付近の自己重なりを防ぐ。
  return `M ${startX} ${startY} H ${laneX} V ${bendY} H ${endHookX} V ${endY} H ${endX}`
}

function areDependencyPathsEqual(previous: DependencyPath[], next: DependencyPath[]): boolean {
  if (previous.length !== next.length) return false
  return previous.every((path, index) => path.id === next[index]?.id && path.path === next[index]?.path)
}

function GanttViewContent({
  todos: filteredTodos,
  visibleTodos = filteredTodos,
  categories,
  users = [],
  currentUserId,
  onSelectTodo,
  onUpdateTodo,
  onReorderTodos,
  onStartReorder,
  addSession,
  onOpenSeparateWindow,
  onAddTodo,
  filters,
  assigneeFilter,
  onApplyAssignee,
  standalone = false,
  groupByCategory = false,
  hasAnyTodos = true,
  focusTodoId = null,
  dataLoading = false,
  textScale = 1,
  onShowToast,
  initialHealthFilter = null,
  initialHealthAssigneeId = null,
  showsRef
}: Props): React.JSX.Element {
  const unscheduledSectionRef = useRef<HTMLDivElement>(null)
  const initialSettings = useMemo(() => loadGanttViewSettings(), [])
  const initialScrollState = useMemo(() => loadGanttScrollState(), [])
  const [zoom, setZoom] = useState<ZoomMode>(initialSettings.zoom)
  const [timeScale, setTimeScale] = useState<TimeScale>(initialSettings.timeScale)
  const stepStore = useSteps()
  const [subTasks, setSubTasks] = useState<SubTask[]>([])
  const [dependencies, setDependencies] = useState<TodoDependency[]>([])
  const [scheduleLoaded, setScheduleLoaded] = useState(false)
  const scheduleRequest = useRef(0)
  const [interaction, setInteraction] = useState<InteractionState | null>(null)
  const [settling, setSettling] = useState<SettlingDrag[]>([])
  const [dependencyDrag, setDependencyDrag] = useState<DependencyDragState | null>(null)
  const [dependencyPaths, setDependencyPaths] = useState<DependencyPath[]>([])
  const [loading, setLoading] = useState(true)
  const [states, setStates] = useState<GanttState[]>(initialSettings.states)
  const [showTodoLists, setShowTodoLists] = useState(initialSettings.showTodoLists)
  // 名前は左の表にいつも出ているので、バーには既定で出さない（同じ名前が2回並んで文字が多く見えていた）
  const [showBarNames, setShowBarNames] = useState(initialSettings.showBarNames)
  const [editingTodoCell, setEditingTodoCell] = useState<EditingTodoCell | null>(null)
  const [editingSubTaskCell, setEditingSubTaskCell] = useState<EditingSubTaskCell | null>(null)
  // 直した行は、絞り込みの条件（担当・状態・期限超過など）から外れると消え、担当者別では別の見出しへ移る。
  // となりの欄を直しているあいだは、打ちかけの文字が消えないように、直し始めたときの場所に残す
  const editedRow = useRef<{ id: string; index: number; start: Todo } | null>(null)
  // となりの欄へ移る途中（前の欄を閉じてから、次の欄を開くまで）の、前の欄
  const passingCell = useRef<CellEdit | null>(null)
  const editedCell = editingTodoCell ?? editingSubTaskCell ?? passingCell.current
  const editedSubTaskId = editedCell && 'subTaskId' in editedCell ? editedCell.subTaskId : undefined
  const editedTodoId = editedCell && 'todoId' in editedCell ? editedCell.todoId : subTasks.find((subTask) => subTask.id === editedSubTaskId)?.todo_id
  const todos = useMemo(() => {
    const index = filteredTodos.findIndex((todo) => todo.id === editedTodoId)
    const before = editedRow.current?.id === editedTodoId ? editedRow.current : null
    editedRow.current = index >= 0 ? { id: filteredTodos[index].id, index, start: before?.start ?? filteredTodos[index] } : before
    const held = index < 0 && before && visibleTodos.find((todo) => todo.id === editedTodoId)
    return held ? [...filteredTodos.slice(0, before.index), held, ...filteredTodos.slice(before.index)] : filteredTodos
  }, [editedTodoId, filteredTodos, visibleTodos])
  // 直しているサブタスクの、いちばん新しいバー。日付を両方消しても、直し終わるまで行を残すために控える
  const editedSubTaskBar = useRef<{ id: string; bar: TodoBar } | null>(null)
  /** 行を出すか・どの見出しに置くかを決めるときのタスク */
  const placedAs = (todo: Todo): Todo => todo.id === editedTodoId && editedRow.current ? editedRow.current.start : todo
  // 押してから離すまでは、直した行を動かさない（行が消えて繰り上がると、押した次の行の欄が開かない）
  const [, redraw] = useState(0)
  const holdEditedCell = (event: React.PointerEvent): void => {
    if (!editedCell || (event.target as Element).closest('input, select')) return
    passingCell.current = editedCell
    const release = (): void => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.setTimeout(() => {
        passingCell.current = null
        redraw((count) => count + 1)
      }, 0)
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
  }
  // 表示対象だけを絞る。依存関係の再計算・元に戻す処理には非表示のタスクも必要。
  // 見出しの「期限超過」「遅れ」を押したときの絞り込み（覚えない）
  const [healthFilter, setHealthFilter] = useState<'overdue' | 'behind' | null>(initialHealthFilter)
  // メンバーの「超過」「遅れ」の数から開いたときの、その人。見出しの印・状態・担当の条件を変えたら、ふだんの絞り込みに戻す
  const [countedAssigneeId, setCountedAssigneeId] = useState(initialHealthAssigneeId)
  const keepsCounted = healthFilter === initialHealthFilter && states === initialSettings.states && assigneeFilter?.length === 1 && assigneeFilter[0] === countedAssigneeId
  useEffect(() => { if (!keepsCounted) setCountedAssigneeId(null) }, [keepsCounted])
  const countedFor = keepsCounted ? countedAssigneeId : null
  const isCountedPerson = useCallback((todo: Todo): boolean => countedFor !== null && todo.assignee_id === countedFor && todo.status !== 'done' && todo.status !== 'archived', [countedFor])
  const rowTodos = useMemo(() => showTodoLists ? todos : todos.filter(todo => !todo.list_mode || isCountedPerson(todo)), [isCountedPerson, showTodoLists, todos])
  const rowTodoIds = useMemo(() => new Set(rowTodos.map(todo => todo.id)), [rowTodos])
  const [showSubtasks, setShowSubtasks] = useState(initialSettings.showSubtasks)
  const [showOutOfRange, setShowOutOfRange] = useState(initialSettings.showOutOfRange)
  const [showUnscheduled, setShowUnscheduled] = useState(initialSettings.showUnscheduled)
  // 初回は未配置を畳み、開閉を選んだ人はそのままにする
  const [unscheduledOpen, setUnscheduledOpen] = useState(() => {
    try {
      const saved = window.localStorage.getItem(GANTT_UNSCHEDULED_OPEN_STORAGE_KEY)
      if (saved === '1' || saved === '0') return saved === '1'
    } catch { /* 読めなければ既定 */ }
    return false
  })
  const toggleUnscheduledOpen = useCallback((open: boolean) => {
    setUnscheduledOpen(open)
    try { window.localStorage.setItem(GANTT_UNSCHEDULED_OPEN_STORAGE_KEY, open ? '1' : '0') } catch { /* 覚えられなくても開閉はする */ }
  }, [])
  const [showScheduleSignals, setShowScheduleSignals] = useState(initialSettings.showScheduleSignals)
  const [showBaseline, setShowBaseline] = useState(initialSettings.showBaseline)
  const [rangeMode, setRangeMode] = useState<'auto' | 'manual'>(initialSettings.rangeMode)
  const [manualStart, setManualStart] = useState(initialSettings.manualStart)
  const [manualEnd, setManualEnd] = useState(initialSettings.manualEnd)
  const [manualPreset, setManualPreset] = useState<RangePreset>(initialSettings.manualPreset)
  const [selectedTodoIds, setSelectedTodoIds] = useState<string[]>([])
  const [collapsedTodoIds, setCollapsedTodoIds] = useState<string[]>(() => loadStringList(COLLAPSED_TODO_STORAGE_KEY))
  const [baselineSnapshot, setBaselineSnapshot] = useState<GanttBaselineSnapshot | null>(() => loadBaselineSnapshot())
  const [addingDependency, setAddingDependency] = useState(false)
  const [dependencyDraft, setDependencyDraft] = useState<{ predecessorTodoId: string; successorTodoId: string; lagDays: string | null }>({ predecessorTodoId: '', successorTodoId: '', lagDays: null })
  // 打つまでは、いまの間隔を入れておく（足しただけでは後続を動かさない。詳細から足すとき・線を引くときと同じ）
  const dependencyLagInput = dependencyDraft.lagDays
    ?? String(suggestedDependencyLag(todos.find((todo) => todo.id === dependencyDraft.predecessorTodoId), todos.find((todo) => todo.id === dependencyDraft.successorTodoId)))
  const [dependencyFeedback, setDependencyFeedback] = useState<string | null>(null)
  // できなかったことと入力の不備は、知らせで出す。表示設定の中の欄は、開いているあいだしか見えない
  const reportProblem = useCallback((message: string, about?: string): void => {
    setDependencyFeedback(message)
    onShowToast?.(message, 'error', { about })
  }, [onShowToast])
  const notify = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success', action?: { label?: string; run?: () => void; key?: string; about?: string }): void => {
    if (onShowToast) onShowToast(message, type, action)
    else setDependencyFeedback(message)
  }, [onShowToast])
  const [lastUndoEntry, setShownUndoEntry] = useState<UndoEntry | null>(null)
  // 描き直しを待たずに読む控え（保存を待ってから戻すときに使う）
  const lastUndoRef = useRef<UndoEntry | null>(null)
  const setLastUndoEntry = useCallback((entry: UndoEntry | null): void => {
    lastUndoRef.current = entry
    setShownUndoEntry(entry)
  }, [])
  const [undoPending, setUndoPending] = useState(false)
  const undoRunningRef = useRef(false)
  const runUndo = useCallback(async (entry: UndoEntry): Promise<void> => {
    if (undoRunningRef.current) return
    undoRunningRef.current = true
    setUndoPending(true)
    try {
      const partly = await entry.run()
      if (lastUndoRef.current === entry) setLastUndoEntry(null)
      setDependencyFeedback(`元に戻しました: ${entry.label}`)
      if (partly !== false) notify(partly ?? `元に戻しました（${entry.label}）`, 'success', { key: entry.toastKey })
    } catch (error) {
      if (!isStepsCancelled(error)) reportProblem(conflictMessage(error, '元に戻せませんでした。'))
    } finally {
      undoRunningRef.current = false
      setUndoPending(false)
    }
  }, [notify, reportProblem, setLastUndoEntry])
  /** 変えたことを知らせ、知らせの「元に戻す」と Ctrl+Z の両方で戻せるようにする */
  const announceUndoable = useCallback((message: string, entry: UndoEntry): void => {
    setLastUndoEntry(entry)
    notify(message, 'success', { key: entry.toastKey, about: entry.about ?? entry.toastKey, label: '元に戻す', run: () => void runUndo(entry) })
  }, [notify, runUndo, setLastUndoEntry])
  // 表の日付の欄の保存。計算に使う控えがそろう所（下）で入れる
  const saveCellDateRef = useRef<(todo: Todo, edit: EditingTodoCell) => Promise<void>>(async () => undefined)
  const [isReorderMode, setIsReorderMode] = useState(false)
  const [draggingTodoId, setDraggingTodoId] = useState<string | null>(null)
  const [dragOverTodoId, setDragOverTodoId] = useState<string | null>(null)
  const [draggingSubTaskId, setDraggingSubTaskId] = useState<string | null>(null)
  const [subTaskDropTarget, setSubTaskDropTarget] = useState<{ id: string; position: DropPosition } | null>(null)
  const [reorderPending, setReorderPending] = useState(false)
  const [reorderFeedback, setReorderFeedback] = useState<string | null>(null)
  const [dependencyLayoutVersion, setDependencyLayoutVersion] = useState(0)
  const [scrollStateReady, setScrollStateReady] = useState(false)
  const [leftColumnWidths, setLeftColumnWidths] = useState<GanttLeftColumnWidths>(() => loadGanttLeftColumnWidths())
  // 列幅を自分で変えたことがあるか。変えていなければ、広い画面ではタスク名の列を広げる（1920px でも名前の多くが「…」で切れていた）
  const [hasCustomColumnWidths, setHasCustomColumnWidths] = useState(() => {
    try { return window.localStorage.getItem(GANTT_COLUMNS_CUSTOMIZED_STORAGE_KEY) === '1' } catch { return false }
  })
  const [visibleLeftColumns, setVisibleLeftColumns] = useState<GanttOptionalColumnKey[]>(() => loadVisibleLeftColumns())
  const [resizingLeftColumn, setResizingLeftColumn] = useState<LeftColumnResizeState | null>(null)
  const [panDrag, setPanDrag] = useState<PanDragState | null>(null)
  // 直した欄の保存は待たせない。待つあいだに次の欄で打った数字が捨てられ、39% のつもりが 9% になっていた
  const saveEditRef = useRef<(edit: PendingEdit) => Promise<void>>(async () => undefined)
  const { waiting: savingEdits, enqueue: sendEdit } = useSaveQueue<PendingEdit>((edit) => saveEditRef.current(edit), undoPending || settling.length > 0)
  const waitingEdits = useMemo<WaitingEdit[]>(() => [...settling.map((plan) => ({ plan })), ...savingEdits], [savingEdits, settling])
  // 保存を待っている変更（古い順）と、保存できた変更の戻し方。Ctrl+Z は、押した時点でいちばん新しい変更だけを戻す
  const changingRef = useRef<object[]>([])
  const undoByChange = useRef(new WeakMap<object, UndoEntry>())
  // 返事を待ちきれずにほかの画面へ移ると、残りは描き直されないまま送られ、todos も subTasks も古い。保存できた行を控えて、その続きとして送る
  const leftRef = useRef(false)
  useEffect(() => {
    leftRef.current = false
    return () => { leftRef.current = true }
  }, [])
  const savedRows = useRef(new Map<string, Todo | SubTask>())
  // 読み直した行のほうが新しいので、描き直せたら控えは捨てる（あとからほかの人が変えた値を、古い控えで隠さない）
  useEffect(() => { savedRows.current.clear() }, [subTasks, visibleTodos])
  const latestRow = <T extends Todo | SubTask>(row: T | undefined): T | undefined => row && leftRef.current ? savedRows.current.get(row.id) as T | undefined ?? row : row
  const updateTodo = useCallback(async (id: string, data: UpdateTodoInput): Promise<Todo> => {
    const saved = await onUpdateTodo(id, data)
    savedRows.current.set(id, saved)
    return saved
  }, [onUpdateTodo])
  /** before は、送る前に控えていた戻し方。変わっていなければ、保存できなかった */
  const finishChange = useCallback((change: object, before: UndoEntry | null): void => {
    changingRef.current = changingRef.current.filter((item) => item !== change)
    if (lastUndoRef.current && lastUndoRef.current !== before) undoByChange.current.set(change, lastUndoRef.current)
  }, [])
  const saveEdit = useCallback((edit: PendingEdit): void => {
    changingRef.current.push(edit)
    sendEdit(edit)
  }, [sendEdit])
  /** 順番待ちの外で送る変更（バー・保留・依存関係など）も、Ctrl+Z と画面の移動が待つ相手に入れる */
  const trackMove = useCallback((saving: Promise<unknown>): void => {
    const before = lastUndoRef.current
    changingRef.current.push(saving)
    trackSave(saving)
    void saving.finally(() => finishChange(saving, before))
  }, [finishChange])
  // 担当の欄を ↑↓ や頭文字で選んでいるあいだ。1つ動くたびに保存すると、2つ先の人を選べない
  const pickingByKeyRef = useRef(false)
  const keyMoveRef = useRef<KeyMove | null>(null)
  const [keyMove, setKeyMove] = useState<KeyMove | null>(null)
  useUnloadGuard(() => savingEdits.length > 0 || Boolean(keyMoveRef.current) || [editingTodoCell, editingSubTaskCell].some(cell => cell && cell.value !== cell.initial))
  // 畳んだ見出し。カテゴリ別と担当者別はキーの形が違うので、それぞれの畳み方が残る
  const [collapsedCategoryKeys, setCollapsedCategoryKeys] = useState<CategoryFilterKey[]>(() => loadStringList(COLLAPSED_SECTIONS_STORAGE_KEY))
  useEffect(() => {
    try { window.localStorage.setItem(COLLAPSED_SECTIONS_STORAGE_KEY, JSON.stringify(collapsedCategoryKeys)) } catch { /* 覚えられなくても畳む */ }
  }, [collapsedCategoryKeys])
  const [addingSubTaskTodoId, setAddingSubTaskTodoId] = useState<string | null>(addSession?.parent ?? null)
  const [newSubTaskDraft, setNewSubTaskDraft] = useState<NewSubTaskDraft>(addSession?.draft ?? { title: '', startDate: '', dueDate: '' })
  useLayoutEffect(() => {
    if (!addSession) return
    addSession.parent = addingSubTaskTodoId
    addSession.draft = newSubTaskDraft
  }, [addSession, addingSubTaskTodoId, newSubTaskDraft])
  const addTitleRef = useRef<HTMLInputElement>(null)
  const addOpener = useRef<HTMLButtonElement | null>(null)
  const [lastAdded, setLastAdded] = useState<string | null>(null)
  const [groupMode, setGroupMode] = useState<GroupMode>(initialSettings.groupMode)
  const [order, setOrder] = useState<GanttOrder>(initialSettings.order)
  // 並べ方のボタンを押すたびに控えを作り直し、今の日付で並べ直す
  const [orderKeys, setOrderKeys] = useState(() => new Map<string, GanttOrderKey>())
  const chooseOrder = (next: GanttOrder): void => {
    setOrder(next)
    setOrderKeys(new Map())
  }
  // 表示の切り替えでは絞り込み・日付・ユーザーが調整した列幅に触れない。
  const layout = { timeScale, zoom, groupMode, showSubtasks, showScheduleSignals, visibleLeftColumns }
  const [previousLayout, setPreviousLayout] = useState<typeof layout | null>(null)
  const applyLayout = (next: typeof layout): void => {
    setTimeScale(next.timeScale)
    setZoom(next.zoom)
    setGroupMode(next.groupMode)
    setShowSubtasks(next.showSubtasks)
    setShowScheduleSignals(next.showScheduleSignals)
    setVisibleLeftColumns(next.visibleLeftColumns)
  }
  const switchLayout = (team: boolean): void => {
    setPreviousLayout(previous => previous ?? layout)
    applyLayout(team
      ? { timeScale: 'week', zoom: 'compact', groupMode: 'assignee', showSubtasks: false, showScheduleSignals: true, visibleLeftColumns: ['due', 'progress', 'assignee'] }
      : { timeScale: 'day', zoom: 'normal', groupMode: 'category', showSubtasks: true, showScheduleSignals: true, visibleLeftColumns: ['due', 'progress'] })
  }
  // 行の Tab の止まる所は1行だけ（最後に触った行。なければ先頭）。ほかの行へは ↑↓/Home/End で移る。
  // 以前は1行ごとに名前・保留・＋で Tab が3回止まり、本文だけで100か所を超えていた
  const [activeGanttRowId, setActiveGanttRowId] = useState<string | null>(null)
  // 横にスクロールして止まった位置（時間軸の左端）。止まったときだけ更新する（スクロール中に毎回全行を描き直さない）。
  // 期間の左に切れたバーで名前が見えなくなるとき、名前をバーの右の外に出すのに使う
  const [settledScrollLeft, setSettledScrollLeft] = useState(0)
  const scrollSettleTimerRef = useRef<number | null>(null)
  const handleChartScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const left = event.currentTarget.scrollLeft
    if (scrollSettleTimerRef.current != null) window.clearTimeout(scrollSettleTimerRef.current)
    scrollSettleTimerRef.current = window.setTimeout(() => setSettledScrollLeft(left), 150)
  }, [])
  useEffect(() => () => { if (scrollSettleTimerRef.current != null) window.clearTimeout(scrollSettleTimerRef.current) }, [])
  // Ctrl+K からの表示の切り替え
  useEffect(() => {
    const handle = (event: Event): void => {
      const request = (event as CustomEvent<GanttViewRequest>).detail
      if (request?.timeScale) setTimeScale(request.timeScale)
      if (request?.groupMode) setGroupMode(request.groupMode)
    }
    window.addEventListener(GANTT_VIEW_EVENT, handle)
    return () => window.removeEventListener(GANTT_VIEW_EVENT, handle)
  }, [])
  const [behindThresholdDays, setBehindThresholdDays] = useState(initialSettings.behindThresholdDays)
  const [workingDaysOnly, setWorkingDaysOnly] = useState(initialSettings.workingDaysOnly)
  const { names: holidayNames, closed: closedDays } = useOffDays()
  // バーのツールチップ・要相談マーク用
  const [latestNoteByTodo, setLatestNoteByTodo] = useState<Map<string, ProgressNote>>(() => new Map())
  const [lastReportByTodo, setLastReportByTodo] = useState<Map<string, string>>(() => new Map())
  const [openNotes,setOpenNotes]=useState<ProgressNote[]>([])
  const [signalsReady,setSignalsReady]=useState(false)
  const [discussionTask,setDiscussionTask]=useState('')
  const [batch,setBatch]=useState(false)
  const [sharing, setSharing] = useState(false)
  const [discussionCountByTodo, setDiscussionCountByTodo] = useState<Map<string, number>>(() => new Map())
  const scrollRef = useRef<HTMLDivElement>(null)
  const chartCanvasRef = useRef<HTMLDivElement>(null)
  const interactionRef = useRef<InteractionState | null>(null)
  const grabbedAt = useRef(0)
  const dragPointerX = useRef(0)
  const dependencyDragRef = useRef<DependencyDragState | null>(null)
  const dependencySourceHandleRefs = useRef(new Map<string, HTMLDivElement>())
  const dependencyTargetBarRefs = useRef(new Map<string, HTMLDivElement>())
  const suppressSelectionRef = useRef(false)
  const initialScrollStateRef = useRef<PersistedGanttScrollState | null>(initialScrollState)
  const viewportScrollStateRef = useRef<PersistedGanttScrollState | null>(null)
  // 期間を伸ばしてから送る先（伸ばす前の時間軸の左端からの位置）
  const pendingScrollRef = useRef<{ left: number; start: string } | null>(null)
  // ◀▶ で送っている先。動いているあいだに続けて押しても、押した回数だけ進める
  const stepTargetRef = useRef<{ left: number; start: string; scale: TimeScale; at: number } | null>(null)
  const panDragRef = useRef<PanDragState | null>(null)

  interactionRef.current = interaction
  dependencyDragRef.current = dependencyDrag
  panDragRef.current = panDrag

  // 覚えている列の幅は文字の大きさ 100% のときの幅。文字を大きくしたら同じ割合で広げる（150% でタスク名が数文字で切れないように）
  const leftColumnScale = Math.max(1, textScale)
  // ガントの幅（窓が狭い・左右のパネルを開いているときは狭い）。左の表がその 4 割を超えるときは、タスク名の列を縮める
  // （狭い窓で、日付が 1〜2 列しか見えなくならないように）
  const [chartAreaWidth, setChartAreaWidth] = useState(0)
  const observedChartRef = useRef<{ element: HTMLDivElement; observer: ResizeObserver } | null>(null)
  // 見る要素が替わったときだけ付け直す（描き直すたびに外すと、窓を狭めても列の幅が変わらない）
  useEffect(() => {
    const element = scrollRef.current
    if (element === (observedChartRef.current?.element ?? null)) return
    observedChartRef.current?.observer.disconnect()
    observedChartRef.current = null
    if (!element || typeof ResizeObserver === 'undefined') return
    setChartAreaWidth(element.clientWidth)
    const observer = new ResizeObserver(() => setChartAreaWidth(element.clientWidth))
    observer.observe(element)
    observedChartRef.current = { element, observer }
  })
  useEffect(() => () => { observedChartRef.current?.observer.disconnect(); observedChartRef.current = null }, [])
  const displayedLeftColumnWidths = useMemo<GanttLeftColumnWidths>(() => {
    let scaled = leftColumnScale === 1
      ? leftColumnWidths
      : Object.fromEntries(Object.entries(leftColumnWidths).map(([key, width]) => [key, Math.round(width * leftColumnScale)])) as unknown as GanttLeftColumnWidths
    if (chartAreaWidth <= 0) return scaled
    if (!hasCustomColumnWidths && chartAreaWidth >= WIDE_CHART_WIDTH) {
      scaled = { ...scaled, title: Math.max(scaled.title, Math.round(WIDE_TITLE_COLUMN_WIDTH * leftColumnScale)) }
    }
    const overflow = leftTableWidthFor(scaled, visibleLeftColumns) - Math.round(chartAreaWidth * 0.4)
    if (overflow <= 0) return scaled
    return { ...scaled, title: Math.max(Math.round(150 * leftColumnScale), scaled.title - overflow) }
  }, [chartAreaWidth, hasCustomColumnWidths, leftColumnScale, leftColumnWidths, visibleLeftColumns])
  const leftGridTemplate = useMemo(() => leftGridTemplateFor(displayedLeftColumnWidths, visibleLeftColumns), [displayedLeftColumnWidths, visibleLeftColumns])
  const leftTableWidth = useMemo(() => leftTableWidthFor(displayedLeftColumnWidths, visibleLeftColumns), [displayedLeftColumnWidths, visibleLeftColumns])
  // 時間軸を残すための40%制限を、読み上げる最大値とキー操作にも反映する。
  const maxTitleColumnWidth = chartAreaWidth > 0
    ? Math.min(leftColumnDef('title').max, Math.max(150, Math.round((Math.round(chartAreaWidth * 0.4) - leftTableWidth + displayedLeftColumnWidths.title) / leftColumnScale)))
    : leftColumnDef('title').max
  const minTitleColumnWidth = chartAreaWidth > 0 && leftTableWidthFor({ ...displayedLeftColumnWidths, title: Math.round(leftColumnDef('title').min * leftColumnScale) }, visibleLeftColumns) > Math.round(chartAreaWidth * 0.4)
    ? 150 : leftColumnDef('title').min
  // 左の表が狭いときは、カテゴリの見出しの名前が読めるように、件数を「超過」だけにして間も詰める
  const narrowHeading = leftTableWidth < 340 * leftColumnScale
  const visibleLeftColumnDefs = useMemo(() => visibleLeftColumnDefsFor(visibleLeftColumns), [visibleLeftColumns])
  // 行の左の表は5つの欄を同じ順で並べている。出さない列は CSS で隠し、残りが表示中の列の幅に入る
  const leftGridAttributes = useMemo(() => ({
    className: 'tarbo-gantt-left-grid',
    'data-hidden-columns': OPTIONAL_LEFT_COLUMNS.filter((key) => !visibleLeftColumns.includes(key)).join(' ')
  }), [visibleLeftColumns])

  const retrySchedule = useRef<number>()
  const retryDelay = useRef(1500)
  const latestLoad = useRef<Promise<void>>()
  const loadGanttData = useCallback((): Promise<void> => joinLatest(latestLoad, async () => {
    window.clearTimeout(retrySchedule.current)
    const request = ++scheduleRequest.current
    // 更新中もチャートを残し、バーの編集や同期でスクロール領域を作り直さない。
    try {
      const [nextSubTasks, nextDependencies] = await Promise.all([
        window.api.subtaskGetAll(),
        window.api.todoDependencyGetAll()
      ])
      if (request !== scheduleRequest.current) return
      retryDelay.current = 1500
      setScheduleLoaded(true)
      setSubTasks(nextSubTasks)
      setDependencies(nextDependencies)
    } catch {
      if (request !== scheduleRequest.current) return
      setScheduleLoaded(false)
      // 読み直せるまで、前回の行と線を残す。古い日程で親のバーを確定しない。
      retrySchedule.current = window.setTimeout(() => void loadGanttData(), retryDelay.current)
      retryDelay.current = Math.min(30000, retryDelay.current * 2)
    } finally {
      if (request === scheduleRequest.current) setLoading(false)
    }
  }), [])

  const undoGanttChange = useCallback(async (id: string): Promise<void> => {
    await window.api.ganttChange({ kind: 'undo', id })
    await loadGanttData()
  }, [loadGanttData])
  /** サブタスクの日程を変えた知らせ。親の期限が延びたときは後続の件数も書き、読み直したタスクを返す（読めなければ null） */
  const announceSubTaskMove = useCallback(async (updated: SubTask & { gantt_undo_id?: string }, note?: string): Promise<Todo[] | null> => {
    const id = updated.gantt_undo_id
    const extended = updated.parent_due_date_extended_to
    const rows = extended ? await window.api.todoGetAll().catch(() => null) : null
    const moved = rows ? movedTasks(updated.todo_id, dependencies, visibleTodos, rows).filter((todo) => todo.id !== updated.todo_id) : []
    const message = ['サブタスク' + scheduleNotice({ title: updated.title, dates: updated }, getTodayKey()), note,
      extended && `親の期限も ${noticeDate(extended, getTodayKey())} まで延びました`, followersNote(moved, currentUserId)].filter(Boolean).join('。')
    if (id) announceUndoable(message, { label: 'サブタスクの日程　' + updated.title, about: 'dates:' + updated.id, toastKey: SCHEDULE_TOAST_KEY, run: () => undoGanttChange(id) })
    return rows
  }, [announceUndoable, currentUserId, dependencies, undoGanttChange, visibleTodos])

  const signalRequest=useRef(0)
  const loadProgressSignals = useCallback(async (): Promise<void> => {
    const request=++signalRequest.current
    try {
      const today = getTodayKey()
      const [notes, discussions, activity] = await Promise.all([
        window.api.progressNoteGetByRange(addDays(today, -PROGRESS_NOTE_LOOKBACK_DAYS), today),
        window.api.progressNoteGetOpenDiscussions(),
        window.api.progressNoteGetLastActivity()
      ])
      const latest = new Map<string, ProgressNote>()
      for (const note of notes) {
        const current = latest.get(note.todo_id)
        if (!current || note.created_at > current.created_at) latest.set(note.todo_id, note)
      }
      const discussionCounts = new Map<string, number>()
      for (const note of discussions) discussionCounts.set(note.todo_id, (discussionCounts.get(note.todo_id) ?? 0) + 1)
      const lastReports = new Map<string, string>()
      for (const item of activity) {
        const last = [item.last_note_at, item.last_memo_at].filter((value): value is string => Boolean(value)).sort().pop()
        if (last) lastReports.set(item.todo_id, last)
      }
      if(request!==signalRequest.current)return
      setOpenNotes(discussions)
      setSignalsReady(true)
      setLatestNoteByTodo(latest)
      setDiscussionCountByTodo(discussionCounts)
      setLastReportByTodo(lastReports)
    } catch {
      if(request!==signalRequest.current)return
      setSignalsReady(false)
      // ツールチップと要相談マークのための補助情報なので、取れなくてもガントは表示する
    }
  }, [])

  useEffect(() => {
    void loadGanttData()
    void loadProgressSignals()
    return () => {
      ++scheduleRequest.current
      window.clearTimeout(retrySchedule.current)
    }
  }, [loadGanttData, loadProgressSignals])

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      // 進捗ログの投稿・要相談はバーの形に影響しないので、ツールチップ用の情報だけ取り直す
      if (scope === 'progress') {
        void loadProgressSignals()
        return
      }
      if (scope === 'meeting' || scope === 'calendar') return
      void loadGanttData()
      if (scope === 'todo') void loadProgressSignals()
    })
    return () => unsubscribe()
  }, [loadGanttData, loadProgressSignals])

  useEffect(() => {
    // 絞り込みで隠れているだけのタスクは、選んだままにする（検索を変えながら何件も選べるように）
    setSelectedTodoIds((previous) => previous.every((id) => visibleTodos.some((todo) => todo.id === id)) ? previous : previous.filter((id) => visibleTodos.some((todo) => todo.id === id)))
  }, [visibleTodos])

  useEffect(() => {
    setDependencyDraft((previous) => ({
      predecessorTodoId: rowTodoIds.has(previous.predecessorTodoId) ? previous.predecessorTodoId : '',
      successorTodoId: rowTodoIds.has(previous.successorTodoId) ? previous.successorTodoId : '',
      lagDays: previous.lagDays
    }))
  }, [rowTodoIds])

  useEffect(() => {
    // 絞り込みで隠れているだけのタスクと、まだ読み込んでいないタスクは、折りたたみを覚えたままにする
    if (visibleTodos.length === 0) return
    setCollapsedTodoIds((previous) => previous.filter((id) => visibleTodos.some((todo) => todo.id === id)))
  }, [visibleTodos])

  useEffect(() => {
    window.localStorage.setItem(COLLAPSED_TODO_STORAGE_KEY, JSON.stringify(collapsedTodoIds))
  }, [collapsedTodoIds])

  useEffect(() => {
    if (!baselineSnapshot) {
      window.localStorage.removeItem(GANTT_BASELINE_STORAGE_KEY)
      return
    }

    window.localStorage.setItem(GANTT_BASELINE_STORAGE_KEY, JSON.stringify(baselineSnapshot))
  }, [baselineSnapshot])

  useEffect(() => {
    const nextSettings: PersistedGanttViewSettings = {
      zoom,
      timeScale,
      groupMode,
      order,
      behindThresholdDays,
      workingDaysOnly,
      states,
      showTodoLists,
      showBarNames,
      showSubtasks,
      showOutOfRange,
      showUnscheduled,
      showScheduleSignals,
      showBaseline,
      rangeMode,
      manualStart,
      manualEnd,
      manualPreset
    }

    window.localStorage.setItem(GANTT_VIEW_SETTINGS_STORAGE_KEY, JSON.stringify(nextSettings))
  }, [
    behindThresholdDays,
    groupMode,
    order,
    manualEnd,
    manualPreset,
    manualStart,
    rangeMode,
    showBaseline,
    showScheduleSignals,
    showTodoLists,
    showBarNames,
    showSubtasks,
    showOutOfRange,
    showUnscheduled,
    states,
    timeScale,
    workingDaysOnly,
    zoom
  ])

  useEffect(() => {
    window.localStorage.setItem(GANTT_LEFT_COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(leftColumnWidths))
    setDependencyLayoutVersion((previous) => previous + 1)
  }, [leftColumnWidths])

  // 左の表の列を出し入れすると時間軸の位置が動くので、依存関係の線も引き直す
  useEffect(() => {
    window.localStorage.setItem(GANTT_LEFT_VISIBLE_COLUMNS_STORAGE_KEY, JSON.stringify(visibleLeftColumns))
    setDependencyLayoutVersion((previous) => previous + 1)
  }, [visibleLeftColumns])

  useEffect(() => {
    if (!resizingLeftColumn) return

    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const handlePointerMove = (event: PointerEvent): void => {
      // 画面上の移動量を、文字の大きさ 100% のときの幅に直して覚える
      const nextWidth = clampLeftColumnWidth(
        resizingLeftColumn.column,
        Math.round(resizingLeftColumn.originalWidth + (event.clientX - resizingLeftColumn.originClientX) / resizingLeftColumn.scale)
      )
      setLeftColumnWidths((previous) => (
        previous[resizingLeftColumn.column] === nextWidth
          ? previous
          : { ...previous, [resizingLeftColumn.column]: nextWidth }
      ))
    }

    const handlePointerUp = (): void => {
      setResizingLeftColumn(null)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
    return () => {
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [resizingLeftColumn])

  useEffect(() => {
    if (!panDrag) return
    const container = scrollRef.current
    if (!container) return

    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'

    const handlePointerMove = (event: PointerEvent): void => {
      const current = panDragRef.current
      if (!current) return
      container.scrollLeft = current.originScrollLeft - (event.clientX - current.originClientX)
    }

    const handlePointerUp = (): void => {
      setPanDrag(null)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
    return () => {
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [panDrag])

  useEffect(() => {
    // 読み込みが終わるまでは、覚えた見出しを消さない
    if (dataLoading || categories.length === 0) return
    setCollapsedCategoryKeys((previous) => previous.filter((key) => {
      if (key.startsWith(ASSIGNEE_SECTION_PREFIX)) return true
      if (key === NO_CATEGORY_KEY) return visibleTodos.some((todo) => !todo.category_id)
      return categories.some((category) => category.id === key)
    }))
  }, [categories, dataLoading, visibleTodos])

  useEffect(() => {
    if (dataLoading || !addingSubTaskTodoId || visibleTodos.some((todo) => todo.id === addingSubTaskTodoId)) return
    setAddingSubTaskTodoId(null)
    setNewSubTaskDraft({ title: '', startDate: '', dueDate: '' })
  }, [addingSubTaskTodoId, dataLoading, visibleTodos])

  useEffect(() => {
    const handleResize = (): void => {
      setDependencyLayoutVersion((previous) => previous + 1)
    }

    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const todayKey = getTodayKey()
  const unitWidth = Math.round(UNIT_WIDTH[timeScale][zoom] * Math.max(1, textScale))
  const isTimelineEditable = !isReorderMode

  const beginLeftColumnResize = useCallback((column: GanttLeftColumnKey, event: React.PointerEvent<HTMLSpanElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    // 打ちかけの欄は、ほかの所を押したときと同じように保存する（ここでは、押してもフォーカスが移らない）
    if (cellOpenRef.current) (document.activeElement as HTMLElement | null)?.blur()
    // 広い画面で広げて見せている幅から動かし始める（覚えている幅から始めると、つまみを押した瞬間に縮んで見える）
    const shownWidth = Math.round(displayedLeftColumnWidths[column] / leftColumnScale)
    if (!hasCustomColumnWidths) {
      setHasCustomColumnWidths(true)
      try { window.localStorage.setItem(GANTT_COLUMNS_CUSTOMIZED_STORAGE_KEY, '1') } catch { /* 覚えられなくてもよい */ }
    }
    setResizingLeftColumn({
      column,
      originClientX: event.clientX,
      originalWidth: shownWidth,
      scale: leftColumnScale
    })
  }, [displayedLeftColumnWidths, hasCustomColumnWidths, leftColumnScale])

  const beginPan = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    if (event.button !== 0) return
    const container = scrollRef.current
    if (!container) return
    stopScrolling(container)
    setPanDrag({ originClientX: event.clientX, originScrollLeft: container.scrollLeft })
  }, [])

  // ◀▶・「今日」・日程の移動で、設定した期間の外まで見せる分。期間の設定（自動・手動）は変えず、設定を変えたら捨てる
  const rangeKey = `${rangeMode}|${manualStart}|${manualEnd}`
  const [rangeExtension, setRangeExtension] = useState<{ key: string; start: string | null; end: string | null } | null>(null)
  const extension = rangeExtension?.key === rangeKey ? rangeExtension : null
  const extendRange = useCallback((start: string | null, end: string | null): void => {
    setRangeExtension((previous) => {
      const known = previous?.key === rangeKey ? previous : null
      return {
        key: rangeKey,
        start: start && (!known?.start || start < known.start) ? start : known?.start ?? null,
        end: end && (!known?.end || end > known.end) ? end : known?.end ?? null
      }
    })
  }, [rangeKey])

  const applyManualPreset = useCallback((preset: Exclude<RangePreset, null>) => {
    const config = RANGE_PRESETS.find((item) => item.key === preset)
    if (!config) return
    setRangeExtension(null)
    setRangeMode('manual')
    setManualPreset(preset)
    setManualStart(addDays(todayKey, config.startOffset))
    setManualEnd(addDays(todayKey, config.endOffset))
  }, [todayKey])

  useEffect(() => {
    if (!isReorderMode) return
    setInteraction(null)
    setDependencyDrag(null)
  }, [isReorderMode])

  useEffect(() => {
    if (isReorderMode) return
    setDraggingTodoId(null)
    setDragOverTodoId(null)
  }, [isReorderMode])

  useEffect(() => {
    if (!isReorderMode) return

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) return
      // 上の段の枠が開いているときの Esc は、枠を閉じるのに使う
      if (event.key !== 'Escape' || document.querySelector('.hakobi-head-popover:popover-open')) return
      const target = event.target
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      setIsReorderMode(false)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isReorderMode])

  const categoryOptions = useMemo(() => {
    const usedCategoryIds = new Set(todos.map((todo) => todo.category_id).filter((value): value is string => Boolean(value)))
    const next = categories
      .filter((category) => usedCategoryIds.has(category.id))
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'ja'))
      .map((category) => ({
        key: category.id as CategoryFilterKey,
        label: category.name,
        color: category.color
      }))

    if (todos.some((todo) => !todo.category_id)) {
      next.push({ key: NO_CATEGORY_KEY, label: '未分類', color: 'var(--text-subtle)' })
    }

    return next
  }, [categories, todos])

  const assigneeOptions = useMemo(() => (
    users
      .filter((user) => user.is_active !== 0)
      .slice()
      .sort((a, b) => a.display_name.localeCompare(b.display_name, 'ja'))
  ), [users])

  const todoOrderById = useMemo(() => new Map(todos.map((todo, index) => [todo.id, index])), [todos])
  // 日程を戻すときの控えや依存関係の名前には、絞り込みで隠れているタスクも要る
  const todoById = useMemo(() => new Map(visibleTodos.map((todo) => [todo.id, todo])), [visibleTodos])
  const subTaskById = useMemo(() => new Map(subTasks.map((subTask) => [subTask.id, subTask])), [subTasks])

  const collectDependentTodoIds = useCallback((rootTodoIds: string[]): string[] => {
    const queue = [...rootTodoIds]
    const visited = new Set<string>()

    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current)) continue
      visited.add(current)

      for (const dependency of dependencies) {
        if (dependency.predecessor_todo_id === current) {
          queue.push(dependency.successor_todo_id)
        }
      }
    }

    return Array.from(visited)
  }, [dependencies])

  /** 保存を待っている分で、この欄が動きうるか。日程は、直したタスクの後続・親・サブタスクまで動く。ほかの行まで待つと、ほかの人の変更に気づけない */
  const mayChange = useCallback((field: CellEdit['field'], rowId: string, waiting: WaitingEdit[]): boolean => {
    if (!isDateField(field)) {
      return waiting.some((edit) => !('plan' in edit) && cellRowId(edit) === rowId && (edit.field === field || (isProgressField(edit.field) && isProgressField(field))))
    }
    const taskOf = (id: string): string => subTaskById.get(id)?.todo_id ?? id
    const moved = waiting.flatMap((edit) => 'plan' in edit ? [...edit.plan.tasks.keys(), ...edit.plan.children.keys()] : isDateField(edit.field) ? [cellRowId(edit)] : [])
    return moved.length > 0 && collectDependentTodoIds(moved.map(taskOf)).includes(taskOf(rowId))
  }, [collectDependentTodoIds, subTaskById])
  const cellValues = useCallback((field: CellEdit['field'], row: Todo | SubTask) =>
    openedCell(field, row, waitingEdits, undoPending || mayChange(field, row.id, waitingEdits)), [mayChange, undoPending, waitingEdits])

  useEffect(() => {
    if (!editingTodoCell) return
    if (!rowTodoIds.has(editingTodoCell.todoId)) setEditingTodoCell(null)
  }, [editingTodoCell, rowTodoIds])

  useEffect(() => {
    if (!editingSubTaskCell) return
    if (!subTaskById.has(editingSubTaskCell.subTaskId)) setEditingSubTaskCell(null)
  }, [editingSubTaskCell, subTaskById])

  // 保存を待っているあいだに開き直した欄は、保存できたら、その値を比べる元にする（そのあとほかの人が変えた値を、黙って上書きしない）
  useEffect(() => {
    const cell = editingTodoCell ?? editingSubTaskCell
    const row = cell && ('todoId' in cell ? todoById.get(cell.todoId) : subTaskById.get(cell.subTaskId))
    if (!cell || !row || cell.original !== undefined) return
    const { original } = cellValues(cell.field, row)
    if (original === undefined) return
    setEditingTodoCell((current) => current && { ...current, original: original as EditingTodoCell['original'] })
    setEditingSubTaskCell((current) => current && { ...current, original })
  }, [cellValues, editingSubTaskCell, editingTodoCell, subTaskById, todoById])

  // blur の直後に別のセルを押しても、直し中の日付の欄を閉じない。
  const dateError = dueProblem(editingTodoCell, editingTodoCell ? todoById.get(editingTodoCell.todoId) : undefined, waitingEdits)
    ?? dueProblem(editingSubTaskCell, editingSubTaskCell ? subTaskById.get(editingSubTaskCell.subTaskId) : undefined, waitingEdits)
  /** ほかのセルを開いてよいか。直せていない期限があるあいだは、もう一度知らせてその欄へ戻す（黙って開かないと、壊れたように見える） */
  const canOpenCell = useCallback((): boolean => {
    if (isReorderMode) return false
    if (!dateError) return true
    onShowToast?.(dateError, 'error')
    scrollRef.current?.querySelector<HTMLElement>('[data-cell-due]')?.focus()
    return false
  }, [dateError, isReorderMode, onShowToast])

  const beginTodoCellEdit = useCallback((todo: Todo, field: EditableTodoField): void => {
    if (!canOpenCell()) return
    const { value, initial, original } = cellValues(field, todo)
    pickingByKeyRef.current = false
    setEditingSubTaskCell(null)
    setEditingTodoCell({ todoId: todo.id, field, value, initial, original: original as EditingTodoCell['original'] })
  }, [canOpenCell, cellValues])

  const cancelTodoCellEdit = useCallback((): void => {
    setEditingTodoCell(null)
  }, [])

  const commitTodoCellEdit = useCallback((edit = editingTodoCell): void => {
    if (!edit) return
    if (dateError) {
      onShowToast?.(dateError, 'error')
      return
    }

    setEditingTodoCell(null)
    const todo = todoById.get(edit.todoId)
    if (!todo || edit.value === edit.initial) return
    if (edit.field === 'progress') {
      const problem = progressRangeProblem(edit.value, edit.initial)
      if (problem) {
        onShowToast?.(problem, 'error')
        return
      }
      // 空にして離れたときは、0% にせず元のままにする
      const progress = typedProgress(edit.value)
      if (progress === null || progress === typedProgress(edit.initial)) return
    }
    saveEdit(withShiftedDue(edit, todo, waitingEdits))
  }, [dateError, editingTodoCell, onShowToast, saveEdit, todoById, waitingEdits])

  const saveTodoCell = async (edit: EditingTodoCell): Promise<void> => {
    const todo = latestRow(todoById.get(edit.todoId))
    if (!todo) return
    const original = edit.original === undefined ? todo[edit.field] : edit.original
    try {
      if (edit.field === 'start_date' || edit.field === 'due_date') {
        await saveCellDateRef.current(todo, { ...edit, original })
        return
      }
      if (edit.field === 'progress') {
        const progress = typedProgress(edit.value)!
        // 欄を開いたあとにほかの人が完了にしたタスクでは、完了を外さない（完了の欄は 100 で開く）
        const patch = typedProgress(edit.initial) === 100 ? progressPatch(todo, progress) : { progress }
        const saved = await updateTodo(todo.id, { ...patch, expected_values: { progress: original, ...(patch.status && { status: todo.status }) } })
        // 0% や 100% では状態も変わるので、戻すときは状態も一緒に戻す（100% のまま進行中だったものを、戻したときに完了にしない）
        const status = progress === 100 || todo.progress >= 100 || ['not_started', 'done'].includes(todo.status) ? restoredStatus(todo) : {}
        const entry: UndoEntry = { label: '進捗の変更　' + todo.title, toastKey: 'progress:' + todo.id,
          run: async () => {
            await undoTodoUpdate(saved, guardedUndo({ progress: todo.progress, ...status }, saved), (data) => onUpdateTodo(todo.id, data))
            if (saved.gantt_undo_id) await loadGanttData()
            // 繰り返しのタスクは、完了にしたときに作った次回分が残るので、片付けられるように知らせる
            if (!saved.recurrence_created_id || !onShowToast) return
            await notifyReopenedRecurrence(todo, saved.recurrence_created_id, onShowToast, () => undefined)
            return false
          } }
        const recurrenceMessage = recurrenceDoneMessage(saved)
        const message = saved.status === 'done' && todo.status !== 'done'
          ? `「${todo.title}」を完了にしました${timerStopNotice(saved)}${recurrenceMessage ? `。${recurrenceMessage}` : ''}`
          : `「${todo.title}」の進捗を${progress}%にしました（${patch.status ? 100 : todo.progress}%から）${scheduleMovedNote(saved)}`
        // チェック項目もまとめて済みにしたときは、サブタスクと同じく戻せなくする
        if (saved.steps_finished) {
          setLastUndoEntry(null)
          notify(message, 'success', { key: entry.toastKey, about: entry.toastKey })
        } else announceUndoable(message, entry)
        return
      }
      const assigneeId = edit.value || null
      const saved = await updateTodo(todo.id, { assignee_id: assigneeId, expected_values: { assignee_id: original } })
      // 担当で絞り込んでいると行が消えるので、だれに変えたかを知らせて戻せるようにする
      const name = saved.assignee_name ?? users.find((user) => user.id === assigneeId)?.display_name
      announceUndoable(assigneeId ? `「${todo.title}」の担当を${name ?? '別の人'}さんにしました` : `「${todo.title}」の担当を外しました`, {
        label: '担当の変更　' + todo.title, toastKey: 'assignee:' + todo.id,
        run: async () => { await onUpdateTodo(todo.id, guardedUndo({ assignee_id: todo.assignee_id }, saved)) }
      })
    } catch(error) {
      if (!isStepsCancelled(error)) onShowToast?.(cellFailure(todo.title, error), 'error', { about: cellAbout(edit) })
    }
  }

  // 表の欄のキー操作（タスクとサブタスクで共通）。Enter・Tab で保存し、Esc でやめる
  const handleCellEditorKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>, commit: () => void, cancel: () => void, hasEditableTitle: boolean): void => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const editor = event.currentTarget
    if (event.key === 'Tab') {
      // 打ちかけの日付では、となりの欄ではなく月・日へ進む
      if (!dateError && !editor.validity.valid) return
      const next = nextCellButton(editor, event.shiftKey, hasEditableTitle)
      if (!next && !dateError) {
        keepTabTarget(editor)
        return
      }
      event.preventDefault()
      // 先に描き直す。あとにすると、一緒に動かした期限の欄が、動く前の日付で開く
      passingCell.current = editedCell
      flushSync(commit)
      passingCell.current = null
      if (!dateError) next?.click()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      commit()
      returnToCell(editor)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
      returnToCell(editor)
    } else {
      pickingByKeyRef.current = true
    }
  }
  const handleTodoCellEditorKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>): void =>
    handleCellEditorKeyDown(event, commitTodoCellEdit, cancelTodoCellEdit, false)

  const beginSubTaskCellEdit = useCallback((subTask: SubTask, field: EditableSubTaskField): void => {
    if (!canOpenCell()) return
    pickingByKeyRef.current = false
    setEditingTodoCell(null)
    setEditingSubTaskCell({ subTaskId: subTask.id, field, ...cellValues(field, subTask) })
  }, [canOpenCell, cellValues])

  const cancelSubTaskCellEdit = useCallback((): void => {
    setEditingSubTaskCell(null)
  }, [])

  const commitSubTaskCellEdit = useCallback((edit = editingSubTaskCell): void => {
    if (!edit) return
    if (dateError) {
      onShowToast?.(dateError, 'error')
      return
    }

    setEditingSubTaskCell(null)
    const subTask = subTaskById.get(edit.subTaskId)
    if (!subTask || edit.value === edit.initial) return
    if (edit.field === 'title') {
      const title = edit.value.trim()
      if (!title || title === edit.initial) return
    } else if (edit.field === 'progress') {
      const problem = progressRangeProblem(edit.value, edit.initial)
      if (problem) {
        onShowToast?.(problem, 'error')
        return
      }
      const progress = typedProgress(edit.value)
      if (progress === null || progress === typedProgress(edit.initial)) return
    }
    saveEdit(withShiftedDue(edit, subTask, waitingEdits))
  }, [dateError, editingSubTaskCell, onShowToast, saveEdit, subTaskById, waitingEdits])

  const cellOpenRef = useRef(false)
  cellOpenRef.current = Boolean(editingTodoCell || editingSubTaskCell)
  const saveSubTaskCell = async (edit: EditingSubTaskCell): Promise<void> => {
    const subTask = latestRow(subTaskById.get(edit.subTaskId))
    if (!subTask) return
    const original = edit.original === undefined ? subTask[edit.field] : edit.original
    const update: UpdateSubTaskInput = { expected_values: { [edit.field]: original } }
    if (edit.field === 'title') update.title = edit.value.trim()
    else if (edit.field === 'progress') update.progress = typedProgress(edit.value)!
    else if (edit.field === 'done') update.done = edit.value === 'done'
    else if (edit.field === 'assignee_id') update.assignee_id = edit.value || null
    else {
      update[edit.field] = edit.value || null
      if (edit.due) {
        update.due_date = edit.due
        update.expected_values = { start_date: original, due_date: subTask.due_date }
      }
      // バーを動かしたときと同じく、親と後続まで戻せるように控える
      update.gantt_move = true
    }
    try {
      const patch = await withSteps(subTask.todo_id, subTask.id, update)
      const updated = await window.api.subtaskUpdate(subTask.id, patch)
      savedRows.current.set(updated.id, updated)
      setSubTasks((previous) => previous.map((item) => item.id === updated.id ? updated : item))
      if (updated.gantt_undo_id) await announceSubTaskMove(updated, edit.due && DUE_MOVED)
      else if (update.progress !== undefined) {
        const { progress } = update
        const before = clamp(subTask.done ? 100 : subTask.progress ?? 0, 0, 100)
        const message = `サブタスク「${subTask.title}」の進捗を${progress}%にしました（${before}%から）`
        // チェック項目も一緒に変えたとき（まとめて完了・手動に戻す）は、進捗だけを戻すと食い違うので「元に戻す」を付けない
        const steps = patch.stepDecision
        if (steps && (steps.finish || (JSON.parse(steps.expected) as Step[]).some((step) => step.subtask_id === subTask.id && step.auto))) {
          setLastUndoEntry(null)
          notify(message, 'success', { key: 'progress:' + subTask.id, about: 'progress:' + subTask.id })
          return
        }
        // 100% にすると保留中などの状態も消えるので、状態も一緒に戻す（ToDoリストの項目は状態を持たない）
        const list = todoById.get(subTask.todo_id)?.list_mode
        const undo: UpdateSubTaskInput = {
          progress: before,
          ...(!list && { status: subTask.status }),
          ...(subTask.completed_at && { restore_completed_at: subTask.completed_at }),
          expected_values: { progress: updated.progress, ...(!list && { status: updated.status }) }
        }
        announceUndoable(message, { label: '進捗の変更　' + subTask.title, toastKey: 'progress:' + subTask.id, run: async () => {
          await window.api.subtaskUpdate(subTask.id, undo)
          await loadGanttData()
        } })
      } else if (update.title !== undefined || update.assignee_id !== undefined) {
        const title = update.title !== undefined
        const undo: UpdateSubTaskInput = title
          ? { title: subTask.title, expected_values: { title: updated.title } }
          : { assignee_id: subTask.assignee_id ?? null, expected_values: { assignee_id: updated.assignee_id } }
        const name = updated.assignee_name ?? users.find((user) => user.id === update.assignee_id)?.display_name
        const message = title ? `サブタスク「${subTask.title}」の名前を「${updated.title}」にしました`
          : update.assignee_id ? `サブタスク「${subTask.title}」の担当を${name ?? '別の人'}さんにしました` : `サブタスク「${subTask.title}」の担当を外しました`
        announceUndoable(message, { label: `${title ? '名前' : '担当'}の変更　${updated.title}`, toastKey: `${title ? 'title' : 'assignee'}:${subTask.id}`, run: async () => {
          await window.api.subtaskUpdate(subTask.id, undo)
          await loadGanttData()
        } })
      }
    } catch (error) {
      if (isStepsCancelled(error)) return
      reportProblem(cellFailure(subTask.title, error), cellAbout(edit))
      // 打った名前を残す。もうほかの欄を直していれば、そちらを閉じない
      if (edit.field === 'title' && !cellOpenRef.current) setEditingSubTaskCell(edit)
    }
  }
  saveEditRef.current = async (edit) => {
    const before = lastUndoRef.current
    try { await ('plan' in edit ? saveKeyMove(edit) : 'todoId' in edit ? saveTodoCell(edit) : saveSubTaskCell(edit)) }
    finally { finishChange(edit, before) }
  }

  const handleSubTaskCellEditorKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>): void =>
    handleCellEditorKeyDown(event, commitSubTaskCellEdit, cancelSubTaskCellEdit, true)

  const focusCandidates = useMemo(() => (
    rowTodos.filter((todo) => selectedTodoIds.length === 0 || selectedTodoIds.includes(todo.id))
  ), [rowTodos, selectedTodoIds])

  const focus=useGanttFocus({tasks:focusCandidates,keep:editedTodoId,visible:visibleTodos,viewer:currentUserId,edges:dependencies,
    ready:scheduleLoaded,notes:openNotes,reports:lastReportByTodo,today:todayKey,signals:signalsReady,
    states,onStatesChange:setStates,users,assigneeFilter,onApplyAssignee})
  // 一覧・ガント内の絞り込みよりも追加欄を優先する。非公開のタスクは visibleTodos に含まれない。
  const ganttTodos = useMemo(() => {
    const parent = addingSubTaskTodoId && todoById.get(addingSubTaskTodoId)
    return parent && !focus.result.some(todo => todo.id === parent.id) ? [parent, ...focus.result] : focus.result
  }, [addingSubTaskTodoId, focus.result, todoById])
  const waitingForMe=useMemo(()=>currentUserId && signalsReady
    ? visibleTodos.filter(t=>t.status!=='archived'&&openNotes.some(n=>n.todo_id===t.id&&n.responder===currentUserId))
    : [],[currentUserId,visibleTodos,openNotes,signalsReady])
  const [inbox,setInbox]=useState(false)
  const discussionTodo=visibleTodos.find(t=>t.id===discussionTask)
  const subTasksByTodo = useMemo(() => groupSubTasks(subTasks), [subTasks])
  const groups = useMemo(() => {
    return ganttTodos.map((todo) => {
      const todoSubTasks = (subTasksByTodo.get(todo.id) ?? []).slice().sort((a, b) =>
        (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.created_at.localeCompare(b.created_at)
      )

      const todoBar = todo.list_mode ? getListTodoBar(todo, todayKey) : getTodoBar(todo)
      const datedSubTasks = todoSubTasks
        .map((subTask) => {
          const bar = getSubTaskBar(subTask)
          if (bar && subTask.id === editedSubTaskId) editedSubTaskBar.current = { id: subTask.id, bar }
          if (bar) return { subTask, bar }
          const held = subTask.id === editedSubTaskId && editedSubTaskBar.current?.id === subTask.id
          return held ? { subTask, bar: editedSubTaskBar.current!.bar, undated: true } : null
        })
        .filter((item): item is DatedSubTask => Boolean(item))

      const anchorCandidates = [todoBar?.startDate, ...datedSubTasks.map((item) => item.bar.startDate)]
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => a.localeCompare(b))

      return {
        todo,
        todoBar,
        allSubTasks: todoSubTasks,
        datedSubTasks,
        undatedSubTaskCount: todoSubTasks.length - datedSubTasks.length,
        subTaskCount: todoSubTasks.length,
        anchorDate: anchorCandidates[0] ?? null
      }
    })
  }, [editedSubTaskId, ganttTodos, subTasksByTodo, todayKey])

  const filteredGroups = useMemo(() => {
    return groups.map((group): ChartGroup | null => {
      if (group.todo.id === addingSubTaskTodoId) return group
      const row = isCountedPerson(group.todo) ? 'full' : ganttRowFor(placedAs(group.todo).status, states)
      if (row === 'none') return null
      const parentMatches = row === 'full'
      const matchingSubTasks = showSubtasks
        ? group.allSubTasks.filter((subTask) => subTask.id === editedSubTaskId || showsGanttSubTask(Boolean(subTask.done), states))
        : []
      if (!parentMatches && matchingSubTasks.length === 0) return null

      const matchingIds = new Set(matchingSubTasks.map((subTask) => subTask.id))
      const datedSubTasks = group.datedSubTasks.filter((item) => matchingIds.has(item.subTask.id))
      const todoBar = parentMatches ? group.todoBar : null
      const anchorCandidates = [todoBar?.startDate, ...datedSubTasks.map((item) => item.bar.startDate)]
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => a.localeCompare(b))

      return {
        ...group,
        todoBar,
        allSubTasks: matchingSubTasks,
        datedSubTasks,
        undatedSubTaskCount: matchingSubTasks.length - datedSubTasks.length,
        subTaskCount: matchingSubTasks.length,
        anchorDate: anchorCandidates[0] ?? null
      }
    }).filter((group): group is ChartGroup => Boolean(group))
  }, [addingSubTaskTodoId, editedSubTaskId, editedTodoId, groups, isCountedPerson, showSubtasks, states])

  // 日付が変わったら（窓を開いたままでも）、控えを作り直す
  const orderDayRef = useRef(todayKey)
  useEffect(() => {
    if (orderDayRef.current === todayKey) return
    orderDayRef.current = todayKey
    setOrderKeys(new Map())
  }, [todayKey])
  const compareByOrder = useMemo(() => {
    if (order === 'list') return () => 0
    keepGanttOrderKeys(orderKeys, filteredGroups.map(({ todo, todoBar, anchorDate }) => ({
      id: todo.id, start: todoBar?.startDate ?? anchorDate, due: todo.due_date?.slice(0, 10) ?? null, priority: todo.priority
    })))
    return (a: ChartGroup, b: ChartGroup): number => compareGanttRows(order, orderKeys.get(a.todo.id)!, orderKeys.get(b.todo.id)!)
  }, [filteredGroups, order, orderKeys])

  const scheduledGroups = useMemo(() => (
    filteredGroups
      // 期限を消してとなりの欄へ移ったときは、直し終わるまで表に残す（行ごと消えると、打った値も消える）
      .filter((group) => group.todoBar || group.datedSubTasks.length > 0 || group.todo.id === editedTodoId)
      .sort((a, b) => {
        const chosen = compareByOrder(a, b)
        if (chosen !== 0) return chosen
        const aOrder = todoOrderById.get(a.todo.id) ?? 0
        const bOrder = todoOrderById.get(b.todo.id) ?? 0
        if (aOrder !== bOrder) return aOrder - bOrder
        const aAnchor = a.anchorDate ?? '9999-12-31'
        const bAnchor = b.anchorDate ?? '9999-12-31'
        if (aAnchor !== bAnchor) return aAnchor.localeCompare(bAnchor)
        if (b.todo.priority !== a.todo.priority) return b.todo.priority - a.todo.priority
        return a.todo.title.localeCompare(b.todo.title, 'ja')
      })
  ), [compareByOrder, editedTodoId, filteredGroups, todoOrderById])

  const unscheduledGroups = useMemo(() => (
    filteredGroups
      // 条件に合わず、残ったサブタスクのために出ている親は、日付があってもバーがない
      .filter((group) => !group.todo.start_date && !group.todo.due_date && !group.todoBar && group.datedSubTasks.length === 0 && group.todo.id !== editedTodoId)
      .sort((a, b) => {
        const chosen = compareByOrder(a, b)
        if (chosen !== 0) return chosen
        const aOrder = todoOrderById.get(a.todo.id) ?? 0
        const bOrder = todoOrderById.get(b.todo.id) ?? 0
        if (aOrder !== bOrder) return aOrder - bOrder
        return b.todo.priority - a.todo.priority || a.todo.title.localeCompare(b.todo.title, 'ja')
      })
  ), [compareByOrder, editedTodoId, filteredGroups, todoOrderById])

  const autoStart = scheduledGroups.reduce((earliest, group) =>
    group.anchorDate && group.anchorDate < earliest ? group.anchorDate : earliest,
    scheduledGroups.length ? todayKey : addDays(todayKey, -7))
  const paddedStart = addDays(autoStart, -RANGE_PADDING_DAYS)
  const earliestStart = shiftDateByScale(todayKey, 'year', -1)
  const autoEndBase = scheduledGroups.reduce((latest, group) => {
    let candidate = latest
    if (group.todoBar && group.todoBar.endDate > candidate) candidate = group.todoBar.endDate
    for (const subTask of group.datedSubTasks) {
      if (subTask.bar.endDate > candidate) candidate = subTask.bar.endDate
    }
    return candidate
  }, scheduledGroups[0]?.todoBar?.endDate ?? scheduledGroups[0]?.anchorDate ?? addDays(todayKey, 21))
  const autoEnd = autoEndBase >= todayKey ? autoEndBase : todayKey

  const rangeStart = rangeMode === 'manual' && manualStart ? manualStart : (paddedStart < earliestStart ? earliestStart : paddedStart)
  const rangeEnd = rangeMode === 'manual' && manualEnd ? manualEnd : addDays(autoEnd, RANGE_PADDING_DAYS)
  const normalizedRange = rangeStart <= rangeEnd
    ? { start: rangeStart, end: rangeEnd }
    : { start: rangeEnd, end: rangeStart }
  const todayInSetRange = todayKey >= normalizedRange.start && todayKey <= normalizedRange.end
  if (extension?.start && extension.start < normalizedRange.start) normalizedRange.start = extension.start
  if (extension?.end && extension.end > normalizedRange.end) normalizedRange.end = extension.end

  const rangeChartGroups = useMemo<ChartGroup[]>(() => (
    scheduledGroups
      .map((group) => ({
        ...group,
        datedSubTasks: showOutOfRange
          ? group.datedSubTasks
          : group.datedSubTasks.filter((item) => item.subTask.id === editedSubTaskId || intersectsRange(item.bar.startDate, item.bar.endDate, normalizedRange.start, normalizedRange.end))
      }))
      .filter((group) => {
        if (group.todo.id === addingSubTaskTodoId || group.todo.id === editedTodoId || isCountedPerson(group.todo)) return true
        const todoVisible = group.todoBar
          ? showOutOfRange || intersectsRange(group.todoBar.startDate, group.todoBar.endDate, normalizedRange.start, normalizedRange.end)
          : false
        const subTaskVisible = showSubtasks && group.datedSubTasks.length > 0
        return todoVisible || subTaskVisible
      })
  ), [addingSubTaskTodoId, editedSubTaskId, editedTodoId, isCountedPerson, normalizedRange.end, normalizedRange.start, scheduledGroups, showOutOfRange, showSubtasks])

  // 「期限超過」「遅れ」のチップの件数と絞り込み。件数は絞り込む前の行で数える（押しても、もう一方の件数が消えないように）
  const rangeHealthByTodoId = useMemo(() => new Map(rangeChartGroups.map((group) => [
    group.todo.id,
    // ToDoリストは進捗率を使わないので、遅れ・期限超過の判定はしない
    group.todo.list_mode ? null : getScheduleHealth(group.todo, group.todoBar, todayKey, { behindThresholdDays, workingDaysOnly, holidayNames })
  ])), [behindThresholdDays, holidayNames, rangeChartGroups, todayKey, workingDaysOnly])
  // メンバーの「超過」は、進捗100%のまま進行中のタスクと ToDoリストも数える
  const countsAs = useCallback((todo: Todo, health: ScheduleHealthStatus | undefined): boolean =>
    healthFilter === 'overdue' ? Boolean(todo.due_date) && todo.due_date!.slice(0, 10) < todayKey : !todo.list_mode && health === healthFilter, [healthFilter, todayKey])
  const matchesHealth = useCallback(({ todo }: ChartGroup): boolean => {
    if (countedFor === null) return rangeHealthByTodoId.get(todo.id)?.status === healthFilter
    return isCountedPerson(todo) && countsAs(todo, rangeHealthByTodoId.get(todo.id)?.status)
  }, [countedFor, countsAs, healthFilter, isCountedPerson, rangeHealthByTodoId])
  const healthChipCounts = useMemo(() => {
    const counts = { overdue: 0, behind: 0 }
    for (const health of rangeHealthByTodoId.values()) {
      if (health?.status === 'overdue') counts.overdue += 1
      else if (health?.status === 'behind') counts.behind += 1
    }
    if (countedFor !== null && healthFilter) counts[healthFilter] = rangeChartGroups.filter(matchesHealth).length
    return counts
  }, [countedFor, healthFilter, matchesHealth, rangeChartGroups, rangeHealthByTodoId])
  // 右に詳細を開いているタスクは、絞り込みの条件から外れても残す（期限を延ばして「遅れ」でなくなった行が、黙って消えないように）
  const displayedRangeGroups = useMemo(() => (
    healthFilter
      ? rangeChartGroups.filter((group) => matchesHealth(group) || group.todo.id === focusTodoId || group.todo.id === addingSubTaskTodoId || group.todo.id === editedTodoId)
      : rangeChartGroups
  ), [addingSubTaskTodoId, editedTodoId, focusTodoId, healthFilter, matchesHealth, rangeChartGroups])

  // 担当者別はサーバー版（メンバーがいる）だけ。カテゴリで絞り込み中でも担当者別には分けられる
  const sectionGrouping: 'category' | 'assignee' | 'none' = groupMode === 'assignee' && users.length > 0
    ? 'assignee'
    : groupByCategory ? 'category' : 'none'

  const chartSections = useMemo<ChartCategorySection[]>(() => {
    const makeSection = (key: CategoryFilterKey, label: string, color: string, groups: ChartGroup[]): ChartCategorySection => ({
      key,
      label,
      color,
      groups,
      late: {
        overdue: groups.filter((group) => rangeHealthByTodoId.get(group.todo.id)?.status === 'overdue').length,
        behind: groups.filter((group) => rangeHealthByTodoId.get(group.todo.id)?.status === 'behind').length
      },
      totalCount: groups.length,
      allDone: groups.length > 0 && groups.every((group) => group.todo.status === 'done'),
      collapsed: sectionGrouping !== 'none' && collapsedCategoryKeys.includes(key) && !groups.some(group => group.todo.id === addingSubTaskTodoId)
    })

    if (sectionGrouping === 'none') {
      return [makeSection('__all__' as CategoryFilterKey, 'すべて', 'var(--indigo-500)', displayedRangeGroups)]
    }

    if (sectionGrouping === 'assignee') {
      // 担当者はユーザー一覧の順（報告タブと同じ）。未割り当ては最後
      const userOrder = new Map(users.map((user, index) => [user.id, { user, index }]))
      const groupsByKey = new Map<string, ChartGroup[]>()
      for (const group of displayedRangeGroups) {
        const key = `${ASSIGNEE_SECTION_PREFIX}${placedAs(group.todo).assignee_id ?? ''}`
        const current = groupsByKey.get(key)
        if (current) current.push(group)
        else groupsByKey.set(key, [group])
      }
      return [...groupsByKey.entries()]
        .map(([key, groups]) => {
          const userId = key.slice(ASSIGNEE_SECTION_PREFIX.length)
          const entry = userId ? userOrder.get(userId) : undefined
          const label = userId ? entry?.user.display_name ?? groups[0].todo.assignee_name ?? '不明なユーザー' : '未割り当て'
          const color = userId ? entry?.user.color ?? groups[0].todo.assignee_color ?? 'var(--slate-500)' : 'var(--slate-500)'
          return { section: makeSection(key as CategoryFilterKey, label, color, groups), rank: userId ? entry?.index ?? users.length : Number.MAX_SAFE_INTEGER }
        })
        .sort((a, b) => a.rank - b.rank)
        .map((item) => item.section)
    }

    const groupsByKey = new Map<CategoryFilterKey, ChartGroup[]>()
    for (const group of displayedRangeGroups) {
      const key = (group.todo.category_id ?? NO_CATEGORY_KEY) as CategoryFilterKey
      const current = groupsByKey.get(key)
      if (current) current.push(group)
      else groupsByKey.set(key, [group])
    }

    const orderedSections = categoryOptions
      .map((option) => {
        const groups = groupsByKey.get(option.key) ?? []
        return groups.length > 0 ? makeSection(option.key, option.label, option.color ?? 'var(--slate-500)', groups) : null
      })
      .filter((section): section is ChartCategorySection => Boolean(section))

    for (const [key, groups] of groupsByKey.entries()) {
      if (orderedSections.some((section) => section.key === key)) continue
      orderedSections.push(makeSection(key, key === NO_CATEGORY_KEY ? '未分類' : 'その他', 'var(--slate-500)', groups))
    }

    return orderedSections
  }, [addingSubTaskTodoId, categoryOptions, collapsedCategoryKeys, displayedRangeGroups, editedTodoId, rangeHealthByTodoId, sectionGrouping, users])
  // Tab の止まる行（最後にフォーカスした行がまだ見えていればその行、なければ先頭の行）
  const tabbableGanttRowId = useMemo(() => {
    const visibleIds = chartSections.flatMap((section) => section.collapsed ? [] : section.groups.map((group) => group.todo.id))
    return activeGanttRowId && visibleIds.includes(activeGanttRowId) ? activeGanttRowId : visibleIds[0] ?? null
  }, [activeGanttRowId, chartSections])

  const showCategoryGrouping = sectionGrouping !== 'none' && chartSections.length > 0
  const chartGroups = useMemo<ChartGroup[]>(() => (
    chartSections.flatMap((section) => section.collapsed ? [] : section.groups)
  ), [chartSections])

  // 絞り込み中に並べ替えても、App 側で隠れているタスクの位置を保ったまま保存する
  const canStartReorderMode = (Boolean(onReorderTodos) && chartGroups.length > 1)
    || chartGroups.some((group) => group.datedSubTasks.length > 1)

  const handleReorderDragStart = useCallback((todoId: string, event: React.DragEvent<HTMLDivElement>): void => {
    if (!isReorderMode || reorderPending || !onReorderTodos) return
    setReorderFeedback(null)
    setDraggingTodoId(todoId)
    setDragOverTodoId(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', todoId)
  }, [isReorderMode, onReorderTodos, reorderPending])

  const handleReorderDragOver = useCallback((todoId: string, event: React.DragEvent<HTMLDivElement>): void => {
    if (!isReorderMode || reorderPending || !draggingTodoId || draggingTodoId === todoId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDragOverTodoId(todoId)
  }, [draggingTodoId, isReorderMode, reorderPending])

  const handleReorderDrop = useCallback(async (targetTodoId: string, event: React.DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    if (!isReorderMode || reorderPending || !onReorderTodos || !draggingTodoId || draggingTodoId === targetTodoId) {
      setDragOverTodoId(null)
      return
    }

    const orderedIds = chartGroups.map((group) => group.todo.id)
    const fromIndex = orderedIds.indexOf(draggingTodoId)
    const toIndex = orderedIds.indexOf(targetTodoId)
    if (fromIndex < 0 || toIndex < 0) {
      setDraggingTodoId(null)
      setDragOverTodoId(null)
      return
    }

    const nextOrderedIds = [...orderedIds]
    nextOrderedIds.splice(fromIndex, 1)
    nextOrderedIds.splice(toIndex, 0, draggingTodoId)

    setReorderPending(true)
    try {
      await onReorderTodos(nextOrderedIds)
    } catch (error) {
      setReorderFeedback(error instanceof Error ? error.message : 'タスクを並べ替えできませんでした')
    } finally {
      setReorderPending(false)
      setDraggingTodoId(null)
      setDragOverTodoId(null)
    }
  }, [chartGroups, draggingTodoId, isReorderMode, onReorderTodos, reorderPending])

  // サブタスクは並べ替えモードに入らなくても、左の表のつかみで同じタスクの中を動かせる（親タスクの並べ替えはモードの中だけ）
  const siblingSubTaskIdsOf = useCallback((todoId: string): string[] => subTasks
    .filter((item) => item.todo_id === todoId)
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.created_at.localeCompare(b.created_at))
    .map((item) => item.id), [subTasks])

  // サブタスクの並びを変えて保存する。すぐ画面に反映し、失敗したら元に戻す
  const applySubTaskSiblingOrder = useCallback(async (todoId: string, nextOrderedIds: string[]): Promise<void> => {
    if (reorderPending) return
    const orderById = new Map(nextOrderedIds.map((id, index) => [id, index]))
    const previousSubTasks = subTasks
    setReorderFeedback(null)
    setSubTasks((previous) => previous.map((item) => item.todo_id === todoId
      ? { ...item, sort_order: orderById.get(item.id) ?? item.sort_order }
      : item))

    setReorderPending(true)
    try {
      await window.api.subtaskReorder(todoId, nextOrderedIds)
    } catch (error) {
      setSubTasks(previousSubTasks)
      setReorderFeedback(error instanceof Error ? error.message : 'サブタスクを並べ替えできませんでした')
    } finally {
      setReorderPending(false)
    }
  }, [reorderPending, subTasks])

  const handleSubTaskReorderDragStart = useCallback((subTaskId: string, event: React.DragEvent<HTMLDivElement>): void => {
    if (reorderPending) {
      event.preventDefault()
      return
    }
    event.stopPropagation()
    // ドラッグ中の見た目は左の表の部分（タスク名の欄）だけにする。行全体は時間軸まで続いて横に長すぎる
    const leftCell = event.currentTarget.parentElement
    if (leftCell) event.dataTransfer.setDragImage(leftCell, 10, 12)
    setReorderFeedback(null)
    setDraggingSubTaskId(subTaskId)
    setSubTaskDropTarget(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', subTaskId)
  }, [reorderPending])

  // 落とす位置（相手の行の上半分なら前、下半分なら後ろ）。並びが変わらない位置では線を出さない
  const subTaskDropOf = useCallback((targetSubTaskId: string, event: React.DragEvent<HTMLDivElement>): { todoId: string; orderedIds: string[]; position: DropPosition } | null => {
    if (!draggingSubTaskId) return null
    const source = subTaskById.get(draggingSubTaskId)
    const target = subTaskById.get(targetSubTaskId)
    if (!source || !target || source.todo_id !== target.todo_id) return null
    const position = dropPositionOf(event.clientY, event.currentTarget.getBoundingClientRect())
    const orderedIds = moveIdTo(siblingSubTaskIdsOf(source.todo_id), source.id, target.id, position)
    return orderedIds ? { todoId: source.todo_id, orderedIds, position } : null
  }, [draggingSubTaskId, siblingSubTaskIdsOf, subTaskById])

  const handleSubTaskReorderDragOver = useCallback((subTaskId: string, event: React.DragEvent<HTMLDivElement>): void => {
    if (reorderPending || !draggingSubTaskId) return
    const source = subTaskById.get(draggingSubTaskId)
    const target = subTaskById.get(subTaskId)
    // ほかのタスクのサブタスクの上では落とせない（同じタスクの中だけで動かす）
    if (!source || !target || source.todo_id !== target.todo_id) return
    event.preventDefault()
    event.stopPropagation()
    const drop = subTaskDropOf(subTaskId, event)
    event.dataTransfer.dropEffect = drop ? 'move' : 'none'
    setSubTaskDropTarget((previous) => {
      if (!drop) return previous?.id === subTaskId ? null : previous
      return previous?.id === subTaskId && previous.position === drop.position ? previous : { id: subTaskId, position: drop.position }
    })
  }, [draggingSubTaskId, reorderPending, subTaskById, subTaskDropOf])

  const handleSubTaskReorderDrop = useCallback(async (targetSubTaskId: string, event: React.DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    event.stopPropagation()
    const drop = reorderPending ? null : subTaskDropOf(targetSubTaskId, event)
    setDraggingSubTaskId(null)
    setSubTaskDropTarget(null)
    if (drop) await applySubTaskSiblingOrder(drop.todoId, drop.orderedIds)
  }, [applySubTaskSiblingOrder, reorderPending, subTaskDropOf])

  // つかみにフォーカスして Alt+↑↓ で1つずつ動かす
  const handleSubTaskReorderKeyDown = useCallback((subTask: SubTask, event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    const next = moveIdBy(siblingSubTaskIdsOf(subTask.todo_id), subTask.id, event.key === 'ArrowUp' ? -1 : 1)
    if (next) void applySubTaskSiblingOrder(subTask.todo_id, next)
  }, [applySubTaskSiblingOrder, siblingSubTaskIdsOf])

  // サブタスクをドラッグしている間は、ガントの上下の端に近づけるとスクロールする
  useEffect(() => {
    if (!draggingSubTaskId) return
    const container = scrollRef.current
    if (!container) return
    const handleDragOver = (event: DragEvent): void => autoScrollNearEdge(container, event.clientY)
    window.addEventListener('dragover', handleDragOver)
    return () => window.removeEventListener('dragover', handleDragOver)
  }, [draggingSubTaskId])

  const ensureRangeIncludesTodos = useCallback((todoIds: string[], sourceTodos: Todo[]): void => {
    if (rangeMode !== 'manual' || todoIds.length === 0) return

    const bars = todoIds
      .map((todoId) => {
        const todo = sourceTodos.find((candidate) => candidate.id === todoId)
        return todo ? getTodoBar(todo) : null
      })
      .filter((bar): bar is TodoBar => Boolean(bar))

    if (bars.length === 0) return

    const minStart = bars.reduce((earliest, bar) => bar.startDate < earliest ? bar.startDate : earliest, bars[0].startDate)
    const maxEnd = bars.reduce((latest, bar) => bar.endDate > latest ? bar.endDate : latest, bars[0].endDate)
    const nextStart = minStart < normalizedRange.start ? addDays(minStart, -RANGE_PADDING_DAYS) : null
    const nextEnd = maxEnd > normalizedRange.end ? addDays(maxEnd, RANGE_PADDING_DAYS) : null
    if (nextStart || nextEnd) extendRange(nextStart, nextEnd)
  }, [extendRange, normalizedRange.end, normalizedRange.start, rangeMode])

  // 直後の値は書き込みと同じトランザクションで控える。次の GET では別の人の変更を拾うおそれがある。
  const rememberUndo = useCallback((label: string, id: string | null | undefined) => {
    if (!id) {
      setLastUndoEntry(null)
      return
    }
    setLastUndoEntry({ label, toastKey: DEPENDENCY_TOAST_KEY, run: () => undoGanttChange(id) })
  }, [setLastUndoEntry, undoGanttChange])

  // 日程を変えたことを知らせる。戻すのは、保存したときの控えで（後続とサブタスクまで、変える前の日付に戻る）
  const announceSchedule = useCallback((message: string, label: string, undoId: string | undefined, todoId: string): void => {
    const about = 'dates:' + todoId
    if (undoId) announceUndoable(message, { label, about, toastKey: SCHEDULE_TOAST_KEY, run: () => undoGanttChange(undoId) })
    else { setLastUndoEntry(null); notify(message, 'success', { key: SCHEDULE_TOAST_KEY, about }) }
  }, [announceUndoable, notify, setLastUndoEntry, undoGanttChange])

  // expected は、欄を開いたとき・バーをつかんだときの値（そのあいだに、ほかの人が変えていないかを確かめる）
  const commitSchedule = useCallback(async (todo: Todo, preview: NonNullable<ReturnType<typeof buildPreview>>, label: string, expected?: Record<string, unknown>, note?: string): Promise<void> => {
    const saved = await updateTodo(todo.id, expected ? { ...preview.update, expected_values: expected } : preview.update)
    await loadGanttData()
    const moved = visibleTodos.filter(todo => preview.tasks.has(todo.id)).map(todo => ({ ...todo, ...preview.tasks.get(todo.id)!.after }))
    ensureRangeIncludesTodos([...preview.tasks.keys()], moved)
    announceSchedule([scheduleNotice({
      title: todo.title, dates: preview.tasks.get(todo.id)?.after ?? todo, followers: preview.followers, children: preview.children.size, adjusted: preview.adjusted
    }, getTodayKey()), note].filter(Boolean).join('。'), label, saved.gantt_undo_id, todo.id)
  }, [announceSchedule, updateTodo, ensureRangeIncludesTodos, loadGanttData, visibleTodos])

  saveCellDateRef.current = async (todo, { field, value, original, due }) => {
    const before = { start_date: todo.start_date?.slice(0, 10) ?? null, due_date: todo.due_date?.slice(0, 10) ?? null }
    const change = { [field]: value || null, ...(due ? { due_date: due } : {}) }
    const expected = { [field]: original, ...(due ? { due_date: todo.due_date } : {}) }
    const next = { ...before, ...change }
    const label = (due ? '日程の変更　' : field === 'start_date' ? '開始日の変更　' : '期限の変更　') + todo.title
    let plan: ReturnType<typeof buildPreview> = null
    try {
      if (scheduleLoaded && !leftRef.current && (next.start_date || next.due_date)) plan = buildPreview(visibleTodos, dependencies, subTasks, {
        targetId: todo.id, mode: due && before.start_date ? 'move' : field === 'start_date' ? 'resizeStart' : 'resizeEnd', previewStartDate: next.start_date!, previewEndDate: next.due_date!
      })
    } catch { /* 関連する日程が見えないときは、下でこのタスクだけを送る */ }
    if (plan && !plan.tasks.size) { notify('先行またはサブタスクの日程により変更できません。', 'info'); return }
    if (plan && (before.start_date || before.due_date)) return commitSchedule(todo, plan, label, expected, due && DUE_MOVED)
    announceFirstDates(todo, plan, next, await updateTodo(todo.id, { ...change, expected_values: expected }), label)
  }
  // 日付を初めて付ける・全部外すときの知らせ。先行やサブタスクの日程に合わせて保存されることがあるので、保存した値を書く
  const announceFirstDates = (todo: Todo, plan: ReturnType<typeof buildPreview>, next: { start_date: string | null; due_date: string | null }, saved: Todo, label: string): void => {
    const after = { start_date: saved.start_date?.slice(0, 10) ?? null, due_date: saved.due_date?.slice(0, 10) ?? null }
    const adjusted = after.start_date !== next.start_date || after.due_date !== next.due_date
    if (adjusted && after.start_date === (todo.start_date?.slice(0, 10) ?? null) && after.due_date === (todo.due_date?.slice(0, 10) ?? null)) {
      notify('先行またはサブタスクの日程により変更できません。', 'info')
      return
    }
    announceSchedule(scheduleNotice({ title: todo.title, dates: after, followers: plan?.followers, children: plan?.children.size, adjusted }, getTodayKey()), label, saved.gantt_undo_id, todo.id)
  }
  const placeToday = async (todo: Todo): Promise<void> => {
    const next = { start_date: todayKey, due_date: todayKey }
    let plan: ReturnType<typeof buildPreview> = null
    try {
      if (scheduleLoaded) plan = buildPreview(visibleTodos, dependencies, subTasks, { targetId: todo.id, mode: 'resizeEnd', previewStartDate: todayKey, previewEndDate: todayKey })
    } catch { /* 関連する日程が見えないときは、このタスクだけを送る */ }
    try {
      const saved = await onUpdateTodo(todo.id, { ...next, expected_values: { start_date: todo.start_date, due_date: todo.due_date } })
      announceFirstDates(todo, plan, next, saved, '今日に配置　' + todo.title)
    } catch (error) {
      reportProblem(error instanceof Error ? error.message : '今日に配置できませんでした。')
    }
  }

  const finishBatch = useCallback((result: BatchPreview, kind: BatchRequest['kind']): void => {
    setBatch(false)
    const id = result.undo_id
    const message = batchNotice(kind, result.changes)
    if (!id) { notify(message); return }
    announceUndoable(message, { label: '一括変更', toastKey: SCHEDULE_TOAST_KEY, run: async () => {
      const undone = await window.api.batchTodos({ undo: id })
      await loadGanttData()
      return batchUndoNotice(kind, undone.changes.length, undone.skipped ?? 0)
    } })
  }, [announceUndoable, loadGanttData, notify])

  // 行のタスク名で Alt+→ / Alt+← を押すと期限を1日ずらす。Shift も押すと開始日ごと（日程を）ずらす。
  // バーのドラッグと同じく、後続のタスクとサブタスクも動き、「1つ戻る」（Ctrl+Z）で戻せる。
  // 押しているあいだは表とバーだけを動かし、Alt を離したらまとめて保存する（1日ごとに送ると、押しっぱなしのときに前の保存とぶつかる）
  const finishKeyMove = useCallback((): void => {
    const move = keyMoveRef.current
    if (!move) return
    keyMoveRef.current = null
    setKeyMove(null)
    saveEdit(move)
  }, [saveEdit])
  useEffect(() => {
    if (!keyMove) return
    const release = (event: KeyboardEvent): void => { if (event.key === 'Alt') finishKeyMove() }
    // 離したことが届かないとき（ほかの窓へ移ったなど）のために、しばらく押さなければ保存する
    const timer = window.setTimeout(finishKeyMove, 1000)
    window.addEventListener('keyup', release)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keyup', release)
    }
  }, [finishKeyMove, keyMove])
  useEffect(() => () => { if (keyMoveRef.current) void saveEditRef.current(keyMoveRef.current) }, [])
  /** 表に出す日付。知らせと同じく、半年より先や前だけ年を付ける */
  const tableDate = (date: string): React.ReactNode => {
    const label = noticeDate(date, todayKey)
    // 年の付いた日付も、標準の列幅に収める
    return label.length > 5 ? <span title={label} style={{ margin: '0 -3px', fontSize: '0.92em', letterSpacing: '-0.04em' }}>{label}</span> : label
  }
  const shiftTodoByKeyboard = (todo: Todo, days: number, whole: boolean): void => {
    const last = keyMoveRef.current
    const same = last?.todoId === todo.id && last.whole === whole
    if (last && !same) finishKeyMove()
    // 保存を待っている分も入れた、いま見えている日程から動かす。予告もその日程で計算する（待つ前の日程だと、先行を動かした直後に、押した回数とずれる）
    const saving = last && !same ? [...waitingEdits, last] : waitingEdits
    const shown = <T extends Todo | SubTask>(row: T): T =>
      ({ ...row, start_date: currentDate('start_date', row, saving), due_date: currentDate('due_date', row, saving) })
    const rows = saving.length ? visibleTodos.map(shown) : visibleTodos
    const children = saving.length ? subTasks.map(shown) : subTasks
    const base = shown(todo)
    const { start_date: start, due_date: due } = same ? last.plan.tasks.get(todo.id)!.after : base
    if (whole ? !start && !due : !due) {
      notify(whole ? '日付のないタスクは、詳細で開始日か期限を入れてください' : '期限のないタスクは、詳細で期限を入れてください', 'info')
      return
    }
    // 自分の前の変更を待つあいだは、それが保存できたときの日程と照合する（断られたら、続けて動かした分も断る）。
    // 欄に打った日付を待つあいだは、後続がどこまで動くか分からないので照合しない（自分の変更を、ほかの人の変更と間違える）
    const unsure = mayChange('due_date', todo.id, saving.filter((edit) => !('plan' in edit)))
    const { start_date, due_date } = waitingValue('due_date', todo.id, saving) === undefined ? todo : base
    const from = same ? last.from : unsure ? undefined : { start_date, due_date }
    const origin = same ? last.origin : due ?? start
    const next = { todoId: todo.id, whole, start: whole && start ? addDays(start, days) : start, due: due && addDays(due, days) }
    // 元の日程へ戻したら、動かさなかったことにする（そのあいだに先行と一緒に動いていても、古い日付を送らない）
    if ((next.due ?? next.start) === origin) {
      keyMoveRef.current = null
      setKeyMove(null)
      return
    }
    if (next.start && next.due && next.due < next.start) {
      notify('期限を開始日より前にはできません', 'error')
      return
    }
    let plan: ReturnType<typeof buildPreview> = null
    try {
      if (scheduleLoaded) plan = buildPreview(rows, dependencies, children, keyDrag(next))
    } catch { /* 非表示の依存先を推測しない */ }
    if (!plan) { notify('関連する日程を確認できません。最新の情報を確認してください。', 'error'); return }
    // いまの日程へ戻したときは、動くものがなくてよい
    if (!plan.tasks.size && (next.start !== base.start_date || next.due !== base.due_date)) {
      notify(blockedReason(rows, dependencies, children, keyDrag(next)), 'info', { key: 'gantt-blocked' })
      return
    }
    const tasks: DatesAfter = new Map(plan.tasks)
    if (!tasks.has(todo.id)) tasks.set(todo.id, { after: { start_date: next.start, due_date: next.due } })
    keyMoveRef.current = { ...next, origin, from, plan: { tasks, children: plan.children } }
    setKeyMove(keyMoveRef.current)
  }
  const saveKeyMove = async (move: KeyMove): Promise<void> => {
    const todo = todoById.get(move.todoId)
    try {
      // 待っているあいだに先行や後続が動いていることがあるので、送る時点の日程で計算し直す
      const plan = todo && scheduleLoaded ? buildPreview(visibleTodos, dependencies, subTasks, keyDrag(move)) : null
      if (!todo || !plan) throw new Error('関連する日程を確認できないため保存していません。最新の予定を確認してください。')
      if (plan.tasks.size) await commitSchedule(todo, plan, (move.whole ? '日程の移動' : '期限の変更') + '　' + todo.title, move.from)
      // 押したあとに先行やサブタスクが動いて、その日程にできなくなったときは、理由を知らせる
      else if (move.start !== currentDate('start_date', todo, []) || move.due !== currentDate('due_date', todo, [])) {
        notify(blockedReason(visibleTodos, dependencies, subTasks, keyDrag(move)), 'info', { key: 'gantt-blocked' })
      }
    } catch (error) {
      notify(moveFailure(todo?.title, conflictMessage(error, '最新の予定を確認してください。')), 'error', { about: 'dates:' + move.todoId })
    }
  }

  const performUndo = useCallback(async (): Promise<void> => {
    // 保存を待っている変更があれば、押した時点でいちばん新しいものを、送り終えてから戻す
    // （待たずに戻すと先に保存できた別の変更が、待ったあとの最後の変更を戻すとそのあいだに直したものが戻る）
    const change = changingRef.current.at(-1)
    if (change) await finishSaveQueues()
    if (change && changingRef.current.includes(change)) {
      notify('直した分の保存が終わっていないため、まだ戻せません。終わってから、もう一度お試しください', 'info')
      return
    }
    // それが保存できていなければ、その前の変更を代わりに戻さない
    const entry = change ? undoByChange.current.get(change) : lastUndoRef.current
    if (entry) await runUndo(entry)
  }, [notify, runUndo])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'z') return
      // 設定や確認の小窓の後ろで、見えないまま日程を戻さない
      if (isDialogOpen()) return
      finishKeyMove()
      if ((!lastUndoEntry && !changingRef.current.length) || undoPending) return

      const target = event.target
      if (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }

      event.preventDefault()
      void performUndo()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [finishKeyMove, lastUndoEntry, performUndo, undoPending])

  const timelineStart = startOfUnit(normalizedRange.start, timeScale)
  // 自動の範囲で時間軸がガントの幅より短いとき（月・年表示で予定が少ないとき）は、右を空の単位で埋める。
  // 以前は右側が何もない灰色のまま残り、表示が途中で切れたように見えていた
  const dataTimelineEnd = startOfUnit(normalizedRange.end, timeScale)
  const dataUnits = diffUnits(dataTimelineEnd, timelineStart, timeScale) + 1
  const fillUnits = rangeMode === 'auto' && chartAreaWidth > 0 ? Math.ceil(Math.max(chartAreaWidth - leftTableWidth, 0) / unitWidth) : 0
  const timelineEnd = dataUnits < fillUnits ? addUnits(timelineStart, timeScale, fillUnits - 1) : dataTimelineEnd
  // バーを描けるのは時間軸の端まで（週・月・年では、設定した期間より広い）
  const axisEnd = endOfUnit(timelineEnd, timeScale)
  const totalUnits = diffUnits(timelineEnd, timelineStart, timeScale) + 1
  const timelineUnits = useMemo(() => (
    Array.from({ length: totalUnits }, (_, index) => {
      const unitStart = addUnits(timelineStart, timeScale, index)
      const unitEnd = endOfUnit(unitStart, timeScale)
      const labels = formatUnitLabels(unitStart, timeScale)
      const holidayName = timeScale === 'day' ? holidayNames.get(unitStart) ?? null : null
      const dayOfWeek = parseDateKey(unitStart).getDay()
      const dayKind: DayKind = timeScale !== 'day'
        ? null
        : holidayName ? 'holiday' : dayOfWeek === 0 || dayOfWeek === 6 ? 'weekend' : null
      return {
        key: `${timeScale}-${unitStart}`,
        startDate: unitStart,
        endDate: unitEnd,
        primaryLabel: holidayName ? (closedDays.has(unitStart) ? '休' : '祝') : labels.primaryLabel,
        secondaryLabel: labels.secondaryLabel,
        isCurrent: isCurrentUnit(unitStart, todayKey, timeScale),
        background: getUnitBackground(unitStart, todayKey, timeScale, dayKind),
        dayKind,
        holidayName
      }
    })
  ), [closedDays, holidayNames, timeScale, timelineStart, todayKey, totalUnits])
  const timelineWidth = totalUnits * unitWidth
  const dayMarks = useGanttDayMarks({ start: timelineStart, end: axisEnd, scale: timeScale, unitWidth, width: timelineWidth }, todayKey, textScale, barTextWidth)
  const todayIndex = diffUnits(todayKey, timelineStart, timeScale)
  // バー・基準線・依存関係の線は、どれもこの関数で日付から位置を出す（今日の線も同じ計算）
  const spanOf = useCallback((bar: TodoBar, dayInset: number) => (
    barSpan(bar, { start: timelineStart, scale: timeScale, unitWidth, units: totalUnits }, dayInset)
  ), [timeScale, timelineStart, totalUnits, unitWidth])
  const todayStartX = unitPosition(todayKey, timelineStart, timeScale) * unitWidth
  // 今日の縦線は、今日の日の真ん中
  const todayX = todayIndex < 0 ? null : todayIndex >= totalUnits ? timelineWidth
    : (todayStartX + unitPosition(addDays(todayKey, 1), timelineStart, timeScale) * unitWidth) / 2
  // 今日の線。行ごとに描くとカテゴリの境目で途切れるので、チャート全体に1本だけ重ねる
  const todayLineX = todayIndex >= 0 && todayIndex < totalUnits ? todayX : null
  // 土日・祝日の列の塗り。全行で同じ1枚の SVG を背景に敷く（行ごとに要素を増やさない）。
  // 画像の中では CSS の変数が効かないので色は直書きする（薄い色なのでダーク・ライトのどちらでも使える）
  const nonWorkingBackground = useMemo(() => {
    const rects = timelineUnits
      .map((unit, index) => unit.dayKind
        ? `<rect x='${index * unitWidth}' y='0' width='${unitWidth}' height='10' fill='#94a3b8' fill-opacity='0.1'/>`
        : '')
      .join('')
    if (!rects) return null
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${timelineWidth}' height='10' viewBox='0 0 ${timelineWidth} 10' preserveAspectRatio='none'>${rects}</svg>`
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
  }, [timelineUnits, timelineWidth, unitWidth])
  const getTodayScrollLeft = useCallback((container: HTMLDivElement): number => {
    // 今日を左端ではなく、見えている時間軸の左から 1/4 の位置に出して、進行中タスクの前半も見えるようにする
    const visibleTimelineWidth = Math.max(container.clientWidth - leftTableWidth, 0)
    const todayStart = todayStartX - Math.round(visibleTimelineWidth / 4)
    const maxScrollLeft = Math.max(container.scrollWidth - container.clientWidth, 0)
    return clamp(todayStart, 0, maxScrollLeft)
  }, [leftTableWidth, todayStartX])
  // 見えている時間軸の幅。バーが画面の外にある行に矢印を出すのに使う（窓の幅や左右のパネルを変えたときも測り直す）
  const [chartClientWidth, setChartClientWidth] = useState(0)
  const visibleTimelineWidth = Math.max(chartClientWidth - leftTableWidth, 0)
  /** 画面の左右どちらかに隠れているバーへの矢印。バーが少しでも見えていれば出さない */
  const renderOffscreenArrow = (bar: TodoBar, title: string, left: number, right: number, rowHeight: number): React.ReactNode => {
    if (visibleTimelineWidth === 0) return null
    const side = right <= settledScrollLeft ? 'left' : left >= settledScrollLeft + visibleTimelineWidth ? 'right' : null
    if (!side) return null
    const label = side === 'left' ? `← ${shortDateLabel(bar.endDate)} まで` : `${shortDateLabel(bar.startDate)} から →`
    return (
      <div style={{ position: 'absolute', inset: 0, height: rowHeight, display: 'flex', alignItems: 'center', justifyContent: side === 'left' ? 'flex-start' : 'flex-end', pointerEvents: 'none', zIndex: 2 }}>
        <button
          type="button"
          className="tarbo-gantt-offscreen"
          tabIndex={-1}
          title={`「${title}」のバーが見える所まで動かす`}
          onClick={(event) => {
            event.stopPropagation()
            const container = scrollRef.current
            if (!container) return
            const next = scrollLeftToShowBar({ visibleLeft: container.scrollLeft, visibleWidth: container.clientWidth - leftTableWidth, barLeft: left, barRight: right, todayX: todayLineX })
            if (next !== null) container.scrollTo({ left: next, behavior: scrollBehavior() })
          }}
          style={side === 'left' ? { left: leftTableWidth + 6 } : { right: 6 }}
        >
          {label}
        </button>
      </div>
    )
  }
  // left まで横に送る。期間の端より先へ送るときは、見せる期間だけを伸ばしてから送る
  const scrollTimelineTo = (left: number): void => {
    const container = scrollRef.current
    if (!container) return
    stepTargetRef.current = { left, start: timelineStart, scale: timeScale, at: performance.now() }
    const room = timelineRoom(left, Math.max(container.clientWidth - leftTableWidth, 0), timelineWidth, unitWidth)
    if (!room.before && !room.after) {
      container.scrollTo({ left, behavior: scrollBehavior() })
      return
    }
    pendingScrollRef.current = { left, start: timelineStart }
    const start = addUnits(timelineStart, timeScale, -room.before)
    const end = endOfUnit(addUnits(timelineEnd, timeScale, room.after), timeScale)
    extendRange(
      room.before ? (start < PERIOD_START ? PERIOD_START : start) : null,
      room.after ? (end > PERIOD_END ? PERIOD_END : end) : null
    )
  }
  const stepTimeline = (direction: -1 | 1): void => {
    const container = scrollRef.current
    if (!container) return
    const moving = stepTargetRef.current
    const from = moving && moving.scale === timeScale && performance.now() - moving.at < 500
      ? moving.left + diffUnits(moving.start, timelineStart, timeScale) * unitWidth
      : container.scrollLeft
    scrollTimelineTo(from + direction * STEP_UNITS[timeScale] * unitWidth)
  }
  // ◀▶ で何年も伸ばした期間を、細かい単位で全部描くと固まる。長すぎるときは伸ばした分を捨てて今日へ戻す
  const dropLongExtension = (scale: TimeScale): boolean => {
    if (!extension || diffUnits(timelineEnd, timelineStart, scale) <= MAX_EXTENDED_UNITS) return false
    setRangeExtension(null)
    viewportScrollStateRef.current = null
    return true
  }
  const handleJumpToToday = (): void => {
    const container = scrollRef.current
    if (!container || dropLongExtension(timeScale)) return
    const left = todayStartX - Math.round(Math.max(container.clientWidth - leftTableWidth, 0) / 4)
    // 今日が時間軸の始まりに近いときは、空の日を足してまで 1/4 に寄せない
    scrollTimelineTo(todayIndex >= 0 ? Math.max(0, left) : left)
  }
  const chooseTimeScale = (scale: TimeScale): void => {
    // 年で何年も伸ばした期間を日に持ち込まない。今日を見ているときは今日を残すので、伸ばした分は要らない
    const offset = viewportScrollStateRef.current?.todayOffset
    if (todayInSetRange && offset != null && offset <= visibleTimelineWidth) setRangeExtension(null)
    else dropLongExtension(scale)
    setTimeScale(scale)
  }

  const hasScrollableChart = !loading && displayedRangeGroups.length > 0
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!hasScrollableChart || !container) return
    const measure = (): void => setChartClientWidth(container.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [hasScrollableChart])

  // 詳細を開いているタスクの行が、期限の変更などで並び替わって動いたときは、縦にもその行まで送る
  // （動いていないときは送らない。自分で縦にスクロールした位置を、読み込み直しのたびに戻さないように）
  const focusRowOrder = focusTodoId ? displayedRangeGroups.findIndex((group) => group.todo.id === focusTodoId) : -1
  const lastFocusRowRef = useRef<{ id: string; order: number } | null>(null)
  useEffect(() => {
    const container = scrollRef.current
    const previous = lastFocusRowRef.current
    lastFocusRowRef.current = focusTodoId ? { id: focusTodoId, order: focusRowOrder } : null
    if (!container || !focusTodoId || focusRowOrder < 0 || !previous || previous.id !== focusTodoId || previous.order === focusRowOrder) return
    const frame = window.requestAnimationFrame(() => {
      const row = container.querySelector<HTMLElement>(`[data-gantt-todo-id="${CSS.escape(focusTodoId)}"]`)
      if (!row) return
      const rowTop = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      const headerHeight = 48 + dayMarks.height
      if (rowTop >= container.scrollTop + headerHeight && rowTop + row.offsetHeight <= container.scrollTop + container.clientHeight) return
      container.scrollTop = Math.max(0, rowTop - headerHeight - 24)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [dayMarks.height, focusRowOrder, focusTodoId])

  // Ctrl+K や通知から開いたタスクの行が画面の外なら、上から 1/3 に出す。畳んだ見出しの中なら開く
  const revealedRowRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusTodoId) revealedRowRef.current = null
    const container = scrollRef.current
    if (!container || !focusTodoId || !hasScrollableChart || revealedRowRef.current === focusTodoId) return
    const section = chartSections.find((item) => item.groups.some((group) => group.todo.id === focusTodoId))
    if (!section) return
    if (section.collapsed) {
      setCollapsedCategoryKeys((previous) => previous.filter((key) => key !== section.key))
      return
    }
    revealedRowRef.current = focusTodoId
    const row = container.querySelector<HTMLElement>(`[data-gantt-todo-id="${CSS.escape(focusTodoId)}"]`)
    if (!row) return
    const headerHeight = 48 + dayMarks.height
    const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top
    if (top >= headerHeight && top + row.offsetHeight <= container.clientHeight) return
    container.scrollTop += top - headerHeight - Math.round((container.clientHeight - headerHeight) / 3)
  }, [chartSections, dayMarks.height, focusTodoId, hasScrollableChart])

  // 詳細を開いたとき・そのタスクの日程が変わったときは、バーが見えるように横へ送る。
  // ほかの人の変更で読み直しただけのときは送らない（自分で横に送った所から勝手に戻さない）
  const focusBar = focusTodoId ? chartGroups.find((group) => group.todo.id === focusTodoId)?.todoBar ?? null : null
  const focusBarKey = focusBar ? `${focusTodoId}|${focusBar.startDate}|${focusBar.endDate}` : null
  const focusBarOverdue = Boolean(focusTodoId && showScheduleSignals && rangeHealthByTodoId.get(focusTodoId)?.status === 'overdue')
  const showFocusBarRef = useRef<(container: HTMLDivElement, width: number, force: boolean) => void>(() => undefined)
  showFocusBarRef.current = (container, width, force) => {
    if (!focusBar) return
    const { left: barLeft, width: barWidth } = spanOf(focusBar, 4)
    const barEnd = barLeft + barWidth
    const barRight = focusBarOverdue && todayLineX !== null ? Math.max(barEnd, todayLineX) : barEnd
    const at = (visibleWidth: number): number | null => scrollLeftToShowBar({ visibleLeft: container.scrollLeft, visibleWidth, barLeft, barRight, todayX: todayLineX })
    if (!force && at(width) !== null) return
    const next = at(Math.max(container.clientWidth - leftTableWidth, 0))
    if (next === null) return
    const before = container.scrollLeft
    container.scrollLeft = next
    // つかんでいるあいだに画面の側で送った分は、日程に入れない
    const held = interactionRef.current
    if (held) setInteraction(interactionRef.current = { ...held, originScrollLeft: held.originScrollLeft + container.scrollLeft - before })
  }
  const shownFocusBarRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusTodoId) shownFocusBarRef.current = null
    const container = scrollRef.current
    if (!container || !hasScrollableChart || !focusBarKey || shownFocusBarRef.current === focusBarKey) return
    shownFocusBarRef.current = focusBarKey
    showFocusBarRef.current(container, 0, true)
  }, [focusBarKey, focusTodoId, hasScrollableChart])
  // 右に詳細を開いてガントが狭くなったときは、それまで見えていたバーが隠れないようにする
  useEffect(() => {
    const container = scrollRef.current
    if (!container || !focusTodoId || !hasScrollableChart) return
    let width = Math.max(container.clientWidth - leftTableWidth, 0)
    const observer = new ResizeObserver(() => {
      const before = width
      width = Math.max(container.clientWidth - leftTableWidth, 0)
      if (width < before) showFocusBarRef.current(container, before, false)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [focusTodoId, hasScrollableChart, leftTableWidth])

  useLayoutEffect(() => {
    if (!hasScrollableChart) return
    const container = scrollRef.current
    if (!container) return

    const snapshot = viewportScrollStateRef.current ?? initialScrollStateRef.current
    const visibleWidth = Math.max(container.clientWidth - leftTableWidth, 0)
    if (snapshot) {
      const maxScrollLeft = Math.max(container.scrollWidth - container.clientWidth, 0)
      const maxScrollTop = Math.max(container.scrollHeight - container.clientHeight, 0)
      let restoredLeft = clamp(snapshot.scrollLeft, 0, maxScrollLeft)

      if (snapshot.leftDate && snapshot.timeScale === timeScale) {
        const storedIndex = diffUnits(snapshot.leftDate, timelineStart, timeScale)
        if (Number.isFinite(storedIndex)) {
          const offset = snapshot.unitWidth
            ? snapshot.leftOffset / snapshot.unitWidth * unitWidth
            : snapshot.leftOffset
          restoredLeft = clamp(storedIndex * unitWidth + offset, 0, maxScrollLeft)
        }
      } else if (snapshot.leftDate) {
        // 表示単位を変えても、今見ている日付を新しい時間軸へ移す。
        const storedUnitDays = diffCalendarDays(endOfUnit(snapshot.leftDate, snapshot.timeScale), snapshot.leftDate) + 1
        const fraction = snapshot.unitWidth ? snapshot.leftOffset / snapshot.unitWidth : 0
        const anchorDate = addDays(snapshot.leftDate, Math.floor(fraction * storedUnitDays))
        const nextUnitStart = startOfUnit(anchorDate, timeScale)
        const nextUnitDays = diffCalendarDays(endOfUnit(anchorDate, timeScale), nextUnitStart) + 1
        const nextOffset = diffCalendarDays(anchorDate, nextUnitStart) / nextUnitDays * unitWidth
        restoredLeft = clamp(diffUnits(anchorDate, timelineStart, timeScale) * unitWidth + nextOffset, 0, maxScrollLeft)
      }
      // 今日が見えていたら、表示単位やズームを変えたあとも同じあたりに今日を残す
      const { todayOffset } = snapshot
      if (todayX !== null && todayOffset != null && todayOffset <= visibleWidth && (snapshot.timeScale !== timeScale || (snapshot.unitWidth ?? unitWidth) !== unitWidth)) {
        restoredLeft = clamp(todayX - clamp(todayOffset, visibleWidth / 8, visibleWidth * 7 / 8), 0, maxScrollLeft)
      }

      container.scrollLeft = restoredLeft
      container.scrollTop = clamp(snapshot.scrollTop, 0, maxScrollTop)
    } else {
      container.scrollLeft = getTodayScrollLeft(container)
    }
    const pending = pendingScrollRef.current
    pendingScrollRef.current = null
    if (pending) container.scrollTo({ left: pending.left + diffUnits(pending.start, timelineStart, timeScale) * unitWidth, behavior: scrollBehavior() })
    initialScrollStateRef.current = null
    setScrollStateReady(true)
  }, [getTodayScrollLeft, hasScrollableChart, leftTableWidth, rangeExtension, timeScale, timelineStart, todayX, totalUnits, unitWidth])

  useLayoutEffect(() => {
    if (!scrollStateReady || !hasScrollableChart) return

    const container = scrollRef.current
    if (!container) return

    let frameId = 0
    const captureScrollState = (): PersistedGanttScrollState => {
      const scrollLeft = Math.max(container.scrollLeft, 0)
      const scrollTop = Math.max(container.scrollTop, 0)
      const unitIndex = totalUnits > 0 ? clamp(Math.floor(scrollLeft / unitWidth), 0, totalUnits - 1) : 0
      const leftDate = totalUnits > 0 ? addUnits(timelineStart, timeScale, unitIndex) : null
      const leftOffset = totalUnits > 0 ? Math.max(0, scrollLeft - unitIndex * unitWidth) : 0

      return {
        timeScale,
        leftDate,
        leftOffset,
        scrollLeft,
        scrollTop,
        unitWidth,
        todayOffset: todayX !== null && todayX >= scrollLeft ? todayX - scrollLeft : null,
        savedOn: todayKey
      }
    }
    const persistScrollState = (): void => {
      frameId = 0
      window.localStorage.setItem(GANTT_SCROLL_STATE_STORAGE_KEY, JSON.stringify(viewportScrollStateRef.current))
    }

    const handleScroll = (): void => {
      // 次の描画前に期間が変わっても、最後に見ていた日付を使えるよう同期的に記録する。
      viewportScrollStateRef.current = captureScrollState()
      if (frameId) window.cancelAnimationFrame(frameId)
      frameId = window.requestAnimationFrame(persistScrollState)
    }

    container.addEventListener('scroll', handleScroll, { passive: true })
    viewportScrollStateRef.current = captureScrollState()
    persistScrollState()

    return () => {
      if (frameId) window.cancelAnimationFrame(frameId)
      container.removeEventListener('scroll', handleScroll)
    }
  }, [hasScrollableChart, scrollStateReady, timeScale, timelineStart, todayKey, todayX, totalUnits, unitWidth])

  const preview = useMemo(() => {
    if (!scheduleLoaded || interaction?.targetType !== 'todo' || !interaction.moved) return null
    try { return buildPreview(visibleTodos, dependencies, subTasks, interaction) }
    catch { return null }
  }, [interaction, visibleTodos, dependencies, subTasks, scheduleLoaded])

  // 保存して読み直すまで、離した所に置いておく日付（あとから動かした分を優先する）
  const settled = useMemo(() => {
    const entries = [...settling, ...savingEdits.flatMap((edit) => 'plan' in edit ? [edit.plan] : []), ...(keyMove ? [keyMove.plan] : [])]
    return { tasks: new Map(entries.flatMap((entry) => [...entry.tasks])), children: new Map(entries.flatMap((entry) => [...entry.children])) }
  }, [keyMove, savingEdits, settling])
  const settleUntil = useCallback((entry: SettlingDrag, saving: Promise<unknown>): void => {
    setSettling((previous) => [...previous, entry])
    trackMove(saving)
    void saving.finally(() => setSettling((previous) => previous.filter((item) => item !== entry)))
  }, [trackMove])

  const held = Boolean(interaction)
  const timelineStartRef = useRef(timelineStart)
  timelineStartRef.current = timelineStart
  // つかんでからの 0.1 秒は、画面がつかんだ状態で描き終わってから数える（重い画面では、描いているあいだに過ぎてしまう）
  useLayoutEffect(() => {
    if (!held) return
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { grabbedAt.current = performance.now() }) })
    return () => cancelAnimationFrame(frame)
  }, [held])

  useEffect(() => {
    if (!interaction || !isTimelineEditable) return

    const container = scrollRef.current
    const at = (drag: InteractionState, clientX: number): InteractionState =>
      interactionAt(drag, clientX, unitWidth, timeScale, container?.scrollLeft ?? drag.originScrollLeft, timelineStartRef.current)
    const follow = (): void => {
      const current = interactionRef.current
      if (!current) return

      const next = at(current, dragPointerX.current)
      if (next !== current) {
        interactionRef.current = next
        setInteraction(next)
      }
    }
    const handlePointerMove = (event: PointerEvent): void => {
      dragPointerX.current = event.clientX
      follow()
    }
    const handleScroll = (): void => {
      const current = interactionRef.current
      if (!current || !container || performance.now() - grabbedAt.current > 100) return follow()
      // つかむ直前に回したホイールは、つかんだあとに流れ始めることがある。それも止めて、日程には入れない
      stopScrolling(container)
      // 押した直前の入力が保存されて、表の左端がちょうど延びることもあるので、左端の日付も一緒に取り直す
      interactionRef.current = { ...current, originScrollLeft: container.scrollLeft, originTimelineStart: timelineStartRef.current }
      setInteraction(interactionRef.current)
    }

    const handlePointerUp = (event: PointerEvent): void => {
      const drag = interactionRef.current
      if (!drag) return
      // 最後の移動がまだ描画されていなくても、離した位置から関連する日程まで計算し直す。
      const current = at(drag, event.clientX)
      interactionRef.current = null
      setInteraction(null)
      if (current.moved) {
        suppressSelectionRef.current = true
        window.setTimeout(() => {
          suppressSelectionRef.current = false
        }, 0)
      }
      if (current.previewStartDate === current.originalStartDate && current.previewEndDate === current.originalEndDate) return
      if (current.targetType === 'todo') {
        const failure = (message: string): void => {
          if (onShowToast) onShowToast(message, 'error', { about: 'dates:' + current.targetId })
          else window.alert(message)
        }
        let finalPlan: ReturnType<typeof buildPreview> = null
        try {
          if (scheduleLoaded) finalPlan = buildPreview(visibleTodos, dependencies, subTasks, current)
        } catch { /* 関連する日程を確認できない場合は保存しない */ }
        if (!finalPlan) {
          failure('関連する日程を確認できないため保存していません。最新の予定を確認してください。')
          void loadGanttData()
          return
        }
        if (!finalPlan.tasks.size) {
          notify(blockedReason(visibleTodos, dependencies, subTasks, current), 'info', { key: 'gantt-blocked' })
          return
        }
        const todo = todoById.get(current.targetId)!
        settleUntil(finalPlan, commitSchedule(todo, finalPlan, '日程の変更　' + todo.title, current.grabbedDates).catch(error => {
          failure(moveFailure(todo.title, conflictMessage(error, '最新の予定を確認してください。')))
          return loadGanttData()
        }))
        return
      }

      if (!current.grabbedDates) {
        reportProblem('サブタスクが見つかりません。最新の予定を確認してください。')
        return
      }
      const after = subTaskDragDates(current)
      settleUntil({ tasks: new Map(), children: new Map([[current.targetId, { after }]]) }, window.api.subtaskUpdate(current.targetId, {
        ...after,
        expected_values: current.grabbedDates,
        gantt_move: true
      }).then(async (updated) => {
        setSubTasks((previous) => previous.map((item) => item.id === updated.id ? updated : item))
        const rows = await announceSubTaskMove(updated)
        if (rows) ensureRangeIncludesTodos(collectDependentTodoIds([current.ownerTodoId]), rows)
        else if (updated.parent_due_date_extended_to) reportProblem('サブタスクは移動しましたが、親の日程を読み直せませんでした。')
      }).catch(error => {
        reportProblem(moveFailure(subTaskById.get(current.targetId)?.title, conflictMessage(error, '最新の予定を確認してください。')), 'dates:' + current.targetId)
        return loadGanttData()
      }))
    }

    const cancel = (): void => { interactionRef.current = null; setInteraction(null) }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // 動かしてから取り消したときは、このあとボタンを離しても詳細を開かない
      if (interactionRef.current?.moved) {
        suppressSelectionRef.current = true
        const release = (): void => { window.setTimeout(() => { suppressSelectionRef.current = false }, 0) }
        window.addEventListener('pointerup', release, { once: true })
      }
      cancel()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', cancel)
    container?.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', cancel)
      container?.removeEventListener('scroll', handleScroll)
    }
  }, [
    collectDependentTodoIds,
    ensureRangeIncludesTodos,
    interaction,
    isTimelineEditable,
    onUpdateTodo,
    announceSubTaskMove,
    reportProblem,
    commitSchedule,
    settleUntil,
    notify,
    dependencies,
    scheduleLoaded,
    subTasks,
    visibleTodos,
    onShowToast,
    loadGanttData,
    timeScale,
    timelineStart,
    todoById,
    unitWidth
  ])

  const handleChartItemSelect = useCallback((todoId: string): void => {
    if (suppressSelectionRef.current) return
    onSelectTodo(todoId)
  }, [onSelectTodo])

  const beginInteraction = (
    mode: InteractionState['mode'],
    targetType: InteractionState['targetType'],
    targetId: string,
    ownerTodoId: string,
    startDate: string,
    endDate: string,
    clientX: number
  ): void => {
    // 保存が終わる前のバーは、まだ前の日付を持っている。続けてつかむと、自分の変更とぶつかって断られる
    if (!isTimelineEditable || (targetType === 'todo' ? settled.tasks : settled.children).has(targetId)) return
    const grabbed = targetType === 'subtask' ? subTaskById.get(targetId) : todoById.get(targetId)
    dragPointerX.current = clientX
    grabbedAt.current = Infinity
    // 流れている途中でつかむと、残りの流れた分まで動かしたことになる（押しただけで日程が変わる）
    if (scrollRef.current) stopScrolling(scrollRef.current)
    setInteraction({
      grabbedDates: grabbed && { start_date: grabbed.start_date, due_date: grabbed.due_date },
      targetType,
      targetId,
      ownerTodoId,
      mode,
      originClientX: clientX,
      originScrollLeft: scrollRef.current?.scrollLeft ?? 0,
      originTimelineStart: timelineStart,
      originalStartDate: startDate,
      originalEndDate: endDate,
      previewStartDate: startDate,
      previewEndDate: endDate,
      moved: false
    })
  }

  const revealUnscheduled = (): void => {
    setShowUnscheduled(true)
    toggleUnscheduledOpen(true)
    window.requestAnimationFrame(() => unscheduledSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const toggleTodoSelection = (todoId: string): void => {
    setSelectedTodoIds((previous) => {
      if (previous.length === 0) return [todoId]
      return previous.includes(todoId)
        ? previous.filter((current) => current !== todoId)
        : [...previous, todoId]
    })
  }

  const toggleTodoExpansion = useCallback((todoId: string): void => {
    setCollapsedTodoIds((previous) => (
      previous.includes(todoId)
        ? previous.filter((current) => current !== todoId)
        : [...previous, todoId]
    ))
  }, [])

  const toggleCategorySection = useCallback((key: CategoryFilterKey): void => {
    setCollapsedCategoryKeys((previous) => (
      previous.includes(key)
        ? previous.filter((current) => current !== key)
        : [...previous, key]
    ))
  }, [])

  // 追加後も見ている日付を保つため、上下だけ送る。
  const revealAddRow = useCallback((): void => {
    const box = scrollRef.current
    const row = addTitleRef.current?.closest('[data-gantt-add]')
    if (!box || !row) return
    const top = box.getBoundingClientRect().top
    const rect = row.getBoundingClientRect()
    const below = rect.bottom - top - box.clientHeight
    const above = rect.top - top - 48 - SUBTASK_ROW_HEIGHT
    if (below > 0) box.scrollTop += Math.ceil(below)
    else if (above < 0) box.scrollTop += Math.floor(above)
  }, [])
  useLayoutEffect(() => {
    if (!addingSubTaskTodoId) return
    addTitleRef.current?.focus({ preventScroll: true })
    revealAddRow()
  }, [addingSubTaskTodoId, revealAddRow])
  useLayoutEffect(() => {
    if (lastAdded && document.activeElement === addTitleRef.current) revealAddRow()
  }, [lastAdded, revealAddRow, subTasks])

  // サブタスクを足す前の日程。親と後続が何件動いたかを数える（続けて足すときは、1件ごとに今の日程へ進める）
  const datesBeforeAddRef = useRef<Todo[]>([])
  const { enqueue, pending: creatingSubTask, failures, dismissFailure } = useSubtaskQueue(addingSubTaskTodoId ?? '', async (created) => {
    setSubTasks((previous) => previous.some((item) => item.id === created.id) ? previous : [...previous, created])
    setLastAdded(created.id)
    setDependencyFeedback('サブタスクを追加しました。')
    const todo = todoById.get(created.todo_id)
    if (!todo) return
    // 日付のないものは行が出ないので、追加できたことを知らせる
    if (!created.start_date && !created.due_date) notify(`「${todo.title}」に${todo.list_mode ? '項目' : 'サブタスク'}「${created.title}」を追加しました`)
    const start = created.start_date?.slice(0, 10)
    // 期限はDBが延長する。開始日を早める場合だけ、親を読み直して更新する。
    const earlier = start && (!todo.start_date || start < todo.start_date.slice(0, 10))
    if (!earlier && !created.parent_due_date_extended_to) return
    try {
      let rows = await window.api.todoGetAll()
      const current = rows.find((row) => row.id === todo.id)
      if (start && current && (!current.start_date || start < current.start_date.slice(0, 10))) {
        await onUpdateTodo(todo.id, { start_date: start, expected_values: { start_date: current.start_date } })
        rows = await window.api.todoGetAll()
      }
      ensureRangeIncludesTodos([todo.id], rows)
      const moved = movedTasks(todo.id, dependencies, datesBeforeAddRef.current, rows)
      datesBeforeAddRef.current = rows
      // key は App の「依存関係で後続も動きました」と同じにして、2枚並べない
      if (moved.length > 0) notify(cascadeNotice(`サブタスク「${created.title}」を追加しました`, todo.id, moved, currentUserId, getTodayKey()), 'success', { key: 'schedule-change' })
    } catch {
      reportProblem('サブタスクは追加済みです。親タスクの日程を確認してください。')
    }
  }, reportProblem, addSession?.queue)

  const beginAddSubTask = useCallback((todo: Todo, dates: Pick<Todo, 'start_date' | 'due_date'>): void => {
    if (creatingSubTask || isReorderMode) return

    setEditingTodoCell(null)
    setEditingSubTaskCell(null)
    setShowSubtasks(true)
    setCollapsedTodoIds((previous) => previous.filter((id) => id !== todo.id))
    if (addingSubTaskTodoId === todo.id) {
      addTitleRef.current?.focus({ preventScroll: true })
      revealAddRow()
      return
    }
    if (newSubTaskDraft.title.trim() || failures.length) {
      reportProblem('入力中のサブタスクを追加するか、欄を閉じてください。')
      return
    }
    addOpener.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
    setAddingSubTaskTodoId(todo.id)
    // ToDoリストの項目は日付を持たない
    setNewSubTaskDraft({ title: '', ...(todo.list_mode ? { startDate: '', dueDate: '' } : newSubTaskDates(dates, todayKey)) })
  }, [addingSubTaskTodoId, creatingSubTask, failures.length, isReorderMode, newSubTaskDraft.title, reportProblem, revealAddRow, todayKey])

  const cancelAddSubTask = (): void => {
    if (creatingSubTask || failures.length) return
    if (addOpener.current?.isConnected) addOpener.current.focus()
    else if (addingSubTaskTodoId) focusGanttTitle(addingSubTaskTodoId)
    setAddingSubTaskTodoId(null)
    setNewSubTaskDraft({ title: '', startDate: '', dueDate: '' })
  }

  const commitNewSubTask = (): void => {
    if (stopAtUnfinishedDate(addTitleRef.current?.parentElement)) return
    const title = newSubTaskDraft.title.trim()
    if (!title) {
      reportProblem('サブタスク名を入力してください。')
      return
    }
    if (newSubTaskDraft.startDate && newSubTaskDraft.dueDate && newSubTaskDraft.startDate > newSubTaskDraft.dueDate) {
      reportProblem('サブタスクの開始日は期限以前にしてください。')
      return
    }

    if (!creatingSubTask) datesBeforeAddRef.current = visibleTodos
    enqueue([{
      title,
      start_date: newSubTaskDraft.startDate || null,
      due_date: newSubTaskDraft.dueDate || null
    }])
    setNewSubTaskDraft((previous) => ({ ...previous, title: '' }))
    addTitleRef.current?.focus({ preventScroll: true })
  }

  const captureBaseline = useCallback((): void => {
    // 絞り込みで隠れているタスクの予定も残す（あとで絞り込みを変えても見比べられるように）
    const todoEntries = visibleTodos
      .filter((todo) => todo.status !== 'archived')
      .map((todo) => {
        const bar = getTodoBar(todo)
        return bar ? [todo.id, bar] as const : null
      })
      .filter((entry): entry is readonly [string, TodoBar] => Boolean(entry))
    const subTaskEntries = subTasks
      .map((subTask) => {
        const bar = getSubTaskBar(subTask)
        return bar ? [subTask.id, bar] as const : null
      })
      .filter((entry): entry is readonly [string, TodoBar] => Boolean(entry))

    setBaselineSnapshot({
      capturedAt: new Date().toISOString(),
      todos: Object.fromEntries(todoEntries),
      subTasks: Object.fromEntries(subTaskEntries)
    })
    setShowBaseline(true)
  }, [subTasks, visibleTodos])

  /** 依存関係を変えた知らせ。後ろのタスクと後続が何件動いたかも書き、知らせと Ctrl+Z の両方で戻せるようにする */
  const announceDependency = useCallback(async (done: string, label: string, id: string | null | undefined, rootId: string, ids: string[]): Promise<void> => {
    rememberUndo(label, id)
    try {
      const rows = await window.api.todoGetAll()
      ensureRangeIncludesTodos(ids, rows)
      const message = cascadeNotice(done, rootId, movedTasks(rootId, dependencies, visibleTodos, rows), currentUserId, getTodayKey())
      if (id) announceUndoable(message, { label, toastKey: DEPENDENCY_TOAST_KEY, run: () => undoGanttChange(id) })
      else notify(message)
    } catch { reportProblem('依存関係は保存しましたが、日程を読み直せませんでした。') }
  }, [announceUndoable, currentUserId, dependencies, ensureRangeIncludesTodos, notify, rememberUndo, reportProblem, undoGanttChange, visibleTodos])

  const createDependency = useCallback(async (
    predecessorTodoId = dependencyDraft.predecessorTodoId,
    successorTodoId = dependencyDraft.successorTodoId,
    lagDaysInput: string | number = dependencyLagInput
  ): Promise<boolean> => {
    if (!predecessorTodoId || !successorTodoId) {
      reportProblem('前タスクと後タスクの両方を選択してください。')
      return false
    }

    try {
      const rawLagDays = Number(lagDaysInput || '0')
      const lagDays = Number.isFinite(rawLagDays) ? clamp(rawLagDays, 0, 60) : 0
      const affectedTodoIds = collectDependentTodoIds([successorTodoId])
      const predecessorTitle = todoById.get(predecessorTodoId)?.title ?? '前タスク'
      const successorTitle = todoById.get(successorTodoId)?.title ?? '後タスク'
      const id = await window.api.ganttChange({ kind: 'create', from: predecessorTodoId, to: successorTodoId, lag: lagDays })
      await announceDependency(`「${predecessorTitle}」のあとに「${successorTitle}」をつなぎました`, `依存関係追加: ${predecessorTitle} → ${successorTitle}`, id, successorTodoId, [predecessorTodoId, ...affectedTodoIds])
      setDependencyFeedback('依存関係を追加しました。')
      setDependencyDraft((previous) => ({
        ...previous,
        predecessorTodoId,
        successorTodoId: '',
        lagDays: null
      }))
      return true
    } catch (error) {
      reportProblem(error instanceof Error ? error.message : '依存関係を追加できませんでした。')
      return false
    }
  }, [
    collectDependentTodoIds,
    dependencyLagInput,
    dependencyDraft.predecessorTodoId,
    dependencyDraft.successorTodoId,
    announceDependency,
    reportProblem,
    todoById
  ])

  const getSuggestedDependencyLagDays = useCallback((predecessorTodoId: string, successorTodoId: string): number => {
    const predecessor = todoById.get(predecessorTodoId)
    const successor = todoById.get(successorTodoId)
    if (!predecessor || !successor) return 0

    const predecessorBar = getTodoBar(predecessor)
    const successorBar = getTodoBar(successor)
    if (!predecessorBar || !successorBar) return 0

    return clamp(diffCalendarDays(successorBar.startDate, predecessorBar.endDate) - 1, 0, 60)
  }, [todoById])

  const updateDependencyLag = useCallback(async (dependencyId: string, lagDays: number, predecessorTodoId: string, successorTodoId: string): Promise<void> => {
    try {
      const affectedTodoIds = collectDependentTodoIds([successorTodoId])
      const previous = dependencies.find(row => row.id === dependencyId)?.lag_days
      if (previous === undefined || previous === lagDays) return
      const id = await window.api.ganttChange({ kind: 'lag', id: dependencyId, lag: lagDays, previous })
      await announceDependency(`待機日数を${lagDays}日にしました`, '待機日数変更', id, successorTodoId, [predecessorTodoId, ...affectedTodoIds])
      setDependencyFeedback('待機日数を更新しました。')
    } catch (error) {
      reportProblem(error instanceof Error ? error.message : '待機日数を更新できませんでした。')
    }
  }, [announceDependency, collectDependentTodoIds, dependencies, reportProblem])

  const removeDependency = useCallback(async (dependencyId: string): Promise<void> => {
    try {
      const dependency = dependencies.find((entry) => entry.id === dependencyId)
      if (!dependency) {
        reportProblem('依存関係が見つかりません。')
        return
      }

      const predecessorTitle = todoById.get(dependency.predecessor_todo_id)?.title ?? '前タスク'
      const successorTitle = todoById.get(dependency.successor_todo_id)?.title ?? '後タスク'
      const id = await window.api.ganttChange({ kind: 'remove', id: dependencyId, previous: dependency.lag_days })
      await announceDependency(`「${predecessorTitle}」と「${successorTitle}」の依存関係を外しました`, `依存関係削除: ${predecessorTitle} → ${successorTitle}`, id, dependency.successor_todo_id, [])
      setDependencyFeedback('依存関係を削除しました。')
    } catch (error) {
      reportProblem(error instanceof Error ? error.message : '依存関係を削除できませんでした。')
    }
  }, [announceDependency, dependencies, reportProblem, todoById])

  const expandableTodoIds = chartGroups
    .filter((group) => group.datedSubTasks.length > 0)
    .map((group) => group.todo.id)
  const expandedTodoCount = expandableTodoIds.filter((todoId) => !collapsedTodoIds.includes(todoId)).length
  const visibleSubTaskCount = chartGroups.reduce((sum, group) => (
    sum + (showSubtasks && !collapsedTodoIds.includes(group.todo.id) ? group.datedSubTasks.length : 0)
  ), 0)
  const scheduleHealthEntries = useMemo(() => (
    chartGroups
      .map((group) => {
        // ToDoリストは進捗率を使わないので、遅れ・期限超過の判定はしない（期限があれば期限の欄の色で分かる）
        if (group.todo.list_mode) return null
        const health = getScheduleHealth(group.todo, group.todoBar, todayKey, { behindThresholdDays, workingDaysOnly, holidayNames })
        return health ? { todoId: group.todo.id, health } : null
      })
      .filter((entry): entry is { todoId: string; health: ScheduleHealthInfo } => Boolean(entry))
  ), [behindThresholdDays, chartGroups, holidayNames, todayKey, workingDaysOnly])
  // ToDoリストの項目の進み具合。完了したサブタスクを隠す絞り込みの影響を受けないよう、絞り込み前の項目で数える
  const checklistSummaryByTodo = useMemo(() => buildChecklistSummaries(todos, subTasks), [subTasks, todos])
  const scheduleHealthByTodoId = useMemo(() => (
    new Map(scheduleHealthEntries.map((entry) => [entry.todoId, entry.health]))
  ), [scheduleHealthEntries])
  const scheduleHealthSummary = useMemo(() => (
    scheduleHealthEntries.reduce((summary, entry) => {
      if (entry.health.status === 'overdue') summary.overdue += 1
      else if (entry.health.status === 'behind') summary.behind += 1
      else if (entry.health.status === 'ahead' || entry.health.status === 'onTrack') summary.healthy += 1
      else if (entry.health.status === 'future') summary.future += 1
      return summary
    }, { overdue: 0, behind: 0, healthy: 0, future: 0 })
  ), [scheduleHealthEntries])
  // 「共有用に書き出す」に引き継ぐ、担当・カテゴリ・状態・期間のほかに効いている条件
  const shareExtraLabels = [
    ...(filters.query.trim() ? [`検索「${filters.query.trim()}」`] : []),
    ...focus.flags,
    ...(selectedTodoIds.length > 0 ? [`選んだタスク${selectedTodoIds.length}件`] : []),
    ...(healthFilter ? [healthFilter === 'overdue' ? '見出しの「期限超過」' : '見出しの「遅れ」'] : [])
  ]
  const matchesShareExtra = (todo: Todo): boolean => {
    if (countedFor !== null) return isCountedPerson(todo) && countsAs(todo, getScheduleHealth(todo, getTodoBar(todo), todayKey, { behindThresholdDays, workingDaysOnly, holidayNames })?.status)
    const terms = searchTerms(filters.query)
    return (terms.length === 0 || hasTerms(todoSearchText(todo, subTasksByTodo.get(todo.id)), terms))
      && focus.matchesFlags(todo)
      && (selectedTodoIds.length === 0 || selectedTodoIds.includes(todo.id))
      && (!healthFilter || (!todo.list_mode && getScheduleHealth(todo, getTodoBar(todo), todayKey, { behindThresholdDays, workingDaysOnly, holidayNames })?.status === healthFilter))
  }
  if (showsRef) showsRef.current = (todo) => states.includes(todo.status as GanttState) && matchesShareExtra(todo)
  const capturedAt = baselineSnapshot ? japanDateTime(baselineSnapshot.capturedAt) : null
  const baselineCapturedLabel = capturedAt && capturedAt !== '—' ? shortDateLabel(capturedAt.slice(0, 10)) : null
  const predecessors = useMemo(() => dependencyCandidates(rowTodos, dependencies, dependencyDraft.successorTodoId),
    [rowTodos, dependencies, dependencyDraft.successorTodoId])
  const successors = useMemo(() => dependencyCandidates(rowTodos, dependencies, dependencyDraft.predecessorTodoId),
    [rowTodos, dependencies, dependencyDraft.predecessorTodoId])
  const canAddDependency = !addingDependency &&
    predecessors.some((task) => task.id === dependencyDraft.predecessorTodoId) &&
    successors.some((task) => task.id === dependencyDraft.successorTodoId)
  const submitDependency = async (): Promise<void> => {
    if (!canAddDependency) return
    setAddingDependency(true)
    try {
      const saving = createDependency()
      trackMove(saving)
      await saving
    } finally {
      setAddingDependency(false)
    }
  }
  const visibleTodoIdSet = useMemo(() => new Set(chartGroups.map((group) => group.todo.id)), [chartGroups])
  const displayedTodoBarsById = useMemo(() => {
    const next = new Map<string, TodoBar>()

    for (const group of chartGroups) {
      if (!group.todoBar) continue
      const after = (preview?.tasks.get(group.todo.id) ?? settled.tasks.get(group.todo.id))?.after
      next.set(group.todo.id, after && group.todo.list_mode ? getListTodoBar({ ...group.todo, ...after }, todayKey) : previewBar(after) ?? group.todoBar)
    }

    return next
  }, [chartGroups, preview, settled, todayKey])
  const rowLayout = useMemo(() => {
    const positions = new Map<string, { centerY: number }>()
    let top = 0

    for (const section of chartSections) {
      if (showCategoryGrouping) {
        top += CATEGORY_HEADER_HEIGHT
      }

      if (!section.collapsed) {
        section.groups.forEach((group) => {
          positions.set(group.todo.id, { centerY: top + PARENT_ROW_HEIGHT / 2 })
          top += PARENT_ROW_HEIGHT
          if (showSubtasks && !collapsedTodoIds.includes(group.todo.id)) {
            top += group.datedSubTasks.length * SUBTASK_ROW_HEIGHT
          }
          if (addingSubTaskTodoId === group.todo.id) top += SUBTASK_ADD_ROW_HEIGHT
        })
      }
    }

    return { positions, totalHeight: top }
  }, [addingSubTaskTodoId, chartSections, collapsedTodoIds, showCategoryGrouping, showSubtasks])
  const dependencyGeometryByTodoId = useMemo(() => {
    const next = new Map<string, { sourceX: number; targetX: number; centerY: number }>()

    for (const group of chartGroups) {
      const displayedTodoBar = displayedTodoBarsById.get(group.todo.id)
      const row = rowLayout.positions.get(group.todo.id)
      if (!displayedTodoBar || !row) continue
      if (!intersectsRange(displayedTodoBar.startDate, displayedTodoBar.endDate, timelineStart, axisEnd)) continue

      const { left, width } = spanOf(displayedTodoBar, 4)
      next.set(group.todo.id, {
        // 依存関係を引くつかみはバーの右端のすぐ外に置く。バーの中に置くと、期限を変える右端のつかみと重なってドラッグできなくなる
        sourceX: left + width + 7,
        targetX: left + DEPENDENCY_TARGET_INSET,
        centerY: row.centerY
      })
    }

    return next
  }, [chartGroups, displayedTodoBarsById, axisEnd, timelineStart, rowLayout, spanOf])
  const visibleDependencies = useMemo(() => (
    dependencies.filter((dependency) => rowTodoIds.has(dependency.predecessor_todo_id) && rowTodoIds.has(dependency.successor_todo_id))
  ), [dependencies, rowTodoIds])

  const toggleHold = (todo: Todo): void => {
    const nextStatus = todo.status === 'on_hold' ? 'active' : 'on_hold'
    trackMove(onUpdateTodo(todo.id, { status: nextStatus, expected_values: { status: todo.status } }).then((saved) => {
      const message = nextStatus === 'on_hold' ? `「${todo.title}」を保留にしました` : `「${todo.title}」を進行中に戻しました`
      announceUndoable(message + scheduleMovedNote(saved), {
        label: (nextStatus === 'on_hold' ? '保留　' : '再開　') + todo.title,
        toastKey: `status:${todo.id}`,
        run: async () => {
          await undoTodoUpdate(saved, guardedUndo(restoredStatus(todo), saved), (data) => onUpdateTodo(todo.id, data))
          if (saved.gantt_undo_id) await loadGanttData()
        }
      })
    }, () => {
      if (onShowToast) onShowToast('状態を変更できませんでした', 'error')
      else window.alert('状態を変更できませんでした')
    }))
  }

  const [reviewId, setReviewId] = useState<string | null>(null)
  const reviewTodo = reviewId ? todoById.get(reviewId) : undefined
  const reviewing = Boolean(reviewTodo && canReviewHold(reviewTodo, currentUserId))
  useEffect(() => { if (!reviewing) setReviewId(null) }, [reviewing])

  const [focusedRow, setFocusedRow] = useState<string | null>(null)
  // 完了・担当変更で行が絞り込みから外れたら、その場所の次の行へ。最後なら前の行へ。
  // 保存待ちにほかの部品へ移っていたら、そちらを優先する。
  // sub は、サブタスクの行なら、そのタスクの中で何番目か
  const lastCell = useRef<{ row: HTMLElement; id: string; index: number; column: number; sub?: number } | null>(null)
  useLayoutEffect(() => {
    const from = lastCell.current
    if (!from || from.row.isConnected) return
    lastCell.current = null
    if (!isFocusLost()) return
    const target = chartGroups.find((group) => group.todo.id === from.id)
      ?? chartGroups[Math.min(from.index, chartGroups.length - 1)]
    if (!target) {
      document.querySelector<HTMLElement>('.tarbo-gantt button[aria-label="表示設定"]')?.focus({ preventScroll: true })
      return
    }
    const siblings = from.sub !== undefined && target.todo.id === from.id
      ? scrollRef.current?.querySelectorAll<HTMLElement>(`[data-gantt-subtask-of="${CSS.escape(from.id)}"]`) : undefined
    const row = siblings?.[Math.min(from.sub!, siblings.length - 1)]
      ?? scrollRef.current?.querySelector<HTMLElement>(`[data-gantt-todo-id="${CSS.escape(target.todo.id)}"]`)
    const cell = row?.querySelector('.tarbo-gantt-left-grid')?.children[from.column]
    if (cell instanceof HTMLButtonElement && cell.offsetWidth && !cell.disabled) cell.focus({ preventScroll: true })
    else focusGanttTitle(target.todo.id)
  }, [chartGroups])
  const related = useMemo(() => {
    const selected = focusedRow ?? focusTodoId
    const rows = new Set<string>()
    if (selected) {
      for (const edge of visibleDependencies) {
        if (edge.predecessor_todo_id !== selected && edge.successor_todo_id !== selected) continue
        rows.add(edge.predecessor_todo_id)
        rows.add(edge.successor_todo_id)
      }
    }
    return { rows }
  }, [focusedRow, focusTodoId, visibleDependencies])
  const setDependencySourceHandleRef = useCallback((todoId: string, node: HTMLDivElement | null): void => {
    if (node) dependencySourceHandleRefs.current.set(todoId, node)
    else dependencySourceHandleRefs.current.delete(todoId)
  }, [])
  const setDependencyTargetBarRef = useCallback((todoId: string, node: HTMLDivElement | null): void => {
    if (node) dependencyTargetBarRefs.current.set(todoId, node)
    else dependencyTargetBarRefs.current.delete(todoId)
  }, [])
  const getDependencyPointInCanvas = useCallback((
    element: HTMLDivElement,
    edge: 'start' | 'center' | 'end' = 'center',
    inset = edge === 'center' ? 0 : 6
  ): { x: number; y: number } | null => {
    const canvasRect = chartCanvasRef.current?.getBoundingClientRect()
    if (!canvasRect) return null

    const rect = element.getBoundingClientRect()
    const x = edge === 'start'
      ? rect.left - canvasRect.left - leftTableWidth + inset
      : edge === 'end'
        ? rect.right - canvasRect.left - leftTableWidth - inset
        : rect.left - canvasRect.left - leftTableWidth + rect.width / 2

    return {
      x,
      y: rect.top - canvasRect.top + rect.height / 2
    }
  }, [leftTableWidth])
  const getHoveredDependencyTargetId = useCallback((clientX: number, clientY: number, predecessorTodoId: string): string | null => {
    for (const [todoId, element] of dependencyTargetBarRefs.current.entries()) {
      if (todoId === predecessorTodoId) continue
      const rect = element.getBoundingClientRect()
      if (
        clientX >= rect.left - 14
        && clientX <= rect.right + 14
        && clientY >= rect.top - 10
        && clientY <= rect.bottom + 10
      ) {
        return todoId
      }
    }

    return null
  }, [])
  useLayoutEffect(() => {
    let frameId = 0

    const measureDependencyPaths = (): void => {
      if (visibleDependencies.length === 0) {
        setDependencyPaths((previous) => previous.length === 0 ? previous : [])
        return
      }

      const nextPaths: DependencyPath[] = []

      for (const dependency of visibleDependencies) {
        if (!visibleTodoIdSet.has(dependency.predecessor_todo_id) || !visibleTodoIdSet.has(dependency.successor_todo_id)) continue

        const sourceElement = dependencySourceHandleRefs.current.get(dependency.predecessor_todo_id)
        const targetElement = dependencyTargetBarRefs.current.get(dependency.successor_todo_id)
        const sourceGeometry = dependencyGeometryByTodoId.get(dependency.predecessor_todo_id)
        const targetGeometry = dependencyGeometryByTodoId.get(dependency.successor_todo_id)
        if (!sourceElement || !targetElement || !sourceGeometry || !targetGeometry) continue

        // 画面を測るのは縦の位置だけにする。横まで測ると、左の表の幅が変わる途中の値を拾い、線がバーからずれることがある
        const sourcePoint = getDependencyPointInCanvas(sourceElement, 'end', 0)
        const targetPoint = getDependencyPointInCanvas(targetElement, 'start', DEPENDENCY_TARGET_INSET)
        if (!sourcePoint || !targetPoint) continue

        nextPaths.push({
          id: dependency.id,
          predecessorId: dependency.predecessor_todo_id,
          successorId: dependency.successor_todo_id,
          path: buildDependencyPath(sourceGeometry.sourceX + DEPENDENCY_HANDLE_SIZE / 2, sourcePoint.y, targetGeometry.targetX, targetPoint.y)
        })
      }

      setDependencyPaths((previous) => areDependencyPathsEqual(previous, nextPaths) ? previous : nextPaths)
    }

    // 描いた直後に測って矢印を合わせる（次のフレームを待たない。画面が隠れているとフレームが来ないことがある）。
    // 文字の読み込みなどで位置が変わることもあるので、次のフレームでもう一度測る
    measureDependencyPaths()
    frameId = window.requestAnimationFrame(measureDependencyPaths)
    return () => window.cancelAnimationFrame(frameId)
  }, [
    chartGroups,
    collapsedTodoIds,
    dependencyGeometryByTodoId,
    dependencyLayoutVersion,
    getDependencyPointInCanvas,
    interaction,
    axisEnd,
    timelineStart,
    showSubtasks,
    timeScale,
    unitWidth,
    visibleDependencies,
    visibleTodoIdSet,
    zoom
  ])
  const dependencyPreviewPath = useMemo(() => {
    if (!dependencyDrag) return null

    const hoveredTargetElement = dependencyDrag.hoverSuccessorTodoId
      ? dependencyTargetBarRefs.current.get(dependencyDrag.hoverSuccessorTodoId) ?? null
      : null
    const hoveredPoint = hoveredTargetElement ? getDependencyPointInCanvas(hoveredTargetElement, 'start', DEPENDENCY_TARGET_INSET) : null
    const endX = hoveredPoint ? hoveredPoint.x : dependencyDrag.pointerX
    const endY = hoveredPoint ? hoveredPoint.y : dependencyDrag.pointerY

    return buildDependencyPath(dependencyDrag.originX, dependencyDrag.originY, endX, endY)
  }, [dependencyDrag, getDependencyPointInCanvas])
  const dependencyList = useMemo(() => (
    visibleDependencies
      .slice()
      .sort((a, b) => {
        const predecessorTitleA = todoById.get(a.predecessor_todo_id)?.title ?? ''
        const predecessorTitleB = todoById.get(b.predecessor_todo_id)?.title ?? ''
        if (predecessorTitleA !== predecessorTitleB) return predecessorTitleA.localeCompare(predecessorTitleB, 'ja')
        const successorTitleA = todoById.get(a.successor_todo_id)?.title ?? ''
        const successorTitleB = todoById.get(b.successor_todo_id)?.title ?? ''
        return successorTitleA.localeCompare(successorTitleB, 'ja')
      })
  ), [todoById, visibleDependencies])

  const datedSubTaskCount = chartGroups.reduce((sum, group) => sum + group.datedSubTasks.length, 0)
  const setDependencyDragState = useCallback((
    next: DependencyDragState | null | ((previous: DependencyDragState | null) => DependencyDragState | null)
  ): void => {
    const resolved = typeof next === 'function'
      ? next(dependencyDragRef.current)
      : next
    dependencyDragRef.current = resolved
    setDependencyDrag(resolved)
  }, [])

  const beginDependencyDrag = useCallback((todoId: string, event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !isTimelineEditable) return

    const origin = getDependencyPointInCanvas(event.currentTarget, 'end', 0)
    if (!origin) return

    event.preventDefault()
    event.stopPropagation()

    setDependencyFeedback(null)
    setDependencyDragState({
      predecessorTodoId: todoId,
      originX: origin.x,
      originY: origin.y,
      pointerX: origin.x,
      pointerY: origin.y,
      hoverSuccessorTodoId: null
    })
  }, [getDependencyPointInCanvas, isTimelineEditable, setDependencyDragState])

  useEffect(() => {
    if (!dependencyDrag || !isTimelineEditable) return

    const handlePointerMove = (event: PointerEvent): void => {
      const current = dependencyDragRef.current
      const canvasRect = chartCanvasRef.current?.getBoundingClientRect()
      if (!current || !canvasRect) return

      const pointerX = event.clientX - canvasRect.left - leftTableWidth
      const pointerY = event.clientY - canvasRect.top
      const hoverSuccessorTodoId = getHoveredDependencyTargetId(event.clientX, event.clientY, current.predecessorTodoId)

      setDependencyDragState((previous) => (
        previous
          ? { ...previous, pointerX, pointerY, hoverSuccessorTodoId }
          : null
      ))
    }

    const handlePointerUp = (): void => {
      const current = dependencyDragRef.current
      setDependencyDragState(null)
      if (!current?.hoverSuccessorTodoId) return
      const suggestedLagDays = getSuggestedDependencyLagDays(current.predecessorTodoId, current.hoverSuccessorTodoId)
      trackMove(createDependency(current.predecessorTodoId, current.hoverSuccessorTodoId, suggestedLagDays))
    }
    // Esc と、OS などに操作を取り上げられたときは、つながずにやめる
    const cancel = (): void => setDependencyDragState(null)
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') cancel() }

    window.addEventListener('keydown', escape)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', cancel)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', cancel)
    }
  }, [createDependency, dependencyDrag, getHoveredDependencyTargetId, getSuggestedDependencyLagDays, isTimelineEditable, leftTableWidth, setDependencyDragState])

  const settingsFields = (): React.JSX.Element => (
    <div id="gantt-view-settings">
      <div style={settingsSectionStyle}>
        <span style={controlLabelStyle}>並べ方とズーム</span>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {users.length > 0 && (
            <span role="group" aria-label="タスクの並べ方" className="hakobi-head-segment">
              <button type="button" onClick={() => setGroupMode('category')} aria-pressed={groupMode === 'category'}>カテゴリ別</button>
              <button type="button" onClick={() => setGroupMode('assignee')} aria-pressed={groupMode === 'assignee'}>担当者別</button>
            </span>
          )}
          <span role="group" aria-label="ズーム" className="hakobi-head-segment">
            {ZOOM_ORDER.map((mode) => (
              <button key={mode} type="button" onClick={() => setZoom(mode)} aria-pressed={zoom === mode}>{ZOOM_LABELS[mode]}</button>
            ))}
          </span>
        </div>
      </div>

      <div style={settingsSectionStyle}>
        <span style={controlLabelStyle}>並び順</span>
        <span role="group" aria-label="並び順" className="hakobi-head-segment" style={{ alignSelf: 'flex-start' }}>
          {GANTT_ORDERS.map(({ key, label, title }) => (
            <button key={key} type="button" title={title} disabled={isReorderMode} onClick={() => chooseOrder(key)} aria-pressed={order === key}>{label}</button>
          ))}
        </span>
        <small style={{ color: GANTT_MUTED }}>日程を直しても行は動きません。もう一度押すと並べ直します。</small>
      </div>

      <div style={settingsSectionStyle}>
        <span style={controlLabelStyle}>表示の切り替え</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button style={chipStyle(false)} onClick={() => switchLayout(false)}>自分の作業</button>
          {users.length > 0 && <button style={chipStyle(false)} onClick={() => switchLayout(true)}>全体の確認</button>}
          {previousLayout && <button style={chipStyle(false)} onClick={() => { applyLayout(previousLayout); setPreviousLayout(null) }}>元の表示に戻す</button>}
        </div>
        <small style={{ color: GANTT_MUTED }}>自分の作業は日単位でサブタスクまで表示。{users.length > 0 && '全体は週単位で担当者別に表示。'}絞り込みはそのままです。</small>
      </div>
      <div style={settingsSectionStyle}>
        <label style={controlLabelStyle}>左の表に出す列</label>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {OPTIONAL_LEFT_COLUMNS.filter((key) => key !== 'assignee' || users.length > 0 || visibleLeftColumns.includes(key)).map((key) => (
            <label key={key} style={toggleLabelStyle}>
              <input
                type="checkbox"
                checked={visibleLeftColumns.includes(key)}
                onChange={(event) => setVisibleLeftColumns((previous) => (
                  event.target.checked
                    ? OPTIONAL_LEFT_COLUMNS.filter((column) => column === key || previous.includes(column))
                    : previous.filter((column) => column !== key)
                ))}
              />
              <span>{leftColumnDef(key).label}</span>
            </label>
          ))}
        </div>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>タスク名はいつも出します。バーには{users.length > 0 && '担当の頭文字・'}進捗・遅れが出ます。</div>
        <label style={toggleLabelStyle}>
          <input type="checkbox" checked={showBarNames} onChange={(event) => setShowBarNames(event.target.checked)} />
          <span>バーにもタスク名を出す</span>
        </label>
      </div>

      <div style={settingsSectionStyle}>
        <label style={toggleLabelStyle}>
          <input type="checkbox" checked={showSubtasks} onChange={(event) => setShowSubtasks(event.target.checked)} />
          <span>サブタスクを表示</span>
        </label>
        {showSubtasks && expandableTodoIds.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button onClick={() => setCollapsedTodoIds([])} style={chipStyle(collapsedTodoIds.length === 0)}>
              すべて展開
            </button>
            <button onClick={() => setCollapsedTodoIds(expandableTodoIds)} style={chipStyle(expandedTodoCount === 0)}>
              すべて折りたたむ
            </button>
          </div>
        )}
      </div>

      <SettingsGroup title="凡例と今の表示">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <span style={collapsedSummaryChipStyle}>期間 {shortDateLabel(normalizedRange.start)} - {shortDateLabel(normalizedRange.end)}</span>
          <span style={collapsedSummaryChipStyle}>表示 {displayedRangeGroups.length}件</span>
          <span style={collapsedSummaryChipStyle}>サブタスク {visibleSubTaskCount}/{datedSubTaskCount}</span>
          {expandableTodoIds.length > 0 && <span style={collapsedSummaryChipStyle}>展開 {expandedTodoCount}/{expandableTodoIds.length}</span>}
          {showBaseline && baselineCapturedLabel && <span style={collapsedSummaryChipStyle}>基準線 {baselineCapturedLabel}</span>}
          {showScheduleSignals && scheduleHealthSummary.healthy > 0 && <span style={healthSummaryChipStyle('var(--sky-950)', 'var(--sky-400)', 'var(--sky-100)')}>順調 {scheduleHealthSummary.healthy}</span>}
          {showScheduleSignals && scheduleHealthSummary.future > 0 && <span style={healthSummaryChipStyle('var(--slate-900)', 'var(--slate-500)', 'var(--slate-300)')}>開始前 {scheduleHealthSummary.future}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }} aria-label="凡例">
          <span style={legendItemStyle()}><TaskStateIcon decorative status="not_started" />未着手</span>
          <span style={legendItemStyle()}><TaskStateIcon decorative status="active" progress={40} />進行中（塗りは進捗）</span>
          <span style={legendItemStyle()}><TaskStateIcon decorative status="on_hold" />保留中</span>
          <span style={legendItemStyle()}><TaskStateIcon decorative status="done" />完了</span>
          <span style={legendItemStyle()}><TaskStateIcon decorative status="active" list />ToDoリスト</span>
          <span style={legendItemStyle()}><span style={{ ...discussionBadgeStyle, padding: '1px 4px', display: 'inline-flex' }}><LineIcon name="comment" size="0.8125rem" /></span>要相談（数は件数）</span>
          <span style={legendItemStyle()}><span style={{ width: 2, height: 12, background: TODAY_LINE_COLOR }} />今日</span>
          {dayMarks.height > 0 && <span style={legendItemStyle()}><span style={{ height: 12, borderLeft: '1px dashed var(--slate-400)' }} />行事</span>}
          {timeScale === 'day' && (
            <span style={legendItemStyle()}><span style={{ width: 10, height: 10, borderRadius: 2, background: 'color-mix(in srgb, var(--slate-400) 25%, transparent)', border: '1px solid color-mix(in srgb, var(--slate-400) 40%, transparent)' }} />土日・祝日・休業日</span>
          )}
          <span style={legendItemStyle()}><span style={{ width: 14, height: 10, borderRadius: 2, boxSizing: 'border-box', background: NO_DUE_BAR_TONE.track, border: `1px dashed ${NO_DUE_BAR_TONE.border}` }} />期限なし（開始日だけ）</span>
          {showScheduleSignals && (
            <>
              <span style={legendItemStyle()}><span style={{ width: 10, height: 10, borderRadius: 2, background: HEALTH_BAR_TONE.onTrack.fill }} />順調</span>
              <span style={legendItemStyle()}><span style={{ width: 10, height: 10, borderRadius: 2, background: HEALTH_BAR_TONE.behind.fill }} />遅れ</span>
              <span style={legendItemStyle()}><span style={{ width: 10, height: 10, borderRadius: 2, background: HEALTH_BAR_TONE.overdue.fill }} />期限超過</span>
              <span style={legendItemStyle()}><span style={{ width: 14, height: 8, background: OVERDUE_HATCH, border: '1px dashed var(--red-500)' }} />超過している日数</span>
            </>
          )}
        </div>
        {assigneeOptions.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }} aria-label="担当の丸">
            {assigneeOptions.map((user) => (
              <span key={user.id} style={legendItemStyle()}><span aria-hidden="true" style={personMarkStyle(user.color, 16)}>{personInitial(user.display_name)}</span>{user.display_name}</span>
            ))}
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="期間">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button onClick={() => { setRangeExtension(null); setRangeMode('auto') }} style={chipStyle(rangeMode === 'auto')}>自動</button>
          <button
            onClick={() => {
              setRangeMode('manual')
              setManualPreset(null)
              if (!manualStart) setManualStart(addDays(todayKey, -7))
              if (!manualEnd) setManualEnd(addDays(todayKey, 14))
            }}
            style={chipStyle(rangeMode === 'manual' && manualPreset === null)}
          >
            カスタム
          </button>
          {RANGE_PRESETS.map((preset) => (
            <button
              key={`floating-${preset.key}`}
              onClick={() => applyManualPreset(preset.key)}
              style={chipStyle(rangeMode === 'manual' && manualPreset === preset.key)}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <DateInput
            aria-label="期間の開始日"
            value={rangeMode === 'manual' ? manualStart : normalizedRange.start}
            onDateChange={(value) => {
              setRangeMode('manual')
              setManualPreset(null)
              if (rangeMode === 'auto') setManualEnd(normalizedRange.end)
              setManualStart(value)
            }}
            style={{ ...inputStyle, minWidth: 152 }}
          />
          <DateInput
            aria-label="期間の終了日"
            value={rangeMode === 'manual' ? manualEnd : normalizedRange.end}
            onDateChange={(value) => {
              setRangeMode('manual')
              setManualPreset(null)
              if (rangeMode === 'auto') setManualStart(normalizedRange.start)
              setManualEnd(value)
            }}
            style={{ ...inputStyle, minWidth: 152 }}
          />
        </div>
      </SettingsGroup>

      <SettingsGroup title="表示するもの">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <label style={toggleLabelStyle}>
            <input type="checkbox" checked={showTodoLists} onChange={(event) => setShowTodoLists(event.target.checked)} />
            <span>ToDoリストを表示</span>
          </label>
          <label style={toggleLabelStyle}>
            <input type="checkbox" checked={showOutOfRange} onChange={(event) => setShowOutOfRange(event.target.checked)} />
            <span>期間外の項目を表示</span>
          </label>
          <label style={toggleLabelStyle}>
            <input type="checkbox" checked={showUnscheduled} onChange={(event) => setShowUnscheduled(event.target.checked)} />
            <span>未配置を表示</span>
          </label>
          <label style={toggleLabelStyle}>
            <input type="checkbox" checked={showScheduleSignals} onChange={(event) => setShowScheduleSignals(event.target.checked)} />
            <span>進捗シグナルを表示</span>
          </label>
          {baselineSnapshot && (
            <label style={toggleLabelStyle}>
              <input type="checkbox" checked={showBaseline} onChange={(event) => setShowBaseline(event.target.checked)} />
              <span>基準線を表示</span>
            </label>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup title="遅れの判定">
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', lineHeight: 1.6 }}>
          期間のうち今日までに過ぎた日数の割合を「予定の進捗」とし、実際の進捗が予定より何日分遅れているかで判定します。
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-300)' }}>予定より</span>
          {BEHIND_THRESHOLD_OPTIONS.map((days) => (
            <button key={days} onClick={() => setBehindThresholdDays(days)} style={chipStyle(behindThresholdDays === days)}>
              {days}日
            </button>
          ))}
          <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-300)' }}>以上遅れていたら「遅れ」</span>
        </div>
        <label style={toggleLabelStyle}>
          <input type="checkbox" checked={workingDaysOnly} onChange={(event) => setWorkingDaysOnly(event.target.checked)} />
          <span>土日・祝日・休業日を除いて数える</span>
        </label>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', lineHeight: 1.6 }}>
          例: 10日間のタスクの5日目なら予定は45%。実際が20%なら約2.5日分の遅れです。
          期限を過ぎて100%未満は「期限超過」、開始日前で0%は「開始前」になります。
        </div>
      </SettingsGroup>

      <SettingsGroup title="依存関係">
        <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)', lineHeight: 1.5 }}>
          前タスクの完了後に後タスクを開始する関係です。待機日数を入れると、その分だけ開始を後ろへずらします。
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
          <DependencyPicker label="前タスク" value={dependencyDraft.predecessorTodoId}
            tasks={predecessors}
            onChange={(predecessorTodoId) => setDependencyDraft((previous) => ({ ...previous, predecessorTodoId }))} />
          <DependencyPicker label="後タスク" value={dependencyDraft.successorTodoId}
            tasks={successors}
            onChange={(successorTodoId) => setDependencyDraft((previous) => ({ ...previous, successorTodoId }))} />
          <input
            type="number"
            min={0}
            max={60}
            aria-label="待機日数"
            value={dependencyLagInput}
            onClick={(event) => event.currentTarget.select()}
            onChange={(event) => setDependencyDraft((previous) => ({ ...previous, lagDays: event.target.value }))}
            style={inputStyle}
            placeholder="待機日数"
          />
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button disabled={!canAddDependency} onClick={() => void submitDependency()} style={chipStyle(false)}>依存関係を追加</button>
        </div>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>タスクバー右端の丸をドラッグしても依存関係を追加できます。</div>
        {dependencyFeedback && <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{dependencyFeedback}</div>}
        {dependencyList.length === 0 ? (
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>依存関係はまだありません。</div>
        ) : (
          <div style={dependencyListStyle}>
            {dependencyList.map((dependency) => (
              <div key={dependency.id} style={dependencyRowStyle}>
                <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--slate-200)', fontSize: 'var(--font-control)', fontWeight: 700 }}>
                    {todoById.get(dependency.predecessor_todo_id)?.title ?? '不明なタスク'}
                  </span>
                  <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>-&gt;</span>
                  <span style={{ color: 'var(--slate-300)', fontSize: 'var(--font-control)' }}>
                    {todoById.get(dependency.successor_todo_id)?.title ?? '不明なタスク'}
                  </span>
                  <span style={dependencyLagBadgeStyle}>
                    待機 {dependency.lag_days}日
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button onClick={() => trackMove(updateDependencyLag(dependency.id, Math.max(0, dependency.lag_days - 1), dependency.predecessor_todo_id, dependency.successor_todo_id))} style={dependencyLagButtonStyle}>-1日</button>
                  <button onClick={() => trackMove(updateDependencyLag(dependency.id, dependency.lag_days + 1, dependency.predecessor_todo_id, dependency.successor_todo_id))} style={dependencyLagButtonStyle}>+1日</button>
                  <button onClick={() => trackMove(removeDependency(dependency.id))} style={dependencyDeleteButtonStyle}>削除</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="基準線">
        <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)', lineHeight: 1.5 }}>
          現在の予定を保存し、あとから実際の計画と見比べられます。
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button onClick={captureBaseline} style={chipStyle(false)}>現在の予定を保存</button>
          {baselineSnapshot && (
            <button onClick={() => setShowBaseline((previous) => !previous)} style={chipStyle(showBaseline)}>
              {showBaseline ? '基準線を隠す' : '基準線を表示'}
            </button>
          )}
          {baselineSnapshot && (
            <button onClick={() => setBaselineSnapshot(null)} style={secondaryActionChipStyle}>
              基準線を削除
            </button>
          )}
        </div>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
          {baselineSnapshot
            ? `保存日時 ${capturedAt}`
            : '保存済みの基準線はありません。'}
        </div>
      </SettingsGroup>
    </div>
  )

  return (
    <div className="tarbo-gantt" style={{ height: '100%', overflow: 'auto', padding: '0 10px 10px', display: 'flex', flexDirection: 'column', gap: 8, position: 'relative', background: GANTT_SURFACE, color: GANTT_TEXT }}>
      <FailedAdds failures={failures} onDismiss={dismissFailure} onRestore={(input) => {
        if (!addTitleRef.current || newSubTaskDraft.title.trim()) {
          reportProblem('追加欄を表示し、名前を空にしてから戻してください。')
          return false
        }
        setNewSubTaskDraft({ title: input.title, startDate: input.start_date ?? '', dueDate: input.due_date ?? '' })
        addTitleRef.current.focus({ preventScroll: true })
        revealAddRow()
        return true
      }} />
      {inbox&&<FlowPanel title="自分の回答待ち" close={()=>setInbox(false)}>
        <p>一覧の絞り込みに関係なく、回答を依頼されたタスクを表示します。</p>
        {waitingForMe.map(t=><div key={t.id} className="flow-item">
          <button onClick={()=>{setInbox(false);setDiscussionTask(t.id)}}>{t.title}</button>
          {openNotes.filter(n=>n.todo_id===t.id&&n.responder===currentUserId).map(n=><p key={n.id}>{n.body}</p>)}
        </div>)}
      </FlowPanel>}
      {discussionTodo&&<Discussions userId={currentUserId ?? null} key={discussionTodo.id} todo={discussionTodo} visible={visibleTodos} users={users} edges={dependencies} close={()=>setDiscussionTask('')}/>}
      {batch&&<BatchPanel tasks={chartGroups.map(group=>group.todo).filter(t=>!t.personal_owner_id||t.personal_owner_id===currentUserId)} categories={categories} users={users}
        close={()=>setBatch(false)} finish={finishBatch}/>}
      {sharing && (
        <ViewBoundary fallback={null} onDismiss={() => setSharing(false)}>
          <GanttSharePanel
            source={{
              todos: visibleTodos, subTasksByTodo, categories, users, todayKey, groupMode, order, collapsedTodoIds,
              schedule: { behindThresholdDays, workingDaysOnly, holidayNames }, showArchived: filters.showArchived, matchesExtra: matchesShareExtra
            }}
            // ガントで今効いている条件から始める
            initial={{
              assignee: users.length > 0 ? assigneeFilter : null, categoryIds: filters.categoryIds, states: countedFor === null ? states : [...OPEN_STATES], showSubtasks, showTodoLists: showTodoLists || countedFor !== null,
              period: rangeMode === 'manual' && manualStart && manualEnd ? { from: rangeStart < rangeEnd ? rangeStart : rangeEnd, to: rangeStart < rangeEnd ? rangeEnd : rangeStart } : null,
              useExtra: shareExtraLabels.length > 0
            }}
            extraLabels={shareExtraLabels}
            chartPeriod={{ from: normalizedRange.start, to: normalizedRange.end }}
            view={{ scale: timeScale, zoom, offDays: { names: holidayNames, closed: closedDays }, behindThresholdDays, workingDaysOnly }}
            currentUserId={currentUserId ?? null}
            close={() => setSharing(false)}
            onSaved={(message) => notify(message)}
          />
        </ViewBoundary>
      )}
      {interaction?.moved && (
        <div role="status" data-schedule-preview="" style={{ position: 'absolute', zIndex: 30, bottom: 18, left: '50%', transform: 'translateX(-50%)', maxWidth: '90%', width: 'max-content', overflowWrap: 'anywhere', border: '1px solid var(--sky-400)', background: 'var(--surface-overlay)', boxShadow: 'var(--shadow-overlay)', color: GANTT_TEXT, borderRadius: 10, padding: '8px 14px', pointerEvents: 'none', fontSize: 'var(--font-control)' }}>
          <strong style={{ whiteSpace: 'nowrap' }}>{dragDateLabel(interaction)}</strong>{'　'}
          {interaction.targetType === 'todo' && (preview ? preview.summary + '　' + [...new Set(visibleTodos.filter(t=>preview.tasks.has(t.id)).map(t=>t.assignee_name).filter(Boolean))].join('・') : '関連する日程を確認できません。保存されません')}　Esc で中止
        </div>
      )}
      {reviewTodo && reviewing && (
        <FlowPanel title={`保留中の再確認　${reviewTodo.title}`} close={() => setReviewId(null)}>
          <HoldReviewDate todo={reviewTodo} currentUserId={currentUserId} />
        </FlowPanel>
      )}
      {/* 上の1段。左から、絞り込み・期間・表示単位・確かめたい件数。右端に、ときどき使う操作 */}
      <div style={{ margin: '0 -10px' }}>
        <ViewHeader
          name="ガントチャート"
          end={(
            <>
              <button
                type="button"
                className="hakobi-head-button"
                data-icon=""
                onClick={() => void performUndo()}
                disabled={(!lastUndoEntry && !savingEdits.length) || undoPending}
                title={undoPending ? '戻しています' : savingEdits.length ? '1つ戻る（Ctrl+Z）' : lastUndoEntry ? `1つ戻る: ${lastUndoEntry.label}（Ctrl+Z）` : '1つ戻る（いまは戻すものがありません）。ガントで動かした日程や依存関係を戻せます。詳細での変更は、知らせの「元に戻す」で戻せます'}
                aria-label={undoPending ? '戻しています' : '1つ戻る'}
              >
                <LineIcon name="undo" />
              </button>
              {isReorderMode && (
                <button
                  type="button"
                  className="hakobi-head-button"
                  data-active=""
                  disabled={reorderPending}
                  title="並べ替えを終わります（Esc でも終わります）"
                  onClick={(event) => {
                    // このボタンは消えるので、始めたときの「⋯」へフォーカスを戻しておく
                    event.currentTarget.parentElement?.querySelector<HTMLElement>('[aria-label="ほかの操作"]')?.focus()
                    setIsReorderMode(false)
                  }}
                >
                  {reorderPending ? '並べ替えを保存中…' : '並べ替え完了'}
                </button>
              )}
              <HeaderPopover name="表示設定" label="表示設定" title="並べ方・列・期間・遅れの判定などを変えます" align="end" width={37}>{settingsFields}</HeaderPopover>
              <HeaderPopover name="ほかの操作" label={<LineIcon name="more" />} title="ほかの操作" align="end" width={13} bare>
                {(close) => (
                  <div onKeyDown={moveBetweenRows}>
                    <div className="hakobi-pick-row">
                      <button type="button" data-pick="" disabled={!chartGroups.length || !scheduleLoaded || isReorderMode} title="出ているタスクから選んで、日程や担当をまとめて変えます" onClick={() => { close(); setBatch(true) }}><span>一括変更</span></button>
                    </div>
                    <div className="hakobi-pick-row">
                      <button type="button" data-pick="" disabled={reorderPending || isReorderMode || !canStartReorderMode} title={canStartReorderMode ? 'タスクの行をドラッグして並べ替えます' : '並べ替えられるタスクが2件以上あるときに使えます'} onClick={() => { close(); chooseOrder('list'); onStartReorder?.(order !== 'list'); setIsReorderMode(true) }}><span>並べ替え</span></button>
                    </div>
                    <div className="hakobi-pick-row">
                      <button type="button" data-pick="" disabled={!scheduleLoaded} title="HAKOBIを使っていない人にも見せられる、閲覧専用のファイル（HTML）にします" onClick={() => { close(); setSharing(true) }}><span>共有用に書き出す</span></button>
                    </div>
                    {!standalone && onOpenSeparateWindow && (
                      <div className="hakobi-pick-row">
                        <button type="button" data-pick="" onClick={() => { close(); onOpenSeparateWindow() }}><span>別ウィンドウで開く</span></button>
                      </div>
                    )}
                  </div>
                )}
              </HeaderPopover>
            </>
          )}
        >
          {filters.assignee}
          <FilterPopover
            parts={filters}
            labels={[...focus.labels, ...(selectedTodoIds.length > 0 ? [`選んだタスク${selectedTodoIds.length}件`] : [])]}
            onClear={() => { focus.reset(); setSelectedTodoIds([]) }}
          >
            {() => (
              <>
                {focus.fields(filters, categories, { subTasksByTodo, selectedTodoIds, showTodoLists, showSubtasks })}
                <HeaderDisclosure summary={`タスクを選んで出す${selectedTodoIds.length > 0 ? `（${selectedTodoIds.length}件）` : ''}`}>
                  {() => (
                    <div className="hakobi-filter-chips" style={{ marginTop: 6 }}>
                      {/* 選んだタスクは、検索やカテゴリに合わなくなっても外せるように先頭へ残す */}
                      {[...selectedTodoIds.filter((id) => !rowTodoIds.has(id)).flatMap((id) => todoById.get(id) ?? []), ...rowTodos].map((todo) => (
                        <button key={todo.id} type="button" aria-pressed={selectedTodoIds.includes(todo.id)} onClick={() => toggleTodoSelection(todo.id)}>{todo.title}</button>
                      ))}
                    </div>
                  )}
                </HeaderDisclosure>
              </>
            )}
          </FilterPopover>

          <span role="group" aria-label="表示する期間" className="hakobi-head-segment">
            <button type="button" onClick={() => stepTimeline(-1)} aria-label={`${STEP_LABELS[timeScale]}前へ`} title={`${STEP_LABELS[timeScale]}前へ送ります`}>◀</button>
            <button type="button" onClick={handleJumpToToday} title="今日を左から 1/4 の位置に表示します">今日</button>
            <button type="button" onClick={() => stepTimeline(1)} aria-label={`${STEP_LABELS[timeScale]}先へ`} title={`${STEP_LABELS[timeScale]}先へ送ります`}>▶</button>
          </span>
          <span role="group" aria-label="表示単位" className="hakobi-head-segment">
            {(['day', 'week', 'month', 'year'] as const).map((scale) => (
              <button key={scale} type="button" onClick={() => chooseTimeScale(scale)} aria-pressed={timeScale === scale}>{SCALE_LABELS[scale]}</button>
            ))}
          </span>

          {/* 押すと、その状態のタスクだけに絞る。もう一度押すと戻す */}
          {((showScheduleSignals && healthChipCounts.overdue > 0) || healthFilter === 'overdue') && (
            <button
              type="button"
              className="hakobi-head-count"
              data-tone="red"
              onClick={() => setHealthFilter((previous) => previous === 'overdue' ? null : 'overdue')}
              aria-pressed={healthFilter === 'overdue'}
              title={healthFilter === 'overdue' ? '押すと絞り込みを外します' : '期限を過ぎたタスクだけを表示します'}
            >
              期限超過 {healthChipCounts.overdue}{healthFilter === 'overdue' ? ' ×' : ''}
            </button>
          )}
          {((showScheduleSignals && healthChipCounts.behind > 0) || healthFilter === 'behind') && (
            <button
              type="button"
              className="hakobi-head-count"
              data-tone="amber"
              onClick={() => setHealthFilter((previous) => previous === 'behind' ? null : 'behind')}
              aria-pressed={healthFilter === 'behind'}
              title={healthFilter === 'behind' ? '押すと絞り込みを外します' : `予定より${behindThresholdDays}日分以上、または半分以上遅れているタスクだけを表示します（日数は表示設定で変えられます）`}
            >
              遅れ {healthChipCounts.behind}{healthFilter === 'behind' ? ' ×' : ''}
            </button>
          )}
          {unscheduledGroups.length > 0 && (
            // 日付のないタスクはチャートの下に出るので、件数を見せて押すとそこへ移動する
            <button
              type="button"
              className="hakobi-head-count"
              onClick={revealUnscheduled}
              title="開始日・期限のないタスク。押すとチャートの下の一覧へ移動します"
            >
              日付なし {unscheduledGroups.length}
            </button>
          )}
          {waitingForMe.length > 0 && (
            <button type="button" className="hakobi-head-count" onClick={() => setInbox(true)} title="自分の回答待ちの相談。絞り込みの外も含めて数えます。押すと一覧を開きます">
              要回答 {waitingForMe.length}
            </button>
          )}
          {stepStore.error && <span role="alert">{stepStore.error}</span>}
        </ViewHeader>
      </div>
      {reorderFeedback && <div role="alert" style={{ fontSize: 'var(--font-caption)', color: 'var(--red-300)' }}>{reorderFeedback}</div>}

      {/* チャートは、ガントの画面に残っている高さいっぱいに広げる（低い窓で横スクロールバーが窓の外に出ないように）。最小は CHART_MIN_HEIGHT */}
      <div style={{ flex: `1 0 ${CHART_MIN_HEIGHT}px`, minHeight: CHART_MIN_HEIGHT, border: '1px solid var(--slate-800)', borderRadius: 8, background: GANTT_SURFACE, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {loading || (dataLoading && todos.length === 0) ? (
          <div style={centerEmptyStyle}>タスクを読み込み中...</div>
        ) : !hasAnyTodos ? (
          <div style={{ ...centerEmptyStyle, flexDirection: 'column' }}>
            <div style={{ fontSize: 'var(--font-title)', fontWeight: 700, color: 'var(--slate-200)' }}>まだタスクがありません</div>
            <div style={{ marginTop: 6, fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>
              タスクを追加すると、開始日から期限までが横棒で表示されます。バーをドラッグすると日程を変えられます。
            </div>
            {onAddTodo && (
              <button onClick={() => onAddTodo()} style={{ ...headerActionButtonStyle, marginTop: 12, background: 'var(--blue-700)', borderColor: 'var(--blue-600)', color: 'var(--on-fill-blue-50)' }}>＋ 最初のタスクを追加</button>
            )}
          </div>
        ) : displayedRangeGroups.length === 0 ? (
          <div style={{ ...centerEmptyStyle, flexDirection: 'column' }}>
            <div>この条件で出せるタスクはありません。</div>
            {unscheduledGroups.length > 0 && showUnscheduled && (
              <div style={{ marginTop: 6, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>日付のないタスクが{unscheduledGroups.length}件あります（下の「未配置タスク」）。</div>
            )}
            {/* いま効いている条件だけを、外すボタンとして出す（押しても何も出てこないボタンは出さない） */}
            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
              {unscheduledGroups.length > 0 && !showUnscheduled && (
                <button type="button" onClick={revealUnscheduled} style={headerActionButtonStyle}>日付のないタスク{unscheduledGroups.length}件を出す</button>
              )}
              {(filters.labels.length > 0 || focus.narrowed || selectedTodoIds.length > 0 || healthFilter) && (
                <button type="button" onClick={() => { filters.clear(); focus.reset(); setSelectedTodoIds([]); setHealthFilter(null) }} style={headerActionButtonStyle}>絞り込みを外す</button>
              )}
              {assigneeFilter !== null && <button type="button" onClick={() => onApplyAssignee(null)} style={headerActionButtonStyle}>全員のタスクを出す</button>}
              {!states.includes('done') && <button type="button" onClick={() => setStates([...GANTT_STATES])} style={headerActionButtonStyle}>完了したタスクも出す</button>}
              {rowTodos.length < todos.length && <button type="button" onClick={() => setShowTodoLists(true)} style={headerActionButtonStyle}>ToDoリストを再表示</button>}
              {!showOutOfRange && <button type="button" onClick={() => setShowOutOfRange(true)} style={headerActionButtonStyle}>期間の外のタスクも出す</button>}
              {rangeMode === 'manual' && !showOutOfRange && <button type="button" onClick={() => setRangeMode('auto')} style={headerActionButtonStyle}>期間を自動に戻す</button>}
              {onAddTodo && <button type="button" onClick={() => onAddTodo()} style={headerActionButtonStyle}>＋ タスクを追加</button>}
            </div>
          </div>
        ) : (
          <div ref={scrollRef} onScroll={handleChartScroll} onPointerDownCapture={holdEditedCell} style={{ height: '100%', minHeight: 0, overflow: 'auto' }}>
            <div style={{ minWidth: leftTableWidth + timelineWidth }}>
              <div style={{ display: 'flex', position: 'sticky', top: 0, zIndex: 6 }}>
                <div style={{ position: 'sticky', left: 0, zIndex: 1, width: leftTableWidth, minWidth: leftTableWidth, boxSizing: 'border-box', background: 'var(--slate-900)', borderRight: '1px solid var(--slate-800)', borderBottom: '1px solid var(--slate-800)', padding: '6px 8px' }}>
                  <div style={{ ...leftHeaderGridStyle, gridTemplateColumns: leftGridTemplate }}>
                    {visibleLeftColumnDefs.map((column) => (
                      <div key={column.key} style={leftHeaderCellStyle}>
                        <span style={leftHeaderLabelStyle}>{column.label}</span>
                        <span
                          className="hakobi-column-resize"
                          role="separator"
                          tabIndex={0}
                          aria-orientation="vertical"
                          aria-label={`${column.label}列幅を変更`}
                          aria-valuemin={column.key === 'title' ? minTitleColumnWidth : column.min}
                          aria-valuemax={column.key === 'title' ? maxTitleColumnWidth : column.max}
                          aria-valuenow={Math.round(displayedLeftColumnWidths[column.key] / leftColumnScale)}
                          aria-valuetext={`${Math.round(displayedLeftColumnWidths[column.key] / leftColumnScale)}。左右キーで調整、Shiftで大きく調整`}
                          onKeyDown={(event) => {
                            if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
                            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                            event.preventDefault()
                            event.stopPropagation()
                            const current = Math.round(displayedLeftColumnWidths[column.key] / leftColumnScale)
                            const max = column.key === 'title' ? maxTitleColumnWidth : column.max
                            const min = column.key === 'title' ? minTitleColumnWidth : column.min
                            const width = event.key === 'Home' ? min : event.key === 'End' ? max
                              : Math.max(min, Math.min(max, clampLeftColumnWidth(column.key, current + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 40 : 10))))
                            setHasCustomColumnWidths(true)
                            try { window.localStorage.setItem(GANTT_COLUMNS_CUSTOMIZED_STORAGE_KEY, '1') } catch { /* 保存できなくても幅は変える */ }
                            setLeftColumnWidths((previous) => ({ ...previous, [column.key]: width }))
                          }}
                          onPointerDown={(event) => beginLeftColumnResize(column.key, event)}
                          data-resizing={resizingLeftColumn?.column === column.key || undefined}
                          title={`${column.label}列の幅を変更（ドラッグ・← →。Shiftで大きく調整、Home/Endで最小/最大）`}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ position: 'relative', width: timelineWidth, paddingBottom: dayMarks.height, display: 'flex', background: 'var(--slate-900)', borderBottom: '1px solid var(--slate-800)' }}>
                  {timelineUnits.map((unit) => (
                    <div
                      key={unit.key}
                      title={unit.holidayName ?? undefined}
                      style={{
                        width: unitWidth,
                        minWidth: unitWidth,
                        padding: '5px 0 6px',
                        textAlign: 'center',
                        background: unit.background,
                        borderRight: '1px solid var(--slate-800)',
                        // 日表示では、今日の線の上端に続くように下を縁取る
                        boxShadow: unit.isCurrent && timeScale === 'day' ? `inset 0 -2px 0 ${TODAY_LINE_COLOR}` : undefined
                      }}
                    >
                      <div style={{ fontSize: 'var(--font-caption)', color: unit.isCurrent ? 'var(--blue-200)' : 'var(--text-subtle)' }}>{unit.primaryLabel}</div>
                      <div style={{ marginTop: 2, fontSize: 'var(--font-caption)', color: unit.isCurrent ? 'var(--blue-100)' : 'var(--slate-300)', fontWeight: unit.isCurrent ? 700 : 500 }}>{unit.secondaryLabel}</div>
                    </div>
                  ))}
                  <GanttDayMarkLabels {...dayMarks} />
                  {/* 行事の段で今日の線が途切れないようにつなぐ */}
                  {dayMarks.height > 0 && todayLineX !== null && <div aria-hidden="true" style={{ position: 'absolute', bottom: 0, left: todayLineX - 1, width: 2, height: dayMarks.height, background: TODAY_LINE_COLOR }} />}
                </div>
              </div>

              <div ref={chartCanvasRef} style={{ position: 'relative' }}>
                <GanttDependencyLines
                  paths={dependencyPaths}
                  selectedTodoId={focusedRow ?? focusTodoId ?? null}
                  canvasRef={chartCanvasRef}
                  previewPath={dependencyPreviewPath}
                  previewConnected={Boolean(dependencyDrag?.hoverSuccessorTodoId)}
                  left={leftTableWidth}
                  width={timelineWidth}
                  height={rowLayout.totalHeight}
                />

                <GanttDayMarkLines marks={dayMarks.marks} left={leftTableWidth} scrollLeft={settledScrollLeft} />
                {todayLineX !== null && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: leftTableWidth + todayLineX - 1,
                      width: 2,
                      background: TODAY_LINE_COLOR,
                      pointerEvents: 'none',
                      // バーの内外の担当・文字（2）と左の表（3以上）の後ろに通す
                      zIndex: 1
                    }}
                  />
                )}

                {chartSections.map((section) => (
                  <React.Fragment key={section.key}>
                    {showCategoryGrouping && (
                      <div
                        style={{
                          display: 'flex',
                          minHeight: CATEGORY_HEADER_HEIGHT,
                          background: GANTT_CATEGORY_SURFACE
                        }}
                      >
                        <div
                          style={{
                            position: 'sticky',
                            left: 0,
                            zIndex: 5,
                            width: leftTableWidth,
                            minWidth: leftTableWidth,
                            boxSizing: 'border-box',
                            backgroundColor: GANTT_CATEGORY_SURFACE,
                            borderRight: `1px solid ${GANTT_LINE}`,
                            borderLeft: '3px solid transparent',
                            padding: '0 12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: narrowHeading ? 6 : 10
                          }}
                        >
                          <button
                            onClick={() => toggleCategorySection(section.key)}
                            aria-label={section.collapsed ? `${section.label}を展開する` : `${section.label}を折りたたむ`}
                            style={categoryCollapseButtonStyle(section.collapsed)}
                          >
                            ▾
                          </button>
                          <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: '50%', background: section.color, flexShrink: 0 }} />
                          <span title={section.label} style={{ color: GANTT_TEXT, fontSize: 'var(--font-control)', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{section.label}</span>
                          <span style={categoryCountBadgeStyle}>{section.totalCount}</span>
                          {showScheduleSignals && section.late.overdue > 0 && <span title={narrowHeading && section.late.behind > 0 ? `期限を過ぎたタスク（ほかに、予定より遅れているタスクが${section.late.behind}件）` : '期限を過ぎたタスク'} style={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: 'var(--font-caption)', color: 'var(--red-300)' }}>超過{section.late.overdue}</span>}
                          {showScheduleSignals && section.late.behind > 0 && !(narrowHeading && section.late.overdue > 0) && <span title="予定より遅れているタスク" style={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: 'var(--font-caption)', color: 'var(--amber-300)' }}>遅れ{section.late.behind}</span>}
                          {section.allDone && <span style={{ ...statusDotStyle, width: 8, height: 8, background: STATUS_TONE.done.fill }} title="すべて完了" />}
                          {onAddTodo && !isReorderMode && (
                            <button
                              onClick={() => {
                                if (String(section.key).startsWith(ASSIGNEE_SECTION_PREFIX)) {
                                  onAddTodo({ assigneeId: String(section.key).slice(ASSIGNEE_SECTION_PREFIX.length) || null })
                                } else {
                                  const categoryId = String(section.key)
                                  onAddTodo({ categoryId: categoryOptions.some((option) => option.key === section.key) && categoryId !== NO_CATEGORY_KEY ? categoryId : null })
                                }
                              }}
                              title={`「${section.label}」にタスクを追加`}
                              aria-label={`${section.label}にタスクを追加`}
                              className="gantt-ghost"
                              style={{ marginLeft: 'auto' }}
                            >
                              <LineIcon name="plus" />
                            </button>
                          )}
                        </div>
                        <div
                          onPointerDown={beginPan}
                          style={{
                            width: timelineWidth,
                            minWidth: timelineWidth,
                            minHeight: CATEGORY_HEADER_HEIGHT,
                            cursor: 'grab'
                          }}
                        />
                      </div>
                    )}
                    {!section.collapsed && section.groups.map((group) => {
                const tone = parentTone(group.todo)
                // ToDoリストは進捗率を使わず、ドラッグで日程も変えない（開始日は表の欄で変えられる）
                const listMode = group.todo.list_mode === 1
                const barEditable = isTimelineEditable && !listMode
                const checklistSummary = checklistSummaryByTodo.get(group.todo.id)
                const checklistText = listMode && checklistSummary ? checklistBadgeText(checklistSummary) : undefined
                const progress = listMode ? 0 : clamp(group.todo.status === 'done' ? 100 : group.todo.progress, 0, 100)
                const todoBar = group.todoBar
                const baselineBar = showBaseline ? baselineSnapshot?.todos[group.todo.id] ?? null : null
                const scheduleHealth = scheduleHealthByTodoId.get(group.todo.id) ?? null
                const canToggleSubtasks = showSubtasks && (group.datedSubTasks.length > 0 || addingSubTaskTodoId === group.todo.id)
                const isExpanded = !collapsedTodoIds.includes(group.todo.id)
                const rowTabbable = group.todo.id === tabbableGanttRowId
                const activeState = interaction?.targetType === 'todo' && interaction.targetId === group.todo.id ? interaction : null
                const dependencyGeometry = dependencyGeometryByTodoId.get(group.todo.id) ?? null
                const isDependencySource = dependencyDrag?.predecessorTodoId === group.todo.id
                const isDependencyTarget = dependencyDrag?.hoverSuccessorTodoId === group.todo.id
                const isReorderDragSource = isReorderMode && draggingTodoId === group.todo.id
                const isReorderDragTarget = isReorderMode && dragOverTodoId === group.todo.id && draggingTodoId !== group.todo.id
                const displayedTodoBar = todoBar ? displayedTodoBarsById.get(group.todo.id) ?? todoBar : null
                const shownDates = (preview?.tasks.get(group.todo.id) ?? settled.tasks.get(group.todo.id))?.after ?? group.todo
                const listDue = (settled.tasks.get(group.todo.id)?.after ?? group.todo).due_date?.slice(0, 10)
                const original = preview?.tasks.has(group.todo.id) && todoBar && intersectsRange(todoBar.startDate, todoBar.endDate, timelineStart, axisEnd)
                  ? spanOf(todoBar, 4) : null
                const todoVisible = displayedTodoBar
                  ? showOutOfRange || intersectsRange(displayedTodoBar.startDate, displayedTodoBar.endDate, timelineStart, axisEnd)
                  : false
                const todoOutsideRange = displayedTodoBar
                  ? outOfRangeDirection(displayedTodoBar, timelineStart, axisEnd)
                  : null
                const actualStartIndex = displayedTodoBar ? diffUnits(displayedTodoBar.startDate, timelineStart, timeScale) : 0
                const actualEndIndex = displayedTodoBar ? diffUnits(displayedTodoBar.endDate, timelineStart, timeScale) : 0
                const clipped = displayedTodoBar ? actualStartIndex < 0 || actualEndIndex > totalUnits - 1 : false
                const span = displayedTodoBar ? spanOf(displayedTodoBar, 4) : { left: 0, width: 0 }
                const barWidth = displayedTodoBar && todoOutsideRange ? 76 : span.width
                // 端のつかみは、短いバーでは細くして、真ん中をつかんで動かせるようにする
                const gripWidth = Math.min(8, Math.floor(barWidth / 4))
                const barLeft = todoOutsideRange === 'after'
                  ? Math.max(timelineWidth - barWidth - 4, 4)
                  : todoOutsideRange === 'before'
                    ? 4
                    : span.left
                const trackBackground = group.todo.status === 'not_started'
                  ? `linear-gradient(90deg, ${tone.fill}, var(--c-596474))`
                  : `linear-gradient(90deg, color-mix(in srgb, ${tone.fill} var(--gantt-track-mix), transparent), color-mix(in srgb, ${tone.border} var(--gantt-track-mix), transparent))`
                const baselineVisible = baselineBar
                  ? intersectsRange(baselineBar.startDate, baselineBar.endDate, timelineStart, axisEnd)
                  : false
                // 開始日だけのタスク。長さに意味がないので、薄い塗りと点線の枠にして「期限なし」と出す
                const withoutDue = !listMode && !group.todo.due_date && Boolean(group.todo.start_date) && group.todo.status !== 'done' && group.todo.status !== 'archived'
                // 進捗シグナルを出すときは、バーの色で順調／遅れ／期限超過が分かるようにする
                const barTone = group.todo.status !== 'on_hold' && withoutDue ? NO_DUE_BAR_TONE
                  : group.todo.status !== 'on_hold' && showScheduleSignals && scheduleHealth
                    ? HEALTH_BAR_TONE[scheduleHealth.status]
                    : { fill: tone.background, track: trackBackground, border: tone.border, text: tone.text }
                const barEnd = barLeft + barWidth
                // 期限を過ぎているタスクは、期限から今日までを斜線で延ばして遅れを見せる
                // 遅れ・期限超過は、バーの色に加えて文字でも出す（色の見分けが付きにくい人にも分かるように）
                const scheduleStatusText = showScheduleSignals && group.todo.status !== 'on_hold' && (scheduleHealth?.status === 'behind' || scheduleHealth?.status === 'overdue')
                  ? scheduleHealth.shortLabel ?? scheduleHealth.label
                  : null
                const overdueTail = showScheduleSignals && scheduleHealth?.status === 'overdue' && displayedTodoBar && todoVisible && !todoOutsideRange && todayX !== null && todayX > barEnd
                  ? { left: barEnd, width: Math.min(todayX, timelineWidth) - barEnd, title: `${scheduleHealth.label}（期限 ${shortDateLabel(displayedTodoBar.endDate)} から今日まで）` }
                  : null
                const discussionCount = discussionCountByTodo.get(group.todo.id) ?? 0
                const sectionStripeColor = showCategoryGrouping ? section.color : (group.todo.category_color ?? 'transparent')
                // 要相談の印は、バーの右外にある依存関係のつかみ（または期限超過の斜線）を避けて置く
                const listLine = listMode && !todoOutsideRange
                const discussionMarkerLeft = Math.min(overdueTail ? overdueTail.left + overdueTail.width + 6 : barEnd + 18, Math.max(timelineWidth - 60, 0))
                const labelScale = Math.max(1, textScale)
                // バーに出すのは担当の丸・進捗・遅れだけ。名前は左の表にいつも出ているので、表示設定で選んだときだけ足す
                const barTitle = showBarNames ? group.todo.title : ''
                const finished = group.todo.status === 'done' || group.todo.status === 'archived'
                const barNote = listMode ? '' : [
                  progress > 0 && !(finished && progress === 100) ? `${progress}%` : null,
                  group.todo.status === 'on_hold' ? '保留中' : scheduleStatusText,
                  withoutDue ? '期限なし' : null
                ].filter(Boolean).join(' ')
                const showAssigneeMark = groupMode !== 'assignee' && Boolean(group.todo.assignee_name)
                // 期間の左に切れているときは、見えている長さに入るかで決める（「者・70%…」のように文字が欠けていた）。
                // 期限超過の斜線だけが見えているときは、斜線の右に出す（いちばん遅れているタスクほど何も読めなかった）
                const shownBarWidth = barLeft >= settledScrollLeft ? barWidth
                  : barEnd > settledScrollLeft ? barEnd - settledScrollLeft
                    : overdueTail && overdueTail.left + overdueTail.width > settledScrollLeft ? 0 : barWidth
                const markInside = showAssigneeMark && shownBarWidth >= 34 * labelScale
                const barText = [barTitle, barNote].filter(Boolean).join(' ')
                const textInside = !listMode && barText !== '' && shownBarWidth >= (barTextWidth(barText) + (markInside ? 22 : 0)) * labelScale + 24
                // 入らないものは、バーの右の外（依存関係のつかみ・期限超過の斜線・要相談の印の後ろ）に出す
                const labelOutside = Boolean(displayedTodoBar && todoVisible && !todoOutsideRange && ((barText !== '' && !textInside) || (showAssigneeMark && !markInside)))
                const checklistCount = listMode && checklistSummary ? checklistCountText(checklistSummary) : ''
                const parentLabelLeft = discussionCount > 0
                  ? discussionMarkerLeft + 42 * labelScale
                  : overdueTail ? overdueTail.left + overdueTail.width + 8 : barEnd + (listMode ? 8 : 22)
                const barTooltip = displayedTodoBar
                  ? buildTodoBarTooltip({
                    todo: group.todo,
                    bar: displayedTodoBar,
                    outside: todoOutsideRange,
                    health: scheduleHealth,
                    progress,
                    latestNote: latestNoteByTodo.get(group.todo.id) ?? null,
                    lastReportAt: lastReportByTodo.get(group.todo.id) ?? null,
                    discussionCount,
                    checklistText,
                    multiUser: users.length > 0
                  })
                  : undefined
                // バーの外に出した丸にも、バーと同じ説明とクリックを付ける（頭文字だけでは誰か分からないことがある）
                const assigneeMark = (
                  <span aria-hidden="true" title={markInside ? undefined : barTooltip} onClick={markInside ? undefined : () => handleChartItemSelect(group.todo.id)}
                    style={{ ...personMarkStyle(group.todo.assignee_color, 16), textShadow: 'none', ...(markInside ? {} : { pointerEvents: 'auto', cursor: 'pointer' }) }}>{personInitial(group.todo.assignee_name)}</span>
                )

                return (
                  <div
                    key={group.todo.id}
                    style={{
                      background: GANTT_SURFACE,
                      boxShadow: isReorderDragTarget ? '0 0 0 2px color-mix(in srgb, var(--sky-400) 34%, transparent) inset' : undefined
                    }}
                  >
                    <div
                      className="tarbo-gantt-row"
                      data-gantt-todo-id={group.todo.id}
                      data-related={related.rows.has(group.todo.id) || undefined}
                      onFocus={(event) => {
                        setFocusedRow(group.todo.id)
                        const column = cellColumnOf(event.target)
                        lastCell.current = column > 0 ? {
                          row: event.currentTarget, id: group.todo.id, index: chartGroups.indexOf(group), column
                        } : null
                      }}
                      onBlur={(event) => {
                        setFocusedRow(null)
                        if (event.relatedTarget) lastCell.current = null
                      }}
                      onDragOver={(event) => { void handleReorderDragOver(group.todo.id, event) }}
                      onDrop={(event) => { void handleReorderDrop(group.todo.id, event) }}
                      onDragEnd={() => {
                        setDraggingTodoId(null)
                        setDragOverTodoId(null)
                      }}
                      style={{
                        display: 'flex',
                        minHeight: PARENT_ROW_HEIGHT,
                        borderTop: isReorderDragTarget ? '2px solid var(--sky-400)' : `1px solid ${TASK_DIVIDER_COLOR}`,
                        opacity: isReorderDragSource ? 0.7 : 1
                      }}
                    >
                      <div style={{ position: 'sticky', left: 0, zIndex: 5, width: leftTableWidth, minWidth: leftTableWidth, boxSizing: 'border-box', background: 'var(--slate-900)', borderRight: '1px solid var(--slate-800)', padding: '0 8px', borderLeft: `3px solid ${sectionStripeColor}` }}>
                        <div {...leftGridAttributes} style={{ ...leftRowGridStyle, gridTemplateColumns: leftGridTemplate }}>
                          <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 2 }}>
                          {isReorderMode && (
                            <div
                              draggable={!reorderPending}
                              onDragStart={(event) => handleReorderDragStart(group.todo.id, event)}
                              style={reorderHandleStyle(reorderPending, isReorderDragSource)}
                              title="ドラッグして並べ替え"
                            >
                              ⋮⋮
                            </div>
                          )}
                          <button
                            onClick={() => {
                              if (!canToggleSubtasks) return
                              toggleTodoExpansion(group.todo.id)
                            }}
                            disabled={!canToggleSubtasks}
                            aria-hidden={canToggleSubtasks ? undefined : true}
                            aria-expanded={canToggleSubtasks ? isExpanded : undefined}
                            tabIndex={canToggleSubtasks && rowTabbable ? 0 : -1}
                            aria-label={isExpanded ? `「${group.todo.title}」のサブタスクを折りたたむ` : `「${group.todo.title}」のサブタスクを展開する`}
                            title={canToggleSubtasks ? (isExpanded ? 'サブタスクを折りたたむ' : 'サブタスクを開く') : undefined}
                            style={expandToggleButtonStyle(canToggleSubtasks, isExpanded)}
                          >
                            {/* サブタスクがない行は何も出さない（「.」が何かのボタンに見えていた） */}
                            {canToggleSubtasks ? (isExpanded ? '▾' : '▸') : ''}
                          </button>
                            <button
                              data-gantt-row-title=""
                              data-open-task={group.todo.id}
                              tabIndex={rowTabbable ? 0 : -1}
                              onFocus={() => setActiveGanttRowId(group.todo.id)}
                              onClick={() => handleChartItemSelect(group.todo.id)}
                              onKeyDown={(event) => {
                                // ↑↓/Home/End で前後の行のタスク名へ移る
                                if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
                                  const titles = Array.from(document.querySelectorAll<HTMLElement>('[data-gantt-row-title]'))
                                  const index = titles.indexOf(event.currentTarget)
                                  const next = event.key === 'Home' ? titles[0]
                                    : event.key === 'End' ? titles[titles.length - 1]
                                      : titles[index + (event.key === 'ArrowDown' ? 1 : -1)]
                                  event.preventDefault()
                                  if (next) {
                                    next.focus()
                                    next.scrollIntoView({ block: 'nearest' })
                                  }
                                  return
                                }
                                if (!event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
                                event.preventDefault()
                                if (group.todo.status === 'archived' || isReorderMode) return
                                shiftTodoByKeyboard(group.todo, event.key === 'ArrowRight' ? 1 : -1, event.shiftKey)
                              }}
                              onBlur={finishKeyMove}
                              aria-keyshortcuts="ArrowUp ArrowDown Alt+ArrowRight Alt+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowLeft"
                              title={[
                                group.todo.title,
                                group.todo.assignee_name ? `担当: ${group.todo.assignee_name}` : null,
                                group.todo.category_name ? `カテゴリ: ${group.todo.category_name}` : null,
                                canToggleSubtasks ? `サブタスク: ${group.datedSubTasks.length}件` : null,
                                group.undatedSubTaskCount > 0 ? `日付未設定サブタスク: ${group.undatedSubTaskCount}件` : null,
                                clipped ? '表示範囲外あり' : null,
                                '↑↓ で前後の行へ。Alt+→ / Alt+← で期限を1日ずらす（Shift も押すと日程ごと）'
                              ].filter(Boolean).join('\n')}
                              className="gantt-task-name"
                              style={{ ...tableTitleButtonStyle, fontWeight: 400 }}
                            >
                              <TaskStateIcon className={listMode ? 'gantt-kind list' : 'gantt-kind'} status={group.todo.status} progress={progress} list={listMode} />
                              <span className="gantt-name-text">
                                {group.todo.is_personal ? <span title="自分だけのタスク"><LineIcon name="lock" size="0.875rem" inline /> </span> : null}{group.todo.title}
                              </span>
                              {checklistCount && checklistSummary && <span className="gantt-list-count" title={checklistBadgeTitle(checklistSummary)}>{checklistCount}</span>}
                            </button>
                            <GanttRowActions
                              todo={group.todo} viewer={currentUserId} store={stepStore} childrenList={subTasks}
                              width={displayedLeftColumnWidths.title / leftColumnScale - (isReorderMode ? 20 : 0)}
                              tabIndex={rowTabbable ? 0 : -1}
                              addingDisabled={creatingSubTask || isReorderMode} reviewing={reviewId === group.todo.id}
                              onAdd={() => beginAddSubTask(group.todo, shownDates)}
                              onToggleHold={() => toggleHold(group.todo)}
                              onReview={() => setReviewId(group.todo.id)}
                            />
                          </div>
                          {editingTodoCell?.todoId === group.todo.id && editingTodoCell.field === 'start_date' ? (
                            <DateInput
                              draft
                              autoFocus
                              value={editingTodoCell.value}
                              onDateChange={(value) => setEditingTodoCell((previous) => previous ? { ...previous, value } : previous)}
                              onBlur={(event) => event.currentTarget.validity.valid ? commitTodoCellEdit() : cancelTodoCellEdit()}
                              onKeyDown={handleTodoCellEditorKeyDown}
                              style={tableDateInputStyle}
                            />
                          ) : (
                            <button onClick={() => beginTodoCellEdit(group.todo, 'start_date')} style={tableCellButtonStyle}>
                              {displayedTodoBar && (listMode || shownDates.start_date) ? tableDate(displayedTodoBar.startDate) : shownDates.start_date ? tableDate(shownDates.start_date) : '-'}
                            </button>
                          )}
                          {editingTodoCell?.todoId === group.todo.id && editingTodoCell.field === 'due_date' ? (
                            <DateInput
                              draft
                              data-cell-due=""
                              dueFrom={group.todo.start_date ?? null}
                              autoFocus
                              value={editingTodoCell.value}
                              onDateChange={(value) => setEditingTodoCell((previous) => previous ? { ...previous, value } : previous)}
                              onBlur={(event) => event.currentTarget.validity.valid ? commitTodoCellEdit() : cancelTodoCellEdit()}
                              onKeyDown={handleTodoCellEditorKeyDown}
                              style={tableDateInputStyle}
                            />
                          ) : (
                            listMode ? (
                              <button onClick={() => beginTodoCellEdit(group.todo, 'due_date')} title="ToDoリストの期限（空にすると期限なし）" style={{ ...tableCellButtonStyle, color: listDue ? undefined : 'var(--indigo-300)' }}>
                                {listDue ? tableDate(listDue) : 'なし'}
                              </button>
                            ) : (
                              <button onClick={() => beginTodoCellEdit(group.todo, 'due_date')} style={tableCellButtonStyle}>
                                {shownDates.due_date ? tableDate(displayedTodoBar?.endDate ?? shownDates.due_date) : '-'}
                              </button>
                            )
                          )}
                          {editingTodoCell?.todoId === group.todo.id && editingTodoCell.field === 'progress' ? (
                            <ProgressCellInput
                              value={editingTodoCell.value}
                              initial={editingTodoCell.initial}
                              onValueChange={(value) => setEditingTodoCell((previous) => previous ? { ...previous, value } : previous)}
                              onBlur={() => commitTodoCellEdit()}
                              onKeyDown={handleTodoCellEditorKeyDown}
                            />
                          ) : (
                            listMode ? (
                              <span title={`ToDoリストは進捗率を使いません（項目は ${checklistText ?? 'なし'}）`} style={{ ...tableCellButtonStyle, cursor: 'default' }}>-</span>
                            ) : (
                            <button
                              onClick={() => beginTodoCellEdit(group.todo, 'progress')}
                              aria-label={`「${group.todo.title}」の進捗 ${progress}%。押すと数字で直せます`}
                              style={{ ...tableCellButtonStyle, position: 'relative' }}
                              title={showScheduleSignals && scheduleHealth ? scheduleHealth.label : undefined}
                            >
                              {showScheduleSignals && scheduleHealth && scheduleHealth.status !== 'onTrack' && (
                                <span style={{ ...statusDotStyle, background: scheduleHealth.accent }} />
                              )}
                              {progress}%
                              <span aria-hidden="true" style={{ position: 'absolute', left: 4, right: 4, bottom: 0, height: 3, borderRadius: 2, overflow: 'hidden', background: GANTT_LINE }}>
                                <span style={{ display: 'block', width: `${progress}%`, height: '100%', background: HEALTH_BAR_TONE.onTrack.border }} />
                              </span>
                            </button>
                            )
                          )}
                          {editingTodoCell?.todoId === group.todo.id && editingTodoCell.field === 'assignee_id' ? (
                            <select
                              autoFocus
                              value={editingTodoCell.value}
                              onPointerDown={() => { pickingByKeyRef.current = false }}
                              onChange={(event) => {
                                const edit = { ...editingTodoCell, value: event.target.value }
                                if (pickingByKeyRef.current) { setEditingTodoCell(edit); return }
                                commitTodoCellEdit(edit)
                                returnToCell(event.currentTarget)
                              }}
                              onBlur={() => commitTodoCellEdit()}
                              onKeyDown={handleTodoCellEditorKeyDown}
                              style={{ ...tableSelectStyle, width: '100%' }}
                            >
                              <option value="">未割り当て</option>
                              {group.todo.assignee_id && !assigneeOptions.some((user) => user.id === group.todo.assignee_id) && (
                                <option value={group.todo.assignee_id}>{group.todo.assignee_name ?? '現在の担当'}</option>
                              )}
                              {assigneeOptions.map((user) => (
                                <option key={user.id} value={user.id}>{user.display_name}</option>
                              ))}
                            </select>
                          ) : (
                            <button
                              onClick={() => beginTodoCellEdit(group.todo, 'assignee_id')}
                              style={tableCellButtonStyle}
                              title={[
                                group.todo.assignee_name ? `担当: ${group.todo.assignee_name}` : null,
                                (group.todo.co_assignees ?? []).length > 0 ? `サブ担当: ${(group.todo.co_assignees ?? []).map((coAssignee) => coAssignee.display_name).join('、')}` : null
                              ].filter(Boolean).join('\n') || undefined}
                            >
                              {group.todo.assignee_name && (
                                <span style={personMarkStyle(group.todo.assignee_color, 12)}>{personInitial(group.todo.assignee_name)}</span>
                              )}
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {group.todo.assignee_name ?? '-'}
                              </span>
                              {(group.todo.co_assignees ?? []).map((coAssignee) => (
                                <span key={coAssignee.user_id} style={personMarkStyle(coAssignee.color, 12)} title={`サブ担当: ${coAssignee.display_name}`}>
                                  {personInitial(coAssignee.display_name)}
                                </span>
                              ))}
                            </button>
                          )}
                        </div>
                      </div>

                      <div style={rowTimelineStyle(PARENT_ROW_HEIGHT, unitWidth, timelineWidth, nonWorkingBackground)} onPointerDown={beginPan}>
                        {displayedTodoBar && todoVisible && !todoOutsideRange && renderOffscreenArrow(displayedTodoBar, group.todo.title, barLeft, overdueTail ? overdueTail.left + overdueTail.width : barEnd, PARENT_ROW_HEIGHT)}
                        {baselineBar && baselineVisible && (
                          <div
                            data-gantt-baseline=""
                            style={{
                              position: 'absolute',
                              ...spanOf(baselineBar, 8),
                              top: (PARENT_ROW_HEIGHT - PARENT_BAR_HEIGHT) / 2 + 3,
                              height: 4,
                              borderRadius: 3,
                              background: 'color-mix(in srgb, var(--slate-400) 12.2%, transparent)',
                              border: '1px dashed var(--slate-400)',
                              boxSizing: 'border-box',
                              pointerEvents: 'none'
                            }}
                          />
                        )}
                        {overdueTail && (
                          <div
                            title={overdueTail.title}
                            style={{
                              position: 'absolute',
                              left: overdueTail.left,
                              top: (PARENT_ROW_HEIGHT - PARENT_BAR_HEIGHT) / 2 + 3,
                              width: overdueTail.width,
                              height: PARENT_BAR_HEIGHT - 6,
                              borderRadius: '0 4px 4px 0',
                              border: '1px dashed var(--red-500)',
                              borderLeft: 'none',
                              background: OVERDUE_HATCH,
                              boxSizing: 'border-box'
                            }}
                          />
                        )}
                        {displayedTodoBar && todoVisible && (
                          <div
                            ref={(node) => setDependencyTargetBarRef(group.todo.id, todoOutsideRange ? null : node)}
                            onClick={() => handleChartItemSelect(group.todo.id)}
                            title={barTooltip}
                            style={{ position: 'absolute', left: barLeft, top: (PARENT_ROW_HEIGHT - PARENT_BAR_HEIGHT) / 2, width: barWidth, height: PARENT_BAR_HEIGHT, borderRadius: 4, ...(listLine ? {} : { background: barTone.track, border: `1px ${todoOutsideRange || withoutDue ? 'dashed' : 'solid'} ${barTone.border}` }), boxSizing: 'border-box', zIndex: 2, opacity: group.todo.status === 'done' && !listLine ? 0.75 : 1, boxShadow: activeState ? '0 0 0 2px color-mix(in srgb, var(--blue-500) 28%, transparent)' : isDependencySource || isDependencyTarget ? '0 0 0 2px color-mix(in srgb, var(--sky-400) 42%, transparent)' : 'none', cursor: todoOutsideRange || !barEditable ? 'pointer' : 'grab' }}
                          >
                            {listLine ? (
                              // ToDoリストは予定のバーではない（ドラッグでも動かない）ので、細い線にして見分けられるようにする
                              <div aria-hidden="true" data-gantt-list-line="" style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 4, marginTop: -2, borderRadius: 2, background: `color-mix(in srgb, ${taskStateColor(group.todo.status, true)} 75%, transparent)`, pointerEvents: 'none' }} />
                            ) : (
                              // 塗りは内側で切り取る。バー自体は overflow を切らない（担当の丸と進捗を sticky で左端に留めるため）
                              <div style={{ position: 'absolute', inset: 0, borderRadius: 3, overflow: 'hidden', pointerEvents: 'none' }}>
                                <div style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: `${progress}%`, background: barTone.fill }} />
                              </div>
                            )}
                            <div
                              onPointerDown={(event) => {
                                if (event.button !== 0 || !barEditable || todoOutsideRange) return
                                beginInteraction('move', 'todo', group.todo.id, group.todo.id, displayedTodoBar.startDate, displayedTodoBar.endDate, event.clientX)
                              }}
                              style={{ position: 'absolute', left: gripWidth, right: gripWidth, top: 0, bottom: 0, display: 'flex', alignItems: 'center', justifyContent: todoOutsideRange ? 'center' : undefined, cursor: todoOutsideRange || !barEditable ? 'pointer' : 'grab', color: barTone.text, zIndex: 2 }}
                            >
                              {todoOutsideRange ? (
                                <span style={{ fontSize: 'var(--font-caption)', fontWeight: 800, whiteSpace: 'nowrap' }}>{todoOutsideRange === 'before' ? '← 期間前' : '期間後 →'}</span>
                              ) : (markInside || textInside) && (
                                // 開始日が画面の左外にあっても、見えている範囲の左端に出し続ける
                                <span style={{ position: 'sticky', left: leftTableWidth + 10, display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%', overflow: 'hidden', whiteSpace: 'nowrap', fontSize: 'var(--font-caption)', fontWeight: 700, textShadow: 'var(--bar-label-shadow)' }}>
                                  {markInside && assigneeMark}
                                  {textInside && barTitle && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{barTitle}</span>}
                                  {textInside && barNote && <span style={{ flexShrink: 0 }}>{barNote}</span>}
                                </span>
                              )}
                            </div>
                            {barEditable && !todoOutsideRange && (
                              <>
                                <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); beginInteraction('resizeStart', 'todo', group.todo.id, group.todo.id, displayedTodoBar.startDate, displayedTodoBar.endDate, event.clientX) }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: gripWidth, cursor: 'ew-resize', background: 'transparent', zIndex: 3 }} />
                                <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); beginInteraction('resizeEnd', 'todo', group.todo.id, group.todo.id, displayedTodoBar.startDate, displayedTodoBar.endDate, event.clientX) }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: gripWidth, cursor: 'ew-resize', background: 'transparent', zIndex: 3 }} />
                              </>
                            )}
                          </div>
                        )}
                        {original && (
                          <div data-previous-schedule="" aria-hidden="true" style={{
                            position: 'absolute', pointerEvents: 'none', zIndex: 3, border: '2px dashed var(--sky-400)',
                            left: original.left, width: original.width,
                            top: (PARENT_ROW_HEIGHT - PARENT_BAR_HEIGHT) / 2 - 2, height: PARENT_BAR_HEIGHT + 4, borderRadius: 5, boxSizing: 'border-box'
                          }} />
                        )}
                        {labelOutside && (
                          <span
                            aria-hidden="true"
                            style={{ position: 'absolute', left: parentLabelLeft, top: 0, height: PARENT_ROW_HEIGHT, display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-caption)', color: GANTT_TEXT, whiteSpace: 'nowrap', pointerEvents: 'none', zIndex: 2 }}
                          >
                            {showAssigneeMark && !markInside && assigneeMark}
                            {!textInside && barTitle && <span style={{ maxWidth: '32ch', overflow: 'hidden', textOverflow: 'ellipsis' }}>{barTitle}</span>}
                            {!textInside && barNote && <span style={{ color: GANTT_MUTED }}>{barNote}</span>}
                          </span>
                        )}
                        {discussionCount > 0 && displayedTodoBar && todoVisible && !todoOutsideRange && (
                          <button type="button" onPointerDown={e=>e.stopPropagation()} onClick={e=>{e.stopPropagation();setDiscussionTask(group.todo.id)}}
                            title={`要相談 ${discussionCount}件を開いて返信`} aria-label={`要相談 ${discussionCount}件を開いて返信`}
                            style={{ ...discussionBadgeStyle, cursor:'pointer',pointerEvents:'auto',position: 'absolute', left: discussionMarkerLeft, top: (PARENT_ROW_HEIGHT - 20) / 2, height: 20, padding: '0 6px', display: 'inline-flex', alignItems: 'center', gap: 3, background: 'var(--c-0b1220)', zIndex: 2 }}
                          >
                            <LineIcon name="comment" size="0.8125rem" />{discussionCount}
                          </button>
                        )}
                        {barEditable && !todoOutsideRange && dependencyGeometry && (
                          <>
                            {dependencyDrag && dependencyDrag.predecessorTodoId !== group.todo.id && (
                              <div
                                style={{
                                  position: 'absolute',
                                  left: dependencyGeometry.targetX - DEPENDENCY_TARGET_HANDLE_SIZE / 2,
                                  top: (PARENT_ROW_HEIGHT - DEPENDENCY_TARGET_HANDLE_SIZE) / 2,
                                  width: DEPENDENCY_TARGET_HANDLE_SIZE,
                                  height: DEPENDENCY_TARGET_HANDLE_SIZE,
                                  borderRadius: 999,
                                  border: `2px solid ${isDependencyTarget ? 'var(--sky-400)' : 'var(--slate-700)'}`,
                                  background: isDependencyTarget ? 'var(--sky-400)' : 'var(--c-0b1220)',
                                  boxShadow: isDependencyTarget ? '0 0 0 4px color-mix(in srgb, var(--sky-400) 18%, transparent)' : 'none',
                                  opacity: isDependencyTarget ? 1 : 0.35,
                                  pointerEvents: 'none',
                                  zIndex: 4
                                }}
                              />
                            )}
                            <div
                              ref={(node) => setDependencySourceHandleRef(group.todo.id, node)}
                              onClick={(event) => event.stopPropagation()}
                              onPointerDown={(event) => beginDependencyDrag(group.todo.id, event)}
                              title="ドラッグして依存関係を追加"
                              style={{
                                position: 'absolute',
                                left: dependencyGeometry.sourceX - DEPENDENCY_HANDLE_SIZE / 2,
                                top: (PARENT_ROW_HEIGHT - DEPENDENCY_HANDLE_SIZE) / 2,
                                width: DEPENDENCY_HANDLE_SIZE,
                                height: DEPENDENCY_HANDLE_SIZE,
                                borderRadius: 999,
                                border: `2px solid ${isDependencySource ? 'var(--sky-200)' : 'var(--slate-900)'}`,
                                background: isDependencySource ? 'var(--sky-400)' : 'var(--gantt-dependency)',
                                boxShadow: isDependencySource ? '0 0 0 4px color-mix(in srgb, var(--sky-400) 18%, transparent)' : 'none',
                                opacity: isDependencySource ? 1 : 0.5,
                                cursor: isTimelineEditable ? 'crosshair' : 'default',
                                zIndex: 4
                              }}
                            />
                          </>
                        )}
                      </div>
                    </div>

                    {showSubtasks && isExpanded && group.datedSubTasks.map(({ subTask, bar, undated }, subTaskIndex) => {
                      // ツリーの枝: 最後のサブタスク（追加欄が開いていないとき）は └、それ以外は ├
                      const isLastSubTask = subTaskIndex === group.datedSubTasks.length - 1 && addingSubTaskTodoId !== group.todo.id
                      const tone = subTaskTone(subTask, todayKey)
                      const isSubTaskReorderSource = draggingSubTaskId === subTask.id
                      const subTaskDropPosition = subTaskDropTarget?.id === subTask.id && !isSubTaskReorderSource ? subTaskDropTarget.position : null
                      const canReorderSubTask = group.datedSubTasks.length > 1
                      const subTaskProgress = clamp(Boolean(subTask.done) ? 100 : subTask.progress ?? 0, 0, 100)
                      const baselineBar = showBaseline ? baselineSnapshot?.subTasks[subTask.id] ?? null : null
                      const subTaskActiveState = interaction?.targetType === 'subtask' && interaction.targetId === subTask.id ? interaction : null
                      const movedDates = (preview?.children.get(subTask.id) ?? settled.children.get(subTask.id))?.after
                      const displayedBar = subTaskActiveState
                        ? normalizeBar(subTaskActiveState.previewStartDate, subTaskActiveState.previewEndDate)
                        : previewBar(movedDates) ?? bar
                      const subTaskDates = subTaskActiveState?.moved ? subTaskDragDates(subTaskActiveState) : movedDates ?? subTask
                      const subTaskOutsideRange = outOfRangeDirection(displayedBar, timelineStart, axisEnd)
                      const subTaskSpan = spanOf(displayedBar, 6)
                      const subTaskBarWidth = subTaskOutsideRange ? 68 : subTaskSpan.width
                      const subTaskGripWidth = Math.min(7, Math.floor(subTaskBarWidth / 4))
                      const subTaskBarLeft = subTaskOutsideRange === 'after'
                        ? Math.max(timelineWidth - subTaskBarWidth - 6, 6)
                        : subTaskOutsideRange === 'before'
                          ? 6
                          : subTaskSpan.left
                      // 名前が入る長さか（全角は約1文字10px、半角は約6px として見積もる）
                      const subTaskOverdue = !subTask.done && subTaskTone(subTask, todayKey).statusLabel === '期限超過'
                      const subTaskLabelWidth = Array.from(`${subTaskProgress}% ${subTask.title}`).reduce((sum, char) => sum + (char.charCodeAt(0) < 0x2000 ? 6 : 10), 0) + 16
                      const subTaskLabelOutside = !undated && showBarNames && !subTaskOutsideRange && unitWidth >= UNIT_WIDTH[timeScale].normal && subTaskBarWidth < subTaskLabelWidth
                      // 名前を出さないときは、進捗と期限超過の印だけ（入らない短いバーでは右の外に出す）
                      const subTaskNote = [subTaskOverdue ? '⚠' : null, subTaskProgress > 0 && subTaskProgress < 100 ? `${subTaskProgress}%` : null].filter(Boolean).join(' ')
                      const subTaskNoteOutside = !undated && !showBarNames && !subTaskOutsideRange && subTaskNote !== '' && subTaskBarWidth < barTextWidth(subTaskNote) * Math.max(1, textScale) + 14
                      const baselineVisible = baselineBar
                        ? intersectsRange(baselineBar.startDate, baselineBar.endDate, timelineStart, axisEnd)
                        : false
                      return (
                        <div
                          key={subTask.id}
                          className="tarbo-gantt-row"
                          data-gantt-subtask-of={group.todo.id}
                          onFocus={(event) => {
                            const column = cellColumnOf(event.target)
                            lastCell.current = column > 0 ? {
                              row: event.currentTarget, id: group.todo.id, index: chartGroups.indexOf(group), column, sub: subTaskIndex
                            } : null
                          }}
                          onBlur={(event) => { if (event.relatedTarget) lastCell.current = null }}
                          onDragOver={(event) => handleSubTaskReorderDragOver(subTask.id, event)}
                          onDrop={(event) => void handleSubTaskReorderDrop(subTask.id, event)}
                          onDragEnd={() => {
                            setDraggingSubTaskId(null)
                            setSubTaskDropTarget(null)
                          }}
                          style={{
                            display: 'flex',
                            minHeight: SUBTASK_ROW_HEIGHT,
                            borderTop: `1px solid ${SUBTASK_DIVIDER_COLOR}`,
                            opacity: isSubTaskReorderSource ? 0.5 : 1
                          }}
                        >
                          {subTaskDropPosition && <div aria-hidden="true" style={subTaskDropLineStyle(subTaskDropPosition)} />}
                          <div style={{ position: 'sticky', left: 0, zIndex: 5, width: leftTableWidth, minWidth: leftTableWidth, boxSizing: 'border-box', background: GANTT_SURFACE, borderRight: '1px solid var(--slate-800)', borderLeft: `3px solid ${sectionStripeColor}`, padding: '0 8px 0 21px' }}>
                            {canReorderSubTask && (
                              // 左の余白に置き、行にマウスを乗せたときだけ出す（タスク名の位置は動かさない）。並べ替えモード中は常に出す
                              <div
                                className="tarbo-gantt-subtask-grip"
                                role="button"
                                tabIndex={reorderPending ? -1 : 0}
                                aria-disabled={reorderPending}
                                aria-label={`「${subTask.title}」を並べ替え`}
                                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                title="ドラッグして同じタスクの中で並べ替え（Alt+↑↓ でも動かせます）"
                                draggable={!reorderPending}
                                onDragStart={(event) => handleSubTaskReorderDragStart(subTask.id, event)}
                                onKeyDown={(event) => { if (!reorderPending) handleSubTaskReorderKeyDown(subTask, event) }}
                                style={{
                                  ...subTaskGripStyle(reorderPending, isSubTaskReorderSource),
                                  ...(isReorderMode || isSubTaskReorderSource ? { opacity: 1 } : {})
                                }}
                              >
                                ⠿
                              </div>
                            )}
                            <div {...leftGridAttributes} style={{ ...leftSubRowGridStyle, gridTemplateColumns: leftGridTemplate }}>
                              <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 5 }}>
                                {editingSubTaskCell?.subTaskId === subTask.id && editingSubTaskCell.field === 'title' ? (
                                  <input
                                    autoFocus
                                    value={editingSubTaskCell.value}
                                    onChange={(event) => setEditingSubTaskCell((previous) => previous ? { ...previous, value: event.target.value } : previous)}
                                    onBlur={() => commitSubTaskCellEdit()}
                                    onKeyDown={handleSubTaskCellEditorKeyDown}
                                    style={{ ...tableInputStyle, width: '100%' }}
                                  />
                                ) : (
                                <>
                                <span aria-hidden="true" style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)', flexShrink: 0, width: 12, textAlign: 'center' }}>
                                  {isLastSubTask ? '└' : '├'}
                                </span>
                                {subTask.status === 'on_hold' && <span role="img" aria-label="保留中" title="保留中のサブタスク" style={{ display: 'inline-flex', flexShrink: 0 }}><TaskStateIcon decorative status="on_hold" /></span>}
                                <button
                                  onClick={() => beginSubTaskCellEdit(subTask, 'title')}
                                  title={subTask.title}
                                  style={{
                                    ...tableTitleButtonStyle,
                                    color: tone.text,
                                    cursor: 'text',
                                    fontSize: 'var(--font-caption)',
                                    fontWeight: 400,
                                    textDecoration: Boolean(subTask.done) ? 'line-through' : 'none'
                                  }}
                                >
                                  {subTask.title}
                                </button>
                                <StepButton store={stepStore} todo={group.todo} sub={subTask.id} childrenList={subTasks} viewer={currentUserId} compact />
                                </>
                              )}
                              </div>
                              {editingSubTaskCell?.subTaskId === subTask.id && editingSubTaskCell.field === 'start_date' ? (
                                <DateInput
                                  draft
                                  autoFocus
                                  value={editingSubTaskCell.value}
                                  onDateChange={(value) => setEditingSubTaskCell((previous) => previous ? { ...previous, value } : previous)}
                                  onBlur={(event) => event.currentTarget.validity.valid ? commitSubTaskCellEdit() : cancelSubTaskCellEdit()}
                                  onKeyDown={handleSubTaskCellEditorKeyDown}
                                  style={tableDateInputStyle}
                                />
                              ) : (
                                <button onClick={() => beginSubTaskCellEdit(subTask, 'start_date')} style={{ ...tableCellButtonStyle, ...subTableCellStyle }}>
                                  {undated || !subTaskDates.start_date ? '-' : tableDate(displayedBar.startDate)}
                                </button>
                              )}
                              {editingSubTaskCell?.subTaskId === subTask.id && editingSubTaskCell.field === 'due_date' ? (
                                <DateInput
                                  draft
                                  data-cell-due=""
                                  dueFrom={subTask.start_date ?? null}
                                  autoFocus
                                  value={editingSubTaskCell.value}
                                  onDateChange={(value) => setEditingSubTaskCell((previous) => previous ? { ...previous, value } : previous)}
                                  onBlur={(event) => event.currentTarget.validity.valid ? commitSubTaskCellEdit() : cancelSubTaskCellEdit()}
                                  onKeyDown={handleSubTaskCellEditorKeyDown}
                                  style={tableDateInputStyle}
                                />
                              ) : (
                                <button onClick={() => beginSubTaskCellEdit(subTask, 'due_date')} style={{ ...tableCellButtonStyle, ...subTableCellStyle }}>
                                  {undated || !subTaskDates.due_date ? '-' : tableDate(displayedBar.endDate)}
                                </button>
                              )}
                              {editingSubTaskCell?.subTaskId === subTask.id && editingSubTaskCell.field === 'progress' ? (
                                <ProgressCellInput
                                  value={editingSubTaskCell.value}
                                  initial={editingSubTaskCell.initial}
                                  onValueChange={(value) => setEditingSubTaskCell((previous) => previous ? { ...previous, value } : previous)}
                                  onBlur={() => commitSubTaskCellEdit()}
                                  onKeyDown={handleSubTaskCellEditorKeyDown}
                                />
                              ) : (
                                <button onClick={() => beginSubTaskCellEdit(subTask, 'progress')} style={{ ...tableCellButtonStyle, ...subTableCellStyle }} title={`${tone.statusLabel}: ${subTaskProgress}%`}>
                                  <span style={{ ...statusDotStyle, background: subTaskProgress >= 100 ? 'var(--green-300)' : tone.border }} />
                                  {subTaskProgress}%
                                </button>
                              )}
                              {editingSubTaskCell?.subTaskId === subTask.id && editingSubTaskCell.field === 'assignee_id' ? (
                                <select
                                  autoFocus
                                  value={editingSubTaskCell.value}
                                  onPointerDown={() => { pickingByKeyRef.current = false }}
                                  onChange={(event) => {
                                    const edit = { ...editingSubTaskCell, value: event.target.value }
                                    if (pickingByKeyRef.current) { setEditingSubTaskCell(edit); return }
                                    commitSubTaskCellEdit(edit)
                                    returnToCell(event.currentTarget)
                                  }}
                                  onBlur={() => commitSubTaskCellEdit()}
                                  onKeyDown={handleSubTaskCellEditorKeyDown}
                                  style={{ ...tableSelectStyle, width: '100%' }}
                                >
                                  <option value="">未割り当て</option>
                                  {subTask.assignee_id && !assigneeOptions.some((user) => user.id === subTask.assignee_id) && (
                                    <option value={subTask.assignee_id}>{subTask.assignee_name ?? '現在の担当'}</option>
                                  )}
                                  {assigneeOptions.map((user) => (
                                    <option key={user.id} value={user.id}>{user.display_name}</option>
                                  ))}
                                </select>
                              ) : (
                                <button
                                  onClick={() => beginSubTaskCellEdit(subTask, 'assignee_id')}
                                  style={{ ...tableCellButtonStyle, ...subTableCellStyle }}
                                  title={subTask.assignee_name ? `担当: ${subTask.assignee_name}` : undefined}
                                >
                                  {subTask.assignee_name ? (
                                    <>
                                      <span style={personMarkStyle(subTask.assignee_color, 12)}>{personInitial(subTask.assignee_name)}</span>
                                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subTask.assignee_name}</span>
                                    </>
                                  ) : '-'}
                                </button>
                              )}
                            </div>
                          </div>

                          <div style={rowTimelineStyle(SUBTASK_ROW_HEIGHT, unitWidth, timelineWidth, nonWorkingBackground)} onPointerDown={beginPan}>
                            {!undated && !subTaskOutsideRange && renderOffscreenArrow(displayedBar, subTask.title, subTaskBarLeft, subTaskBarLeft + subTaskBarWidth, SUBTASK_ROW_HEIGHT)}
                            {baselineBar && baselineVisible && (
                              <div
                                style={{
                                  position: 'absolute',
                                  ...spanOf(baselineBar, 9),
                                  top: (SUBTASK_ROW_HEIGHT - SUBTASK_BAR_HEIGHT) / 2 + 3,
                                  height: 3,
                                  borderRadius: 3,
                                  background: 'color-mix(in srgb, var(--slate-400) 10.2%, transparent)',
                                  border: '1px dashed var(--slate-400)',
                                  boxSizing: 'border-box',
                                  pointerEvents: 'none'
                                }}
                              />
                            )}
                            <div onClick={() => handleChartItemSelect(group.todo.id)} title={`${subTaskOutsideRange ? `${subTaskOutsideRange === 'before' ? '期間前' : '期間後'}: ` : ''}${!subTask.done && tone.statusLabel === '期限超過' ? '期限超過: ' : ''}${subTask.title} ${subTaskProgress}% (${displayedBar.startDate}${displayedBar.startDate === displayedBar.endDate ? '' : ` - ${displayedBar.endDate}`})`} style={{ position: 'absolute', left: subTaskBarLeft, top: (SUBTASK_ROW_HEIGHT - SUBTASK_BAR_HEIGHT) / 2, width: subTaskBarWidth, height: SUBTASK_BAR_HEIGHT, borderRadius: 3, background: tone.background, border: `1px ${subTaskOutsideRange ? 'dashed' : tone.borderStyle} ${tone.border}`, boxSizing: 'border-box', display: undated ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', color: tone.text, cursor: subTaskOutsideRange || !isTimelineEditable ? 'pointer' : 'grab', boxShadow: subTaskActiveState ? '0 0 0 2px color-mix(in srgb, var(--blue-500) 22%, transparent)' : Boolean(subTask.done) ? '0 0 0 1px color-mix(in srgb, var(--green-300) 18%, transparent) inset' : 'none' }}>
                              {/* 塗りは内側で切り取る。バー自体は overflow を切らない（名前を sticky で左端に留めるため） */}
                              <div style={{ position: 'absolute', inset: 0, borderRadius: 2, overflow: 'hidden', pointerEvents: 'none' }}>
                                <div
                                  style={{
                                    position: 'absolute',
                                    top: 0,
                                    bottom: 0,
                                    left: 0,
                                    width: `${subTaskProgress}%`,
                                    background: Boolean(subTask.done)
                                      ? 'linear-gradient(90deg, var(--gantt-sub-done-from), var(--gantt-sub-done-to))'
                                      : subTaskOverdue ? 'var(--gantt-fill-red)' : 'var(--gantt-fill-blue)'
                                  }}
                                />
                              </div>
                              <div
                                onPointerDown={(event) => {
                                  if (event.button !== 0 || !isTimelineEditable || subTaskOutsideRange) return
                                  beginInteraction('move', 'subtask', subTask.id, group.todo.id, displayedBar.startDate, displayedBar.endDate, event.clientX)
                                }}
                                style={{ position: 'absolute', left: Math.min(4, subTaskGripWidth), right: Math.min(4, subTaskGripWidth), top: 0, bottom: 0, display: 'flex', alignItems: 'center', justifyContent: subTaskOutsideRange ? 'center' : 'flex-start', cursor: subTaskOutsideRange || !isTimelineEditable ? 'pointer' : 'grab', zIndex: 2 }}
                              >
                                <span style={{ position: subTaskOutsideRange ? undefined : 'sticky', left: leftTableWidth + 10, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 'var(--font-caption)', fontWeight: 700, padding: '0 2px', whiteSpace: 'nowrap', textShadow: 'var(--bar-label-shadow)', textDecoration: Boolean(subTask.done) && showBarNames && !subTaskOutsideRange ? 'line-through' : 'none' }}>
                                  {subTaskOutsideRange
                                    ? subTaskOutsideRange === 'before' ? '← 期間前' : '期間後 →'
                                    : !showBarNames ? (subTaskNoteOutside ? null : subTaskNote)
                                    : subTaskLabelOutside
                                      ? `${subTaskOverdue ? '⚠ ' : ''}${subTaskProgress}%`
                                      : <>{subTaskOverdue ? '⚠ ' : ''}{Boolean(subTask.done) && unitWidth >= UNIT_WIDTH[timeScale].normal ? '完了 ' : ''}{unitWidth >= UNIT_WIDTH[timeScale].normal ? `${subTaskProgress}% ${subTask.title}` : barStartLabel(displayedBar.startDate, timeScale)}</>}
                                </span>
                              </div>
                              {isTimelineEditable && !subTaskOutsideRange && (
                                <>
                                  <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); beginInteraction('resizeStart', 'subtask', subTask.id, group.todo.id, displayedBar.startDate, displayedBar.endDate, event.clientX) }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: subTaskGripWidth, cursor: 'ew-resize', background: 'transparent', zIndex: 3 }} />
                                  <div onClick={(event) => event.stopPropagation()} onPointerDown={(event) => { if (event.button !== 0) return; event.stopPropagation(); beginInteraction('resizeEnd', 'subtask', subTask.id, group.todo.id, displayedBar.startDate, displayedBar.endDate, event.clientX) }} style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: subTaskGripWidth, cursor: 'ew-resize', background: 'transparent', zIndex: 3 }} />
                                </>
                              )}
                            </div>
                            {/* バーが短くて文字が入らないときは、バーの右の外に出す（「⚠ 0...」で切れて読めなかったため） */}
                            {(subTaskLabelOutside || subTaskNoteOutside) && (
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  left: subTaskBarLeft + subTaskBarWidth + 6,
                                  top: 0,
                                  height: SUBTASK_ROW_HEIGHT,
                                  display: 'flex',
                                  alignItems: 'center',
                                  fontSize: 'var(--font-caption)',
                                  fontWeight: 700,
                                  color: subTaskOverdue ? 'var(--red-300)' : GANTT_TEXT,
                                  whiteSpace: 'nowrap',
                                  pointerEvents: 'none',
                                  textDecoration: Boolean(subTask.done) ? 'line-through' : 'none'
                                }}
                              >
                                {subTaskNoteOutside ? subTaskNote : <>{subTaskOverdue ? '期限超過 ' : ''}{Boolean(subTask.done) ? '完了 ' : ''}{subTask.title}</>}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {addingSubTaskTodoId === group.todo.id && (() => {
                      const draftBar = getDraftSubTaskBar(newSubTaskDraft)
                      const draftVisible = draftBar
                        ? intersectsRange(draftBar.startDate, draftBar.endDate, timelineStart, axisEnd)
                        : false
                      return (
                        <div data-gantt-add="" style={{ display: 'flex', minHeight: SUBTASK_ADD_ROW_HEIGHT, borderTop: `1px solid ${GANTT_LINE}` }}>
                          <div
                            style={{
                              position: 'sticky',
                              left: 0,
                              zIndex: 5,
                              width: leftTableWidth,
                              minWidth: leftTableWidth,
                              boxSizing: 'border-box',
                              background: GANTT_SURFACE,
                              borderRight: `1px solid ${GANTT_LINE}`,
                              borderLeft: `3px solid ${sectionStripeColor}`,
                              padding: '4px 8px'
                            }}
                          >
                            <div
                              className="gantt-add-fields"
                              aria-busy={creatingSubTask}
                              onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !(event.target instanceof HTMLInputElement)) return
                                if (event.key === 'Escape') {
                                  event.preventDefault()
                                  event.stopPropagation()
                                  cancelAddSubTask()
                                } else if (event.key === 'Enter') {
                                  event.preventDefault()
                                  if (!event.repeat) commitNewSubTask()
                                }
                              }}
                            >
                              <input
                                ref={addTitleRef}
                                aria-label="追加するサブタスク名"
                                title="Enterで続けて追加・Escで閉じる"
                                value={newSubTaskDraft.title}
                                onChange={(event) => setNewSubTaskDraft((previous) => ({ ...previous, title: event.target.value }))}
                                placeholder="サブタスク名"
                                style={{ ...tableInputStyle, height: 28, fontSize: 'var(--font-note)' }}
                              />
                              <DateInput
                                draft
                                aria-label="追加するサブタスクの開始日"
                                value={newSubTaskDraft.startDate}
                                onDateChange={(startDate) => setNewSubTaskDraft((previous) => ({ ...previous, startDate }))}
                                style={{ ...tableInputStyle, height: 27 }}
                              />
                              <DateInput
                                draft
                                dueFrom={newSubTaskDraft.startDate}
                                aria-label="追加するサブタスクの期限"
                                value={newSubTaskDraft.dueDate}
                                onDateChange={(dueDate) => setNewSubTaskDraft((previous) => ({ ...previous, dueDate }))}
                                style={{ ...tableInputStyle, height: 27 }}
                              />
                              <button
                                onClick={commitNewSubTask} disabled={!newSubTaskDraft.title.trim()}
                                aria-label="このサブタスクを追加" title="追加（Enter）"
                              ><LineIcon name="plus" /></button>
                              <button
                                onClick={cancelAddSubTask} disabled={creatingSubTask || failures.length > 0}
                                aria-label="サブタスクの追加を閉じる" title="閉じる（Esc）"
                              ><LineIcon name="close" /></button>
                            </div>
                          </div>
                          <div style={rowTimelineStyle(SUBTASK_ADD_ROW_HEIGHT, unitWidth, timelineWidth, nonWorkingBackground)} onPointerDown={beginPan}>
                            {draftBar && draftVisible && (
                              <div
                                style={{
                                  position: 'absolute',
                                  ...spanOf(draftBar, 6),
                                  top: (SUBTASK_ADD_ROW_HEIGHT - SUBTASK_BAR_HEIGHT) / 2,
                                  height: SUBTASK_BAR_HEIGHT,
                                  borderRadius: 999,
                                  background: 'linear-gradient(90deg, var(--green-500), var(--emerald-500))',
                                  border: '1px solid var(--emerald-400)',
                                  color: 'var(--on-fill-emerald-50)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 'var(--font-caption)',
                                  fontWeight: 800,
                                  opacity: 0.82,
                                  overflow: 'hidden'
                                }}
                              >
                                {newSubTaskDraft.title.trim() || '新規'}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                )
                    })}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 日付のないタスクが0件のときは1行だけにして、チャートの高さを取らない */}
      {showUnscheduled && unscheduledGroups.length === 0 && !loading && !dataLoading && (
        <div ref={unscheduledSectionRef} style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', padding: '2px 4px' }}>
          未配置タスク（日付なし）はありません。開始日も期限もないタスクは、ここに並びます。
        </div>
      )}
      {showUnscheduled && unscheduledGroups.length > 0 && (
        <div ref={unscheduledSectionRef} style={{ background: 'var(--gray-900)', border: '1px solid var(--gray-800)', borderRadius: 16, padding: unscheduledOpen ? 16 : '8px 16px', scrollMarginTop: 8, flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              aria-expanded={unscheduledOpen}
              aria-controls="gantt-unscheduled-list"
              onClick={() => toggleUnscheduledOpen(!unscheduledOpen)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: 'transparent', border: 'none', padding: '4px 2px', cursor: 'pointer', fontSize: 'var(--font-control)', color: 'var(--slate-50)', fontWeight: 700 }}
            >
              <span aria-hidden="true" style={{ display: 'inline-block', width: 12, color: 'var(--slate-400)', transform: unscheduledOpen ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>▶</span>
              未配置タスク（日付なし） {unscheduledGroups.length}件
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 600 }}>{unscheduledOpen ? '畳む' : '開く'}</span>
            </button>
            {/* 畳んでいるときは説明を出さない（狭い窓で2行になり、チャートの高さを取っていた） */}
            {unscheduledOpen && <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)' }}>開始日も期限もないタスクです。「今日に配置」を押すか、詳細で日程を入れるとチャートに出ます。</div>}
          </div>

          {!unscheduledOpen ? null : (
            <div id="gantt-unscheduled-list" style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              {unscheduledGroups.map((group) => (
                <div key={group.todo.id} style={{ background: 'var(--slate-900)', border: '1px solid var(--slate-800)', borderRadius: 12, padding: '12px 13px' }}>
                  <button onClick={() => onSelectTodo(group.todo.id)} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'transparent', border: 'none', padding: 0, color: 'var(--slate-200)', cursor: 'pointer', fontSize: 'var(--font-note)', fontWeight: 700, textAlign: 'left' }}>
                    <TaskStateIcon status={group.todo.status} progress={group.todo.progress} list={Boolean(group.todo.list_mode)} />
                    <span>{group.todo.title}</span>
                  </button>
                  <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
                    {group.todo.priority >= 4 && (
                      <span style={{ color: group.todo.priority === 5 ? GANTT_TEXT : undefined, fontWeight: 700 }}>優先度 {group.todo.priority === 5 ? '最高' : '高'}</span>
                    )}
                    {group.todo.status === 'on_hold' && <span style={{ color: 'var(--purple-300)' }}>保留中</span>}
                    <span>進捗 {group.todo.progress}%</span>
                    {group.subTaskCount > 0 && <span>サブタスク {group.subTaskCount}件</span>}
                    {group.todo.category_name && <span style={{ color: dataInk(group.todo.category_color ?? 'var(--indigo-300)') }}>{group.todo.category_name}</span>}
                    {group.todo.assignee_name && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: dataInk(group.todo.assignee_color ?? 'var(--slate-400)') }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: group.todo.assignee_color ?? 'var(--slate-500)' }} />
                        {group.todo.assignee_name}
                      </span>
                    )}
                  </div>
                  <button onClick={() => trackMove(placeToday(group.todo))} style={{ marginTop: 10, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--blue-600)', background: 'var(--blue-950)', color: 'var(--blue-100)', cursor: 'pointer', fontSize: 'var(--font-caption)', fontWeight: 700 }}>今日に配置</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  padding: '8px 10px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 8,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-note)',
  outline: 'none'
}

const controlLabelStyle: React.CSSProperties = {
  fontSize: 'var(--font-caption)',
  color: 'var(--slate-400)'
}

const toggleLabelStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  color: 'var(--slate-300)',
  fontSize: 'var(--font-control)',
  cursor: 'pointer'
}

const leftHeaderGridStyle: React.CSSProperties = {
  height: 31,
  display: 'grid',
  alignItems: 'center',
  gap: 8,
  color: 'var(--slate-400)',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  textTransform: 'uppercase'
}

const leftRowGridStyle: React.CSSProperties = {
  height: PARENT_ROW_HEIGHT,
  display: 'grid',
  alignItems: 'center',
  gap: 8,
  minWidth: 0
}

const leftSubRowGridStyle: React.CSSProperties = {
  height: SUBTASK_ROW_HEIGHT,
  display: 'grid',
  alignItems: 'center',
  gap: 8,
  minWidth: 0
}

const leftHeaderCellStyle: React.CSSProperties = {
  position: 'relative',
  minWidth: 0,
  height: '100%',
  display: 'flex',
  alignItems: 'center'
}

const leftHeaderLabelStyle: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

const tableTitleButtonStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  color: 'var(--slate-50)',
  fontSize: 'var(--font-control)',
  fontWeight: 700,
  textAlign: 'left',
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

const tableCellStyle: React.CSSProperties = {
  minWidth: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  overflow: 'hidden',
  color: 'var(--slate-300)',
  fontSize: 'var(--font-caption)',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap'
}

const tableCellButtonStyle: React.CSSProperties = {
  ...tableCellStyle,
  width: '100%',
  border: '1px solid transparent',
  borderRadius: 4,
  background: 'transparent',
  padding: '2px 3px',
  cursor: 'text',
  textAlign: 'left'
}

const tableInputStyle: React.CSSProperties = {
  height: 24,
  minWidth: 0,
  border: '1px solid var(--blue-500)',
  borderRadius: 4,
  background: 'var(--slate-950)',
  color: 'var(--slate-200)',
  padding: '2px 5px',
  fontSize: 'var(--font-caption)',
  fontVariantNumeric: 'tabular-nums',
  outline: 'none',
  boxSizing: 'border-box'
}

/** 日付の列は年月日より狭いので、入れているあいだだけ右へはみ出して全部見せる */
const tableDateInputStyle: React.CSSProperties = {
  ...tableInputStyle,
  width: 'max-content',
  minWidth: '100%',
  position: 'relative',
  zIndex: 1
}

const tableSelectStyle: React.CSSProperties = {
  ...tableInputStyle,
  cursor: 'pointer'
}

const subTableCellStyle: React.CSSProperties = {
  ...tableCellStyle,
  color: 'var(--slate-400)',
  fontSize: 'var(--font-caption)'
}

const statusDotStyle: React.CSSProperties = {
  width: 7,
  height: 7,
  borderRadius: '50%',
  flexShrink: 0
}

const categoryCountBadgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 22,
  height: 20,
  padding: '0 7px',
  borderRadius: 999,
  color: GANTT_MUTED,
  fontSize: 'var(--font-caption)',
  fontWeight: 800,
  lineHeight: 1
}

function categoryCollapseButtonStyle(collapsed: boolean): React.CSSProperties {
  return {
    width: 24,
    height: 24,
    borderRadius: 6,
    border: 'none',
    background: 'transparent',
    color: GANTT_MUTED,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
    transition: 'transform 120ms ease, color 120ms ease',
    flexShrink: 0,
    fontSize: 'var(--font-caption)',
    lineHeight: 1
  }
}

const headerActionButtonStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 6,
  border: '1px solid var(--slate-700)',
  background: 'transparent',
  color: 'var(--slate-200)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700
}

const dependencyListStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  maxHeight: 180,
  overflow: 'auto',
  padding: 10,
  borderRadius: 12,
  border: '1px solid var(--gray-800)',
  background: 'var(--slate-900)'
}

const dependencyRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '8px 10px',
  borderRadius: 10,
  background: 'var(--gray-900)',
  border: '1px solid var(--slate-800)'
}

const dependencyDeleteButtonStyle: React.CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--red-900)',
  background: 'var(--red-950)',
  color: 'var(--red-200)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  flexShrink: 0
}

const dependencyLagBadgeStyle: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: 999,
  border: '1px solid var(--slate-700)',
  background: 'var(--c-0b1220)',
  color: 'var(--slate-300)',
  fontSize: 'var(--font-caption)',
  fontWeight: 700
}

const dependencyLagButtonStyle: React.CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--slate-700)',
  background: 'var(--gray-900)',
  color: 'var(--slate-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  flexShrink: 0
}

const collapsedSummaryChipStyle: React.CSSProperties = {
  padding: '4px 8px',
  borderRadius: 5,
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  color: 'var(--slate-300)',
  fontSize: 'var(--font-caption)',
  fontWeight: 600
}

function healthSummaryChipStyle(background: string, border: string, text: string): React.CSSProperties {
  return {
    ...collapsedSummaryChipStyle,
    background,
    border: `1px solid ${border}`,
    color: text
  }
}

function SettingsGroup({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <details>
      <summary>{title}</summary>
      <div style={settingsSectionStyle}>{children}</div>
    </details>
  )
}

const settingsSectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8
}

const centerEmptyStyle: React.CSSProperties = {
  height: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--text-subtle)',
  padding: 24,
  textAlign: 'center'
}

const secondaryActionChipStyle: React.CSSProperties = {
  padding: '7px 10px',
  borderRadius: 999,
  border: '1px solid var(--slate-600)',
  background: 'var(--slate-900)',
  color: 'var(--slate-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 700
}

function legendItemStyle(): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 'var(--font-caption)',
    color: 'var(--slate-400)',
    whiteSpace: 'nowrap'
  }
}

function chipStyle(active: boolean): React.CSSProperties {
  return {
    padding: '7px 10px',
    borderRadius: 999,
    border: `1px solid ${active ? 'var(--blue-500)' : 'var(--slate-700)'}`,
    background: active ? 'var(--blue-700)' : 'var(--gray-900)',
    color: active ? 'var(--on-fill-blue-50)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-control)',
    fontWeight: 700
  }
}

function expandToggleButtonStyle(active: boolean, expanded: boolean): React.CSSProperties {
  return {
    width: 'clamp(24px, 1.5rem, 32px)',
    height: 'clamp(24px, 1.5rem, 32px)',
    borderRadius: 4,
    border: 'none',
    background: 'transparent',
    color: active ? (expanded ? 'var(--blue-200)' : 'var(--slate-400)') : 'var(--slate-700)',
    cursor: active ? 'pointer' : 'default',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    fontSize: 'var(--font-caption)'
  }
}

// サブタスクのつかみ。行の左の余白（21px）に重ねる
function subTaskGripStyle(disabled: boolean, dragging: boolean): React.CSSProperties {
  return {
    position: 'absolute',
    left: 2,
    top: '50%',
    transform: 'translateY(-50%)',
    width: 16,
    height: 20,
    borderRadius: 4,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    // ふだんの色とマウスを乗せたときの色は CSS（.tarbo-gantt-subtask-grip）で決める
    ...(dragging ? { background: 'var(--sky-950)', color: 'var(--sky-100)' } : {}),
    fontSize: 'var(--font-control)',
    lineHeight: 1,
    userSelect: 'none',
    cursor: disabled ? 'not-allowed' : 'grab'
  }
}

// サブタスクを落とす位置を示す線（相手の行の上端か下端）
function subTaskDropLineStyle(position: DropPosition): React.CSSProperties {
  return {
    position: 'absolute',
    left: 0,
    right: 0,
    [position === 'before' ? 'top' : 'bottom']: -1,
    height: 2,
    background: 'var(--sky-400)',
    boxShadow: '0 0 0 1px color-mix(in srgb, var(--sky-400) 30%, transparent)',
    pointerEvents: 'none',
    zIndex: 5
  }
}

function reorderHandleStyle(disabled: boolean, dragging: boolean): React.CSSProperties {
  return {
    width: 18,
    height: 18,
    borderRadius: 4,
    border: `1px solid ${dragging ? 'var(--sky-400)' : 'var(--slate-700)'}`,
    background: dragging ? 'var(--sky-950)' : 'var(--gray-900)',
    color: dragging ? 'var(--sky-100)' : 'var(--slate-400)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 'var(--font-caption)',
    lineHeight: 1,
    letterSpacing: '-0.1em',
    userSelect: 'none',
    cursor: disabled ? 'not-allowed' : 'grab',
    flexShrink: 0,
    opacity: disabled ? 0.5 : 1
  }
}

// 渡すものが変わらない限り、App の描き直し（タスクの選択など）ではガントを描き直さない。
// 全行（数百行）を描き直すと、タスクを選ぶたびに 100ms 以上かかっていた
export const GanttView = React.memo(GanttViewContent)
