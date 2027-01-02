import type { WorkLogChange } from '../../server/src/shared/worklog-edit'
import type { WorkLogMonths } from '../../server/src/shared/worklog-months'
import type { PlanMove } from '../../server/src/shared/plan-time'
import type { GanttChange } from '../../server/src/shared/gantt-undo'
import type { UpdateCategoryInput } from '../../server/src/shared/category-update'
import type { BatchRequest, BatchPreview, BatchUndo } from '../../server/src/shared/batch'
import type { Step, StepEdit } from '../../server/src/shared/steps'
import type { SkipCreated, SkipExpected, SkippedRecurrence, SkipUndone } from '../../server/src/shared/recurrence-skip'
import type { RecordSearchResult } from '../../server/src/shared/record-search'
import type { Tweet } from '../../server/src/shared/tweets'
import type { PostRestored } from '../../server/src/shared/post-delete'
import type { CompanyDay, CompanyDayInput } from '../../server/src/shared/company-days'
import type { MeetingNoteResult, MeetingOverview, MeetingRecord, MeetingSummary } from '../../server/src/shared/meetings'
import { contextBridge, ipcRenderer } from 'electron'
import type {
  Category,
  Todo,
  TodoCoAssignee,
  TodoDependency,
  SubTask,
  CalendarSubTask,
  CreateTodoInput,
  CreateSubTaskInput,
  UpdateTodoInput,
  UpdateSubTaskInput,
  WorkLog,
  RunningState,
  WorkLogSummaryRow,
  OverviewQuery,
  OverviewData,
  DailyPlanItem,
  UpdateDailyPlanItemInput,
  AddDailyPlanItemOptions,
  PublicUser,
  UserDeletePreview,
  AdminBackupInfo,
  DesktopDownloadStat,
  UserRole,
  CreateUserInput,
  UpdateUserInput,
  NotificationLevel,
  UserNotification,
  TeamDashboard,
  TeamNowItem,
  TeamDeadlineItem,
  TeamMemberWorkload,
  TodoReportActivity,
  TodoChangeEntry,
  TodoHistoryEntry,
  SubTaskCheckSummary,
  ProgressNote,
  ProgressNoteComment,
  ProgressNoteReaction,
  ProgressDigest,
  ProgressDigestUser,
  ProgressDigestTodo,
  ProgressDigestCompletedTodo,
  ProgressDigestSubTask,
  ProgressDigestNote,
  ProgressDigestComment,
  ProgressDigestQuery,
  DesktopImportResult
} from '../main/db'

export type {
  Category,
  Todo,
  TodoCoAssignee,
  TodoDependency,
  SubTask,
  CalendarSubTask,
  CreateTodoInput,
  CreateSubTaskInput,
  UpdateTodoInput,
  UpdateSubTaskInput,
  WorkLog,
  RunningState,
  WorkLogSummaryRow,
  OverviewQuery,
  OverviewData,
  DailyPlanItem,
  UpdateDailyPlanItemInput,
  AddDailyPlanItemOptions,
  PublicUser,
  UserDeletePreview,
  AdminBackupInfo,
  DesktopDownloadStat,
  UserRole,
  CreateUserInput,
  UpdateUserInput,
  NotificationLevel,
  UserNotification,
  TeamDashboard,
  TeamNowItem,
  TeamDeadlineItem,
  TeamMemberWorkload,
  TodoReportActivity,
  TodoChangeEntry,
  TodoHistoryEntry,
  SubTaskCheckSummary,
  ProgressNote,
  ProgressNoteComment,
  ProgressNoteReaction,
  ProgressDigest,
  ProgressDigestUser,
  ProgressDigestTodo,
  ProgressDigestCompletedTodo,
  ProgressDigestSubTask,
  ProgressDigestNote,
  ProgressDigestComment,
  ProgressDigestQuery,
  DesktopImportResult
}

export interface ExportResult {
  success: boolean
  message: string
}

export interface IconPickResult {
  success: boolean
  dataUrl: string | null
}

const meetingUnavailable = async (): Promise<never> => { throw new Error('定例の記録はチーム接続でだけ使えます') }

