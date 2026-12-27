import type { GanttChange } from '../../server/src/shared/gantt-undo'
import type { BatchRequest, BatchPreview } from '../../server/src/shared/batch'
import type { Step, StepEdit } from '../../server/src/shared/steps'
import type { Tweet } from '../../server/src/shared/tweets'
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

const api = {
  // Categories
  categoryGetAll: (): Promise<Category[]> => ipcRenderer.invoke('category:getAll'),
  categoryCreate: (name: string, color: string, isPrivate: boolean): Promise<Category> =>
    ipcRenderer.invoke('category:create', name, color, isPrivate),
  categoryUpdate: (id: string, name: string, color: string, description: string, isPrivate: boolean): Promise<Category> =>
    ipcRenderer.invoke('category:update', id, name, color, description, isPrivate),
  categoryDelete: (id: string): Promise<void> => ipcRenderer.invoke('category:delete', id),
  categoryReorder: (orderedIds: string[]): Promise<void> => ipcRenderer.invoke('category:reorder', orderedIds),

  // Todos
  todoGetAll: (): Promise<Todo[]> => ipcRenderer.invoke('todo:getAll'),
  todoCreate: (data: CreateTodoInput): Promise<Todo> => ipcRenderer.invoke('todo:create', data),
  todoUpdate: (id: string, data: UpdateTodoInput): Promise<Todo> =>
    ipcRenderer.invoke('todo:update', id, data),
  todoArchive: (id: string): Promise<void> => ipcRenderer.invoke('todo:archive', id),
  todoUnarchive: (id: string, status?: 'not_started' | 'active' | 'on_hold' | 'done'): Promise<void> => ipcRenderer.invoke('todo:unarchive', id, status),
  todoDelete: (id: string): Promise<void> => ipcRenderer.invoke('todo:delete', id),
  todoReorder: (orderedIds: string[]): Promise<void> => ipcRenderer.invoke('todo:reorder', orderedIds),
  ganttChange: (action: GanttChange): Promise<string | null> => ipcRenderer.invoke('gantt:change', action),
  todoDependencyGetAll: (): Promise<TodoDependency[]> => ipcRenderer.invoke('todoDependency:getAll'),
  todoDependencyCreate: (predecessorTodoId: string, successorTodoId: string, lagDays: number): Promise<TodoDependency> =>
    ipcRenderer.invoke('todoDependency:create', predecessorTodoId, successorTodoId, lagDays),
  todoDependencyUpdate: (id: string, lagDays: number): Promise<TodoDependency> =>
    ipcRenderer.invoke('todoDependency:update', id, lagDays),
  todoDependencyDelete: (id: string): Promise<void> => ipcRenderer.invoke('todoDependency:delete', id),

  batchTodos: (request: BatchRequest): Promise<BatchPreview> => ipcRenderer.invoke('todo:batch', request),
  stepsGet: (todo?: string): Promise<Step[]> => ipcRenderer.invoke('steps:get', todo),
  stepsEdit: (edit: StepEdit): Promise<Step[]> => ipcRenderer.invoke('steps:edit', edit),
  // SubTasks
  subtaskGetByTodo: (todoId: string): Promise<SubTask[]> => ipcRenderer.invoke('subtask:getByTodo', todoId),
  subtaskGetAll: (): Promise<SubTask[]> => ipcRenderer.invoke('subtask:getAll'),
  subtaskGetForCalendar: (): Promise<CalendarSubTask[]> => ipcRenderer.invoke('subtask:getForCalendar'),
  subtaskReorder: (todoId: string, orderedIds: string[]): Promise<void> =>
    ipcRenderer.invoke('subtask:reorder', todoId, orderedIds),
  subtaskCreate: (todoId: string, data: CreateSubTaskInput): Promise<SubTask> =>
    ipcRenderer.invoke('subtask:create', todoId, data),
  subtaskUpdate: (id: string, data: UpdateSubTaskInput): Promise<SubTask> =>
    ipcRenderer.invoke('subtask:update', id, data),
  subtaskDelete: (id: string): Promise<void> => ipcRenderer.invoke('subtask:delete', id),

  // Timer
  timerStart: (todoId: string): Promise<RunningState> =>
    ipcRenderer.invoke('timer:start', todoId),
  timerStop: (note?: string): Promise<WorkLog> => ipcRenderer.invoke('timer:stop', note),
  timerGetRunning: (): Promise<RunningState | null> => ipcRenderer.invoke('timer:getRunning'),

  // WorkLogs
  worklogGetByTodo: (todoId: string): Promise<WorkLog[]> =>
    ipcRenderer.invoke('worklog:getByTodo', todoId),
  worklogGetAll: (): Promise<WorkLogSummaryRow[]> => ipcRenderer.invoke('worklog:getAll'),
  worklogGetByDate: (dateStr: string): Promise<WorkLogSummaryRow[]> =>
    ipcRenderer.invoke('worklog:getByDate', dateStr),
  worklogGetSummary: (days: number): Promise<WorkLogSummaryRow[]> =>
    ipcRenderer.invoke('worklog:getSummary', days),
  overviewGetData: (query: OverviewQuery = {}): Promise<OverviewData> => ipcRenderer.invoke('overview:getData', query),

  // Daily plan
  dailyPlanGetByDate: (dateStr: string): Promise<DailyPlanItem[]> =>
    ipcRenderer.invoke('dailyPlan:getByDate', dateStr),
  dailyPlanAdd: (dateStr: string, todoId: string, options?: AddDailyPlanItemOptions): Promise<DailyPlanItem> =>
    ipcRenderer.invoke('dailyPlan:add', dateStr, todoId, options),
  dailyPlanUpdate: (id: string, data: UpdateDailyPlanItemInput): Promise<DailyPlanItem> =>
    ipcRenderer.invoke('dailyPlan:update', id, data),
  dailyPlanShift: (id: string, deltaMinutes: number): Promise<DailyPlanItem> =>
    ipcRenderer.invoke('dailyPlan:shift', id, deltaMinutes),
  dailyPlanDelete: (id: string): Promise<void> => ipcRenderer.invoke('dailyPlan:delete', id),
  dailyPlanReorder: (dateStr: string, orderedIds: string[]): Promise<void> =>
    ipcRenderer.invoke('dailyPlan:reorder', dateStr, orderedIds),

  // Markdown
  markdownExport: (mode: 'clipboard' | 'file'): Promise<ExportResult> =>
    ipcRenderer.invoke('markdown:export', mode),

  // Users & team (multi-user; the Electron build returns empty/no-op values)
  desktopDownloadStats: (): Promise<DesktopDownloadStat[]> => ipcRenderer.invoke('desktop:downloadStats'),

  userList: (): Promise<PublicUser[]> => ipcRenderer.invoke('user:list'),
  teamGetDashboard: (includePrivate: boolean): Promise<TeamDashboard> => ipcRenderer.invoke('team:getDashboard', includePrivate),
  authGetCurrentUser: (): Promise<PublicUser | null> => ipcRenderer.invoke('auth:getCurrentUser'),
  /** サーバー版: セッションを破棄してログイン画面へ戻る。デスクトップ版では何もしない */
  authLogout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  /** サーバー版: 自分のパスワードを変える。デスクトップ版ではエラー */
  authChangePassword: (currentPassword: string, newPassword: string): Promise<void> =>
    ipcRenderer.invoke('auth:changePassword', currentPassword, newPassword),
  userCreate: (input: CreateUserInput): Promise<PublicUser> => ipcRenderer.invoke('user:create', input),
  userUpdate: (id: string, input: UpdateUserInput): Promise<PublicUser> =>
    ipcRenderer.invoke('user:update', id, input),
  userDeletePreview: (id: string): Promise<UserDeletePreview> => ipcRenderer.invoke('user:deletePreview', id),
  userDelete: (id: string, confirmationUsername: string): Promise<void> => ipcRenderer.invoke('user:delete', id, confirmationUsername),
  userResetPassword: (id: string, password: string): Promise<void> =>
    ipcRenderer.invoke('user:resetPassword', id, password),
  /** デスクトップ版 todo.db を取り込む（サーバー版の管理者専用。デスクトップ版ではエラー） */
  adminImportDesktopDb: (data: ArrayBuffer, targetUserId: string, dryRun: boolean): Promise<DesktopImportResult> =>
    ipcRenderer.invoke('admin:importDesktopDb', data, targetUserId, dryRun),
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

  // Progress notes (shared) / digest (admin report; desktop returns a single bucket)
  progressNoteGetByTodo: (todoId: string): Promise<ProgressNote[]> =>
    ipcRenderer.invoke('progressNote:getByTodo', todoId),
  progressNoteGetByDate: (dateStr: string): Promise<ProgressNote[]> =>
    ipcRenderer.invoke('progressNote:getByDate', dateStr),
  progressNoteGetByRange: (from: string, to: string): Promise<ProgressNote[]> =>
    ipcRenderer.invoke('progressNote:getByRange', from, to),
  progressNoteGetTimeline: (from: string, to: string): Promise<ProgressNote[]> =>
    ipcRenderer.invoke('progressNote:getTimeline', from, to),
  progressNoteGetLastActivity: (): Promise<TodoReportActivity[]> =>
    ipcRenderer.invoke('progressNote:getLastActivity'),
  progressNoteGetOpenDiscussions: (): Promise<ProgressNote[]> =>
    ipcRenderer.invoke('progressNote:getOpenDiscussions'),
  discussionAssign: (id:string,responder:string|null):Promise<ProgressNote> => ipcRenderer.invoke('discussion:assign',id,responder),
  discussionResolve: (id:string,body:string):Promise<ProgressNote> => ipcRenderer.invoke('discussion:resolve',id,body),
  progressNoteSetNeedsDiscussion: (id: string, value: boolean): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNote:setNeedsDiscussion', id, value),
  todoChangeGetByRange: (from: string, to: string): Promise<TodoChangeEntry[]> =>
    ipcRenderer.invoke('todoChange:getByRange', from, to),
  /** タスク詳細の変更履歴（新しい順。limit 件、offset 件目から） */
  todoChangeGetByTodo: (todoId: string, options?: { limit?: number; offset?: number }): Promise<TodoHistoryEntry[]> =>
    ipcRenderer.invoke('todoChange:getByTodo', todoId, options),
  /** ToDoリストの繰り返しの項目の、期間中の実施状況（報告タブ用） */
  subtaskCheckSummaryGetByRange: (from: string, to: string): Promise<SubTaskCheckSummary[]> =>
    ipcRenderer.invoke('subtaskCheck:getSummary', from, to),
  progressNoteCreate: (todoId: string, body: string, options?: import('../../server/src/shared/progress-create').ProgressPostOptions): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNote:create', todoId, body, options),
  progressNoteUpdate: (id: string, body: string): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNote:update', id, body),
  progressNoteDelete: (id: string): Promise<void> => ipcRenderer.invoke('progressNote:delete', id),
  progressNoteCommentCreate: (noteId: string, body: string, parentCommentId?: string | null): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNoteComment:create', noteId, body, parentCommentId),
  progressNoteCommentUpdate: (id: string, body: string): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNoteComment:update', id, body),
  progressNoteCommentDelete: (id: string): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNoteComment:delete', id),
  progressNoteReactionToggle: (noteId: string, emoji: string): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNoteReaction:toggle', noteId, emoji),
  progressNoteCommentReactionToggle: (commentId: string, emoji: string): Promise<ProgressNote> =>
    ipcRenderer.invoke('progressNoteCommentReaction:toggle', commentId, emoji),

  // つぶやき（タスクに付かない投稿。進捗タブだけに出し、報告・集計には入れない）。返信もつぶやきと同じ扱いで、どれも元のつぶやきを返信ごと返す
  tweetGetTimeline: (from: string, to: string): Promise<Tweet[]> => ipcRenderer.invoke('tweet:getTimeline', from, to),
  tweetGet: (id: string): Promise<Tweet | null> => ipcRenderer.invoke('tweet:get', id),
  tweetCreate: (body: string, parentId?: string | null): Promise<Tweet> => ipcRenderer.invoke('tweet:create', body, parentId ?? null),
  tweetUpdate: (id: string, body: string): Promise<Tweet> => ipcRenderer.invoke('tweet:update', id, body),
  tweetDelete: (id: string): Promise<Tweet | null> => ipcRenderer.invoke('tweet:delete', id),
  tweetReactionToggle: (id: string, emoji: string): Promise<Tweet> => ipcRenderer.invoke('tweet:toggleReaction', id, emoji),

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
    ipcRenderer.invoke('progressDigest:get', query),

  // Settings
  settingsGet: (key: string): Promise<string | null> => ipcRenderer.invoke('settings:get', key),
  settingsSet: (key: string, value: string): Promise<void> =>
    ipcRenderer.invoke('settings:set', key, value),

  // Icon
  iconGetDataUrl: (): Promise<string> => ipcRenderer.invoke('icon:getDataUrl'),
  iconPick: (): Promise<IconPickResult> => ipcRenderer.invoke('icon:pick'),
  iconReset: (): Promise<string> => ipcRenderer.invoke('icon:reset'),

  // Shortcuts
  shortcutsReregister: (): Promise<void> => ipcRenderer.invoke('shortcuts:reregister'),

  // Data directory
  dataGetDir: (): Promise<string> => ipcRenderer.invoke('data:getDir'),
  dataPickDir: (): Promise<string | null> => ipcRenderer.invoke('data:pickDir'),
  dataChangeDir: (newDir: string): Promise<{ moved: boolean }> =>
    ipcRenderer.invoke('data:changeDir', newDir),

  // App setup
  appIsFirstLaunch: (): Promise<boolean> => ipcRenderer.invoke('app:isFirstLaunch'),
  appGetDefaultDataDir: (): Promise<string> => ipcRenderer.invoke('app:getDefaultDataDir'),
  appCompleteSetup: (newDir: string | null): Promise<void> =>
    ipcRenderer.invoke('app:completeSetup', newDir),
  windowOpenGantt: (): Promise<void> => ipcRenderer.invoke('window:openGantt'),
  windowOpenTodo: (todoId: string): Promise<void> => ipcRenderer.invoke('window:openTodo', todoId),
  windowOpenTaskReport: (): Promise<void> => ipcRenderer.invoke('window:openTaskReport'),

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
  /** 'meeting' は定例の記録（チーム用だけ） */
  onDataChanged: (cb: (scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'user' | 'meeting') => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress'): void => cb(scope)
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
