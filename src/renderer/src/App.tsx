import { timerStopNotice } from './lib/workLog'
import { shiftTimeKey, type PlanMove } from '../../../server/src/shared/plan-time'
import type { Step } from '../../../server/src/shared/steps'
import type { UpdateCategoryInput } from '../../../server/src/shared/category-update'
import { useUnloadGuard } from './hooks/useUnloadGuard'
import { isStepsCancelled, withSteps } from './lib/stepCompletion'
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { AddDailyPlanItemOptions, Category, CreateSubTaskInput, CreateTodoInput, DailyPlanItem, PublicUser, SubTask, SubTaskStatus, Todo, UpdateDailyPlanItemInput, UpdateSubTaskInput, UpdateTodoInput, UserNotification } from './types'
import { useTimer } from './hooks/useTimer'
import { useTimerActions } from './hooks/useTimerActions'
import { WorkLogEditor } from './components/WorkLogEditor'
import { useProgressUnseenCount } from './hooks/useProgressUnseenCount'
import { useTodayKey } from './hooks/useTodayKey'
import { Toolbar } from './components/Toolbar'
import { CategoryList } from './components/CategoryList'
import { TodoList } from './components/TodoList'
import { TaskSidePanel } from './components/TaskSidePanel'
import { TaskLinkProvider } from './components/TaskLink'
import { TodoDetail } from './components/TodoDetail'
import { QuickAddModal } from './components/QuickAddModal'
import { registerNoticeHost } from './lib/notice'
import { notifyBulkAdded } from './lib/bulkAdd'
import { Toast } from './components/Toast'
import type { ToastMessage } from './components/Toast'
import { FONT_SCALE_DEFAULT, resolveFontFamily } from './lib/fontSettings'
import './styles/theme.css'
import { installButtonFeedback } from './lib/buttonFeedback'
import { isFocusLost, keepFocusInPlace } from './lib/focusKeeper'
import { finishSaveQueues } from './hooks/useSaveQueue'
import type { KanbanAddDraft, KanbanChange } from './components/KanbanView'
import type { KanbanPlace } from './lib/kanbanLanes'
import type { ProgressTimelineFocusTarget } from './components/ProgressTimeline'
import type { MeetingRecordRequest } from './components/ReportMeeting'
import { createGanttAddSession, GanttView } from './components/GanttView'
import { NotificationPanel } from './components/NotificationPanel'
import { ReminderDialog } from './components/ReminderDialog'
import { useReminderToast } from './hooks/useReminderToast'
import { ViewBoundary } from './components/ViewBoundary'
import { loadPaneLayouts, paneScreenFor, PANE_LAYOUTS_STORAGE_KEY, type PaneLayout, type PaneLayouts, type PaneVisibility } from './lib/paneVisibility'
import { AssigneeFilterPicker } from './components/AssigneeFilterPicker'
import { ListFilterChips, type ListFilterChip } from './components/ListFilterChips'
import { TaskFilterFields, type TaskFilterParts } from './components/TaskFilterBar'
import { ViewHeader } from './components/ViewHeader'
import { ViewSwitch } from './components/ViewSwitch'
import type { MovedPlace } from './components/GettingStartedModal'
import { keepKnownCategories, readCategoryFilter } from './lib/categoryFilter'
import { GANTT_VIEW_SETTINGS_STORAGE_KEY } from './lib/scheduleHealth'
import { defaultAssigneeFor, isRequested, keepKnownAssignees, matchesAssigneeFilter, parseAssigneeFilter, requestedBy, serializeAssigneeFilter, type AssigneeFilterValue } from './lib/assigneeFilter'
import { buildChecklistSummaries, buildTodayGroups, countRemaining, groupListItems, isActiveList, isMyList } from './lib/todoList'
import { mergeSubsetOrder } from './lib/reorder'
import { clearReportReturn, markReportReturn } from './lib/reportReturn'
import { followLink, linkOrigin, type LinkTrail } from './lib/linkTrail'
import { findTaskOpener, focusedTaskId, holdMain, isTaskHidden, openTaskMark, readTaskOrder, revealTask, rowInView, type TaskOrder } from './lib/taskOpener'
import { taskPosition, type TaskPosition } from './lib/taskSequence'
import { buildUrlSearch, parseUrlState } from './lib/urlState'
import { parseStartView, START_VIEW_KEY, tabOf, VIEW_LABELS, viewTabs, viewToOpen, type CenterView, type ViewTab } from './lib/viewTabs'
import { readDraftText } from './hooks/useStoredDrafts'
import { formatRecurrenceDates, occurrenceDate, recurrenceDoneMessage, recurrenceReopenMessage } from './lib/recurrence'
import { notifyReopenedRecurrence, tellUndone } from './lib/recurrenceUndo'
import { saveTodo } from './lib/saveTodo'
import { openOptionsOnKey } from './lib/selectKeys'
import { guardedUndo, restoredStatus, scheduleMovedNote, undoTodoUpdate } from './lib/undoTodo'
import { conflictMessage } from './lib/ganttNotice'
import { formatShortDate, shiftDateKey } from './lib/dueDate'
import { lazyView } from './lib/lazyView'
import { dueChoices } from './lib/paletteDue'
import { todoSearchText } from './lib/textSearch'
import { groupSubTasks, makeTaskMatcher } from './lib/taskFilters'
import { GANTT_VIEW_EVENT, requestTaskDetailFocus, type GanttViewRequest, type TaskDetailFocusTarget } from './lib/appEvents'
import type { RecordTarget } from './lib/recordSearch'
import { CommandPalette, type PaletteCommand } from './components/CommandPalette'
import { confirmAction } from './lib/confirm'
import { findPreviousPlans } from './lib/planCarryOver'
import { parseRecentTasks, pushRecentTask, recentTasksKey } from './lib/recentTasks'
import { isDialogBlocking, isDialogOpen } from './lib/openDialog'
import { planUndoHistory } from './lib/planOrder'
import { joinLatest } from './lib/joinLatest'
import { ConfirmHost } from './components/ConfirmDialog'

interface QuickAddDefaults {
  categoryId?: string | null
  assigneeId?: string | null
  listMode?: boolean
  entry?: 'listItem' | 'mail'
}

// 最初に開くガント・タスク一覧・詳細以外の画面と、設定などの小窓は、開いたときに読み込む（起動を軽くする）
const SettingsModal = lazyView(() => import('./components/SettingsModal'), (module) => module.SettingsModal)
const UserManagementModal = lazyView(() => import('./components/UserManagementModal'), (module) => module.UserManagementModal)
const ProgressReportModal = lazyView(() => import('./components/ProgressReportModal'), (module) => module.ProgressReportModal)
const TaskReportWindow = lazyView(() => import('./components/TaskReportWindow'), (module) => module.TaskReportWindow)
const DesktopImportModal = lazyView(() => import('./components/DesktopImportModal'), (module) => module.DesktopImportModal)
const GettingStartedModal = lazyView(() => import('./components/GettingStartedModal'), (module) => module.GettingStartedModal)
const SetupWizardModal = lazyView(() => import('./components/SetupWizardModal'), (module) => module.SetupWizardModal)
const WorkLogSummary = lazyView(() => import('./components/WorkLogSummary'), (module) => module.WorkLogSummary)
const ProgressTimeline = lazyView(() => import('./components/ProgressTimeline'), (module) => module.ProgressTimeline)
const PlanView = lazyView(() => import('./components/PlanView'), (module) => module.PlanView)
const KanbanView = lazyView(() => import('./components/KanbanView'), (module) => module.KanbanView)
const TeamDashboard = lazyView(() => import('./components/TeamDashboard'), (module) => module.TeamDashboard)
const OverviewDashboard = lazyView(() => import('./components/OverviewDashboard'), (module) => module.OverviewDashboard)
const ReportView = lazyView(() => import('./components/ReportView'), (module) => module.ReportView)
const TodoListsView = lazyView(() => import('./components/TodoListsView'), (module) => module.TodoListsView)

type SortField = 'created_at' | 'updated_at' | 'priority' | 'progress' | 'due_date' | 'title' | 'sort_order'

// 一覧の並べ替えは端末に覚える（毎朝並べ直さなくて済むように）
const LIST_SORT_STORAGE_KEY = 'task-list-sort'
const SORT_FIELD_KEYS: readonly SortField[] = ['created_at', 'updated_at', 'priority', 'progress', 'due_date', 'title', 'sort_order']

/** 並べ替えの最初の向き。期限とタイトルは近い順・あいうえお順、ほかは新しい順・大きい順 */
function defaultSortDir(field: SortField): 'asc' | 'desc' {
  return field === 'due_date' || field === 'title' ? 'asc' : 'desc'
}

/** 並べ替えのボタンのツールチップ（↑↓が何の順かを言葉で） */
function sortDirTitle(field: SortField, dir: 'asc' | 'desc', active: boolean): string {
  if (field === 'sort_order') return 'ドラッグで並べた順'
  const labels: Record<Exclude<SortField, 'sort_order'>, [string, string]> = {
    due_date: ['期限が近い順', '期限が遠い順'],
    title: ['タイトルの昇順', 'タイトルの降順'],
    created_at: ['作成が古い順', '作成が新しい順'],
    updated_at: ['更新が古い順', '更新が新しい順'],
    priority: ['優先度が低い順', '優先度が高い順'],
    progress: ['進捗が少ない順', '進捗が多い順']
  }
  const [asc, desc] = labels[field]
  if (!active) return `${dir === 'asc' ? asc : desc}に並べます`
  return `${dir === 'asc' ? asc : desc}（もう一度押すと${dir === 'asc' ? desc : asc}）`
}

function loadListSort(): { field: SortField; dir: 'asc' | 'desc' } {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LIST_SORT_STORAGE_KEY) ?? 'null') as { field?: unknown; dir?: unknown } | null
    if (parsed && SORT_FIELD_KEYS.includes(parsed.field as SortField) && (parsed.dir === 'asc' || parsed.dir === 'desc')) {
      return { field: parsed.field as SortField, dir: parsed.dir }
    }
  } catch {
    // 読めなければ既定の並び
  }
  return { field: 'created_at', dir: 'desc' }
}

/** サブタスクが残ったまま完了にしたときに、知らせに書き添える件数（止めはしない。元に戻すで戻せる） */
async function openSubTaskNote(todo: Todo): Promise<string> {
  if (todo.list_mode) return ''
  try {
    const openCount = (await window.api.subtaskGetByTodo(todo.id)).filter((subTask) => subTask.progress < 100).length
    return openCount > 0 ? `（未完了のサブタスクが${openCount}件あります）` : ''
  } catch { return '' /* 数えられなくても完了の知らせは出す */ }
}

type ScopeLens = 'personal' | 'team'
type PaneKey = 'category' | 'list' | 'side'
type ThemeMode = 'dark' | 'light' | 'system'

interface PaneWidths {
  category: number
  list: number
  side: number
}

interface SavedTaskView {
  name: string
  searchQuery: string
  categoryId: string | null
  assigneeId: string | null
  showArchived: boolean
  sortField: SortField
  sortDir: 'asc' | 'desc'
}