// Electron が例外に付ける内部チャンネル名は画面に出さず、処理側の日本語の理由を伝える。
const invoke: typeof ipcRenderer.invoke = async (channel, ...args) => {
  try {
    return await ipcRenderer.invoke(channel, ...args)
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error))
      .replace(/^Error invoking remote method '[^']+':\s*/, '')
      .replace(/^(?:Error|SqliteError|TypeError):\s*/, '')
    throw new Error(/[ぁ-んァ-ヶ一-龠]/.test(reason) ? reason : '処理に失敗しました。もう一度お試しください')
  }
}

const api = {
  // Categories
  categoryGetAll: (): Promise<Category[]> => invoke('category:getAll'),
  categoryCreate: (name: string, color: string, isPrivate: boolean): Promise<Category> =>
    invoke('category:create', name, color, isPrivate),
  categoryUpdate: (id: string, data: UpdateCategoryInput): Promise<Category> => invoke('category:update', id, data),
  categoryDelete: (id: string): Promise<void> => invoke('category:delete', id),
  /** 消したカテゴリを、付いていたタスクごと元に戻す */
  categoryRestore: (id: string): Promise<void> => invoke('category:restore', id),
  categoryReorder: (orderedIds: string[]): Promise<void> => invoke('category:reorder', orderedIds),

  // Todos
  todoGetAll: (): Promise<Todo[]> => invoke('todo:getAll'),
  todoCreate: (data: CreateTodoInput): Promise<Todo> => invoke('todo:create', data),
  todoUpdate: (id: string, data: UpdateTodoInput): Promise<Todo> =>
    invoke('todo:update', id, data),
  todoArchive: (id: string): Promise<Pick<Todo, 'stopped_timer_seconds'>> => invoke('todo:archive', id),
  todoUnarchive: (id: string, status?: 'not_started' | 'active' | 'on_hold' | 'done'): Promise<void> => invoke('todo:unarchive', id, status),
  /** 繰り返しのタスクの今回分を、完了にせずに飛ばして次の回へ進める */
  todoSkipRecurrence: (id: string, expected: SkipExpected): Promise<SkippedRecurrence> => invoke('todo:skipRecurrence', id, expected),
  todoUndoSkipRecurrence: (id: string, created: SkipCreated | null): Promise<SkipUndone> => invoke('todo:undoSkipRecurrence', id, created),
  todoDelete: (id: string): Promise<void> => invoke('todo:delete', id),
  todoReorder: (orderedIds: string[]): Promise<void> => invoke('todo:reorder', orderedIds),
  ganttChange: (action: GanttChange): Promise<string | null> => invoke('gantt:change', action),
  todoDependencyGetAll: (): Promise<TodoDependency[]> => invoke('todoDependency:getAll'),
  todoDependencyCreate: (predecessorTodoId: string, successorTodoId: string, lagDays: number): Promise<TodoDependency> =>
    invoke('todoDependency:create', predecessorTodoId, successorTodoId, lagDays),
  todoDependencyUpdate: (id: string, lagDays: number): Promise<TodoDependency> =>
    invoke('todoDependency:update', id, lagDays),
  todoDependencyDelete: (id: string): Promise<void> => invoke('todoDependency:delete', id),

  batchTodos: (request: BatchRequest | BatchUndo): Promise<BatchPreview> => invoke('todo:batch', request),
  stepsGet: (todo?: string): Promise<Step[]> => invoke('steps:get', todo),
  stepsEdit: (edit: StepEdit): Promise<Step[]> => invoke('steps:edit', edit),
  // SubTasks
  subtaskGetByTodo: (todoId: string): Promise<SubTask[]> => invoke('subtask:getByTodo', todoId),
  subtaskGetAll: (): Promise<SubTask[]> => invoke('subtask:getAll'),
  subtaskGetForCalendar: (): Promise<CalendarSubTask[]> => invoke('subtask:getForCalendar'),
  subtaskReorder: (todoId: string, orderedIds: string[]): Promise<void> =>
    invoke('subtask:reorder', todoId, orderedIds),
  subtaskCreate: (todoId: string, data: CreateSubTaskInput): Promise<SubTask> =>
    invoke('subtask:create', todoId, data),
  subtaskUpdate: (id: string, data: UpdateSubTaskInput): Promise<SubTask> =>
    invoke('subtask:update', id, data),
  subtaskDelete: (id: string): Promise<void> => invoke('subtask:delete', id),
  /** 消したサブタスクを、実施の記録・変更履歴ごと元に戻す。戻すための控えがなければ null */
  subtaskRestore: (id: string): Promise<SubTask | null> => invoke('subtask:restore', id),

  // Timer
  timerStart: (todoId: string): Promise<RunningState> =>
    invoke('timer:start', todoId),
  timerStop: (note?: string): Promise<WorkLog> => invoke('timer:stop', note),
  timerGetRunning: (): Promise<RunningState | null> => invoke('timer:getRunning'),

  // WorkLogs
  worklogChange: (change: WorkLogChange): Promise<{ token: string | null }> => invoke('worklog:change', change),
  worklogGetByTodo: (todoId: string): Promise<WorkLog[]> =>
    invoke('worklog:getByTodo', todoId),
  worklogGetAll: (): Promise<WorkLogSummaryRow[]> => invoke('worklog:getAll'),
  worklogGetByDate: (dateStr: string): Promise<WorkLogSummaryRow[]> =>
    invoke('worklog:getByDate', dateStr),
  worklogGetSummary: (days: number): Promise<WorkLogSummaryRow[]> =>
    invoke('worklog:getSummary', days),
  /** 月別の合計。自分の記録だけ。月は YYYY-MM で、両端を含む */
  worklogGetMonthly: (fromMonth: string, toMonth: string): Promise<WorkLogMonths> =>
    invoke('worklog:getMonthly', fromMonth, toMonth),
  overviewGetData: (query: OverviewQuery = {}): Promise<OverviewData> => invoke('overview:getData', query),

  // Daily plan
  dailyPlanGetByDate: (dateStr: string): Promise<DailyPlanItem[]> =>
    invoke('dailyPlan:getByDate', dateStr),
  dailyPlanAdd: (dateStr: string, todoId: string, options?: AddDailyPlanItemOptions): Promise<DailyPlanItem> =>
    invoke('dailyPlan:add', dateStr, todoId, options),
  dailyPlanUpdate: (id: string, data: UpdateDailyPlanItemInput): Promise<DailyPlanItem> =>
    invoke('dailyPlan:update', id, data),
  dailyPlanMove: (date: string, changes: PlanMove[]): Promise<void> =>
    invoke('dailyPlan:move', date, changes),
  dailyPlanShift: (id: string, deltaMinutes: number): Promise<DailyPlanItem> =>
    invoke('dailyPlan:shift', id, deltaMinutes),
  dailyPlanDelete: (id: string): Promise<void> => invoke('dailyPlan:delete', id),
  dailyPlanReorder: (dateStr: string, orderedIds: string[]): Promise<void> =>
    invoke('dailyPlan:reorder', dateStr, orderedIds),

  // Markdown
  markdownExport: (mode: 'clipboard' | 'file'): Promise<ExportResult> =>
    invoke('markdown:export', mode),

  // Users & team (multi-user; the Electron build returns empty/no-op values)
  desktopDownloadStats: (): Promise<DesktopDownloadStat[]> => invoke('desktop:downloadStats'),

  userList: (): Promise<PublicUser[]> => invoke('user:list'),
  teamGetDashboard: (includePrivate: boolean): Promise<TeamDashboard> => invoke('team:getDashboard', includePrivate),
  authGetCurrentUser: (): Promise<PublicUser | null> => invoke('auth:getCurrentUser'),
  /** サーバー版: セッションを破棄してログイン画面へ戻る。デスクトップ版では何もしない */
  authLogout: (): Promise<void> => invoke('auth:logout'),
  /** サーバー版: 自分のパスワードを変える。デスクトップ版ではエラー */
  authChangePassword: (currentPassword: string, newPassword: string): Promise<void> =>
    invoke('auth:changePassword', currentPassword, newPassword),
  userCreate: (input: CreateUserInput): Promise<PublicUser> => invoke('user:create', input),
  userUpdate: (id: string, input: UpdateUserInput): Promise<PublicUser> =>
    invoke('user:update', id, input),
  userDeletePreview: (id: string): Promise<UserDeletePreview> => invoke('user:deletePreview', id),
  userDelete: (id: string, confirmationUsername: string): Promise<void> => invoke('user:delete', id, confirmationUsername),
  userResetPassword: (id: string, password: string): Promise<void> =>
    invoke('user:resetPassword', id, password),
  /** デスクトップ版 todo.db を取り込む（サーバー版の管理者専用。デスクトップ版ではエラー） */
  adminImportDesktopDb: (data: ArrayBuffer, targetUserId: string, dryRun: boolean): Promise<DesktopImportResult> =>
    invoke('admin:importDesktopDb', data, targetUserId, dryRun),
  /** サーバーのバックアップの状態（サーバー版の管理者だけ。デスクトップ版は null） */
  adminBackupInfo: async (): Promise<AdminBackupInfo | null> => null,

  // Notifications are server-only; desktop has no per-account notification inbox.
  notificationList: async (): Promise<UserNotification[]> => [],
  notificationUnreadCount: async (): Promise<number> => 0,
  notificationMarkRead: async (_id: string): Promise<UserNotification | null> => null,
  notificationMarkAllRead: async (): Promise<void> => {},
  notificationPreferencesGet: async (): Promise<Record<string, NotificationLevel>> => ({}),
  notificationPreferenceSet: async (_type: string, _level: NotificationLevel): Promise<void> => {},
  todoSubscriptionGet: async (_todoId: string): Promise<{ subscribed: boolean }> => ({ subscribed: false }),
  todoSubscriptionSet: async (_todoId: string, subscribed: boolean): Promise<{ subscribed: boolean }> => ({ subscribed }),
  /** 「あとで知らせる」に決めた日時（自分の分だけ。なければ null） */
  todoReminderGet: (todoId: string): Promise<string | null> => invoke('todoReminder:get', todoId),
  /** null で取り消す */
  todoReminderSet: (todoId: string, remindAt: string | null): Promise<string | null> => invoke('todoReminder:set', todoId, remindAt),

  // Progress notes (shared) / digest (admin report; desktop returns a single bucket)
  progressNoteGetByTodo: (todoId: string): Promise<ProgressNote[]> =>
    invoke('progressNote:getByTodo', todoId),
  progressNoteGetByDate: (dateStr: string): Promise<ProgressNote[]> =>
    invoke('progressNote:getByDate', dateStr),
  progressNoteGetByRange: (from: string, to: string): Promise<ProgressNote[]> =>
    invoke('progressNote:getByRange', from, to),
  progressNoteGetTimeline: (from: string, to: string): Promise<ProgressNote[]> =>
    invoke('progressNote:getTimeline', from, to),
  progressNoteGetLastActivity: (): Promise<TodoReportActivity[]> =>
    invoke('progressNote:getLastActivity'),
  progressNoteGetOpenDiscussions: (): Promise<ProgressNote[]> =>
    invoke('progressNote:getOpenDiscussions'),
  discussionAssign: (id:string,responder:string|null):Promise<ProgressNote> => invoke('discussion:assign',id,responder),
  discussionResolve: (id:string,body:string):Promise<ProgressNote> => invoke('discussion:resolve',id,body),
  progressNoteSetNeedsDiscussion: (id: string, value: boolean): Promise<ProgressNote> =>
    invoke('progressNote:setNeedsDiscussion', id, value),
  todoChangeGetByRange: (from: string, to: string): Promise<TodoChangeEntry[]> =>
    invoke('todoChange:getByRange', from, to),
  /** タスク詳細の変更履歴（新しい順。limit 件、offset 件目から） */
  todoChangeGetByTodo: (todoId: string, options?: { limit?: number; offset?: number }): Promise<TodoHistoryEntry[]> =>
    invoke('todoChange:getByTodo', todoId, options),
  /** ToDoリストの繰り返しの項目の、期間中の実施状況（報告タブ用） */
  subtaskCheckSummaryGetByRange: (from: string, to: string): Promise<SubTaskCheckSummary[]> =>
    invoke('subtaskCheck:getSummary', from, to),
  progressNoteCreate: (todoId: string, body: string, options?: import('../../server/src/shared/progress-create').ProgressPostOptions): Promise<ProgressNote> =>
    invoke('progressNote:create', todoId, body, options),
  progressNoteUpdate: (id: string, body: string): Promise<ProgressNote> =>
    invoke('progressNote:update', id, body),
  progressNoteDelete: (id: string): Promise<void> => invoke('progressNote:delete', id),
  progressNoteCommentCreate: (noteId: string, body: string, parentCommentId?: string | null): Promise<ProgressNote> =>
    invoke('progressNoteComment:create', noteId, body, parentCommentId),
  progressNoteCommentUpdate: (id: string, body: string): Promise<ProgressNote> =>
    invoke('progressNoteComment:update', id, body),
  progressNoteCommentDelete: (id: string): Promise<ProgressNote> =>
    invoke('progressNoteComment:delete', id),
  progressNoteReactionToggle: (noteId: string, emoji: string): Promise<ProgressNote> =>
    invoke('progressNoteReaction:toggle', noteId, emoji),
  progressNoteCommentReactionToggle: (commentId: string, emoji: string): Promise<ProgressNote> =>
    invoke('progressNoteCommentReaction:toggle', commentId, emoji),

  // つぶやき（タスクに付かない投稿。進捗タブだけに出し、報告・集計には入れない）。返信もつぶやきと同じ扱いで、どれも元のつぶやきを返信ごと返す
  tweetGetTimeline: (from: string, to: string): Promise<Tweet[]> => invoke('tweet:getTimeline', from, to),
  tweetGet: (id: string): Promise<Tweet | null> => invoke('tweet:get', id),
  tweetCreate: (body: string, parentId?: string | null): Promise<Tweet> => invoke('tweet:create', body, parentId ?? null),
  tweetUpdate: (id: string, body: string): Promise<Tweet> => invoke('tweet:update', id, body),
  tweetDelete: (id: string): Promise<Tweet | null> => invoke('tweet:delete', id),
  /** 書く場所を間違えた投稿を移す。ID・日時・返信・リアクションはそのまま */
  tweetMoveToNote: (id: string, todoId: string): Promise<ProgressNote> => invoke('tweet:moveToNote', id, todoId),
  progressNoteMoveToTweet: (id: string): Promise<Tweet> => invoke('progressNote:moveToTweet', id),
  /** 消した投稿・返信（進捗ログ・つぶやき）を、消した本人が元に戻す。付いている投稿ごと返す。もう戻せないときは gone に理由が入る */
  postRestore: (id: string): Promise<PostRestored<ProgressNote, Tweet>> => invoke('post:restore', id),
  tweetReactionToggle: (id: string, emoji: string): Promise<Tweet> => invoke('tweet:toggleReaction', id, emoji),
  /** 過去の記録（進捗ログ・返信・つぶやき・定例のメモ）を文で探す。新しい順に limit 件 */
  recordSearch: (query: string, options: { limit: number; hidePersonal: boolean }): Promise<RecordSearchResult> => invoke('record:search', query, options),

  // 会社の休業日と行事（チーム用で登録・変更・削除できるのは管理者だけ）
  companyDayList: (): Promise<CompanyDay[]> => invoke('companyDay:list'),
  companyDaySave: (input: CompanyDayInput): Promise<CompanyDay> => invoke('companyDay:save', input),
  companyDayDelete: (id: string): Promise<void> => invoke('companyDay:delete', id),

  // 定例の記録（チーム用だけ。個人用のメモは端末に残す）
  meetingGetOverview: async (): Promise<MeetingOverview | null> => null,
  meetingList: async (): Promise<MeetingSummary[]> => [],
  meetingGet: (_id: string): Promise<MeetingRecord> => meetingUnavailable(),
  meetingStart: (): Promise<MeetingOverview> => meetingUnavailable(),
  /** version は読んだときの版（まだメモがなければ 0）。先にほかの人が書き換えていたら、保存せずに conflict を返す */
  meetingSaveNote: (_id: string, _note: { memberId: string; body: string; version: number }): Promise<MeetingNoteResult> => meetingUnavailable(),
  meetingAddTodo: (_id: string, _todoId: string, _memberId: string): Promise<MeetingRecord> => meetingUnavailable(),
  /** keep が false なら、何も書かれていない定例を残さない */
  meetingFinish: (_id: string, _keep: boolean): Promise<MeetingOverview> => meetingUnavailable(),
  meetingDelete: (_id: string): Promise<MeetingOverview> => meetingUnavailable(),

  progressDigestGet: (query: ProgressDigestQuery): Promise<ProgressDigest> =>
    invoke('progressDigest:get', query),

  // Settings
  settingsGet: (key: string): Promise<string | null> => invoke('settings:get', key),
  settingsSet: (key: string, value: string): Promise<void> =>
    invoke('settings:set', key, value),

  // Icon
  iconGetDataUrl: (): Promise<string> => invoke('icon:getDataUrl'),
  iconPick: (): Promise<IconPickResult> => invoke('icon:pick'),
  iconReset: (): Promise<string> => invoke('icon:reset'),

  // Shortcuts
  shortcutsReregister: (): Promise<void> => invoke('shortcuts:reregister'),

  // Data directory
  dataGetDir: (): Promise<string> => invoke('data:getDir'),
  dataPickDir: (): Promise<string | null> => invoke('data:pickDir'),
  dataChangeDir: (newDir: string): Promise<{ moved: boolean }> =>
    invoke('data:changeDir', newDir),

  // App setup
  appIsFirstLaunch: (): Promise<boolean> => invoke('app:isFirstLaunch'),
  appGetDefaultDataDir: (): Promise<string> => invoke('app:getDefaultDataDir'),
  appCompleteSetup: (newDir: string | null): Promise<void> =>
    invoke('app:completeSetup', newDir),
  windowOpenGantt: (): Promise<void> => invoke('window:openGantt'),
  windowOpenTodo: (todoId: string): Promise<void> => invoke('window:openTodo', todoId),
  windowOpenTaskReport: (): Promise<void> => invoke('window:openTaskReport'),

  // イベントリスナー
  onShortcutQuickAdd: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('shortcut:quickAdd', handler)
    return () => ipcRenderer.removeListener('shortcut:quickAdd', handler)
  },
  onShortcutExport: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('shortcut:export', handler)
    return () => ipcRenderer.removeListener('shortcut:export', handler)
  },
  onNavigateTodo: (cb: (todoId: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, todoId: string): void => cb(todoId)
    ipcRenderer.on('navigation:openTodo', handler)
    return () => ipcRenderer.removeListener('navigation:openTodo', handler)
  },
  /** 「今日」の予定を開く（個人用の、期限の通知を押したとき） */
  onNavigatePlan: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('navigation:openPlan', handler)
    return () => ipcRenderer.removeListener('navigation:openPlan', handler)
  },
  /** 'meeting' は定例の記録（チーム用だけ）、'calendar' は休業日・行事 */
  onDataChanged: (cb: (scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'user' | 'meeting' | 'calendar') => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'calendar'): void => cb(scope)
    ipcRenderer.on('data:changed', handler)
    return () => ipcRenderer.removeListener('data:changed', handler)
  },
  onNotificationsChanged: (_cb: (unreadCount: number) => void): (() => void) => {
    return () => {}
  },
  // Only the team desktop opens notifications from the OS; personal mode has no inbox.
  onOpenNotification: (_cb: (notificationId: string | null) => void): (() => void) => {
    return () => {}
  },
  // サーバーとのつながり（サーバー版だけ）。デスクトップ版はサーバーを使わないので、切れたとは知らせない
  onConnectionChange: (_cb: (connected: boolean) => void): (() => void) => {
    return () => {}
  }
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