const DEFAULT_PANE_WIDTHS: PaneWidths = {
  category: 168,
  list: 264,
  side: 360
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

// 右のパネル（タスクの詳細）の最小幅。これより狭いと、詳細の計測の「停止」や日程の欄が切れる
const SIDE_PANE_MIN_WIDTH = 340

function loadPaneWidths(): PaneWidths {
  try {
    const raw = window.localStorage.getItem('app-pane-widths')
    if (!raw) return DEFAULT_PANE_WIDTHS
    const parsed = JSON.parse(raw) as Partial<PaneWidths>
    return {
      category: clamp(Number(parsed.category) || DEFAULT_PANE_WIDTHS.category, 132, 320),
      list: clamp(Number(parsed.list) || DEFAULT_PANE_WIDTHS.list, 220, 460),
      side: clamp(Number(parsed.side) || DEFAULT_PANE_WIDTHS.side, SIDE_PANE_MIN_WIDTH, 720)
    }
  } catch {
    return DEFAULT_PANE_WIDTHS
  }
}

// カテゴリ一覧を自動で隠す画面の幅（これより狭いとき）
const NARROW_CATEGORY_PANE_WIDTH = 1100
// カンバンの4列（1列 200px と間・余白）が収まる幅。収まらないときは、カテゴリ一覧→タスク一覧の順に隠す
const KANBAN_MIN_BOARD_WIDTH = 4 * 200 + 3 * 10 + 24 + 6
/** 日程の変更と、依存関係で後続が動いた知らせの key（元に戻したら「元に戻しました」で置き換える） */
const SCHEDULE_TOAST_KEY = 'schedule-change'
/** 詳細から離れる前の保存を待っている知らせ */
const LEAVE_TOAST_KEY = 'leave-detail'
/** 小窓の後ろでは動かさない操作（Ctrl+K・Ctrl+Alt+N）を押したときの知らせ */
const BEHIND_DIALOG_TOAST_KEY = 'behind-dialog'
const REMINDER_TOAST_KEY = 'reminder'
/** 詳細を右に並べたとき、本文に残す幅。これより狭くなる窓では、今の画面と並べずに全画面の詳細を開く */
const MIN_WIDTH_BESIDE_DETAIL = 560
/** これより狭いと、ガントの日付が数日分しか見えない（左の表の幅を含む） */
const GANTT_COMFORT_WIDTH = 640
/** まとめる前のタブの並びに戻しているか（端末ごと） */
const CLASSIC_TABS_KEY = 'hakobi-classic-tabs'
/** 場所が変わったことを知らせたか（端末ごと）。moved は前の版から使っている人、new ははじめての人 */
const MOVED_NOTICE_KEY = 'hakobi-tabs-notice'

function readLocal(key: string): string | null {
  try { return window.localStorage.getItem(key) } catch { return null }
}

function writeLocal(key: string, value: string): void {
  try { window.localStorage.setItem(key, value) } catch { /* 覚えられなくても、今の画面では使える */ }
}

/** キーボードで最初に Tab を押したときだけ出る、区分けへ移るリンク（一覧や上部のボタンを1つずつ通らずに済む） */
function SkipLinks({ showTaskList, showSidePanel }: { showTaskList: boolean; showSidePanel: boolean }): React.JSX.Element {
  const focusRegion = (id: string): void => {
    const region = document.getElementById(id)
    if (!region) return
    // 本文は区分けそのものへ（最初の部品が絞り込みを外すチップのとき、続けて Enter を押して外してしまわないように）。
    // ほかは区分けの中の最初の操作できる部品へ。なければ区分けそのものへ
    const first = id === 'hakobi-main' ? null : region.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    ;(first ?? region).focus()
  }
  return (
    <div className="hakobi-skip-links">
      <button type="button" onClick={() => focusRegion('hakobi-main')}>本文へ移動</button>
      {showTaskList && <button type="button" onClick={() => focusRegion('hakobi-task-list')}>タスク一覧へ移動</button>}
      {showSidePanel && <button type="button" onClick={() => focusRegion('hakobi-side-panel')}>タスクの詳細へ移動</button>}
    </div>
  )
}
/** 日程の比較用（開始日と期限） */
function scheduleKeyOf(todo: Todo): string {
  return `${todo.start_date?.slice(0, 10) ?? ''}/${todo.due_date?.slice(0, 10) ?? ''}`
}

const NO_TODOS: Todo[] = []
const KANBAN_STATUS_LABELS: Record<Todo['status'], string> = { not_started: '未着手', active: '進行中', on_hold: '保留中', done: '完了', archived: 'アーカイブ' }

function getTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function getDateKeyFromIso(iso: string | null | undefined): string {
  if (!iso) return getTodayKey()
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return getTodayKey()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function App(): React.JSX.Element {
  useEffect(installButtonFeedback, [])
  const isStandaloneGanttWindow = window.location.hash === '#gantt-only'
  const isStandaloneTaskReportWindow = window.location.hash === '#task-report-only'
  // 画面と開いているタスクは URL（?view=…&task=…）にも出す。開いた URL の画面とタスクで始める（ほかの窓では使わない）
  const [initialUrlState] = useState(() => isStandaloneGanttWindow || isStandaloneTaskReportWindow
    ? { view: null, taskId: null }
    : parseUrlState(window.location.search))
  const [isFirstLaunch, setIsFirstLaunch] = useState<boolean | null>(null)
  const [todos, setTodos] = useState<Todo[]>([])
  const [allSubTasks, setAllSubTasks] = useState<SubTask[]>([])
  const [todayPlanItems, setTodayPlanItems] = useState<DailyPlanItem[]>([])
  const todayKey = useTodayKey()
  // 計画で開いている日。null は今日（開いたまま日付が変わったら、新しい今日を出す）
  const [pickedPlanDate, setPickedPlanDate] = useState<string | null>(null)
  const planDate = pickedPlanDate ?? todayKey
  const [selectedPlanItems, setSelectedPlanItems] = useState<DailyPlanItem[]>([])
  const [selectedPlanLoading, setSelectedPlanLoading] = useState(false)
  const [selectedPlanError, setSelectedPlanError] = useState<string | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [users, setUsers] = useState<PublicUser[]>([])
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null)
  const [showUserManagement, setShowUserManagement] = useState(false)
  const [showProgressReport, setShowProgressReport] = useState(false)
  const [showDesktopImport, setShowDesktopImport] = useState(false)
  const [showMySummary, setShowMySummary] = useState(false)
  /** 通知の小窓。settings は受け取り方の設定から開く */
  const [showNotifications, setShowNotifications] = useState<false | 'list' | 'settings'>(false)
  const [notifications, setNotifications] = useState<UserNotification[]>([])
  /** Ctrl+K から「あとで知らせる」を開いたタスク */
  const [reminderTodo, setReminderTodo] = useState<Todo | null>(null)
  const [notificationUnreadCount, setNotificationUnreadCount] = useState(0)
  const [progressTimelineFocus, setProgressTimelineFocus] = useState<ProgressTimelineFocusTarget | null>(null)
  // カテゴリの絞り込み。空ならすべて、空文字は「カテゴリなし」
  const [categoryFilter, setCategoryFilter] = useState<string[]>([])
  const [assigneeFilter, setAssigneeFilter] = useState<AssigneeFilterValue>(null)
  // チームの数字からほかの人のタスクをガントで見るときは、絞り込みを一時的に借りる。ここには借りる前の条件を控える
  const borrowedFiltersRef = useRef<{ assignee: AssigneeFilterValue; categories: string[]; query: string } | null>(null)
  const [selectedTodoId, setSelectedTodoId] = useState<string | null>(initialUrlState.taskId)
  // 詳細から離れる前に呼ぶ。説明・メモと追加の保存を待ち、未保存の入力があれば破棄を確定する関数を返す
  const detailLeaveGuardRef = useRef<(() => Promise<(() => void) | null>) | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [initialListSort] = useState(loadListSort)
  const [sortField, setSortField] = useState<SortField>(initialListSort.field)
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>(initialListSort.dir)
  useEffect(() => {
    try { window.localStorage.setItem(LIST_SORT_STORAGE_KEY, JSON.stringify({ field: sortField, dir: sortDir })) } catch { /* 覚えられなくても並べ替えはできる */ }
  }, [sortDir, sortField])
  const [searchQuery, setSearchQuery] = useState('')
  const [savedTaskViews] = useState<SavedTaskView[]>(() => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem('saved-task-views') ?? '[]') as unknown
      return Array.isArray(parsed) ? parsed as SavedTaskView[] : []
    } catch { return [] }
  })
  const [showQuickAdd, setShowQuickAdd] = useState(false)
  // 似た名前のタスクを右で見ているあいだ、書きかけの追加の小窓を隠しておく
  const [quickAddAway, setQuickAddAway] = useState(false)
  // 追加画面の初期値（ガントの見出しの「＋」から開いたときなど）。null は左の選択状態から決める
  const [quickAddDefaults, setQuickAddDefaults] = useState<QuickAddDefaults | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [showGettingStarted, setShowGettingStarted] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem('app-theme-mode')
    return saved === 'light' || saved === 'system' ? saved : 'dark'
  })
  const [fontFamily, setFontFamily] = useState<string>(() => (
    resolveFontFamily(window.localStorage.getItem('app-font-family'))
  ))
  const [fontScale, setFontScale] = useState<string>(() => (
    window.localStorage.getItem('app-font-scale') ?? FONT_SCALE_DEFAULT
  ))
  const [activeView, setActiveView] = useState<CenterView>(() => initialUrlState.view ?? (initialUrlState.taskId ? 'detail' : parseStartView(readLocal(START_VIEW_KEY))))
  const [classicTabs, setClassicTabs] = useState(() => readLocal(CLASSIC_TABS_KEY) === '1')
  // 表示レンズ（個人=全部 / 全体=プライベート除外）。クライアント側のみで保持し、
  // 他ユーザーの画面には影響しない（サーバーに送らない）。
  const [showMembersPersonal, setShowMembersPersonal] = useState(false)
  const [scopeLens, setScopeLens] = useState<ScopeLens>(() => {
    return window.localStorage.getItem('app-scope-lens') === 'team' ? 'team' : 'personal'
  })
  // 今の画面の右に、選んだタスクの詳細を開いているか
  const [detailPanelOpen, setDetailPanelOpen] = useState(initialUrlState.view !== null && initialUrlState.view !== 'detail' && Boolean(initialUrlState.taskId))
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  // Ctrl+K を開く前に、フォーカスがあった行・カードのタスク
  const [paletteFocusId, setPaletteFocusId] = useState<string | null>(null)
  // 左の一覧は閉じて始め、開閉は「ガント／ほかの画面」と画面の幅ごとに覚える（lib/paneVisibility.ts）
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [initialPanes] = useState(() => loadPaneLayouts((key) => {
    try { return window.localStorage.getItem(key) } catch { return null }
  }))
  const [paneLayouts, setPaneLayouts] = useState<PaneLayouts>(initialPanes.layouts)
  const openTodoDetailRef = useRef<(id: string, focus?: TaskDetailFocusTarget) => Promise<void>>(async () => undefined)
  const paneScreen = paneScreenFor(viewportWidth)
  const { category: showCategoryPane, task: showTaskPane } = paneLayouts[paneScreen].other
  const ganttPanes = paneLayouts[paneScreen].gantt
  const updatePanes = useCallback((group: keyof PaneLayout, change: Partial<PaneVisibility>): void => {
    setPaneLayouts((previous) => ({
      ...previous,
      [paneScreen]: { ...previous[paneScreen], [group]: { ...previous[paneScreen][group], ...change } }
    }))
  }, [paneScreen])
  const [assigneeDefaultApplied, setAssigneeDefaultApplied] = useState(false)
  const [paneWidths, setPaneWidths] = useState<PaneWidths>(() => loadPaneWidths())
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [initialLoadError, setInitialLoadError] = useState<string | null>(null)
  const toastIdRef = useRef(0)
  const selectedPlanRequestRef = useRef(0)
  const resourceRequestsRef = useRef<Record<string, number>>({})
  const resourceLoadsRef = useRef<Record<string, { current?: Promise<void> }>>({})
  const resourcesMountedRef = useRef(true)
  const selectedPlanDateRef = useRef(planDate)
  selectedPlanDateRef.current = planDate
  // 開いていた「翌日」が今日になったら、その後は今日を追う（次の日になっても前の日のままにしない）
  useEffect(() => {
    if (pickedPlanDate === todayKey) setPickedPlanDate(null)
  }, [pickedPlanDate, todayKey])
  useEffect(() => {
    resourcesMountedRef.current = true
    return () => {
      resourcesMountedRef.current = false
      for (const resource of Object.keys(resourceRequestsRef.current)) resourceRequestsRef.current[resource]++
      selectedPlanRequestRef.current++
    }
  }, [])
  const resizeRef = useRef<{ key: PaneKey; startX: number; startWidth: number; scale: number } | null>(null)

  // action.key が同じ知らせは、新しいもので置き換える（進捗を続けて変えたときに知らせが積み重ならないように）
  // ボタンのない知らせにも key を付けられる（「元に戻しました」で、前の知らせを置き換えるときなど）
  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success', action?: { label?: string; run?: () => void } & Pick<ToastMessage, 'key' | 'about' | 'also' | 'stay' | 'onClose'>) => {
    const id = ++toastIdRef.current
    setToasts((prev) => [
      // 成功したら、前に出ていた失敗の知らせは片付ける（再試行して成功したのに「✗」が残り、まだ失敗しているように見えていた）
      // about を付けた失敗は、同じもの（about か key）を変えられたときだけ片付ける
      // 同じ文の失敗が続いたときは1枚にまとめる（通信が切れているあいだに何度も操作すると、同じ知らせが重なっていた）
      ...(action?.key ? prev.filter((toast) => toast.key !== action.key) : prev)
        .filter((toast) => type !== 'success' || toast.type !== 'error' || Boolean(toast.about && toast.about !== (action?.about ?? action?.key)))
        .filter((toast) => type !== 'error' || toast.type !== 'error' || toast.message !== message)
        // 続けて書くとき、同じ完了通知を積み重ねない。元に戻す等の操作はそれぞれ残す
        .filter((toast) => type !== 'success' || action || toast.type !== type || toast.actionLabel || toast.key || toast.message !== message),
      { id, message, type, actionLabel: action?.label && action.run ? action.label : undefined, onAction: action?.label ? action.run : undefined, also: action?.also, key: action?.key, about: action?.about, stay: action?.stay, onClose: action?.onClose }
    ])
  }, [])

  useEffect(() => registerNoticeHost(showToast), [showToast])

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [])

  const leaveRequestRef = useRef(0)
  /** 詳細から離れてよければ true。保存していない編集が残っているときは、小窓で確かめる */
  const confirmLeaveDetail = useCallback(async (question: string, confirmLabel = '移動する', latestOnly = true): Promise<boolean> => {
    const request = ++leaveRequestRef.current
    // サーバーの応答が遅いと、押しても何も起きないように見える。少し待っても終わらなければ、待っている理由を知らせる
    const notice = window.setTimeout(() => showToast('書いた内容を保存しています。終わったら続けます', 'info', { key: LEAVE_TOAST_KEY }), 700)
    const [discard, saved] = await Promise.all([detailLeaveGuardRef.current?.(), finishSaveQueues()])
    window.clearTimeout(notice)
    setToasts((prev) => prev.some((toast) => toast.key === LEAVE_TOAST_KEY) ? prev.filter((toast) => toast.key !== LEAVE_TOAST_KEY) : prev)
    // 待っているあいだに別の所を押したら、あとの移動だけに従う（アーカイブなど、移動でない操作は取り消さない）
    if (latestOnly && request !== leaveRequestRef.current) return false
    if (!saved) showToast('ガントで直した分の保存に時間がかかっています。保存できなかったときは、あとで知らせます', 'info', { key: LEAVE_TOAST_KEY })
    if (!discard) return true
    const confirmed = await confirmAction(`未保存の変更があります。${question}\n${confirmLabel}と、詳細で入力中の変更は消えます。`, { confirmLabel, cancelLabel: '詳細に戻る', danger: true })
    if (!confirmed || (latestOnly && request !== leaveRequestRef.current)) return false
    discard()
    return true
  }, [showToast])

  const loadResource = useCallback(<T,>(resource: string, get: () => Promise<T>, apply: (value: T) => void): Promise<void> => {
    const latest = resourceLoadsRef.current[resource] ??= {}
    return joinLatest(latest, async () => {
      const request = (resourceRequestsRef.current[resource] ?? 0) + 1
      resourceRequestsRef.current[resource] = request
      const current = (): boolean => resourcesMountedRef.current && resourceRequestsRef.current[resource] === request
      try { const result = await get(); if (current()) apply(result) }
      catch (error) { if (current()) throw error }
    })
  }, [])

  // 接続時の再取得が初回の読み込みを追い越す場合も、実データの反映前にリンク先の有無を判定しない。
  const [todosLoaded, setTodosLoaded] = useState(false)
  const [usersLoaded, setUsersLoaded] = useState(false)
  const loadTodayPlan = useCallback(() => loadResource('todayPlan', () => window.api.dailyPlanGetByDate(getTodayKey()), setTodayPlanItems), [loadResource])
  const loadTodos = useCallback(async () => {
    await Promise.all([loadResource('todos', () => window.api.todoGetAll(), (rows) => {
      setTodos(rows)
      setTodosLoaded(true)
    }), loadTodayPlan()])
  }, [loadResource, loadTodayPlan])
  const loadAllSubTasks = useCallback(() => loadResource('allSubTasks', () => window.api.subtaskGetAll(), setAllSubTasks), [loadResource])

  // 同じ日の予定を読み直すとき（入れた・動かしたあと）は、一覧を「読み込み中」に替えずに中身だけ差し替える
  // （朝に何件も入れるたびに画面全体が消え、どこまで入れたか見失っていた）
  const selectedPlanLoadedDateRef = useRef<string | null>(null)
  const loadSelectedPlan = useCallback(async (date: string) => {
    const requestId = ++selectedPlanRequestRef.current
    const sameDate = selectedPlanLoadedDateRef.current === date
    if (!sameDate) {
      setSelectedPlanLoading(true)
      setSelectedPlanItems([])
    }
    setSelectedPlanError(null)
    try {
      const items = await window.api.dailyPlanGetByDate(date)
      if (resourcesMountedRef.current && requestId === selectedPlanRequestRef.current) {
        setSelectedPlanItems(items)
        selectedPlanLoadedDateRef.current = date
      }
    } catch (error) {
      if (resourcesMountedRef.current && requestId === selectedPlanRequestRef.current) {
        setSelectedPlanError(error instanceof Error ? error.message : '予定を読み込めませんでした')
        throw error
      }
    } finally {
      if (resourcesMountedRef.current && requestId === selectedPlanRequestRef.current) setSelectedPlanLoading(false)
    }
  }, [])

  const loadCategories = useCallback(() => loadResource('categories', () => window.api.categoryGetAll(), setCategories), [loadResource])

  const loadUsers = useCallback(() => loadResource('users', () => Promise.all([
      window.api.userList(),
      window.api.authGetCurrentUser()
    ]), ([allUsers, me]) => {
    setUsers(allUsers)
    setUsersLoaded(true)
    setCurrentUser(me)
    setAssigneeFilter((previous) => keepKnownAssignees(previous, allUsers.map((user) => user.id)))
  }), [loadResource])

  const loadNotifications = useCallback(() => loadResource('notifications', () => Promise.all([
      window.api.notificationList(),
      window.api.notificationUnreadCount()
    ]), ([items, unread]) => {
    setNotifications(items)
    setNotificationUnreadCount(unread)
  }), [loadResource])

  const loadInitialData = useCallback(async () => {
    setInitialLoadError(null)
    await Promise.all([loadTodos(), loadCategories(), loadUsers(), loadAllSubTasks(), loadSelectedPlan(selectedPlanDateRef.current)])
  }, [loadAllSubTasks, loadCategories, loadSelectedPlan, loadTodos, loadUsers])

  useEffect(() => {
    if (isFirstLaunch !== false) return
    void loadSelectedPlan(planDate).catch((error) => showToast(error instanceof Error ? error.message : '予定を読み込めませんでした', 'error'))
  }, [isFirstLaunch, loadSelectedPlan, planDate, showToast])

  // 開いたまま日付が変わったら、今日の予定と、ToDoリストのその日の分も読み直す（つながっていなければ、つながったときに読み直される）
  const loadedDayRef = useRef(todayKey)
  useEffect(() => {
    if (loadedDayRef.current === todayKey) return
    loadedDayRef.current = todayKey
    void Promise.all([loadTodos(), loadAllSubTasks()]).catch(() => undefined)
  }, [loadAllSubTasks, loadTodos, todayKey])

  const timer = useTimer(loadTodos)
  const { isRunning, runningTodoId, startTime: timerStartTime, sync: syncTimer } = timer
  const runningTodo = useMemo(() => (runningTodoId ? todos.find((todo) => todo.id === runningTodoId) ?? null : null), [runningTodoId, todos])
  const todosRef = useRef(todos)
  todosRef.current = todos
  const scheduleWatchRef = useRef<{ editedId: string; before: Map<string, string> } | null>(null)

  const { start, stop, stopQuietly, editingLog: editingTimerLog, closeEditor: closeTimerLog } = useTimerActions({
    timer, todos, userId: currentUser?.id ?? null, showToast,
    isHidden: (id) => hiddenPrivateTodoIds.has(id),
    onOpenTodo: (id) => void openTodoDetailRef.current(id)
  })

  useEffect(() => {
    window.api.appIsFirstLaunch().then(setIsFirstLaunch)
  }, [])

  useEffect(() => {
    if (isFirstLaunch !== false) return

    let disposed = false
    window.api.settingsGet('themeMode').then((value) => {
      if (disposed) return
      if (value === 'dark' || value === 'light' || value === 'system') setThemeMode(value)
    })
    window.api.settingsGet('fontFamily').then((value) => {
      if (disposed) return
      if (value) setFontFamily(resolveFontFamily(value))
    })
    window.api.settingsGet('fontScale').then((value) => {
      if (disposed) return
      if (value) setFontScale(value)
    })
    return () => {
      disposed = true
    }
  }, [isFirstLaunch])

  const navigationStateRef = useRef({ selectedTodoId, activeView, detailPanelOpen })
  navigationStateRef.current = { selectedTodoId, activeView, detailPanelOpen }
  useEffect(() => {
    const open = async (todoId: string): Promise<void> => {
      const state = navigationStateRef.current
      if ((todoId !== state.selectedTodoId || state.activeView !== 'detail') && !(await confirmLeaveDetail('タスクの詳細へ移動しますか？'))) return
      setSelectedTodoId(todoId)
      setActiveView('detail')
    }
    const unsubscribe = window.api.onNavigateTodo((todoId) => { void open(todoId) })
    return () => unsubscribe()
  }, [confirmLeaveDetail])
  useEffect(() => {
    const open = async (): Promise<void> => {
      if (!(await confirmLeaveDetail('「今日の予定」へ移動しますか？'))) return
      setPickedPlanDate(null)
      setActiveView('plan')
      setDetailPanelOpen(false)
    }
    return window.api.onNavigatePlan(() => { void open() })
  }, [confirmLeaveDetail])

  // 右のパネルで詳細を開くのに押したボタンやカード（閉じたときにフォーカスを戻す）
  const detailOpenerRef = useRef<HTMLElement | null>(null)

  // 画面と開いているタスクを URL に書く。画面を変えるたびに履歴を積み、ブラウザの「戻る」「進む」で戻れるようにする。
  // 最初の1回と「戻る」で変わったときは履歴を積まない。個人用のデスクトップ版（file://）など履歴を変えられないときは何もしない
  const urlTaskId = activeView === 'detail' || detailPanelOpen ? selectedTodoId : null
  const urlKey = (view: CenterView, taskId: string | null): string => `${view}/${taskId ?? ''}`
  // 履歴を積まずに URL を書き換える移り先。移り先が今と同じで何も変わらなかったときに、次の移動まで書き換えにしない
  const replaceUrlForRef = useRef<string | null>(urlKey(activeView, urlTaskId))
  const lastUrlRef = useRef<string | null>(null)
  useEffect(() => {
    if (isStandaloneGanttWindow || isStandaloneTaskReportWindow) return
    const search = buildUrlSearch(window.location.search, { view: activeView, taskId: urlTaskId })
    const url = `${window.location.pathname}${search}${window.location.hash}`
    const replace = replaceUrlForRef.current === urlKey(activeView, urlTaskId)
    replaceUrlForRef.current = null
    if (search !== window.location.search) {
      try {
        if (replace) window.history.replaceState(null, '', url)
        else window.history.pushState(null, '', url)
      } catch {
        // 履歴を変えられない環境では URL に出さない
      }
    }
    lastUrlRef.current = `${window.location.pathname}${window.location.search}${window.location.hash}`
  }, [activeView, isStandaloneGanttWindow, isStandaloneTaskReportWindow, urlTaskId])

  useEffect(() => {
    if (isStandaloneGanttWindow || isStandaloneTaskReportWindow) return
    let latest = 0
    const handlePopState = async (): Promise<void> => {
      const request = ++latest
      const state = parseUrlState(window.location.search)
      const leaving = await confirmLeaveDetail('前の画面へ移動しますか？')
      // 保存を待つあいだにさらに「戻る」「進む」を押したら、あとの操作だけに従う
      if (request !== latest) return
      if (!leaving) {
        // 移動をやめたら URL を元に戻す
        if (lastUrlRef.current) {
          try { window.history.pushState(null, '', lastUrlRef.current) } catch { /* 何もしない */ }
        }
        return
      }
      detailOpenerRef.current = null
      const view = state.view ?? (state.taskId ? 'detail' : 'gantt')
      const panelOpen = view !== 'detail' && Boolean(state.taskId)
      const shown = navigationStateRef.current
      if (view === shown.activeView && panelOpen !== shown.detailPanelOpen) holdMain()
      replaceUrlForRef.current = urlKey(view, state.taskId ?? null)
      // 詳細の履歴にタスクがない（消したタスクを見ていたなど）ときは、別のタスクを出さずにタスクなしで戻す
      if (state.taskId || view === 'detail') setSelectedTodoId(state.taskId ?? null)
      setDetailPanelOpen(panelOpen)
      setActiveView(view)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [confirmLeaveDetail, isStandaloneGanttWindow, isStandaloneTaskReportWindow])

  // フォーカスしていた部品が消えた（小窓を閉じた・画面を切り替えた・返信を送ったなど）ときや、保存中だけ押せなくなったときに、
  // キーの位置をページの先頭（body）へ落とさない
  useEffect(() => keepFocusInPlace(() => document.getElementById('hakobi-main')), [])

  // Ctrl+K（Mac は ⌘K）で移動・操作のパレットを開く
  useEffect(() => {
    if (isStandaloneGanttWindow || isStandaloneTaskReportWindow) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      // 小窓の上では開かない（後ろに隠れたまま Enter で操作が動いたり、書きかけの小窓の後ろで画面が替わったりする）
      if (!showCommandPalette && isDialogBlocking()) {
        showToast('開いている小窓を閉じると、Ctrl+K を使えます', 'info', { key: BEHIND_DIALOG_TOAST_KEY })
        return
      }
      // すぐに描いて入力欄へフォーカスを移す（Ctrl+K の直後に打った文字を取りこぼさない）
      const focusedId = focusedTaskId()
      flushSync(() => {
        setPaletteFocusId(focusedId)
        setShowCommandPalette((previous) => !previous)
      })
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isStandaloneGanttWindow, isStandaloneTaskReportWindow, showCommandPalette, showToast])

  useEffect(() => {
    if (isFirstLaunch !== false) return

    // まだ一度もタスクを読めていないうちの失敗は、「まだタスクがありません」の画面のままにせず、「再試行」の画面で知らせる
    const reportTodoLoadError = (error: unknown, fallback: string): void => {
      const message = error instanceof Error ? error.message : fallback
      if (todosLoaded) showToast(message, 'error')
      else setInitialLoadError(message)
    }
    const unsubscribe = window.api.onDataChanged((scope) => {
      if (scope === 'user') {
        void Promise.all([loadUsers(), loadTodos(), loadAllSubTasks()])
          .catch((error) => reportTodoLoadError(error, 'メンバー情報を再読み込みできませんでした'))
        return
      }
      if (scope === 'category') {
        void Promise.all([loadCategories(), loadTodos()])
          .catch((error) => showToast(error instanceof Error ? error.message : 'カテゴリを再読み込みできませんでした', 'error'))
        return
      }

      if (scope === 'todo') {
        void Promise.all([loadTodos(), loadSelectedPlan(planDate), syncTimer()])
          .catch((error) => reportTodoLoadError(error, 'タスクを再読み込みできませんでした'))
        return
      }

      if (scope === 'subtask') {
        void loadAllSubTasks().catch((error) => {
          showToast(error instanceof Error ? error.message : 'サブタスクを再読み込みできませんでした', 'error')
        })
        return
      }

      if (scope === 'plan') {
        void Promise.all([loadTodayPlan(), loadSelectedPlan(planDate)])
          .catch((error) => showToast(error instanceof Error ? error.message : '予定を再読み込みできませんでした', 'error'))
      }
    })
    return () => unsubscribe()
  }, [isFirstLaunch, loadAllSubTasks, loadCategories, loadSelectedPlan, loadTodayPlan, loadTodos, loadUsers, planDate, showToast, syncTimer, todosLoaded])

  useEffect(() => {
    if (!currentUser) {
      setNotifications([])
      setNotificationUnreadCount(0)
      setShowNotifications(false)
      return
    }

    void loadNotifications().catch((error) => console.error('Failed to load notifications', error))
    const unsubscribe = window.api.onNotificationsChanged((unreadCount) => {
      resourceRequestsRef.current.notifications = (resourceRequestsRef.current.notifications ?? 0) + 1
      setNotificationUnreadCount(unreadCount)
      if (showNotifications) {
        void loadNotifications().catch((error) => console.error('Failed to load notifications', error))
      }
    })
    return () => unsubscribe()
  }, [currentUser, loadNotifications, showNotifications])

  // 追加の小窓は、開いたときの表示の設定のまま使う（似たタスクを見に行って設定を変えても、書きかけを作り直さない）
  const quickAddLens = useRef(scopeLens)
  if (!showQuickAdd) quickAddLens.current = scopeLens
  useEffect(() => {
    window.localStorage.setItem('app-scope-lens', scopeLens)
  }, [scopeLens])

  useEffect(() => {
    if (isStandaloneGanttWindow || isStandaloneTaskReportWindow) return
    try { window.localStorage.setItem(PANE_LAYOUTS_STORAGE_KEY, JSON.stringify(paneLayouts)) } catch { /* 覚えられなくても開け閉めはできる */ }
  }, [isStandaloneGanttWindow, isStandaloneTaskReportWindow, paneLayouts])

  // 画面が狭いときは、左の一覧を自動で隠す（中央が細くなりすぎないように）。
  // 狭いあいだに「表示」から開いたものは開いたままにし、広くなったら元の設定に戻る
  useEffect(() => {
    const update = (): void => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', update)
    // resize が届かない環境（画面の拡大・埋め込みの表示など）でも幅の変化を拾う
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(document.documentElement)
    return () => {
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [])
  // 文字を大きくしているときは、同じ幅でも入る量が減るので、文字の倍率で割った幅で決める
  const fontScaleFactor = Math.max(1, (Number.parseFloat(fontScale) || 100) / 100)
  const effectiveViewportWidth = viewportWidth / fontScaleFactor
  // タスク一覧の幅は文字の倍率だけ広げる（150% で 264px のままだとタスク名が1〜2文字しか見えない）。窓の36%を超えては広げない
  const listPaneWidth = Math.round(Math.min(paneWidths.list * fontScaleFactor, Math.max(paneWidths.list, viewportWidth * 0.36)))
  // カンバンは、表示する設定のパネルの幅を足して、4列が収まらなければ右から順に隠す
  const kanbanBoardWidth = (hideCategory: boolean): number => viewportWidth
    - (showTaskPane ? listPaneWidth : 0)
    - (showCategoryPane && !hideCategory ? paneWidths.category : 0)
  const isKanban = activeView === 'kanban'
  const autoHideCategoryPane = isKanban
    ? kanbanBoardWidth(false) < KANBAN_MIN_BOARD_WIDTH
    : effectiveViewportWidth < NARROW_CATEGORY_PANE_WIDTH
  const autoHideTaskPane = (isKanban && kanbanBoardWidth(true) < KANBAN_MIN_BOARD_WIDTH)
    || (activeView !== 'detail' && effectiveViewportWidth < 1000)
  const [openedWhileNarrow, setOpenedWhileNarrow] = useState({ category: false, task: false })
  // 狭い窓で開いたパネルは、その画面のあいだだけ開く（ガントで一覧を開くと、カンバンや報告まで本文が狭くなっていた）
  useEffect(() => {
    setOpenedWhileNarrow((previous) => previous.category || previous.task ? { category: false, task: false } : previous)
  }, [activeView])
  useEffect(() => {
    setOpenedWhileNarrow((previous) => {
      const next = { category: previous.category && autoHideCategoryPane, task: previous.task && autoHideTaskPane }
      return next.category === previous.category && next.task === previous.task ? previous : next
    })
  }, [autoHideCategoryPane, autoHideTaskPane])
  // 自動で隠したことは、パネルが消えたと思われないよう知らせる。毎回出ると邪魔なので、この端末で種類ごとに一度だけ
  useEffect(() => {
    if (isFirstLaunch !== false || activeView === 'gantt') return
    const hidden: string[] = []
    if (autoHideCategoryPane && showCategoryPane && !openedWhileNarrow.category) hidden.push('カテゴリ一覧')
    if (autoHideTaskPane && showTaskPane && !openedWhileNarrow.task) hidden.push('タスク一覧')
    if (hidden.length === 0) return
    // カンバンで隠すときは、4列を収めるためだと書く
    const forKanbanOnly = isKanban
    const noticeKey = `narrow-panes-notice:${forKanbanOnly ? 'kanban' : 'narrow'}`
    try {
      if (window.localStorage.getItem(noticeKey)) return
      window.localStorage.setItem(noticeKey, '1')
    } catch { /* 覚えられなくても知らせる */ }
    showToast(forKanbanOnly
      ? `カンバンの4列が収まるよう、${hidden.join('と')}を隠しました。上の「表示」から開けます`
      : `画面の幅に合わせて、${hidden.join('と')}を隠しました。上の「表示」から開けます`, 'info')
  }, [activeView, autoHideCategoryPane, autoHideTaskPane, isFirstLaunch, isKanban, openedWhileNarrow, showCategoryPane, showTaskPane, showToast])

  // 一覧の担当の絞り込みは、見ている人ごとに端末へ覚える（読み込み直すたびに「自分」へ戻らないように）。
  // 覚えていなければ「自分」から始める
  const assigneeFilterStorageKey = currentUser ? `hakobi-list-assignee:${currentUser.id}` : null
  useEffect(() => {
    if (assigneeDefaultApplied || !currentUser || users.length === 0) return
    let stored: string | null = null
    try { stored = window.localStorage.getItem(`hakobi-list-assignee:${currentUser.id}`) } catch { /* 読めなければ「自分」 */ }
    setAssigneeFilter(parseAssigneeFilter(stored, users.map((user) => user.id), currentUser.id))
    setAssigneeDefaultApplied(true)
  }, [assigneeDefaultApplied, currentUser, users])
  useEffect(() => {
    if (!assigneeDefaultApplied || !assigneeFilterStorageKey) return
    try {
      // 借りているあいだは、元の条件を覚えておく（ガントを見ながら読み直しても、次は元に戻る）
      window.localStorage.setItem(assigneeFilterStorageKey, serializeAssigneeFilter(borrowedFiltersRef.current ? borrowedFiltersRef.current.assignee : assigneeFilter))
    } catch { /* 覚えられなくても絞り込みは使える */ }
  }, [assigneeDefaultApplied, assigneeFilterStorageKey, assigneeFilter])

  // 「OS に合わせる」のときは、OS のライト・ダークの切り替えにもついていく
  const [systemPrefersLight, setSystemPrefersLight] = useState(() => window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false)
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: light)')
    if (!query) return
    const update = (): void => setSystemPrefersLight(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const effectiveTheme: 'dark' | 'light' = themeMode === 'system' ? (systemPrefersLight ? 'light' : 'dark') : themeMode

  useEffect(() => {
    window.localStorage.setItem('app-theme-mode', themeMode)
    // 色は styles/theme.css のトークンを :root[data-theme] で切り替える（以前の画面全体の色反転はやめた）
    document.documentElement.setAttribute('data-theme', effectiveTheme)
  }, [effectiveTheme, themeMode])

  useEffect(() => {
    window.localStorage.setItem('app-font-family', fontFamily)
    document.documentElement.style.setProperty('--font-family', fontFamily)
  }, [fontFamily])

  useEffect(() => {
    window.localStorage.setItem('app-font-scale', fontScale)
    document.documentElement.style.fontSize = fontScale
  }, [fontScale])

  useEffect(() => {
    window.localStorage.setItem('app-pane-widths', JSON.stringify(paneWidths))
  }, [paneWidths])

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent): void => {
      const current = resizeRef.current
      if (!current) return

      const delta = event.clientX - current.startX
      setPaneWidths((previous) => {
        if (current.key === 'category') {
          return { ...previous, category: clamp(current.startWidth + delta, 132, 320) }
        }

        if (current.key === 'list') {
          // 覚えるのは文字の大きさ 100% のときの幅（表示は文字の倍率だけ広げる）
          return { ...previous, list: clamp(current.startWidth + delta / current.scale, 220, 460) }
        }

        return { ...previous, side: clamp(current.startWidth - delta, SIDE_PANE_MIN_WIDTH, 720) }
      })
    }

    const stopResize = (): void => {
      resizeRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', stopResize)
    window.addEventListener('pointercancel', stopResize)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', stopResize)
      window.removeEventListener('pointercancel', stopResize)
    }
  }, [])

  // 最初のデータ（タスク・カテゴリなど）がそろったか。URL で開いたタスクの確認に使う
  const [initialDataLoaded, setInitialDataLoaded] = useState(false)

  const startWithData = useCallback(async (): Promise<void> => {
    await loadInitialData()
    setInitialDataLoaded(true)
    await syncTimer()
  }, [loadInitialData, syncTimer])

  const handleSetupComplete = useCallback(async () => {
    setIsFirstLaunch(false)
    await startWithData()
  }, [startWithData])

  // 起動したときと、読み込めなかったあとの「再試行」
  const loadFirstData = useCallback((): void => {
    startWithData().catch((error) => {
      setInitialLoadError(error instanceof Error ? error.message : 'データを読み込めませんでした')
    })
  }, [startWithData])

  useEffect(() => {
    if (isFirstLaunch === false) loadFirstData()
  }, [isFirstLaunch, loadFirstData])

  // カテゴリの絞り込みも、見ている人ごとに端末へ覚える。
  // 以前のガントが覚えていた絞り込みは、ガントが設定を書き直す前に読んでおく
  const [oldGanttSettings] = useState(() => { try { return window.localStorage.getItem(GANTT_VIEW_SETTINGS_STORAGE_KEY) } catch { return null } })
  const [categoryFilterReady, setCategoryFilterReady] = useState(false)
  const categoryFilterStorageKey = `hakobi-list-category:${currentUser?.id ?? 'local'}`
  useEffect(() => {
    if (!initialDataLoaded) return
    const categoryIds = categories.map((category) => category.id)
    if (categoryFilterReady) {
      setCategoryFilter((previous) => keepKnownCategories(previous, categoryIds))
      return
    }
    let stored: string | null = null
    try { stored = window.localStorage.getItem(categoryFilterStorageKey) } catch { /* 読めなければ絞り込まない */ }
    setCategoryFilter(readCategoryFilter(stored, oldGanttSettings, categoryIds))
    setCategoryFilterReady(true)
  }, [categories, categoryFilterReady, categoryFilterStorageKey, initialDataLoaded, oldGanttSettings])
  useEffect(() => {
    if (!categoryFilterReady) return
    try { window.localStorage.setItem(categoryFilterStorageKey, JSON.stringify(borrowedFiltersRef.current?.categories ?? categoryFilter)) } catch { /* 覚えられなくても絞り込みは使える */ }
  }, [categoryFilter, categoryFilterReady, categoryFilterStorageKey])

  // はじめて使う人には使い方を、前の版から使っている人には場所が変わったことを、1つの知らせで一度だけ伝える
  const gettingStartedKey = `hakobi-getting-started:${currentUser?.id ?? 'local'}`
  const hasTeam = users.length > 0
  useEffect(() => {
    if (!initialDataLoaded || isFirstLaunch !== false || isStandaloneGanttWindow || isStandaloneTaskReportWindow) return
    const timer = window.setTimeout(() => {
      const told = readLocal(MOVED_NOTICE_KEY)
      const guided = readLocal(gettingStartedKey)
      if (told && guided) return
      const moved = !told && (guided !== null || initialPanes.previous !== null || initialPanes.hadTodayRail)
      writeLocal(gettingStartedKey, '1')
      if (!told) writeLocal(MOVED_NOTICE_KEY, moved ? 'moved' : 'new')
      // 覚えられない端末では、開くたびに出てしまうので出さない
      if (!readLocal(gettingStartedKey)) return
      showToast(moved
        ? `画面の場所が変わりました。計画・ToDo・記録は「今日」${hasTeam ? '、チームは「報告」' : ''}の中にあります`
        : 'はじめての方へ: 毎日することを3つの手順にまとめました',
      'info', { key: 'getting-started', label: moved ? '変わった場所を見る' : '使い方を見る', run: () => setShowGettingStarted(true) })
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [gettingStartedKey, hasTeam, initialDataLoaded, initialPanes, isFirstLaunch, isStandaloneGanttWindow, isStandaloneTaskReportWindow, showToast])

  // 案内を開いたら、同じ案内の知らせは消す（小窓の手前に残って文を隠していた）
  useEffect(() => {
    if (showGettingStarted && toasts.some((toast) => toast.key === 'getting-started')) setToasts((prev) => prev.filter((toast) => toast.key !== 'getting-started'))
  }, [showGettingStarted, toasts])

  // 詳細を開いたタスクを覚え、Ctrl+K の「最近開いたタスク」に出す
  const recentKey = recentTasksKey(currentUser?.id)
  useEffect(() => {
    if (!initialDataLoaded || !urlTaskId) return
    try {
      window.localStorage.setItem(recentKey, JSON.stringify(pushRecentTask(parseRecentTasks(window.localStorage.getItem(recentKey)), urlTaskId)))
    } catch { /* 覚えられなくても、Ctrl+K では名前で探せる */ }
  }, [initialDataLoaded, recentKey, urlTaskId])

  const handleExportClipboard = useCallback(async () => {
    const result = await window.api.markdownExport('clipboard')
    showToast(result.message, result.success ? 'success' : 'error')
  }, [showToast])

  const handleThemeModeChange = useCallback(async (mode: ThemeMode) => {
    setThemeMode(mode)
    await window.api.settingsSet('themeMode', mode)
  }, [])

  const handleFontFamilyChange = useCallback(async (value: string) => {
    setFontFamily(value)
    await window.api.settingsSet('fontFamily', value)
  }, [])

  const handleFontScaleChange = useCallback(async (value: string) => {
    setFontScale(value)
    await window.api.settingsSet('fontScale', value)
  }, [])

  useEffect(() => {
    const unsubQuickAdd = window.api.onShortcutQuickAdd(() => {
      // 設定などの小窓の後ろに隠れて開くと、見えない欄に打つことになる
      if (isDialogBlocking('[aria-label="移動・操作"], [aria-labelledby="quick-add-title"]')) {
        showToast('開いている小窓を閉じてから追加してください', 'info', { key: BEHIND_DIALOG_TOAST_KEY })
        return
      }
      setShowCommandPalette(false)
      setQuickAddDefaults(null)
      setQuickAddAway(false)
      setShowQuickAdd(true)
    })
    const unsubExport = window.api.onShortcutExport(() => handleExportClipboard())
    return () => {
      unsubQuickAdd()
      unsubExport()
    }
  }, [handleExportClipboard, showToast])

  // 検索の絞り込みは入力より少し遅れて反映してよい。1文字ごとに全画面を描き直すと入力が重くなるため
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const q = deferredSearchQuery.trim()
  const multiUser = users.length > 0
  const isAdmin = currentUser?.role === 'admin'

  // サーバーとのつながり（サーバー版だけ）。一度つながったあとに2秒以上切れていたら上に帯を出す。
  // 一瞬の切断や、起動直後のつながる前には出さない
  const [serverDisconnected, setServerDisconnected] = useState(false)
  useEffect(() => {
    if (!multiUser) return
    let everConnected = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = window.api.onConnectionChange((connected) => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (connected) {
        everConnected = true
        setServerDisconnected(false)
        return
      }
      if (everConnected) timer = setTimeout(() => setServerDisconnected(true), 2000)
    })
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      unsubscribe()
      setServerDisconnected(false)
    }
  }, [multiUser])
  const hiddenPrivateTodoIds = useMemo(() => new Set(todos.filter((todo) => {
    const otherOwner = todo.personal_owner_id && todo.personal_owner_id !== currentUser?.id
    if (otherOwner && !showMembersPersonal) return true
    return scopeLens === 'team' && Boolean(todo.is_personal || todo.legacy_excluded)
  }).map((todo) => todo.id)), [currentUser?.id, scopeLens, showMembersPersonal, todos])
  const lockedTodoIds = useMemo(() => new Set(
    todos.filter((todo) => todo.personal_owner_id && todo.personal_owner_id !== currentUser?.id).map((todo) => todo.id)
  ), [currentUser?.id, todos])
  // 上部の「進捗」タブに出す新着の件数（サーバー版のみ。進捗タブを開いている間は 0）
  const progressUnseenCount = useProgressUnseenCount(users.length > 0 ? currentUser?.id ?? null : null, activeView === 'progress', hiddenPrivateTodoIds)
  // リンク先が表示範囲にないときは、画面共有中の表示設定を変えずに知らせる。
  const deepLinkTaskIdRef = useRef(initialUrlState.taskId)
  useEffect(() => {
    const id = deepLinkTaskIdRef.current
    if (!id || !initialDataLoaded || !todosLoaded || !usersLoaded) return
    deepLinkTaskIdRef.current = null
    if (!todos.some((todo) => todo.id === id) || hiddenPrivateTodoIds.has(id)) showToast('タスクを表示できません。公開範囲または表示設定を確認してください', 'info')
  }, [hiddenPrivateTodoIds, initialDataLoaded, showToast, todos, todosLoaded, usersLoaded])

  // レンズ以外の検索・担当・カテゴリ絞り込みとは分離し、詳細や依存候補にも同じ集合を使う。
  const lensTodos = useMemo(
    () => hiddenPrivateTodoIds.size === 0 ? todos : todos.filter((todo) => !hiddenPrivateTodoIds.has(todo.id)),
    [hiddenPrivateTodoIds, todos]
  )
  // 文の中のリンクに名前を出すタスク。報告タブは定例で映す画面で、「自分だけ」のタスクはいつも出さないので、リンクの名前も出さない
  const linkTodos = useMemo(
    () => activeView === 'report' ? lensTodos.filter((todo) => !todo.is_personal && !todo.legacy_excluded) : lensTodos,
    [activeView, lensTodos]
  )
  const lensPlanItems = useMemo(
    () => scopeLens === 'personal'
      ? todayPlanItems
      : todayPlanItems.filter((item) => !hiddenPrivateTodoIds.has(item.todo_id)),
    [hiddenPrivateTodoIds, scopeLens, todayPlanItems]
  )
  const lensSelectedPlanItems = useMemo(
    () => scopeLens === 'personal'
      ? selectedPlanItems
      : selectedPlanItems.filter((item) => !hiddenPrivateTodoIds.has(item.todo_id)),
    [hiddenPrivateTodoIds, scopeLens, selectedPlanItems]
  )

  // 検索用の文字列（タスクごと）。1文字ごとに全タスクを見直さないよう、検索しているあいだはまとめておく
  const searching = q !== ''
  const searchTextByTodo = useMemo(() => {
    if (!searching) return null
    const subTasksByTodo = groupSubTasks(allSubTasks)
    return new Map(todos.map((todo) => [todo.id, todoSearchText(todo, subTasksByTodo.get(todo.id))]))
  }, [allSubTasks, searching, todos])
  const matchesListFilters = useMemo(() => makeTaskMatcher(
    { assignee: assigneeFilter, categoryIds: categoryFilter, query: q }, showArchived,
    // 追加したばかりのタスクはまだ一覧にないので、その場で作る（検索に当たるのに「表示されません」と知らせない）
    (todo) => searchTextByTodo?.get(todo.id) ?? todoSearchText(todo)
  ), [assigneeFilter, categoryFilter, q, searchTextByTodo, showArchived])

  const compareTodos = useCallback((a: Todo, b: Todo): number => {
    if (a.status === 'archived' && b.status !== 'archived') return 1
    if (a.status !== 'archived' && b.status === 'archived') return -1

    if (sortField === 'sort_order') {
      return (a.sort_order ?? 0) - (b.sort_order ?? 0)
    }
    // 並べ替えたときは、完了したタスクを後ろにまとめる（手動の並びはそのまま）
    if (a.status === 'done' && b.status !== 'done') return 1
    if (a.status !== 'done' && b.status === 'done') return -1

    let aVal: string | number
    let bVal: string | number

    if (sortField === 'title') {
      aVal = a.title.toLowerCase()
      bVal = b.title.toLowerCase()
    } else if (sortField === 'due_date') {
      aVal = a.due_date ?? (sortDir === 'asc' ? '\uffff' : '')
      bVal = b.due_date ?? (sortDir === 'asc' ? '\uffff' : '')
    } else {
      aVal = (a[sortField] as number) ?? 0
      bVal = (b[sortField] as number) ?? 0
    }

    if (aVal < bVal) return sortDir === 'asc' ? -1 : 1
    if (aVal > bVal) return sortDir === 'asc' ? 1 : -1
    return 0
  }, [sortDir, sortField])

  // 計測中は App が毎秒描き直されるので、絞り込みと並べ替えは元のデータが変わったときだけ計算し直す
  const filteredTodos = useMemo(
    () => lensTodos.filter((todo) => matchesListFilters(todo)).sort(compareTodos),
    [compareTodos, lensTodos, matchesListFilters]
  )
  const sortedLensTodos = useMemo(() => lensTodos.slice().sort(compareTodos), [compareTodos, lensTodos])
  // ToDoリスト（中の項目をチェックして使うタスク）の項目の進み具合。一覧・カンバンのバッジに使う
  const checklistSummaries = useMemo(() => buildChecklistSummaries(todos, allSubTasks), [allSubTasks, todos])
  // ToDoリストの項目（リストごと・並び順どおり）と、予定の「今日のToDo」。上のタブと切り替えに出す件数も、ここから数える
  const listItemsByTodo = useMemo(
    () => groupListItems(new Set(todos.filter((todo) => todo.list_mode).map((todo) => todo.id)), allSubTasks),
    [allSubTasks, todos]
  )
  const listUserId = multiUser ? currentUser?.id ?? null : null
  const myListTodos = useMemo(
    () => lensTodos.filter((todo) => isActiveList(todo) && isMyList(todo, listItemsByTodo.get(todo.id) ?? [], listUserId)),
    [lensTodos, listItemsByTodo, listUserId]
  )
  const quickAddLists = useMemo(() => myListTodos.filter((todo) =>
    todo.status !== 'on_hold' && (!todo.personal_owner_id || todo.personal_owner_id === listUserId)
  ), [myListTodos, listUserId])
  const reviewUserId = multiUser ? currentUser?.id : null
  const myTodayGroups = useMemo(
    () => buildTodayGroups(myListTodos, listItemsByTodo, listUserId, todayKey),
    [listItemsByTodo, listUserId, myListTodos, todayKey]
  )
  const todoRemainingCount = countRemaining(myTodayGroups)
  const reportTodos = useMemo(
    () => lensTodos.filter((todo) => !todo.is_personal && !todo.legacy_excluded && matchesListFilters(todo, true)).sort(compareTodos),
    [compareTodos, lensTodos, matchesListFilters]
  )

  // 「まとめて報告」は、検索・カテゴリの絞り込みに関係なく自分の担当をすべて出す
  const batchReportTodos = useMemo(
    () => lensTodos.filter((todo) => !todo.is_personal && !todo.legacy_excluded && todo.status !== 'archived').sort(compareTodos),
    [compareTodos, lensTodos]
  )

  // タイマーの秒更新では変化せず、概要の集計元が実際に変わったときだけ更新されるキー。
  const overviewDataRevision = useMemo(() => JSON.stringify({
    todos: todos.map((todo) => [
      todo.id, todo.updated_at, todo.status, todo.progress, todo.priority, todo.due_date,
      todo.category_id, todo.assignee_id, (todo.co_assignees ?? []).map((item) => item.user_id)
    ]),
    subTasks: allSubTasks.map((subTask) => [
      subTask.id, subTask.todo_id, subTask.title, subTask.done, subTask.progress,
      subTask.completed_at, subTask.start_date, subTask.due_date, subTask.assignee_id
    ]),
    categories: categories.map((category) => [category.id, category.name, category.color, category.is_private]),
    users: users.map((user) => [user.id, user.display_name, user.color, user.is_active])
  }), [allSubTasks, categories, todos, users])

  const selectedTodo = lensTodos.find((todo) => todo.id === selectedTodoId) ?? null
  // 開いていたタスクが読み直しで消えたら（ほかの人が削除したなど）、詳細にその理由を出す
  const lastSelectedRef = useRef<Todo | null>(null)
  if (selectedTodo) lastSelectedRef.current = selectedTodo
  const goneTodo = !selectedTodo && lastSelectedRef.current?.id === selectedTodoId && !todos.some((todo) => todo.id === selectedTodoId)
    ? lastSelectedRef.current : null

  // ほかの画面から全画面の詳細に移ったときは、詳細にその画面へ戻るボタンを出す。タブで画面を変えたら消す
  const [detailReturnView, setDetailReturnView] = useState<CenterView | null>(null)
  // チームの数（超過・遅れ・報告なし）から開いたときに、開いた画面へ一度だけ渡す絞り込み（画面は開いたときにだけ読む）
  const [ganttInitialHealthFilter, setGanttInitialHealthFilter] = useState<'overdue' | 'behind' | null>(null)
  const [reportFocusAssigneeId, setReportFocusAssigneeId] = useState<string | null>(null)
  // 定例の前日の通知から「まとめて報告」を開く合図（押すたびに変わる値）
  const [reportBatchRequest, setReportBatchRequest] = useState<number | null>(null)
  // Ctrl+K の「記録」から開く、過去の定例のメモ
  const [meetingRecordRequest, setMeetingRecordRequest] = useState<MeetingRecordRequest | null>(null)
  // チームからほかの人のタスクをガントで見るときは、その人だけに絞る。カテゴリと検索は外す（押した件数と、出る件数をそろえるため）。
  // ガントを離れたら元の絞り込みに戻す
  const borrowFiltersFor = (userId: string): void => {
    borrowedFiltersRef.current ??= { assignee: assigneeFilter, categories: categoryFilter, query: searchQuery }
    setAssigneeFilter([userId])
    setCategoryFilter([])
    setSearchQuery('')
  }
  useEffect(() => {
    if (activeView === 'gantt' || !borrowedFiltersRef.current) return
    const previous = borrowedFiltersRef.current
    borrowedFiltersRef.current = null
    setAssigneeFilter(previous.assignee)
    setCategoryFilter(previous.categories)
    setSearchQuery(previous.query)
  }, [activeView])
  useEffect(() => {
    if (activeView !== 'gantt' && ganttInitialHealthFilter) setGanttInitialHealthFilter(null)
    if (activeView !== 'report' && reportFocusAssigneeId) setReportFocusAssigneeId(null)
    if (activeView !== 'report' && reportBatchRequest != null) setReportBatchRequest(null)
    if (activeView !== 'report' && meetingRecordRequest) setMeetingRecordRequest(null)
    // 通知から開いた投稿の場所も、離れたら忘れる（進捗タブに戻るたびに、同じ投稿を開き直さないように）
    if (activeView !== 'progress' && progressTimelineFocus) setProgressTimelineFocus(null)
    // 報告から全画面の詳細を開いたあと、報告へ戻らずにほかの画面へ移ったら、報告は先頭から始める
    if (activeView !== 'detail' && activeView !== 'report') clearReportReturn()
  }, [activeView, ganttInitialHealthFilter, meetingRecordRequest, progressTimelineFocus, reportBatchRequest, reportFocusAssigneeId])

  // 上部のタブで画面を切り替える。表示中のタブをもう一度押しても、ほかの画面には移らない
  // handOver は、開く画面へ一度だけ渡す値を入れる処理。画面と同時に変える（先に入れると、開く前に消える）
  const toggleCenterView = useCallback(async (view: CenterView, handOver?: () => void) => {
    if (view === activeView) return true
    if (!(await confirmLeaveDetail('別の画面へ移動しますか？'))) return false
    handOver?.()
    setDetailReturnView(null)
    setActiveView(view)
    setDetailPanelOpen(false)
    return true
  }, [activeView, confirmLeaveDetail])

  const tabs = useMemo(() => viewTabs(multiUser, classicTabs), [classicTabs, multiUser])
  // タブごとに、最後に見ていた中の画面へ戻れるようにする（起動しているあいだだけ覚える）
  const focusSwitch = useRef<CenterView | null>(null)
  const lastTabViewsRef = useRef<Record<string, CenterView>>({})
  useEffect(() => {
    const tab = tabOf(tabs, activeView)
    if (tab) lastTabViewsRef.current[tab.key] = activeView
  }, [activeView, tabs])
  const openTab = (tab: ViewTab): void => {
    if (!tab.views.includes(activeView)) void toggleCenterView(viewToOpen(tab, lastTabViewsRef.current))
  }
  /** 使い方の案内で、前の版から使っている人に見せる */
  const movedPlaces: MovedPlace[] = classicTabs || readLocal(MOVED_NOTICE_KEY) !== 'moved' ? [] : [
    { before: '「計画」「ToDo」「記録」のタブ', now: '「今日」のタブの中です。左上の「予定」「ToDoリスト」「作業時間」で切り替えます' },
    ...(multiUser ? [{ before: '「チーム」のタブ', now: '「報告」のタブの中の「メンバー」です' }] : []),
    { before: '右の「今日の予定」', now: '「今日」のタブの「予定」です' },
    {
      before: '左のカテゴリとタスクの一覧',
      now: '画面を広く使えるように、閉じて始まります。上の「表示」から開けます',
      action: initialPanes.previous ? { label: '前と同じように開く', run: () => setPaneLayouts(initialPanes.previous!) } : undefined
    }
  ]
  const toggleClassicTabs = (): void => {
    writeLocal(CLASSIC_TABS_KEY, classicTabs ? '0' : '1')
    setClassicTabs(!classicTabs)
  }

  // 画面を移って、全画面の詳細を開く（パネルの「全画面で開く」・画面全体を覆う定例モード・狭い窓から）
  const openTodoFull = useCallback(async (id: string, focus: TaskDetailFocusTarget = 'title', pressed: HTMLElement | null = null) => {
    if (!(await confirmLeaveDetail('詳細を全画面で開きますか？', '開く'))) return
    if (activeView === 'report') markReportReturn(id, currentUser?.id ?? null, pressed)
    setSelectedTodoId(id)
    setDetailReturnView(activeView)
    setActiveView('detail')
    window.setTimeout(() => requestTaskDetailFocus(focus), 30)
  }, [activeView, confirmLeaveDetail, currentUser?.id])

  // タスクを押したら、今の画面を見たまま右のパネルで詳細を開く（全画面の詳細を見ているときは、そこで中身を替える）。
  // Ctrl+K や知らせから開くときは focus を渡し、押した小窓が閉じたあとで詳細の中へフォーカスを移す
  // 詳細を開いたときに並んでいた順（パネルの「前のタスク」「次のタスク」で移る順）と、読んだ画面
  const [taskOrder, setTaskOrder] = useState<(TaskOrder & { view: CenterView }) | null>(null)
  const meetingOpenRef = useRef(false)
  const openTodoDetail = useCallback(async (id: string, focus?: TaskDetailFocusTarget) => {
    const main = document.getElementById('hakobi-main')
    const tooNarrow = main && !detailPanelOpen && activeView !== 'gantt'
      && main.clientWidth - paneWidths.side < MIN_WIDTH_BESIDE_DETAIL * fontScaleFactor
    // 定例モードは画面全体を覆うので、通知や Ctrl+K から開いたタスクも、その裏のパネルには出さない
    const focused = document.activeElement
    // ガントのバーのようにフォーカスが移らない所を押すと、本文全体（data-focus-region）にフォーカスがある
    const opener = focused instanceof HTMLElement && focused.closest('#hakobi-main, #hakobi-task-list') && !focused.hasAttribute('data-focus-region') ? focused : null
    if (activeView !== 'detail' && (tooNarrow || meetingOpenRef.current)) return openTodoFull(id, focus, opener)
    if (id !== selectedTodoId && !(await confirmLeaveDetail('別のタスクへ移動しますか？'))) return
    detailOpenerRef.current = opener
    if (activeView !== 'detail') {
      const order = readTaskOrder(id, opener)
      setTaskOrder({ view: activeView, ...order })
      // Ctrl+K などから画面の外のタスクを開くときは、ガントとカンバンがそのタスクまで送るので、見ている所を留めない
      const viewReveals = !opener && (activeView === 'gantt' || activeView === 'kanban') && isTaskHidden(id)
      if (!detailPanelOpen && !viewReveals) holdMain(opener ?? findTaskOpener(id, order.region))
    }
    setSelectedTodoId(id)
    setDetailPanelOpen(activeView !== 'detail')
    if (focus) window.setTimeout(() => requestTaskDetailFocus(focus), 30)
  }, [activeView, confirmLeaveDetail, detailPanelOpen, fontScaleFactor, openTodoFull, paneWidths.side, selectedTodoId])
  openTodoDetailRef.current = openTodoDetail

  // 「戻る」や再読み込みで開いたパネルは、その画面の並びをまだ読んでいない。画面が描かれるのを待って読む
  const taskOrderView = taskOrder?.view
  // 担当の絞り込みが決まる前の並びで決めると、「次のタスク」で隠れている人のタスクへ進んでしまう
  const assigneeFilterSettled = usersLoaded && (assigneeDefaultApplied || !currentUser || users.length === 0)
  useEffect(() => {
    if (!assigneeFilterSettled || activeView === 'detail' || !detailPanelOpen || !selectedTodoId || taskOrderView === activeView) return
    let tries = 0
    const timer = window.setInterval(() => {
      const order = readTaskOrder(selectedTodoId, null)
      tries += 1
      if (tries < 20 && !order.ids.includes(selectedTodoId)) return
      window.clearInterval(timer)
      setTaskOrder({ view: activeView, ...order })
    }, 100)
    return () => window.clearInterval(timer)
  }, [activeView, assigneeFilterSettled, detailPanelOpen, selectedTodoId, taskOrderView])

  const lensTodoIds = useMemo(() => new Set(lensTodos.filter((todo) => showArchived || todo.status !== 'archived').map((todo) => todo.id)), [lensTodos, showArchived])
  const positionInOrder = (id: string): TaskPosition | null => taskOrder && taskOrder.view === activeView
    ? taskPosition(taskOrder.ids, id, (todoId) => lensTodoIds.has(todoId))
    : null
  const openTaskPosition = detailPanelOpen && selectedTodoId ? positionInOrder(selectedTodoId) : null
  const openTaskPositionRef = useRef(openTaskPosition)
  openTaskPositionRef.current = openTaskPosition
  const taskOrderRegion = taskOrder?.region ?? 'hakobi-main'
  // パネルを開いたまま、並びの前後のタスクに替える。何件見ても、ブラウザの「戻る」1回でパネルが閉じるように履歴は積まない
  const showInPanel = useCallback((id: string) => {
    detailOpenerRef.current = null
    replaceUrlForRef.current = urlKey(activeView, id)
    setSelectedTodoId(id)
    revealTask(id, taskOrderRegion)
  }, [activeView, taskOrderRegion])
  // 書いた内容の保存を待っているあいだに続けて押したら、待っている移り先から数える
  const movingToRef = useRef<string | null>(null)
  const moveInPanel = async (step: 'previous' | 'next'): Promise<void> => {
    const from = movingToRef.current ?? selectedTodoId
    const id = from && positionInOrder(from)?.[step]
    if (!id) return
    movingToRef.current = id
    const leaving = await confirmLeaveDetail('別のタスクへ移動しますか？')
    if (movingToRef.current !== id) return
    movingToRef.current = null
    if (leaving) showInPanel(id)
  }
  // 依存関係の相手は、右のパネルでも全画面でも同じ場所に開き、元のタスクへ戻れるようにする
  const [linkTrail, setLinkTrail] = useState<LinkTrail | null>(null)
  const openLinkedTask = async (id: string): Promise<void> => {
    if (!selectedTodoId || !(await confirmLeaveDetail('別のタスクへ移動しますか？'))) return
    setLinkTrail(followLink(linkTrail, selectedTodoId, id))
    if (activeView === 'detail') setSelectedTodoId(id)
    else showInPanel(id)
    window.setTimeout(() => requestTaskDetailFocus('title'), 30)
  }
  // 文の中のタスクの札。詳細の中では依存関係の相手と同じように開き、ほかは今の画面の右に開く
  const openTaskFromText = (id: string, link: HTMLElement): void => {
    if (activeView !== 'detail' && !link.closest('#hakobi-side-panel')) void openTodoDetail(id)
    else if (id === selectedTodoId) requestTaskDetailFocus('title')
    else void openLinkedTask(id)
  }
  // 詳細を閉じたら、たどった道筋は忘れる（あとで一覧から同じタスクを開いたときに、前の道筋が生き返らないように）
  const detailShown = activeView === 'detail' || detailPanelOpen
  useEffect(() => { if (!detailShown) setLinkTrail(null) }, [detailShown])
  const linkedFromId = linkOrigin(linkTrail, selectedTodoId)
  const linkedFromTodo = linkedFromId ? lensTodos.find((todo) => todo.id === linkedFromId) : undefined

  const openNotifications = useCallback((page: 'list' | 'settings' = 'list') => {
    setShowNotifications(page)
    void loadNotifications().catch((error) => {
      console.error('Failed to load notifications', error)
      showToast('通知を読み込めませんでした', 'error')
    })
  }, [loadNotifications, showToast])

  const handleSelectNotification = useCallback(async (notification: UserNotification): Promise<void> => {
    try {
      if (notification.read_at == null) {
        await window.api.notificationMarkRead(notification.id)
      }
      await loadNotifications()
      if (notification.tweet_id || ((notification.type === 'progress_reply' || notification.type === 'progress_reaction' || notification.type === 'mention' || notification.type === 'tweet') && notification.progress_note_id)) {
        if (!(await confirmLeaveDetail('「進捗」へ移動しますか？'))) return
        setProgressTimelineFocus({
          date: getDateKeyFromIso(notification.created_at),
          todoId: notification.todo_id,
          noteId: notification.progress_note_id,
          commentId: notification.progress_comment_id,
          tweetId: notification.tweet_id,
          nonce: Date.now()
        })
        setActiveView('progress')
        setDetailPanelOpen(false)
      } else if (notification.type === 'report_reminder') {
        // 報告のリマインドは、自分の未報告を並べた「まとめて報告」を開く
        if (!(await confirmLeaveDetail('「報告」へ移動しますか？'))) return
        setReportBatchRequest(Date.now())
        setActiveView('report')
        setDetailPanelOpen(false)
      } else if (notification.todo_id) {
        void openTodoDetail(notification.todo_id, 'title')
      }
      setShowNotifications(false)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '通知を更新できませんでした', 'error')
    }
  }, [confirmLeaveDetail, loadNotifications, openTodoDetail, showToast])

  /** Ctrl+K の「記録」で選んだものを開く */
  const openRecord = async (target: RecordTarget): Promise<void> => {
    if (target.kind === 'task') return openTodoDetail(target.todoId, 'title')
    if (target.kind === 'meeting') {
      if (!(await confirmLeaveDetail('「報告」へ移動しますか？'))) return
      setMeetingRecordRequest({ meetingId: target.meetingId, memberId: target.memberId, nonce: Date.now() })
      setActiveView('report')
    } else {
      if (!(await confirmLeaveDetail('「進捗」へ移動しますか？'))) return
      setProgressTimelineFocus({ ...target, nonce: Date.now() })
      setActiveView('progress')
    }
    setDetailPanelOpen(false)
  }

  const handleMarkNotificationRead = useCallback(async (notification: UserNotification): Promise<void> => {
    try {
      await window.api.notificationMarkRead(notification.id)
      await loadNotifications()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '通知を既読にできませんでした', 'error')
    }
  }, [loadNotifications, showToast])

  const handleMarkAllNotificationsRead = useCallback(async (): Promise<void> => {
    try {
      await window.api.notificationMarkAllRead()
      await loadNotifications()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '通知を既読にできませんでした', 'error')
    }
  }, [loadNotifications, showToast])

  // デスクトップ版の OS 通知をクリックしたときも、通知一覧で選んだときと同じ画面を開く
  const notificationActionsRef = useRef({ openNotifications, handleSelectNotification, handleMarkNotificationRead })
  notificationActionsRef.current = { openNotifications, handleSelectNotification, handleMarkNotificationRead }
  // 開くか閉じると既読になり、残りがあれば次の1件に替わる
  useReminderToast(currentUser?.id ?? null, isRunning, (notification, others) => {
    if (!notification) { setToasts((prev) => prev.some((toast) => toast.key === REMINDER_TOAST_KEY) ? prev.filter((toast) => toast.key !== REMINDER_TOAST_KEY) : prev); return }
    showToast(`${notification.body}を知らせる時刻になりました${others > 0 ? `（ほか${others}件）` : ''}`, 'info', {
      label: '開く', run: () => void notificationActionsRef.current.handleSelectNotification(notification),
      key: REMINDER_TOAST_KEY, stay: true, onClose: () => void notificationActionsRef.current.handleMarkNotificationRead(notification)
    })
  })
  useEffect(() => {
    if (!currentUser) return undefined
    return window.api.onOpenNotification((notificationId) => {
      if (!notificationId) {
        notificationActionsRef.current.openNotifications()
        return
      }
      void window.api.notificationList().then((items) => {
        const notification = items.find((item) => item.id === notificationId)
        if (notification) void notificationActionsRef.current.handleSelectNotification(notification)
        else notificationActionsRef.current.openNotifications()
      }).catch(() => notificationActionsRef.current.openNotifications())
    })
  }, [currentUser])

  const beginResize = useCallback((key: PaneKey, startWidth: number, event: React.PointerEvent<HTMLDivElement>, scale = 1) => {
    event.preventDefault()
    resizeRef.current = { key, startX: event.clientX, startWidth, scale }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  const closeDetailPanel = useCallback(async () => {
    if (!(await confirmLeaveDetail('詳細を閉じますか？', '閉じる'))) return
    // 押した所（描き直されて無くなっていれば、そのタスクの行やカード）
    const opener = detailOpenerRef.current?.isConnected ? detailOpenerRef.current : selectedTodoId ? findTaskOpener(selectedTodoId, taskOrderRegion) : null
    // フォーカスは押した所へ戻す。そこが画面の外なら、画面を動かさずに、いま見ている行へ移す
    const target = rowInView(taskOrderRegion, opener) ?? opener ?? document.getElementById('hakobi-main')
    holdMain(opener)
    setDetailPanelOpen(false)
    window.requestAnimationFrame(() => target?.focus({ preventScroll: true }))
  }, [confirmLeaveDetail, selectedTodoId, taskOrderRegion])

  const handleAdd = useCallback(async (data: CreateTodoInput) => {
    const created = await window.api.todoCreate(data)
    // 保存は済んでいる。一覧の読み直しの失敗まで「追加できなかった」と出すと、押し直して2つできる
    try { await loadTodos() }
    catch { setTodos((rows) => rows.some((row) => row.id === created.id) ? rows : [...rows, created]) }
    return created
  }, [loadTodos])

  // 追加したタスクが今の絞り込みで一覧に出ないと「消えた」と思われるので、そのときは理由と解除ボタンを出す
  // ガントに渡す「タスクを開く」。選択が変わっても同じ関数のままにして、ガントを描き直さない
  const selectTodoStable = useCallback((id: string) => openTodoDetailRef.current(id), [])
  const ganttShowsRef = useRef<((todo: Todo) => boolean) | null>(null)
  const handleAdded = (created: Todo[]): void => {
    if (created.length === 0) return
    const first = created[0]
    const hiddenByLens = scopeLens === 'team' && Boolean(first.is_personal)
    const hidden = created.filter((todo) => hiddenByLens || !matchesListFilters(todo))
    const label = hiddenByLens ? '自分だけのタスクを追加しました' : created.length === 1 ? [`「${first.title}」を追加しました`, recurrenceDoneMessage(first)].filter(Boolean).join('。') : `${created.length}件のタスクを追加しました`
    const count = (todos: Todo[]): string => todos.length === created.length ? '' : `${todos.length}件は、`
    if (hidden.length === 0) {
      const tell = (offGantt: Todo[]): void => showToast(offGantt.length === 0 ? label : `${label}。${count(offGantt)}今のガントの絞り込みでは表示されません`, 'success', { label: '開く', run: () => void openTodoDetailRef.current((offGantt[0] ?? first).id, 'title') })
      // 「期限超過」などのガントだけの絞り込みは、追加したタスクがガントに届いてから確かめる
      if (activeView === 'gantt') window.setTimeout(() => tell(created.filter((todo) => ganttShowsRef.current?.(todo) === false)), 50)
      else tell([])
      return
    }
    const target = hidden[0]
    showToast(`${label}。${count(hidden)}今の絞り込みでは一覧に表示されません`, 'success', {
      label: '絞り込みを解除して開く',
      run: () => {
        setSearchQuery('')
        setShowArchived(false)
        setCategoryFilter((previous) => previous.includes(target.category_id ?? '') ? previous : [])
        setAssigneeFilter(null)
        if (hiddenByLens) setScopeLens('personal')
        void openTodoDetailRef.current(target.id, 'title')
      }
    })
  }

  const handleTableAdded = (created: Todo[]): void => {
    const hidden = created.filter((todo) => (scopeLens === 'team' && Boolean(todo.is_personal)) || !matchesListFilters(todo)).length
    void loadTodos().catch((error) => showToast(error instanceof Error ? error.message : '追加したタスクを読み込めませんでした', 'error'))
    notifyBulkAdded(created, hidden, showToast, loadTodos)
  }

  const defaultNewTaskAssigneeId = defaultAssigneeFor(assigneeFilter, currentUser?.id ?? null)
  // 1つのカテゴリに絞っているときは、新しいタスクもそのカテゴリにする
  const defaultNewTaskCategoryId = categoryFilter.length === 1 ? categoryFilter[0] || null : null
  const openQuickAdd = useCallback((defaults?: QuickAddDefaults): void => {
    setQuickAddDefaults(defaults ?? null)
    setQuickAddAway(false)
    setShowQuickAdd(true)
  }, [])
  const openSimilarTask = (id: string): void => {
    flushSync(() => setQuickAddAway(true))
    void openTodoDetailRef.current(id, 'title')
    showToast('書きかけのタスクは残っています', 'info', { label: '追加に戻る', key: 'quick-add-away', run: () => setQuickAddAway(false) })
  }

  // 一覧が空のときの「絞り込みを解除」。集計外を隠していてタスクが見えないこともあるので、それも戻す
  const clearListFilters = useCallback((): void => {
    setSearchQuery('')
    setCategoryFilter([])
    setAssigneeFilter(null)
    setScopeLens('personal')
  }, [])

  const handleDetailUpdate = useCallback(async (id: string, data: UpdateTodoInput) => {
    // 日程を変えたときは、依存関係でほかのタスクが動いたかを読み込み後に確かめて知らせる（ガントは自分の知らせに件数を入れる）
    if (!data.gantt_schedule && (data.start_date !== undefined || data.due_date !== undefined)) {
      scheduleWatchRef.current = { editedId: id, before: new Map(todosRef.current.map((todo) => [todo.id, scheduleKeyOf(todo)])) }
    }
    let saved: Todo
    try {
      saved = await saveTodo(id, data)
    } catch (error) {
      scheduleWatchRef.current = null
      throw error
    }
    // 知らせの「元に戻す」は、別の日の予定を開いてからも押せる。読み直すのは今開いている日
    try { await Promise.all([loadTodos(), loadSelectedPlan(selectedPlanDateRef.current), syncTimer()]) }
    catch (error) { showToast(`変更は保存しましたが、表示を更新できませんでした: ${error instanceof Error ? error.message : '再読み込みしてください'}`, 'error') }
    return saved
  }, [loadTodos, loadSelectedPlan, showToast, syncTimer])

  // 依存関係の後続が自動で動いたことの知らせ（後続はほかの人のタスクのこともあり、気づかないと計画を読み違える）
  useEffect(() => {
    const watch = scheduleWatchRef.current
    if (!watch) return
    scheduleWatchRef.current = null
    const moved = todos.filter((todo) => todo.id !== watch.editedId && watch.before.has(todo.id) && watch.before.get(todo.id) !== scheduleKeyOf(todo))
    if (moved.length === 0) return
    const first = moved[0]
    const range = `${first.start_date ? formatShortDate(first.start_date) : '—'}〜${first.due_date ? formatShortDate(first.due_date) : '—'}`
    const owner = first.assignee_name ? `（${first.assignee_name}）` : ''
    showToast(moved.length === 1
      ? `依存関係で、後続の「${first.title}」${owner}も ${range} に動きました`
      : `依存関係で、後続の${moved.length}件（「${first.title}」${owner}ほか）の日程も動きました`, 'success', { key: SCHEDULE_TOAST_KEY })
  }, [todos, showToast])

  // ToDoリストの項目のチェック（詳細・一覧の展開・「ToDoリスト」の画面）。すぐ画面に反映し、失敗したら戻す
  const [pendingListItemIds, setPendingListItemIds] = useState<Set<string>>(() => new Set())
  const handleToggleListItem = useCallback((item: SubTask): void => {
    if (pendingListItemIds.has(item.id)) return
    const nextDone = item.done ? 0 : 1
    setPendingListItemIds((previous) => new Set(previous).add(item.id))
    setAllSubTasks((previous) => previous.map((subTask) => subTask.id === item.id
      ? { ...subTask, done: nextDone, status: nextDone ? 'done' : 'not_started', progress: nextDone ? 100 : 0, completed_at: nextDone ? new Date().toISOString() : null }
      : subTask))
    void withSteps(item.todo_id, item.id, { done: Boolean(nextDone), expected_values: { done: Boolean(item.done) } })
      .then((patch) => window.api.subtaskUpdate(item.id, patch))
      .then((updated) => setAllSubTasks((previous) => previous.map((subTask) => subTask.id === updated.id ? updated : subTask)))
      .catch((error) => {
        setAllSubTasks((previous) => previous.map((subTask) => subTask.id === item.id ? item : subTask))
        if (!isStepsCancelled(error)) showToast(error instanceof Error ? error.message : '項目を更新できませんでした', 'error')
      })
      .finally(() => setPendingListItemIds((previous) => {
        const next = new Set(previous)
        next.delete(item.id)
        return next
      }))
  }, [pendingListItemIds, showToast])

  // 「ToDoリスト」の画面で、名前だけで ToDoリストを作る。担当は自分、今日から使い始める
  const handleCreateList = useCallback(async (title: string, personal: boolean): Promise<boolean> => {
    try {
      const created = await window.api.todoCreate({
        title,
        list_mode: 1,
        is_personal: personal ? 1 : 0,
        status: 'active',
        assignee_id: multiUser ? currentUser?.id ?? null : null,
        start_date: getTodayKey()
      })
      await loadTodos()
      showToast(`ToDoリスト「${created.title}」を作りました。項目を追加してください`)
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ToDoリストを作れませんでした', 'error')
      return false
    }
  }, [currentUser, loadTodos, multiUser, showToast])

  // 「ToDoリスト」の画面のチェックリストからの変更を、全体のサブタスクに反映する
  const handleListItemsChange = useCallback((todoId: string, update: (previous: SubTask[]) => SubTask[]): void => {
    setAllSubTasks((previous) => {
      const mine = previous.filter((subTask) => subTask.todo_id === todoId).sort((a, b) => a.sort_order - b.sort_order)
      return [...previous.filter((subTask) => subTask.todo_id !== todoId), ...update(mine)]
    })
  }, [])

  // サブタスクの期限は親タスクの期限を延長することがあるので、タスクも取り直す
  const handleUpdateSubTask = useCallback(async (id: string, data: UpdateSubTaskInput) => {
    const parent=allSubTasks.find(item=>item.id===id)?.todo_id
    // 「元に戻す」で完了に戻すときは、残ったチェック項目を聞かない
    const patch = parent && !data.restore_completed_at ? await withSteps(parent,id,data) : data
    const saved = await window.api.subtaskUpdate(id, patch)
    await Promise.all([loadAllSubTasks(), loadTodos()])
    return patch.stepDecision || saved.parent_due_date_extended_to ? null : saved
  }, [allSubTasks, loadAllSubTasks, loadTodos])

  const handleCreateSubTask = useCallback(async (todoId: string, data: CreateSubTaskInput) => {
    await window.api.subtaskCreate(todoId, data)
    await Promise.all([loadAllSubTasks(), loadTodos()])
  }, [loadAllSubTasks, loadTodos])

  const handleOpenGanttWindow = useCallback(async () => {
    await window.api.windowOpenGantt()
  }, [])

  const handleArchive = useCallback(async (id: string) => {
    const archived = todos.find((todo) => todo.id === id)
    const previousStatus = archived?.status
    const shown = navigationStateRef.current
    if (shown.selectedTodoId === id && (shown.activeView === 'detail' || shown.detailPanelOpen)
      && !(await confirmLeaveDetail('アーカイブしますか？', 'アーカイブする', false))) return
    let stopped = ''
    try {
      stopped = timerStopNotice(await window.api.todoArchive(id))
      await loadTodos()
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'アーカイブできませんでした', 'error')
      return
    }
    // 待っているあいだに別のタスクを開いていたら、そのまま見せておく。
    // パネルで見ていたタスクを片付けたら、続けて見られるように隣のタスクへ移る
    const stillShown = navigationStateRef.current.selectedTodoId === id
    const neighbor = stillShown ? openTaskPositionRef.current?.next ?? openTaskPositionRef.current?.previous : null
    if (neighbor) {
      showInPanel(neighbor)
    } else if (stillShown) {
      setSelectedTodoId(null)
      setDetailPanelOpen(false)
      // ほかの画面（報告・チームなど）から開いた詳細でアーカイブしたら、その画面へ戻る（「タスクを選択してください」だけの画面で行き止まりにしない）
      if (navigationStateRef.current.activeView === 'detail' && detailReturnView) {
        setDetailReturnView(null)
        setActiveView(detailReturnView)
      }
      // 詳細が消えるので、フォーカスを一覧の行（なければ本文）へ移す（「⋯」から操作するとページの先頭へ落ちていた）
      window.requestAnimationFrame(() => {
        if (!isFocusLost()) return
        ;(document.querySelector<HTMLElement>('[data-todo-row][tabindex="0"]') ?? document.getElementById('hakobi-main'))?.focus()
      })
    }
    if (archived?.personal_owner_deleted) {
      showToast(`「${archived.title}」をアーカイブしました`)
      return
    }
    showToast((archived ? `「${archived.title}」をアーカイブしました` : 'アーカイブしました') + stopped, 'success', {
      label: '元に戻す',
      run: () => {
        void window.api.todoUnarchive(id, previousStatus === 'archived' ? 'active' : previousStatus)
          .then(loadTodos)
          .then(() => showToast('元の状態に戻しました'))
          .catch((error: unknown) => showToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error'))
      }
    })
  }, [confirmLeaveDetail, detailReturnView, loadTodos, showInPanel, showToast, todos])

  // 繰り返しの今回分を飛ばす・元に戻す。見ていた回の代わりに、次の回（戻したら元の回）を同じ場所で開く
  const swapOccurrence = useCallback((from: string, to: string): void => {
    const shown = navigationStateRef.current
    if (shown.selectedTodoId !== from) return
    // 「次のタスク」で続きを見られるように、並びの同じ位置に置く
    setTaskOrder((order) => order && { ...order, ids: order.ids.map((id) => id === from ? to : id) })
    // 「← 元のタスク」でも、たどってきたタスクへ戻れるようにする
    setLinkTrail((trail) => trail && trail.at === from ? { ...trail, at: to } : trail)
    // 「戻る」で、もう出せない回に戻らないように、履歴は置き換える
    if (shown.activeView === 'detail') {
      replaceUrlForRef.current = urlKey('detail', to)
      setSelectedTodoId(to)
    } else if (shown.detailPanelOpen) showInPanel(to)
    window.setTimeout(() => requestTaskDetailFocus('title'), 30)
  }, [showInPanel])
  const skippingRef = useRef(false)
  const handleSkipRecurrence = useCallback(async (todo: Todo) => {
    if (skippingRef.current) return
    skippingRef.current = true
    const date = occurrenceDate(todo)
    const name = `「${todo.title}」${date ? `の${formatShortDate(date)}の回` : ''}`
    const reload = (): Promise<void> => loadTodos().catch((error: unknown) => showToast(`変更は保存しましたが、表示を更新できませんでした: ${error instanceof Error ? error.message : '再読み込みしてください'}`, 'error'))
    try {
      if (!(await confirmLeaveDetail('今回は飛ばしますか？', '飛ばす', false))) return
      let skipped: Awaited<ReturnType<typeof window.api.todoSkipRecurrence>>
      try {
        skipped = await window.api.todoSkipRecurrence(todo.id, {
          start_date: todo.start_date, due_date: todo.due_date, recurrence: todo.recurrence ?? null, recurrence_rule: todo.recurrence_rule ?? null,
          recurrence_skip_weekends: todo.recurrence_skip_weekends, recurrence_skip_holidays: todo.recurrence_skip_holidays
        })
      } catch (error) {
        showToast(error instanceof Error ? error.message : '今回を飛ばせませんでした', 'error')
        void loadTodos().catch(() => undefined)
        return
      }
      const { next, created } = skipped
      const nextDate = next && occurrenceDate(next)
      await reload()
      if (next) swapOccurrence(todo.id, next.id)
      const undo = async (): Promise<void> => {
        const shown = navigationStateRef.current
        const nextShown = created !== null && shown.selectedTodoId === created.id && (shown.activeView === 'detail' || shown.detailPanelOpen)
        try {
          // 次の回に書きかけがあれば、先に保存する（保存した分は手が付いたものとして残る）
          if (nextShown && !(await confirmLeaveDetail('飛ばす前に戻しますか？', '元に戻す', false))) return
          // 端末に残っている進捗ログの書きかけも、行き先を消さない
          const draft = created ? readDraftText(`progress-note-draft:${currentUser?.id ? `${currentUser.id}:` : ''}${created.id}`).trim() : ''
          const { next_kept } = await window.api.todoUndoSkipRecurrence(todo.id, created && draft ? { ...created, mark: '' } : created)
          // 消えた次の回を見せたままにしないように、読み直すより先に移る
          if (created && !next_kept) swapOccurrence(created.id, todo.id)
          await reload()
          showToast(next_kept
            ? `${name}を元に戻しました。次の回${nextDate ? `（${formatShortDate(nextDate)}）` : ''}は、もう先へ進んでいるか、変更か書きかけがあるので、そのままにしています`
            : `${name}を元に戻しました`, 'success', { key: `status:${todo.id}` })
        } catch (error) {
          showToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
        }
      }
      showToast(`${name}を飛ばしました${timerStopNotice(skipped)}。${nextDate ? `次は ${formatRecurrenceDates([nextDate])}です` : '次の回は、もう終わっているか作ってあります'}`, 'success', {
        label: '元に戻す',
        key: `status:${todo.id}`,
        run: () => void undo()
      })
    } finally {
      skippingRef.current = false
    }
  }, [confirmLeaveDetail, currentUser, loadTodos, showToast, swapOccurrence])

  const handleUnarchive = useCallback(async (id: string) => {
    try {
      // 状態を渡さなければ、アーカイブする前の状態（完了・保留中など）に戻る
      await window.api.todoUnarchive(id)
      await loadTodos()
      const title = todosRef.current.find((todo) => todo.id === id)?.title
      showToast(`${title ? `「${title}」を` : ''}元の状態に戻しました`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'アーカイブから戻せませんでした', 'error')
    }
  }, [loadTodos, showToast])

  const handleDelete = useCallback(async (id: string) => {
    try {
      await window.api.todoDelete(id)
      await loadTodos()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '削除できませんでした', 'error')
      return
    }
    if (selectedTodoId === id) {
      setSelectedTodoId(null)
      setDetailPanelOpen(false)
    }
    showToast('削除しました')
  }, [loadTodos, selectedTodoId, showToast])

  /** 状態の変更を戻す。あとからほかの人が変えた状態は消さず、保存で動いた日程も一緒に戻す */
  const undoStatus = useCallback((todo: Todo, saved: Todo, done: () => unknown, changed = { status: true, category: false }): void => {
    const undo = guardedUndo(changed.status ? restoredStatus(todo) : {}, saved)
    if (changed.category) {
      undo.category_id = todo.category_id
      undo.expected_values = { ...undo.expected_values, category_id: saved.category_id }
    }
    undoTodoUpdate(saved, undo, (data) => window.api.todoUpdate(todo.id, data)).then(
      () => { void loadTodos(); void done() },
      (error: unknown) => showToast(conflictMessage(error, '元に戻せませんでした'), 'error')
    )
  }, [loadTodos, showToast])

  // 送っているあいだに続けて押したときは受けない（押した時点の古い状態で、もう一度送ってしまう）
  const togglingDoneRef = useRef(new Set<string>())
  const handleToggleDone = useCallback(async (todo: Todo) => {
    if (togglingDoneRef.current.has(todo.id)) return
    togglingDoneRef.current.add(todo.id)
    try {
      const newStatus: Todo['status'] = todo.status === 'done'
        ? (todo.progress > 0 ? 'active' : 'not_started')
        : 'done'
      // 繰り返しタスクの次回分はDB層が完了時に自動生成する
      let saved: Todo
      try {
        saved = await saveTodo(todo.id, { status: newStatus })
      } catch (error) {
        if (isStepsCancelled(error)) return
        // 進捗ログと同じく、知らせからそのまま送り直せるようにする
        showToast(error instanceof Error ? error.message : '状態を変えられませんでした', 'error', { label: '再試行', run: () => { void handleToggleDoneRef.current(todo) } })
        return
      }

      // 一覧の丸は小さく押し間違えやすいので、完了にしたときは元に戻せるようにする
      const recurrenceMessage = newStatus === 'done' ? recurrenceDoneMessage(saved) : recurrenceReopenMessage(todo)
      const key = `status:${todo.id}`
      if (newStatus === 'done') {
        showToast(`「${todo.title}」を完了にしました${timerStopNotice(saved)}${await openSubTaskNote(todo)}${scheduleMovedNote(saved)}${recurrenceMessage ? `。${recurrenceMessage}` : ''}`, 'success', {
          label: '元に戻す',
          key,
          run: () => undoStatus(todo, saved, () => notifyReopenedRecurrence(todo, saved.recurrence_created_id, showToast, loadTodos))
        })
      } else if (saved.schedule_moved_count) {
        // 先行に合わせて日程が動いたときは、完了に戻すと元の日程にも戻る
        showToast(`「${todo.title}」の完了を取り消しました${scheduleMovedNote(saved)}${recurrenceMessage ? `。${recurrenceMessage}` : ''}`, 'success', {
          label: '元に戻す',
          key,
          run: () => undoStatus(todo, saved, () => showToast(`「${todo.title}」を完了に戻しました`))
        })
      } else if (recurrenceMessage) {
        showToast(`完了を取り消しました。${recurrenceMessage}`)
      }

      await loadTodos()
    } finally {
      togglingDoneRef.current.delete(todo.id)
    }
  }, [loadTodos, showToast, undoStatus])
  const handleToggleDoneRef = useRef(handleToggleDone)
  handleToggleDoneRef.current = handleToggleDone

  // カンバンでカードを別の列・カテゴリの段へ移す。完了化したら handleToggleDone と同じく
  // 繰り返しタスクの次回分作成（DB層が自動生成）を通知する。
  const handleKanbanMove = useCallback(async (todo: Todo, { status, categoryId }: KanbanChange) => {
    if (togglingDoneRef.current.has(todo.id)) return
    togglingDoneRef.current.add(todo.id)
    try {
      let saved: Todo
      try {
        // ほかの人が変えたばかりの状態やカテゴリを、動かす前の古い画面のまま上書きしない
        saved = await saveTodo(todo.id, {
          ...(status && { status }), ...(categoryId !== undefined && { category_id: categoryId }),
          expected_values: { ...(status && { status: todo.status }), ...(categoryId !== undefined && { category_id: todo.category_id }) }
        })
      } catch (error) {
        if (!isStepsCancelled(error)) showToast(conflictMessage(error, `${status ? '状態' : 'カテゴリ'}を変えられませんでした`), 'error')
        return
      }
      const places = (to: Todo): string => [
        categoryId !== undefined ? `カテゴリ「${to.category_name ?? '未分類'}」` : '',
        status ? KANBAN_STATUS_LABELS[to.status] : ''
      ].filter(Boolean).join('の')
      // 列を移したことを知らせ、その場で戻せるようにする（キーボードで移したときの読み上げにもなる）
      const recurrenceMessage = status === 'done' ? recurrenceDoneMessage(saved) : status && todo.status === 'done' ? recurrenceReopenMessage(todo) : null
      showToast(`「${todo.title}」を${places(saved)}にしました${timerStopNotice(saved)}${status === 'done' ? await openSubTaskNote(todo) : ''}${scheduleMovedNote(saved)}${recurrenceMessage ? `。${recurrenceMessage}` : ''}`, 'success', {
        label: '元に戻す',
        // 同じカードを続けて動かしたときは、前の「元に戻す」を置き換える（古い方を押すと逆の操作になる）
        key: `status:${todo.id}`,
        run: () => undoStatus(todo, saved, () => tellUndone(todo, saved, `「${todo.title}」を${places(todo)}に戻しました`, showToast, loadTodos), { status: Boolean(status), category: categoryId !== undefined })
      })
      await loadTodos()
    } finally {
      togglingDoneRef.current.delete(todo.id)
    }
  }, [loadTodos, showToast, undoStatus])

  // カンバンの「タスクごと」で、サブタスクを別の列へ移す。最後の1件が終わったら、親も完了にするか聞く
  const handleKanbanSubTaskMove = useCallback(async (subTask: SubTask, status: SubTaskStatus) => {
    if (togglingDoneRef.current.has(subTask.id)) return
    togglingDoneRef.current.add(subTask.id)
    try {
      let saved: SubTask
      let automatic = false
      try {
        const patch = await withSteps<UpdateSubTaskInput>(subTask.todo_id, subTask.id, { status, expected_values: { status: subTask.status } })
        automatic = Boolean(patch.stepDecision) && (JSON.parse(patch.stepDecision!.expected) as Step[]).some((step) => step.subtask_id === subTask.id && step.auto)
        saved = await window.api.subtaskUpdate(subTask.id, patch)
      } catch (error) {
        if (!isStepsCancelled(error)) showToast(conflictMessage(error, 'サブタスクの状態を変えられませんでした'), 'error')
        return
      }
      showToast(`サブタスク「${subTask.title}」を${KANBAN_STATUS_LABELS[status]}にしました`, 'success', {
        // チェック項目から進捗を自動で計算しているときは、項目をまとめて済みにすると進捗だけを戻せず、手動に戻すと自動の計算までは戻せない
        label: automatic ? undefined : '元に戻す',
        key: `subtask-status:${subTask.id}`,
        run: () => {
          void window.api.subtaskUpdate(subTask.id, {
            status: subTask.status, progress: subTask.progress,
            ...(subTask.completed_at && { restore_completed_at: subTask.completed_at }),
            expected_values: { status: saved.status, progress: saved.progress }
          }).then(
            () => { void loadAllSubTasks(); showToast(`サブタスク「${subTask.title}」を${KANBAN_STATUS_LABELS[subTask.status]}に戻しました`) },
            (error: unknown) => showToast(conflictMessage(error, '元に戻せませんでした'), 'error')
          )
        }
      })
      await loadAllSubTasks()
    } finally {
      togglingDoneRef.current.delete(subTask.id)
    }
    if (status !== 'done') return
    const siblings = await window.api.subtaskGetByTodo(subTask.todo_id).catch((): SubTask[] => [])
    const parent = todosRef.current.find((todo) => todo.id === subTask.todo_id)
    if (!parent || parent.status === 'done' || parent.status === 'archived' || siblings.length === 0 || siblings.some((item) => !item.done)) return
    const lane = findTaskOpener(parent.id, 'hakobi-main')?.closest('.hakobi-kanban-lane')
    if (!(await confirmAction(`「${parent.title}」のサブタスクがすべて終わりました。\nタスクも完了にしますか？`, { confirmLabel: '完了にする', cancelLabel: 'まだ続ける' }))) return
    const next = lane?.nextElementSibling ?? lane?.previousElementSibling
    // 聞いているあいだに変わっていれば、いまの状態から完了にする
    const latest = todosRef.current.find((todo) => todo.id === parent.id) ?? parent
    if (latest.status !== 'done') await handleKanbanMove(latest, { status: 'done' })
    // 完了したタスクの段は隠れるので、続けてキーで進められるよう、次の段の見出しへ移る
    window.requestAnimationFrame(() => {
      if (!lane || lane.isConnected || !isFocusLost()) return
      ;(next?.querySelector<HTMLElement>('h3 button') ?? next?.querySelector<HTMLElement>('.hakobi-kanban-fold') ?? document.getElementById('hakobi-main'))?.focus({ preventScroll: true })
    })
  }, [handleKanbanMove, loadAllSubTasks, showToast])

  const handleKanbanCreate = async (title: string, { status, categoryId, todoId }: KanbanPlace): Promise<string> => {
    if (todoId !== undefined) {
      // 担当の初期値は親タスクの主担当（詳細・報告タブのサブタスク追加と同じ）
      const parent = todosRef.current.find((todo) => todo.id === todoId)
      const created = await window.api.subtaskCreate(todoId, { title, status, assignee_id: parent?.assignee_id ?? null, start_date: getTodayKey() })
      await Promise.all([loadAllSubTasks(), loadTodos()]).then(
        // 続けて足すときは、知らせを重ねずに置き換える
        () => showToast(`サブタスク「${title}」を追加しました`, 'success', { key: `subtask-added:${todoId}` }),
        () => showToast(`「${title}」は追加済みです。一覧を再読み込みしてください`, 'error')
      )
      return created.id
    }
    const created = await window.api.todoCreate({
      title,
      status,
      category_id: categoryId !== undefined ? categoryId : defaultNewTaskCategoryId,
      assignee_id: defaultNewTaskAssigneeId,
      start_date: getTodayKey()
    })
    // 保存済みなら、一覧の読み直しだけが失敗しても再送を促さない。
    try {
      await loadTodos()
      handleAdded([created])
    } catch {
      showToast(`「${created.title}」は追加済みです。一覧を再読み込みしてください`, 'error')
    }
    return created.id
  }

  // 保存は済んでいるので、読み直しの失敗では「追加できなかった」とは出さない（もう一度送ると2つできる）
  const reloadCategories = useCallback(async () => {
    try { await loadCategories() }
    catch { showToast('カテゴリは保存しましたが、一覧を更新できませんでした。再読み込みしてください', 'error') }
  }, [loadCategories, showToast])

  // 追加と名前の変更の失敗は、カテゴリ一覧の入力欄の下に出す
  const handleCategoryAdd = useCallback(async (name: string, color: string, isPrivate: boolean) => {
    await window.api.categoryCreate(name, color, isPrivate)
    await reloadCategories()
  }, [reloadCategories])

  const handleCategoryUpdate = useCallback(async (id: string, data: UpdateCategoryInput) => {
    await window.api.categoryUpdate(id, data)
    await reloadCategories()
  }, [reloadCategories])

  const handleCategoryDelete = useCallback(async ({ id, name }: Category) => {
    const count = todos.filter((todo) => todo.category_id === id).length
    const effect = count ? `付いているタスク${count}件は消えず、「未分類」になります。` : '付いているタスクがあれば、消えずに「未分類」になります。'
    if (!(await confirmAction(`「${name}」を削除しますか？\n${effect}`, { confirmLabel: '削除する', danger: true }))) return
    const failed = (error: unknown, message: string): void => showToast(error instanceof Error ? error.message : message, 'error')
    try {
      await window.api.categoryDelete(id)
    } catch (error) { return failed(error, 'カテゴリを削除できませんでした') }
    const restore = async (): Promise<void> => {
      try {
        await window.api.categoryRestore(id)
      } catch (error) { return failed(error, 'カテゴリを元に戻せませんでした') }
      await Promise.all([reloadCategories(), loadTodos()])
      showToast(`「${name}」を元に戻しました`)
    }
    showToast(`「${name}」を削除しました`, 'success', { label: '元に戻す', run: () => void restore() })
    await reloadCategories()
    setCategoryFilter((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : previous)
    await loadTodos()
  }, [loadTodos, reloadCategories, showToast, todos])

  const handleCategoryReorder = useCallback(async (orderedIds: string[]) => {
    try {
      await window.api.categoryReorder(orderedIds)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'カテゴリを並べ替えられませんでした', 'error')
      return
    }
    await reloadCategories()
  }, [reloadCategories, showToast])

  const handleExportFile = useCallback(async () => {
    const result = await window.api.markdownExport('file')
    showToast(result.message, result.success ? 'success' : 'error')
  }, [showToast])

  const ganttAdd = useMemo(createGanttAddSession, [currentUser?.id])
  const kanbanDraftRef = useRef<KanbanAddDraft>({ open: null, titles: {}, unsent: [] })
  useUnloadGuard(() => {
    const { titles, unsent } = kanbanDraftRef.current
    return unsent.length > 0 || Object.values(titles).some((title) => Boolean(title?.trim()))
  })
  useUnloadGuard(() => {
    const { failures, pending } = ganttAdd.queue.snapshot()
    return pending || failures.length > 0 || Boolean(ganttAdd.draft.title.trim())
  })
  const startManualOrder = useCallback((ganttSwitched: boolean) => {
    if (sortField === 'sort_order' && !ganttSwitched) return
    setSortField('sort_order')
    showToast(currentUser ? '並びを「手動」に切り替えました。並べ替えた順番はチームで共有されます。' : '並びを「手動」に切り替えました。', 'info')
  }, [currentUser, showToast, sortField])
  // 一覧・ガントの並べ替えは、見えているタスクだけの並びで呼ばれる（絞り込み中など）。DB は渡した順に番号を振り直すので、
  // 全タスクの並びの中で見えている分が占めていた位置に入れ直してから保存し、隠れているタスクと番号が重ならないようにする
  const handleReorder = useCallback(async (orderedIds: string[]) => {
    if (sortField !== 'sort_order') throw new Error('並びを「手動」にしてから並べ替えてください。')
    const allIds = todos.filter((todo) => !todo.personal_owner_id || todo.personal_owner_id === currentUser?.id)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map((todo) => todo.id)
    const writable = new Set(allIds)
    await window.api.todoReorder(mergeSubsetOrder(allIds, orderedIds.filter((id) => writable.has(id))))
    await loadTodos()
  }, [currentUser?.id, loadTodos, sortField, todos])

  const handleAddToTodayPlan = useCallback(async (todoId: string) => {
    // 見積もりは決めずに入れる（計画の「＋」と同じ）
    const planItem = await window.api.dailyPlanAdd(getTodayKey(), todoId, { estimated_minutes: null })
    await loadTodos()
    showToast('今日の予定に入れました')
    return planItem
  }, [loadTodos, showToast])

  const applyTaskView = useCallback((view: SavedTaskView): void => {
    setSearchQuery(view.searchQuery)
    setCategoryFilter(view.categoryId ? [view.categoryId] : [])
    setAssigneeFilter(view.assigneeId === null ? null : [view.assigneeId])
    setShowArchived(view.showArchived)
    setSortField(view.sortField)
    setSortDir(view.sortDir)
  }, [])

  // 予定を変えたあとの読み直し。知らせの「元に戻す」は別の日へ移ってからも押せるので、読み直すのは今開いている日
  const refreshSelectedPlan = useCallback(async (): Promise<void> => {
    await loadSelectedPlan(selectedPlanDateRef.current)
    if (planDate === getTodayKey()) await loadTodayPlan()
  }, [loadSelectedPlan, loadTodayPlan, planDate])

  // 計画の画面からの追加は同じタスクを何度でも置けるようにする（詳細画面の「今日の予定に入れる」は従来通り1件だけ）
  const handleSelectedPlanAdd = useCallback(async (todoId: string, options?: AddDailyPlanItemOptions): Promise<DailyPlanItem> => {
    const item = await window.api.dailyPlanAdd(planDate, todoId, { allowDuplicate: true, ...options })
    await refreshSelectedPlan()
    return item
  }, [planDate, refreshSelectedPlan])

  const handleSelectedPlanUpdate = useCallback(async (id: string, data: UpdateDailyPlanItemInput): Promise<void> => {
    await window.api.dailyPlanUpdate(id, data)
    await refreshSelectedPlan()
  }, [refreshSelectedPlan])

  const handleSelectedPlanShift = useCallback(async (id: string, deltaMinutes: number): Promise<void> => {
    await window.api.dailyPlanShift(id, deltaMinutes)
    await refreshSelectedPlan()
  }, [refreshSelectedPlan])

  const handleSelectedPlanShiftFollowing = useCallback(async (id: string, deltaMinutes: number): Promise<void> => {
    const anchor = selectedPlanItems.find((item) => item.id === id)
    if (!anchor?.scheduled_start) return

    const moves: PlanMove[] = []
    for (const item of selectedPlanItems) {
      const from = item.scheduled_start
      if (!from || from < anchor.scheduled_start) continue
      const to = shiftTimeKey(from, deltaMinutes)
      if (from !== to) moves.push({ id: item.id, from, to })
    }
    if (!moves.length) {
      showToast('この日の最後の時刻です', 'info')
      return
    }
    await window.api.dailyPlanMove(planDate, moves)
    showToast(`${moves.length}件の予定を遅らせました`, 'success', {
      label: '元に戻す',
      run: () => {
        void window.api.dailyPlanMove(planDate, moves.map(({ id, from, to }) => ({ id, from: to, to: from })))
          .then(() => showToast('予定を元の時刻に戻しました'))
          .catch((error: unknown) => showToast(error instanceof Error ? error.message : '予定を戻せませんでした', 'error'))
          .then(refreshSelectedPlan)
      }
    })
    await refreshSelectedPlan()
  }, [planDate, refreshSelectedPlan, selectedPlanItems, showToast])

  const handleSelectedPlanDelete = useCallback(async (id: string): Promise<void> => {
    await window.api.dailyPlanDelete(id)
    await refreshSelectedPlan()
  }, [refreshSelectedPlan])

  const handleSelectedPlanReorder = useCallback(async (orderedIds: string[]): Promise<void> => {
    await window.api.dailyPlanReorder(planDate, orderedIds)
    await refreshSelectedPlan()
  }, [planDate, refreshSelectedPlan])

  // 繰り越しの元。前日ではなく、直前に予定のあった日（月曜なら金曜。休みの日を挟んでも拾えるように）
  const loadPreviousPlan = useCallback((date: string, isRest: (dateKey: string) => boolean) => findPreviousPlans(date, async (dateKey) => {
    const items = await window.api.dailyPlanGetByDate(dateKey)
    return scopeLens === 'personal' ? items : items.filter((item) => !hiddenPrivateTodoIds.has(item.todo_id))
  }, isRest), [hiddenPrivateTodoIds, scopeLens])

  const [planUndo] = useState(planUndoHistory)
  /** 前回の残り（一覧に出しているもの）を、時刻と見積もりもそのままで入れる */
  const handleCarryOverPlan = useCallback(async (items: DailyPlanItem[]): Promise<void> => {
    const added: string[] = []
    const plannedIds = async (): Promise<Set<string>> => new Set((await window.api.dailyPlanGetByDate(planDate)).map((item) => item.id))
    try {
      // もう予定に入っているタスクは、入れたことにしない（「元に戻す」で、前からあった予定まで消さないように）
      const before = await plannedIds()
      for (const item of items) {
        const created = await window.api.dailyPlanAdd(planDate, item.todo_id, {
          scheduled_start: item.scheduled_start,
          estimated_minutes: item.estimated_minutes,
          lane: item.lane
        })
        if (!before.has(created.id)) added.push(created.id)
      }
    } finally {
      await refreshSelectedPlan()
    }
    if (added.length === 0) { showToast('前回の残りは、もう予定に入っています', 'info'); return }
    const undo = async (): Promise<void> => {
      try {
        // そのあとに外したものは飛ばす
        const current = await plannedIds()
        for (const id of added.map(planUndo.current)) if (current.has(id)) await window.api.dailyPlanDelete(id)
      } finally { await refreshSelectedPlan() }
    }
    showToast(`前回の残り${added.length}件を予定に入れました`, 'success', {
      label: '元に戻す', key: 'plan-carry',
      run: () => { planUndo.enqueue(undo, (error) => showToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')) }
    })
  }, [planDate, planUndo, refreshSelectedPlan, showToast])

  // 担当・カテゴリ・検索の絞り込みは、タスク一覧・ガント・カンバンで1つ。各画面の上の段に同じ部品を出す。
  // 絞り込みが変わったときだけ作り直す（毎回作るとガントなどが描き直される）
  const clearCategoryAndSearch = useCallback((): void => {
    setCategoryFilter([])
    setSearchQuery('')
  }, [])
  const taskFilters = useMemo<TaskFilterParts>(() => ({
    categoryIds: categoryFilter, query: searchQuery, showArchived,
    apply: (ids, query) => { setCategoryFilter(ids); setSearchQuery(query) },
    assignee: multiUser ? <AssigneeFilterPicker value={assigneeFilter} users={users} currentUserId={currentUser?.id ?? null} onChange={setAssigneeFilter} /> : null,
    fields: <TaskFilterFields query={searchQuery} onQueryChange={setSearchQuery} categories={categories} categoryIds={categoryFilter} onCategoryIdsChange={setCategoryFilter} />,
    labels: [
      ...categoryFilter.map((id) => id === '' ? 'カテゴリなし' : categories.find((item) => item.id === id)?.name ?? '不明なカテゴリ'),
      ...(q ? [`「${searchQuery.trim()}」`] : [])
    ],
    clear: clearCategoryAndSearch
  }), [assigneeFilter, categories, categoryFilter, clearCategoryAndSearch, currentUser?.id, multiUser, q, searchQuery, showArchived, users])
  // 概要の集計は1人か全員だけなので、2人以上や「自分が頼んだ」を選んでいるあいだは全員として出す
  const overviewAssigneeId = assigneeFilter?.length === 1 && !isRequested(assigneeFilter[0]) ? assigneeFilter[0] : null
  // カテゴリと検索は集計に効かないので、概要には出さず、計測中のタスクを選ぶときにも使わない
  const overviewTodos = useMemo(() => {
    const assignee = overviewAssigneeId === null ? null : [overviewAssigneeId]
    return lensTodos.filter((todo) => !todo.is_personal && !todo.legacy_excluded && matchesAssigneeFilter(todo, assignee))
  }, [lensTodos, overviewAssigneeId])
  // 報告タブは自前の担当の絞り込みを使うので、カテゴリと検索だけを見出しの横に出す
  const reportListFilters = useMemo(() => {
    const chips: ListFilterChip[] = [
      ...categoryFilter.map((id) => ({ key: `category-${id}`, label: `カテゴリ: ${id === '' ? 'なし' : categories.find((item) => item.id === id)?.name ?? '不明'}`, clear: () => setCategoryFilter((previous) => previous.filter((value) => value !== id)) })),
      ...(q ? [{ key: 'search', label: `検索: ${searchQuery.trim()}`, clear: () => setSearchQuery('') }] : [])
    ]
    return chips.length > 0 ? <ListFilterChips chips={chips} /> : null
  }, [categories, categoryFilter, q, searchQuery])

  if (isFirstLaunch === null) {
    return <div style={{ height: '100vh', background: 'var(--c-0a0f1a)' }}><Toast toasts={toasts} onRemove={removeToast} /></div>
  }

  if (isFirstLaunch) {
    return <><ViewBoundary fallback={<div style={{ height: '100vh', background: 'var(--c-0a0f1a)' }} />}><SetupWizardModal onComplete={handleSetupComplete} /></ViewBoundary><Toast toasts={toasts} onRemove={removeToast} /></>
  }

  if (isStandaloneGanttWindow) {
    return (
      <div style={{ height: '100vh', overflow: 'hidden', background: 'var(--slate-900)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, minHeight: 0 }}>
          <GanttView
            key={currentUser?.id ?? 'local'}
            visibleTodos={sortedLensTodos}
            categories={categories}
            users={users}
            currentUserId={reviewUserId}
            todos={filteredTodos}
            onSelectTodo={(id) => {
              void window.api.windowOpenTodo(id)
            }}
            onUpdateTodo={handleDetailUpdate}
            onReorderTodos={handleReorder} onStartReorder={startManualOrder} addSession={ganttAdd}
            groupByCategory={categoryFilter.length !== 1}
            textScale={(Number.parseFloat(fontScale) || 100) / 100}
            onShowToast={showToast}
            filters={taskFilters}
            assigneeFilter={assigneeFilter}
            onApplyAssignee={setAssigneeFilter}
            standalone
          />
        </div>
        <Toast toasts={toasts} onRemove={removeToast} />
        <ConfirmHost />
      </div>
    )
  }

  if (isStandaloneTaskReportWindow) {
    return <ViewBoundary>{initialDataLoaded && <TaskReportWindow key={currentUser?.id ?? 'local'} userId={currentUser?.id ?? null} todos={todos} />}<Toast toasts={toasts} onRemove={removeToast} /></ViewBoundary>
  }


  const isManualSort = sortField === 'sort_order'
  // ガントの画面だけ、パネルの開閉をほかの画面とは別に持つ
  const isGanttView = activeView === 'gantt'
  // ガントでも、狭い窓ではほかの画面と同じ幅でカテゴリ一覧・タスク一覧を自動で畳む（広い画面で開いたと覚えていても、
  // 1024px でガントが 330px ほどになっていた）。「表示」から開くと、その幅のあいだだけ開く
  const ganttCategoryAutoHidden = isGanttView && autoHideCategoryPane && !openedWhileNarrow.category
  const ganttTaskAutoHidden = isGanttView && autoHideTaskPane && !openedWhileNarrow.task
  const categoryPaneVisible = isGanttView ? ganttPanes.category && !ganttCategoryAutoHidden : showCategoryPane && (!autoHideCategoryPane || openedWhileNarrow.category)
  const taskPaneVisible = isGanttView ? ganttPanes.task && !ganttTaskAutoHidden : showTaskPane && (!autoHideTaskPane || openedWhileNarrow.task)
  const showDetailPanel = activeView !== 'detail' && detailPanelOpen
  const togglePane = (key: keyof PaneVisibility): void => {
    const group = isGanttView ? 'gantt' : 'other'
    const visible = key === 'category' ? categoryPaneVisible : taskPaneVisible
    const autoHidden = key === 'category' ? autoHideCategoryPane : autoHideTaskPane
    if (visible) {
      // 狭くて自動で隠すパネルは、設定を変えずにその幅のあいだだけ開け閉めする
      if (autoHidden) setOpenedWhileNarrow((previous) => ({ ...previous, [key]: false }))
      else updatePanes(group, { [key]: false })
      return
    }
    updatePanes(group, { [key]: true })
    if (autoHidden) setOpenedWhileNarrow((previous) => ({ ...previous, [key]: true }))
    if (!isGanttView) return
    // 開いた結果、ガントが狭くなりすぎたら知らせる（狭い窓では日付が数日分しか見えなくなり、気づきにくい）
    const opened = { category: categoryPaneVisible, task: taskPaneVisible, side: showDetailPanel, [key]: true }
    const chartWidth = viewportWidth
      - (opened.category ? paneWidths.category : 0)
      - (opened.task ? listPaneWidth : 0)
      - (opened.side ? paneWidths.side : 0)
    if (chartWidth < GANTT_COMFORT_WIDTH && Object.values(opened).filter(Boolean).length > 1) {
      showToast('ガントの幅が狭くなり、日付が数日分しか見えません', 'info', {
        label: 'ほかのパネルを閉じる',
        run: () => updatePanes('gantt', { category: false, task: false, [key]: true })
      })
    }
  }
  // Ctrl+K から期限を変える。サブタスクの期限より前にはならないので、保存された日付で知らせる
  const changeDueDate = (todo: Todo, date: string): void => {
    const before = todo.due_date?.slice(0, 10) ?? null
    void handleDetailUpdate(todo.id, { due_date: date, expected_values: { due_date: before } }).then(
      (saved) => showToast(`「${todo.title}」の期限を${saved.due_date ? formatShortDate(saved.due_date) : 'なし'}にしました${saved.due_date && saved.due_date.slice(0, 10) !== date ? '（サブタスクの期限に合わせました）' : ''}`, 'success', {
        label: '元に戻す',
        run: () => void undoTodoUpdate(saved, { due_date: before, expected_values: { due_date: saved.due_date?.slice(0, 10) ?? null } }, (data) => handleDetailUpdate(todo.id, data)).then(() => showToast('期限を元に戻しました'), (error) => showToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error'))
      }),
      (error) => showToast(error instanceof Error ? error.message : '期限を変えられませんでした', 'error')
    )
  }
  // Ctrl+K のパレットの項目（画面・操作）
  // 以前の名前（計画・ToDo・記録・チーム）でも見つかるようにする
  const paletteViews: { view: CenterView; keywords: string }[] = [
    { view: 'gantt', keywords: 'gantt チャート 日程' },
    { view: 'kanban', keywords: 'kanban ボード' },
    { view: 'plan', keywords: 'plan 計画 時間割 今日のToDo 今日やること' },
    { view: 'todo', keywords: 'todo チェックリスト 今日' },
    { view: 'log', keywords: 'log 記録 作業ログ 今日' },
    { view: 'progress', keywords: 'progress タイムライン 進捗ログ つぶやき' },
    { view: 'report', keywords: 'report 定例' },
    ...(multiUser ? [{ view: 'team' as const, keywords: 'team チーム 計測中 負荷' }] : []),
    { view: 'overview', keywords: 'overview ダッシュボード' }
  ]
  // いちばん新しい「元に戻す」などの操作つきの知らせ（キーボードで知らせまで行かなくても、Ctrl+K から押せるように）
  const latestActionToast = [...toasts].reverse().find((toast) => toast.actionLabel && toast.onAction && !toast.stay)
  // タスクの操作は、開いている詳細のタスク、なければ Ctrl+K を押したときにフォーカスがあった行・カードのタスクに対して、先頭に出す
  // （↓を1、2回押せば完了や計測に届く）。すぐ Enter を押しても何も変わらないよう、いちばん上は「進捗ログを書く」にする。
  // 詳細は閉じた後も最後のタスクを覚えているが、見えていないタスクには効かせない（定例モードの裏にある詳細も同じ）
  const taskDetailShown = urlTaskId !== null && !meetingOpenRef.current
  const taskCommandGroup: PaletteCommand['group'] = taskDetailShown ? '開いているタスク' : '選んでいるタスク'
  const paletteTask = taskDetailShown ? selectedTodo : lensTodos.find((todo) => todo.id === paletteFocusId) ?? null
  // ほかの人の「自分だけ」のタスクは、管理者でも見るだけなので、詳細を開く操作だけを出す
  const paletteTaskLocked = Boolean(paletteTask && lockedTodoIds.has(paletteTask.id))
  const allTaskCommands: PaletteCommand[] = paletteTask && paletteTask.status !== 'archived' ? [
    {
      key: 'task-log', group: taskCommandGroup, label: `「${paletteTask.title}」の進捗ログを書く`, keywords: '進捗 ログ 報告 書く',
      run: () => {
        if (!taskDetailShown) void openTodoDetail(paletteTask.id, 'progressLog')
        else window.setTimeout(() => requestTaskDetailFocus('progressLog'), 30)
      }
    },
    {
      key: 'task-done', group: taskCommandGroup,
      label: paletteTask.status === 'done' ? `「${paletteTask.title}」の完了を取り消す` : `「${paletteTask.title}」を完了にする`,
      keywords: '完了 done 終わり',
      run: () => void handleToggleDone(paletteTask)
    },
    {
      key: 'task-timer', group: taskCommandGroup,
      label: runningTodoId === paletteTask.id ? `「${paletteTask.title}」の計測を止める` : `「${paletteTask.title}」の計測を始める`,
      keywords: '計測 タイマー timer 開始 停止',
      run: () => { if (runningTodoId === paletteTask.id) stopQuietly(); else void start(paletteTask.id) }
    },
    {
      key: 'task-add', group: taskCommandGroup,
      label: `「${paletteTask.title}」に${paletteTask.list_mode ? '項目' : 'サブタスク'}を追加`,
      keywords: 'サブタスク 項目 追加 add',
      run: () => {
        if (!taskDetailShown) void openTodoDetail(paletteTask.id, 'add')
        else window.setTimeout(() => requestTaskDetailFocus('add'), 30)
      }
    },
    ...(paletteTask.due_date && paletteTask.status !== 'done' ? [{
      key: 'task-due-1', group: taskCommandGroup, label: `「${paletteTask.title}」の期限を1日延ばす（${formatShortDate(paletteTask.due_date)} → ${formatShortDate(shiftDateKey(paletteTask.due_date, 1))}）`,
      keywords: '期限 延期 延ばす due',
      run: () => changeDueDate(paletteTask, shiftDateKey(paletteTask.due_date!, 1))
    }] : []),
    ...(paletteTask.status !== 'done' ? [{
      key: 'task-remind', group: taskCommandGroup, label: `「${paletteTask.title}」をあとで知らせる…`, keywords: '通知 リマインド 時刻 アラーム remind',
      run: () => window.setTimeout(() => setReminderTodo(paletteTask), 30)
    }] : []),
    {
      key: 'task-focus', group: taskCommandGroup, label: `「${paletteTask.title}」の詳細へ移る`, keywords: '詳細 移動 フォーカス',
      run: () => {
        if (!taskDetailShown) void openTodoDetail(paletteTask.id, 'title')
        else window.setTimeout(requestTaskDetailFocus, 30)
      }
    }
  ] : []
  const taskCommands = paletteTaskLocked ? allTaskCommands.filter((command) => command.key === 'task-focus') : allTaskCommands
  // 「期限」と打ったときの、今日・明日・1週間後と、続けて打った日付
  const dueCommands = (query: string): PaletteCommand[] => !paletteTask || paletteTaskLocked || paletteTask.status === 'archived' || paletteTask.status === 'done' ? []
    : dueChoices(query, paletteTask, todayKey).map(({ date, label, blocked }) => ({
      key: `task-due:${date}`, group: taskCommandGroup, label: `「${paletteTask.title}」の期限を${label}にする`, detail: blocked,
      run: () => { if (blocked) showToast(blocked, 'info'); else changeDueDate(paletteTask, date) }
    }))
  const paletteCommands: PaletteCommand[] = [
    ...(latestActionToast ? [{
      key: `toast:${latestActionToast.id}`, group: '直前の操作' as const,
      label: `${latestActionToast.actionLabel}（${latestActionToast.message}）`,
      keywords: '元に戻す 取り消し undo',
      run: () => { latestActionToast.onAction?.(); removeToast(latestActionToast.id) }
    }] : []),
    ...taskCommands,
    // 計測中は、どのタスクを選んでいても止められるようにする（計測中のタスクを選んでいるときは、上に同じ操作がある）
    ...(isRunning && runningTodoId !== paletteTask?.id ? [{
      key: 'timer-stop', group: '計測中' as const,
      label: runningTodo && !hiddenPrivateTodoIds.has(runningTodo.id) ? `「${runningTodo.title}」の計測を止める` : '計測を止める',
      keywords: '計測 タイマー timer 停止 終わり', run: stopQuietly
    }] : []),
    // 画面を開いたら、フォーカスもその画面（本文）へ移す（パレットを開く前の場所に戻ると、続けて Tab で新しい画面に入れない）
    ...paletteViews.map(({ view, keywords }) => ({
      key: `view:${view}`, group: '画面' as const, label: `${VIEW_LABELS[view]}を開く`, keywords,
      run: () => {
        void toggleCenterView(view).then((opened) => {
          if (opened) window.requestAnimationFrame(() => {
            if (!isDialogOpen()) document.getElementById('hakobi-main')?.focus({ preventScroll: true })
          })
        })
      }
    })),
    { key: 'add', group: '操作', label: 'タスクを追加', keywords: 'new add 新規', run: () => openQuickAdd() },
    ...(quickAddLists.length > 0 ? [{
      key: 'add-list-item', group: '操作' as const, label: 'ToDoリストに項目を追加', keywords: '追記 やること',
      run: () => openQuickAdd({ entry: 'listItem' })
    }] : []),
    { key: 'add-mail', group: '操作', label: 'メールから1件追加', keywords: 'Outlook 依頼 貼り付け', run: () => openQuickAdd({ entry: 'mail' }) },
    // ガントの表示の切り替え（ガントを開いてから切り替える）
    ...([
      { key: 'day', label: 'ガントを日表示にする', keywords: 'day 日 にち ひょうじ', request: { timeScale: 'day' } },
      { key: 'week', label: 'ガントを週表示にする', keywords: 'week 週 しゅう ひょうじ', request: { timeScale: 'week' } },
      { key: 'month', label: 'ガントを月表示にする', keywords: 'month 月 つき ひょうじ', request: { timeScale: 'month' } },
      { key: 'year', label: 'ガントを年表示にする', keywords: 'year 年 ねん ひょうじ', request: { timeScale: 'year' } },
      { key: 'category', label: 'ガントをカテゴリ別にする', keywords: 'category カテゴリ べつ', request: { groupMode: 'category' } },
      ...(multiUser ? [{ key: 'assignee', label: 'ガントを担当者別にする', keywords: 'assignee 担当 たんとう べつ', request: { groupMode: 'assignee' as const } }] : [])
    ] satisfies Array<{ key: string; label: string; keywords: string; request: GanttViewRequest }>).map((item) => ({
      key: `gantt:${item.key}`, group: '操作' as const, label: item.label, keywords: `ガント がんと gantt ${item.keywords}`,
      run: async () => {
        if (!(await toggleCenterView('gantt'))) return
        window.setTimeout(() => window.dispatchEvent(new CustomEvent<GanttViewRequest>(GANTT_VIEW_EVENT, { detail: item.request })), 30)
      }
    })),
    ...(currentUser ? [{ key: 'mine', group: '操作' as const, label: '自分の担当だけを表示', keywords: '担当 絞り込み 自分', run: () => setAssigneeFilter([currentUser.id]) },
      { key: 'requested', group: '操作' as const, label: '自分が頼んだタスクだけを表示', keywords: '担当 絞り込み 依頼 頼んだ', run: () => setAssigneeFilter([requestedBy(currentUser.id)]) }] : []),
    { key: 'clear-filters', group: '操作', label: '一覧の絞り込みを解除', keywords: '絞り込み 解除 全員', run: clearListFilters },
    { key: 'pane-category', group: '操作', label: categoryPaneVisible ? 'カテゴリ一覧を隠す' : 'カテゴリ一覧を表示', keywords: 'パネル 表示', run: () => togglePane('category') },
    { key: 'pane-task', group: '操作', label: taskPaneVisible ? 'タスク一覧を隠す' : 'タスク一覧を表示', keywords: 'パネル 表示', run: () => togglePane('task') },
    { key: 'archived', group: '操作', label: showArchived ? 'アーカイブしたタスクを隠す' : 'アーカイブしたタスクも表示', keywords: 'アーカイブ', run: () => setShowArchived((previous) => !previous) },
    ...(currentUser && multiUser ? [{ key: 'notifications', group: '操作' as const, label: '通知を開く', keywords: 'notification', run: () => openNotifications() },
      { key: 'notification-settings', group: '操作' as const, label: '通知の受け取り方を決める', keywords: 'notification popup ポップアップ 通知設定', run: () => openNotifications('settings') }] : []),
    { key: 'report', group: '操作', label: '進捗レポートを開く', keywords: 'レポート 週報', run: () => { if (multiUser) setShowProgressReport(true); else setShowMySummary(true) } },
    { key: 'settings', group: '操作', label: '設定を開く', keywords: 'settings テーマ フォント', run: () => setShowSettings(true) },
    { key: 'getting-started', group: '操作', label: '使い方（はじめに）を開く', keywords: 'help ヘルプ 使い方 はじめに', run: () => setShowGettingStarted(true) }
  ]
  const SORT_FIELDS: { key: SortField; label: string }[] = [
    { key: 'sort_order', label: '手動' },
    { key: 'created_at', label: '作成日' },
    { key: 'updated_at', label: '更新日' },
    { key: 'priority', label: '優先度' },
    { key: 'progress', label: '進捗' },
    { key: 'due_date', label: '期限' },
    { key: 'title', label: 'タイトル' }
  ]

  // 「今日」「報告」のタブの中の切り替え。各画面の上の段の、いちばん左に出す
  const viewSwitch = (
    <ViewSwitch
      tabs={tabs}
      view={activeView}
      counts={{ todo: { count: todoRemainingCount, label: '今日の残り' } }}
      focusSwitch={focusSwitch}
      onOpenView={(view) => void toggleCenterView(view, () => { focusSwitch.current = view })}
    />
  )

  // 全画面の詳細と、右のパネルの詳細で共通
  const detailKey = `${currentUser?.id ?? 'local'}:${selectedTodo?.id ?? 'none'}`
  const detailProps: React.ComponentProps<typeof TodoDetail> = {
    textScale: fontScaleFactor,
    todo: selectedTodo,
    goneTitle: goneTodo?.title ?? null,
    allTodos: lensTodos,
    categories,
    users,
    currentUser,
    todayPlanItems: lensPlanItems,
    runningTodoId,
    timerStartTime,
    onUpdate: handleDetailUpdate,
    onStartTimer: start,
    onStopTimer: stop,
    onAddToTodayPlan: handleAddToTodayPlan,
    onShowToast: showToast,
    leaveGuardRef: detailLeaveGuardRef,
    onArchive: handleArchive,
    onSkipRecurrence: handleSkipRecurrence,
    onDelete: handleDelete,
    onUnarchive: handleUnarchive,
    onOpenLinked: (id) => void openLinkedTask(id),
    linkedFrom: linkedFromTodo ? { title: linkedFromTodo.title, onReturn: () => void openLinkedTask(linkedFromTodo.id) } : null
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
      {serverDisconnected && (
        <div role="status" style={{ flexShrink: 0, padding: '6px 16px', background: 'var(--amber-900)', borderBottom: '1px solid var(--amber-700)', color: 'var(--amber-100)', fontSize: 'var(--font-note)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span aria-hidden="true">⚠</span>
          サーバーに再接続しています… つながるまで、変更は保存できません。
        </div>
      )}
      <SkipLinks
        showTaskList={taskPaneVisible}
        showSidePanel={showDetailPanel}
      />
      <Toolbar
        isTimerRunning={isRunning}
        runningTask={runningTodo ? { title: hiddenPrivateTodoIds.has(runningTodo.id) ? null : runningTodo.title, startTime: timerStartTime } : null}
        onOpenRunningTask={runningTodoId ? () => openTodoDetail(runningTodoId) : undefined}
        onStopTimer={stopQuietly}
        onOpenQuickAdd={() => openQuickAdd()}
        onOpenGettingStarted={() => setShowGettingStarted(true)}
        onOpenMySummary={multiUser ? () => setShowMySummary(true) : undefined}
        onOpenProgressReport={() => {
          if (multiUser) setShowProgressReport(true)
          else setShowMySummary(true)
        }}
        showArchived={showArchived}
        onToggleArchived={() => setShowArchived((prev) => !prev)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenCommandPalette={() => { setPaletteFocusId(null); setShowCommandPalette(true) }}
        tabs={tabs}
        activeView={activeView}
        onOpenTab={openTab}
        onOpenOverview={() => void toggleCenterView('overview')}
        classicTabs={classicTabs}
        onToggleClassicTabs={toggleClassicTabs}
        scopeLens={scopeLens}
        onSetScopeLens={async (next) => {
          if (next === 'team' && (selectedTodo?.is_personal || selectedTodo?.legacy_excluded)
            && !(await confirmLeaveDetail('自分だけのタスクを隠しますか？', '隠す'))) return
          setScopeLens(next)
        }}
        showScopeLens={todos.some((todo) => todo.is_personal || todo.legacy_excluded)}
        showMembersPersonal={isAdmin ? showMembersPersonal : undefined}
        onToggleMembersPersonal={() => setShowMembersPersonal((shown) => !shown)}
        showCategoryPane={categoryPaneVisible}
        showTaskPane={taskPaneVisible}
        progressUnseenCount={progressUnseenCount}
        todoRemainingCount={todoRemainingCount}
        currentUser={currentUser}
        notificationUnreadCount={notificationUnreadCount}
        onOpenNotifications={multiUser ? () => openNotifications() : undefined}
        onLogout={multiUser ? () => void window.api.authLogout().catch(() => showToast('ログアウトできませんでした', 'error')) : undefined}
        onToggleCategoryPane={() => togglePane('category')}
        onToggleTaskPane={() => togglePane('task')}
      />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minWidth: 0 }}>
        <nav data-focus-region tabIndex={-1} aria-label="カテゴリ" style={{ width: paneWidths.category, flexShrink: 0, background: 'var(--c-0a0f1a)', borderRight: '1px solid var(--slate-800)', overflow: 'hidden', display: categoryPaneVisible ? 'block' : 'none' }}>
          <CategoryList
            categories={categories}
            selectedIds={categoryFilter}
            onSelect={(id) => setCategoryFilter(id === null ? [] : [id])}
            onAdd={handleCategoryAdd}
            onUpdate={handleCategoryUpdate}
            onDelete={handleCategoryDelete}
            onReorder={handleCategoryReorder}
          />
        </nav>

        <div
          onPointerDown={(event) => beginResize('category', paneWidths.category, event)}
          style={{ ...resizeHandleStyle, display: categoryPaneVisible ? 'block' : 'none' }}
        />

        <section id="hakobi-task-list" data-focus-region tabIndex={-1} aria-label="タスク一覧" style={{ width: listPaneWidth, flexShrink: 0, background: 'var(--c-0d1525)', borderRight: '1px solid var(--slate-800)', overflow: 'hidden', display: taskPaneVisible ? 'flex' : 'none', flexDirection: 'column', outline: 'none' }}>
          <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--slate-800)' }}>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="タスク名・メモ・カテゴリで検索..."
              style={{
                width: '100%',
                padding: '5px 8px',
                background: 'var(--slate-900)',
                border: `1px solid ${searchQuery ? 'var(--indigo-500)' : 'var(--slate-800)'}`,
                borderRadius: 6,
                color: 'var(--slate-200)',
                fontSize: 'var(--font-note)',
                outline: 'none',
                boxSizing: 'border-box'
              }}
            />
            {multiUser && <div style={{ marginTop: 6 }}>{taskFilters.assignee}</div>}
            {savedTaskViews.length > 0 && <div style={{ display: 'flex', gap: 5, marginTop: 6, flexWrap: 'wrap' }}>
              <select defaultValue="" onKeyDown={openOptionsOnKey} onChange={(event) => { const view = savedTaskViews.find((item) => item.name === event.target.value); if (view) applyTaskView(view); event.target.value = '' }} style={{ flex: 1, minWidth: 100, padding: '4px 6px', background: 'var(--slate-900)', color: 'var(--slate-400)', border: '1px solid var(--slate-700)', borderRadius: 6 }}><option value="">保存ビュー</option>{savedTaskViews.map((view) => <option key={view.name} value={view.name}>{view.name}</option>)}</select>
            </div>}
            {(searchQuery || categoryFilter.length > 0 || showArchived) && (
              <div aria-label="適用中の絞り込み" style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                {searchQuery && <button onClick={() => setSearchQuery('')} title="検索条件を解除" style={filterChipStyle}>検索: {searchQuery} ×</button>}
                {categoryFilter.map((id) => (
                  <button key={id} onClick={() => setCategoryFilter((previous) => previous.filter((value) => value !== id))} title="カテゴリ条件を解除" style={filterChipStyle}>カテゴリ: {id === '' ? 'なし' : categories.find((item) => item.id === id)?.name ?? '不明'} ×</button>
                ))}
                {showArchived && <button onClick={() => setShowArchived(false)} title="アーカイブ表示を解除" style={filterChipStyle}>アーカイブ ×</button>}
              </div>
            )}
          </div>

          <div style={{ padding: '5px 8px', borderBottom: '1px solid var(--slate-800)', display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
            {SORT_FIELDS.map(({ key, label }) => {
              const active = sortField === key

              return (
                <button
                  key={key}
                  onClick={() => {
                    if (key === 'sort_order') {
                      setSortField('sort_order')
                      return
                    }

                    if (active) setSortDir((prev) => prev === 'asc' ? 'desc' : 'asc')
                    else {
                      setSortField(key)
                      setSortDir(defaultSortDir(key))
                    }
                  }}
                  title={sortDirTitle(key, active ? sortDir : defaultSortDir(key), active)}
                  aria-pressed={active}
                  style={{
                    fontSize: 'var(--font-caption)',
                    padding: '2px 7px',
                    borderRadius: 99,
                    background: active ? 'color-mix(in srgb, var(--indigo-500) 12.5%, transparent)' : 'transparent',
                    border: `1px solid ${active ? 'var(--indigo-500)' : 'var(--slate-700)'}`,
                    color: active ? 'var(--indigo-300)' : 'var(--slate-400)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {label}
                  {active && key !== 'sort_order' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                </button>
              )
            })}
          </div>

          <div style={{ flex: 1, overflow: 'hidden' }}>
            <TodoList
              todos={filteredTodos}
              selectedId={selectedTodoId}
              runningTodoId={runningTodoId}
              timerStartTime={timerStartTime}
              isManualSort={isManualSort}
              searchQuery={q}
              hasOtherFilters={assigneeFilter !== null || categoryFilter.length > 0 || hiddenPrivateTodoIds.size > 0}
              // 「まだタスクがありません」は、集計外を隠しているだけのときには出さない（隠す前のタスクで判定する）
              hasAnyTodos={todos.length > 0}
              dataLoading={!initialDataLoaded}
              onClearSearch={() => setSearchQuery('')}
              onClearFilters={clearListFilters}
              onAddTodo={() => openQuickAdd()}
              onSelect={openTodoDetail}
              onToggleDone={handleToggleDone}
              onArchive={handleArchive}
              onUnarchive={handleUnarchive}
              onDelete={handleDelete}
              onReorder={handleReorder}
              onStartTimer={start}
              onStopTimer={stop}
              checklistSummaries={checklistSummaries}
              listItemsByTodo={listItemsByTodo}
              pendingItemIds={pendingListItemIds}
              onToggleListItem={handleToggleListItem}
            />
          </div>
        </section>

        <div
          onPointerDown={(event) => beginResize('list', paneWidths.list, event, listPaneWidth / paneWidths.list)}
          style={{ ...resizeHandleStyle, display: taskPaneVisible ? 'block' : 'none' }}
        />

        <TaskLinkProvider todos={multiUser ? linkTodos : NO_TODOS} onOpen={openTaskFromText}>
        <main id="hakobi-main" data-focus-region tabIndex={-1} aria-label={VIEW_LABELS[activeView]} style={{ flex: 1, minWidth: 0, overflow: 'hidden', background: 'var(--slate-900)', outline: 'none' }}>
          <ViewBoundary key={activeView}>
          {initialLoadError ? (
            <div role="alert" style={{ margin: 24, padding: 20, border: '1px solid var(--red-500)', borderRadius: 12, background: 'var(--red-950)', color: 'var(--red-200)' }}>
              <strong>データを読み込めませんでした</strong>
              <div style={{ marginTop: 6, fontSize: 'var(--font-note)' }}>{initialLoadError}</div>
              <button onClick={loadFirstData} style={{ marginTop: 12, padding: '7px 12px', borderRadius: 7, border: '1px solid var(--red-500)', background: 'var(--red-900)', color: 'var(--white)', cursor: 'pointer' }}>再試行</button>
            </div>
          ) : activeView === 'overview' ? (
            <OverviewDashboard
              todos={overviewTodos}
              includePrivate
              users={users}
              dataRevision={overviewDataRevision}
              selectedAssigneeId={overviewAssigneeId}
              runningTodoId={runningTodoId}
              timerStartTime={timerStartTime}
              assigneePicker={multiUser ? <AssigneeFilterPicker single value={assigneeFilter} users={users} currentUserId={currentUser?.id ?? null} onChange={setAssigneeFilter} /> : null}
              onSelectTodo={openTodoDetail}
            />
          ) : activeView === 'gantt' ? (
            <GanttView
              key={currentUser?.id ?? 'local'}
              visibleTodos={sortedLensTodos}
              categories={categories}
              users={users}
              currentUserId={reviewUserId}
              todos={filteredTodos}
              onSelectTodo={selectTodoStable}
              onUpdateTodo={handleDetailUpdate}
              onReorderTodos={handleReorder} onStartReorder={startManualOrder} addSession={ganttAdd}
              focusTodoId={showDetailPanel ? selectedTodoId : null}
              onOpenSeparateWindow={handleOpenGanttWindow}
              onAddTodo={openQuickAdd}
              filters={taskFilters}
              assigneeFilter={assigneeFilter}
              onApplyAssignee={setAssigneeFilter}
              hasAnyTodos={todos.length > 0}
              showsRef={ganttShowsRef}
              dataLoading={!initialDataLoaded}
              groupByCategory={categoryFilter.length !== 1}
              textScale={(Number.parseFloat(fontScale) || 100) / 100}
              onShowToast={showToast}
              initialHealthFilter={ganttInitialHealthFilter}
            />
          ) : activeView === 'kanban' ? (
            <KanbanView
              focusTodoId={showDetailPanel ? selectedTodoId : null}
              singleAssignee={Boolean(assigneeFilter?.length === 1 && assigneeFilter[0] && !isRequested(assigneeFilter[0]))}
              todos={filteredTodos}
              subTasks={allSubTasks}
              categories={categories}
              runningTodoId={runningTodoId}
              filters={taskFilters}
              addDraft={kanbanDraftRef}
              onSelectTodo={openTodoDetail}
              onMoveTodo={handleKanbanMove}
              onMoveSubTask={handleKanbanSubTaskMove}
              onCreate={handleKanbanCreate}
              checklistSummaries={checklistSummaries}
              dataLoading={!initialDataLoaded}
              onShowAll={assigneeFilter !== null ? () => setAssigneeFilter(null) : undefined}
              onAddTodo={() => openQuickAdd()}
            />
          ) : activeView === 'plan' && selectedPlanError ? (
            <>
            <ViewHeader name={VIEW_LABELS.plan}>{viewSwitch}</ViewHeader>
            <div role="alert" style={{ margin: 24, padding: 20, border: '1px solid var(--red-500)', borderRadius: 12, background: 'var(--red-950)', color: 'var(--red-200)' }}>
              <strong>{planDate} の予定を読み込めませんでした</strong>
              <div style={{ marginTop: 6, fontSize: 'var(--font-note)' }}>{selectedPlanError}</div>
              <button onClick={() => void loadSelectedPlan(planDate).catch(() => undefined)} style={{ marginTop: 12, padding: '7px 12px', borderRadius: 7, border: '1px solid var(--red-500)', background: 'var(--red-900)', color: 'var(--white)', cursor: 'pointer' }}>再試行</button>
            </div>
            </>
          ) : activeView === 'plan' ? (
            <PlanView
              viewSwitch={viewSwitch}
              date={planDate}
              today={todayKey}
              planItems={lensSelectedPlanItems}
              loading={selectedPlanLoading}
              todos={lensTodos}
              users={users}
              currentUserId={reviewUserId}
              subTasks={allSubTasks}
              todayGroups={myTodayGroups}
              pendingItemIds={pendingListItemIds}
              onToggleItem={handleToggleListItem}
              runningTodoId={runningTodoId}
              onStartTimer={start}
              onStopTimer={stopQuietly}
              onSelectTodo={openTodoDetail}
              onToggleDone={handleToggleDone}
              onAddTodo={handleSelectedPlanAdd}
              onRemoveItem={handleSelectedPlanDelete}
              onShowToast={showToast}
              onUpdateItem={handleSelectedPlanUpdate}
              onShiftItem={handleSelectedPlanShift}
              onShiftFollowing={handleSelectedPlanShiftFollowing}
              onReorder={handleSelectedPlanReorder}
              onRefresh={refreshSelectedPlan}
              timerStartTime={timerStartTime}
              onDateChange={(date) => setPickedPlanDate(date === todayKey ? null : date)}
              scopeLens={scopeLens}
              onLoadPrevious={loadPreviousPlan}
              undoHistory={planUndo}
              onCarryOver={handleCarryOverPlan}
            />
          ) : activeView === 'log' ? (
            <WorkLogSummary showToast={showToast} multiUser={multiUser} viewSwitch={viewSwitch} hiddenTodoIds={hiddenPrivateTodoIds} tasks={sortedLensTodos}
              runningTodo={runningTodo} timerStartTime={timerStartTime} onSelectTodo={openTodoDetail} />
          ) : activeView === 'progress' ? (
            <ProgressTimeline
              // 投稿先の選択肢。タイムライン自体はタスク一覧の絞り込みと関係ないので、絞り込み前のタスクから選べるようにする
              todos={sortedLensTodos}
              users={users}
              currentUser={currentUser}
              focusTarget={progressTimelineFocus}
              onSelectTodo={openTodoDetail}
              onShowToast={showToast}
              hiddenTodoIds={hiddenPrivateTodoIds}
              lockedTodoIds={lockedTodoIds}
              hidePersonal={users.length > 0 && scopeLens === 'team'}
              runningTodoId={runningTodoId}
              todayPlanItems={todayPlanItems}
            />
          ) : activeView === 'report' ? (
            <ReportView
              viewSwitch={viewSwitch}
              todos={reportTodos}
              listFilters={reportListFilters}
              subTasks={allSubTasks}
              categories={categories}
              users={users}
              currentUser={currentUser}
              onSelectTodo={openTodoDetail}
              onOpenTodoFull={openTodoFull}
              meetingOpenRef={meetingOpenRef}
              onUpdateTodo={handleDetailUpdate}
              onUpdateSubTask={handleUpdateSubTask}
              onCreateSubTask={handleCreateSubTask}
              onShowToast={showToast}
              onCreateTodo={handleAdd}
              initialUnreportedAssigneeId={reportFocusAssigneeId}
              batchTodos={batchReportTodos}
              openBatchRequest={reportBatchRequest}
              openMeetingRecord={meetingRecordRequest}
            />
          ) : activeView === 'todo' ? (
            <TodoListsView
              viewSwitch={viewSwitch}
              childrenList={allSubTasks}
              todos={sortedLensTodos}
              itemsByTodo={listItemsByTodo}
              users={users}
              currentUser={currentUser}
              onItemsChange={handleListItemsChange}
              onSelectTodo={openTodoDetail}
              onCreateList={handleCreateList}
              onCreateListWithDetails={() => openQuickAdd({ listMode: true })}
              onShowToast={showToast}
            />
          ) : activeView === 'team' ? (
            <TeamDashboard
              viewSwitch={viewSwitch}
              todos={lensTodos.filter((todo) => !todo.is_personal && !todo.legacy_excluded)}
              onSelectTodo={openTodoDetail}
              onSelectMember={(userId) => {
                void toggleCenterView('gantt', () => {
                  borrowFiltersFor(userId)
                  showToast(`${users.find((user) => user.id === userId)?.display_name ?? 'メンバー'}さんのタスクに絞り込みました。ガントを離れると元の絞り込みに戻ります`, 'info')
                })
              }}
              onSelectMemberMetric={(userId, metric) => {
                const name = users.find((user) => user.id === userId)?.display_name ?? 'メンバー'
                if (metric === 'unreported') {
                  // 報告タブはタスク一覧の担当の絞り込みを使わないので、報告タブの中でその人の「報告なし」だけを出す
                  void toggleCenterView('report', () => setReportFocusAssigneeId(userId))
                  return
                }
                void toggleCenterView('gantt', () => {
                  borrowFiltersFor(userId)
                  setGanttInitialHealthFilter(metric)
                  showToast(`${name}さんの${metric === 'overdue' ? '期限超過' : '遅れている'}タスクを表示しています。ガントを離れると元の絞り込みに戻ります`, 'info')
                })
              }}
            />
          ) : (
            <TodoDetail
              key={detailKey}
              {...detailProps}
              onShowTaskList={taskPaneVisible ? undefined : () => togglePane('task')}
              returnTo={detailReturnView ? { label: VIEW_LABELS[detailReturnView], onReturn: () => toggleCenterView(detailReturnView) } : null}
            />
          )}
          </ViewBoundary>
        </main>

        {showDetailPanel && (
          <>
            <div onPointerDown={(event) => beginResize('side', paneWidths.side, event)} style={resizeHandleStyle} />
            <TaskSidePanel width={paneWidths.side} position={openTaskPosition} onMove={(step) => void moveInPanel(step)} onOpenFull={() => { if (selectedTodoId) void openTodoFull(selectedTodoId, 'title', detailOpenerRef.current) }} onClose={() => void closeDetailPanel()}>
              <TodoDetail key={detailKey} {...detailProps} />
            </TaskSidePanel>
            {selectedTodoId && <style>{openTaskMark(selectedTodoId)}</style>}
          </>
        )}
        </TaskLinkProvider>
      </div>

      {showQuickAdd && initialDataLoaded && (
        <QuickAddModal
          key={`${currentUser?.id ?? 'local'}:${quickAddLens.current}`}
          userId={currentUser?.id ?? null}
          lists={quickAddLists}
          todos={lensTodos}
          away={quickAddAway}
          onOpenSimilar={openSimilarTask}
          teamView={quickAddLens.current === 'team'}
          initialEntry={quickAddDefaults?.entry}
          usePinnedList={quickAddDefaults === null}
          onListItemAdded={(item) => handleListItemsChange(item.todo_id, (rows) =>
            rows.some((row) => row.id === item.id) ? rows : [...rows, item]
          )}
          onListAdded={(list, count) => showToast(`「${list.title}」に${count}件追加しました`, 'success', {
            label: '開く',
            run: () => void openTodoDetailRef.current(list.id, 'title')
          })}
          categories={categories}
          users={users}
          defaultCategoryId={quickAddDefaults?.categoryId !== undefined ? quickAddDefaults.categoryId : defaultNewTaskCategoryId}
          defaultAssigneeId={quickAddDefaults?.assigneeId !== undefined ? quickAddDefaults.assigneeId : defaultNewTaskAssigneeId}
          defaultListMode={quickAddDefaults?.listMode ?? false}
          onAdd={handleAdd}
          onAdded={handleAdded}
          onAddRow={(data) => window.api.todoCreate(data)}
          onTableAdded={handleTableAdded}
          onStartTimer={start}
          onClose={() => { setShowQuickAdd(false); setQuickAddAway(false) }}
          onShowToast={showToast}
        />
      )}

      {editingTimerLog && (
        <WorkLogEditor key={editingTimerLog.id} log={editingTimerLog} title={todos.find((todo) => todo.id === editingTimerLog.todo_id)?.title ?? ''} tasks={sortedLensTodos} close={closeTimerLog} showToast={showToast} />
      )}

      <Toast toasts={toasts} onRemove={removeToast} />
      <ConfirmHost />

      {showCommandPalette && (
        <CommandPalette
          commands={paletteCommands}
          commandsFor={dueCommands}
          todos={lensTodos}
          subTasks={allSubTasks}
          recentTasksKey={recentKey}
          openTodoId={urlTaskId}
          onOpenTodo={(id) => void openTodoDetail(id, 'title')}
          userId={currentUser?.id ?? null}
          hidePersonal={scopeLens === 'team'}
          onOpenRecord={(target) => void openRecord(target)}
          onClose={() => setShowCommandPalette(false)}
        />
      )}

      {showGettingStarted && (
        <ViewBoundary fallback={null} onDismiss={() => setShowGettingStarted(false)}>
          <GettingStartedModal
            multiUser={multiUser}
            tabs={tabs}
            moved={movedPlaces}
            onOpenReport={() => toggleCenterView('report')}
            onClose={() => setShowGettingStarted(false)}
          />
        </ViewBoundary>
      )}

      {showSettings && (
        <ViewBoundary fallback={null} onDismiss={() => setShowSettings(false)}>
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onShowToast={showToast}
          themeMode={themeMode}
          onThemeChange={handleThemeModeChange}
          fontFamily={fontFamily}
          onFontFamilyChange={handleFontFamilyChange}
          fontScale={fontScale}
          onFontScaleChange={handleFontScaleChange}
          canManageUsers={isAdmin}
          serverManaged={multiUser}
          onManageUsers={() => { setShowSettings(false); setShowUserManagement(true) }}
          onNotificationSettings={multiUser ? () => { setShowSettings(false); openNotifications('settings') } : undefined}
          onProgressReport={multiUser ? () => { setShowSettings(false); setShowProgressReport(true) } : undefined}
          onDesktopImport={isAdmin && multiUser ? () => { setShowSettings(false); setShowDesktopImport(true) } : undefined}
          onMySummary={() => { setShowSettings(false); setShowMySummary(true) }}
          onExportClipboard={handleExportClipboard}
          onExportFile={handleExportFile}
        />
        </ViewBoundary>
      )}

      {reminderTodo && <ReminderDialog todo={reminderTodo} onClose={() => setReminderTodo(null)} onShowToast={showToast} />}
      {showNotifications && currentUser && (
        <NotificationPanel
          notifications={notifications}
          unreadCount={notificationUnreadCount}
          userId={currentUser.id}
          page={showNotifications}
          onPageChange={setShowNotifications}
          onClose={() => setShowNotifications(false)}
          onSelect={(notification) => void handleSelectNotification(notification)}
          onMarkRead={handleMarkNotificationRead}
          onMarkAllRead={() => void handleMarkAllNotificationsRead()}
          onShowToast={showToast}
        />
      )}

      {showUserManagement && currentUser && (
        <ViewBoundary fallback={null} onDismiss={() => setShowUserManagement(false)}>
        <UserManagementModal
          currentUserId={currentUser.id}
          onClose={() => setShowUserManagement(false)}
          onShowToast={showToast}
          onChanged={() => void loadUsers()}
        />
        </ViewBoundary>
      )}

      {showProgressReport && multiUser && (
        <ViewBoundary fallback={null} onDismiss={() => setShowProgressReport(false)}>
        <ProgressReportModal
          users={users}
          currentUser={currentUser}
          visibleTodos={filteredTodos}
          allTodos={todos}
          onClose={() => setShowProgressReport(false)}
          onShowToast={showToast}
        />
        </ViewBoundary>
      )}

      {showDesktopImport && isAdmin && multiUser && (
        <ViewBoundary fallback={null} onDismiss={() => setShowDesktopImport(false)}>
        <DesktopImportModal
          users={users}
          onClose={() => setShowDesktopImport(false)}
          onShowToast={showToast}
        />
        </ViewBoundary>
      )}

      {showMySummary && (
        <ViewBoundary fallback={null} onDismiss={() => setShowMySummary(false)}>
        <ProgressReportModal
          users={users}
          selfOnly
          currentUser={currentUser}
          visibleTodos={filteredTodos}
          allTodos={todos}
          onClose={() => setShowMySummary(false)}
          onShowToast={showToast}
        />
        </ViewBoundary>
      )}
    </div>
  )
}

const resizeHandleStyle: React.CSSProperties = {
  width: 6,
  flexShrink: 0,
  cursor: 'col-resize',
  background: 'linear-gradient(to right, transparent 0, transparent 2px, var(--c-162033) 2px, var(--c-162033) 4px, transparent 4px)',
  opacity: 0.8
}

const filterChipStyle: React.CSSProperties = {
  maxWidth: '100%', padding: '2px 6px', borderRadius: 999, border: '1px solid var(--indigo-600)',
  background: 'var(--indigo-950)', color: 'var(--indigo-200)', cursor: 'pointer', fontSize: 'var(--font-caption)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
}
