import { japanDateTime } from '../../src/shared/japanTime'
import { serverNow } from '../../src/renderer/src/lib/serverClock'
import type {
  Api,
  ExportResult,
  IconPickResult,
  Category,
  Todo,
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
  PublicUser,
  UserDeletePreview,
  AdminBackupInfo,
  DesktopDownloadStat,
  CreateUserInput,
  UpdateUserInput,
  NotificationLevel,
  UserNotification,
  TeamDashboard,
  TodoReportActivity,
  TodoChangeEntry,
  TodoHistoryEntry,
  SubTaskCheckSummary,
  ProgressNote,
  ProgressDigest,
  ProgressDigestQuery,
  DesktopImportResult
} from '@preload'
import { confirmAction } from '@renderer/lib/confirm'
import { hasUnsavedChanges } from '@renderer/lib/unsaved'
import { taskReportSnapshotKey } from '@renderer/lib/taskReportSnapshot'
import { copyTextToClipboard } from '@renderer/lib/clipboard'
import { taskLinkFor } from '@renderer/lib/urlState'
import { noteSend, sendOnce } from '@renderer/lib/sendOnce'
import type { WorkLogMonths } from '../../server/src/shared/worklog-months'
import type { DesktopPreferences } from '../../src/shared/desktop'

// ─── HTTP plumbing ────────────────────────────────────────────

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

// 世代をまたいで届いた古い 401 で、ログイン直後の画面を止めない。
type ActiveSession = { userId: string; expired: () => void; signedOut: () => void }
let activeSession: ActiveSession | null = null
let needsLogin = false

export function bindSession(session: ActiveSession, resuming = false): () => void {
  activeSession = session
  connectedBefore = resuming
  needsLogin = false
  connectRealtime()
  return () => {
    if (session !== activeSession) return
    activeSession = null
    needsLogin = false
    disconnectRealtime()
    connectedBefore = false
  }
}

export function requireLogin(session = activeSession): void {
  if (!session || session !== activeSession || needsLogin) return
  needsLogin = true
  disconnectRealtime()
  session.expired()
}

function sessionHeaders(session: ActiveSession | null): Record<string, string> {
  if (session && needsLogin) throw new HttpError(401, 'もう一度ログインしてください')
  return session ? { 'X-Hakobi-User': session.userId } : {}
}

type Query = Record<string, string | number | undefined>

function buildUrl(path: string, query?: Query): string {
  let url = `/api${path}`
  if (query) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value))
    }
    const qs = params.toString()
    if (qs) url += `?${qs}`
  }
  return url
}

// 応答が来ないまま待ち続けないための上限（社内 LAN の通常の応答は1秒もかからない）。
// 待ち続けると、送信中の小窓が閉じられず、再読み込みするしかなくなっていた
const DEFAULT_TIMEOUT_MS = 30000

/** 通信そのものに失敗したとき（サーバーに届かない）の文。英語の「Failed to fetch」をそのまま見せない */
export const NETWORK_ERROR_MESSAGE = 'サーバーに接続できませんでした。社内LANへの接続を確かめて、もう一度お試しください'

async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; query?: Query; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const session = activeSession
  const headers = sessionHeaders(session)
  const hasBody = opts.body !== undefined
  const controller = opts.signal ? null : new AbortController()
  const timeout = controller ? setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) : null
  try {
    let res: Response
    try {
      res = await fetch(buildUrl(path, opts.query), {
        method,
        credentials: 'same-origin',
        headers: hasBody ? { ...headers, 'Content-Type': 'application/json' } : headers,
        body: hasBody ? JSON.stringify(opts.body) : undefined,
        signal: controller?.signal ?? opts.signal
      })
    } catch (error) {
      if (controller?.signal.aborted || opts.signal?.aborted || (error as { name?: unknown } | null)?.name === 'AbortError') throw error
      throw new Error(NETWORK_ERROR_MESSAGE)
    }
    if (res.status === 401) requireLogin(session)
    const text = await res.text()
    let data: unknown
    try {
      data = text ? JSON.parse(text) : undefined
    } catch {
      // 途中の機器（プロキシなど）が HTML を返したとき。解析のエラーをそのまま見せない
      throw new HttpError(res.status, `サーバーから想定外の応答がありました（${res.status}）。しばらくしてから、もう一度お試しください`)
    }
    if (!res.ok) {
      const message =
        (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
          ? data.error
          : null) ?? `リクエストに失敗しました (${res.status})`
      throw new HttpError(res.status, message)
    }
    return data as T
  } catch (error) {
    if (controller?.signal.aborted) {
      // 追加・保存は、サーバーでは済んでいることがある。重ねて作らないよう、確かめてから再試行してもらう
      throw new Error(method === 'GET'
        ? 'サーバーからの応答を確認できませんでした。再試行してください'
        : 'サーバーからの応答を確認できませんでした。保存されたかを画面で確かめてから、もう一度お試しください')
    }
    throw error
  } finally {
    if (timeout !== null) clearTimeout(timeout)
  }
}

const get = <T>(path: string, query?: Query): Promise<T> => request<T>('GET', path, { query })
const post = <T>(path: string, body?: unknown): Promise<T> => request<T>('POST', path, { body })
const put = <T>(path: string, body?: unknown): Promise<T> => request<T>('PUT', path, { body })
const del = <T>(path: string): Promise<T> => request<T>('DELETE', path)
/** 新しい1件を作る。応答が途切れて同じ内容で送り直しても、2件にしない */
const createOnce = <T>(kind: string, content: readonly unknown[], send: (requestId: string) => Promise<T>): Promise<T> =>
  sendOnce([activeSession?.userId ?? null, kind, ...content], send)

// ─── Realtime + local event bus ───────────────────────────────

type DataScope = 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'user' | 'meeting' | 'calendar'

const dataChangedListeners = new Set<(scope: DataScope) => void>()
const navigateTodoListeners = new Set<(todoId: string) => void>()
const quickAddListeners = new Set<() => void>()
const exportListeners = new Set<() => void>()
const presenceListeners = new Set<(online: string[]) => void>()
const notificationListeners = new Set<(unreadCount: number) => void>()
const openNotificationListeners = new Set<(notificationId: string | null) => void>()
const connectionListeners = new Set<(connected: boolean) => void>()
let realtimeConnected = false
let connectedBefore = false

let onlineUserIds: string[] = []
let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let realtimeWanted = false
let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
let notificationRevision = 0

function clearHeartbeat(): void {
  if (heartbeatTimer) clearTimeout(heartbeatTimer)
  heartbeatTimer = null
}

function expectHeartbeat(ws: WebSocket): void {
  clearHeartbeat()
  heartbeatTimer = setTimeout(() => {
    // 応答しない相手が close にも応じない場合に備え、切断完了を待たない。
    if (socket !== ws) return
    ws.onclose = null
    ws.close()
    socketClosed(ws)
  }, 60_000)
}

function socketClosed(ws: WebSocket, code?: number): void {
  if (socket !== ws) return
  clearHeartbeat()
  socket = null
  realtimeConnected = false
  emit(connectionListeners, false)
  onlineUserIds = []
  emit(presenceListeners, onlineUserIds)
  if (code === 4401) {
    requireLogin()
    return
  }
  // ブラウザではハンドシェイクの 401 も 1006 になる。通信断と区別する。
  if (code === 1006) void api.authGetCurrentUser().catch(() => {})
  scheduleReconnect()
}
let pendingNavigation: string | null = null
let pendingQuickAdd = false
let pendingExport = false
// undefined: nothing pending; null: open the list; string: open that notification.
let pendingOpenNotification: string | null | undefined

function emit<T>(listeners: Set<(arg: T) => void>, arg: T): void {
  for (const cb of [...listeners]) {
    try {
      cb(arg)
    } catch (err) {
      console.error('listener error', err)
    }
  }
}

function openSocket(): void {
  if (!realtimeWanted) return
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return

  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(`${proto}://${location.host}/ws`)
  socket = ws

  // 切断中に保留されたタスク、停止した計測、始まった・終わった定例も再接続時に取り直す。
  ws.onopen = () => {
    if (socket !== ws) return
    realtimeConnected = true
    emit(connectionListeners, true)
    emit(dataChangedListeners, 'todo')
    emit(dataChangedListeners, 'meeting')
    // つなぎ直したときは、切れていたあいだのチェック・予定・進捗ログも取り直す（最初の接続では、画面が読み込んだばかり）
    if (connectedBefore) {
      emit(dataChangedListeners, 'subtask')
      emit(dataChangedListeners, 'plan')
      emit(dataChangedListeners, 'progress')
      emit(dataChangedListeners, 'category')
      emit(dataChangedListeners, 'user')
      emit(dataChangedListeners, 'calendar')
      const revision = ++notificationRevision
      void api.notificationUnreadCount().then((count) => {
        if (ws === socket && notificationRevision === revision) emit(notificationListeners, count)
      }).catch(() => {})
    }
    connectedBefore = true
  }

  ws.onmessage = (event) => {
    if (socket !== ws) return
    let msg: { type?: string; user?: PublicUser; heartbeat?: boolean; scope?: DataScope; online?: string[]; unreadCount?: number }
    try {
      msg = JSON.parse(event.data as string)
    } catch {
      return
    }
    if (msg.type === 'hello') {
      if (activeSession && msg.user?.id !== activeSession.userId) requireLogin()
      else if (msg.heartbeat) expectHeartbeat(ws)
    } else if (msg.type === 'heartbeat') {
      expectHeartbeat(ws)
    } else if (msg.type === 'data:changed' && msg.scope) {
      emit(dataChangedListeners, msg.scope)
    } else if (msg.type === 'presence' && Array.isArray(msg.online)) {
      onlineUserIds = msg.online
      emit(presenceListeners, onlineUserIds)
    } else if (msg.type === 'notification:changed' && typeof msg.unreadCount === 'number') {
      notificationRevision++
      emit(notificationListeners, msg.unreadCount)
    }
  }

  ws.onclose = (event) => socketClosed(ws, event.code)

  ws.onerror = () => {
    ws.close()
  }
}

function scheduleReconnect(): void {
  if (!realtimeWanted || reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    openSocket()
  }, 2000)
}

/** Begin (or resume) the realtime connection. Called once the user is authenticated. */
export function connectRealtime(): void {
  realtimeWanted = true
  openSocket()
}

/** Tear down realtime on logout. */
export function disconnectRealtime(): void {
  clearHeartbeat()
  realtimeWanted = false
  realtimeConnected = false
  emit(connectionListeners, false)
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (socket) {
    socket.onclose = null
    socket.close()
    socket = null
  }
  onlineUserIds = []
}

export function getOnlineUserIds(): string[] {
  return onlineUserIds
}

export function subscribePresence(cb: (online: string[]) => void): () => void {
  presenceListeners.add(cb)
  cb(onlineUserIds)
  return () => presenceListeners.delete(cb)
}

export function subscribeConnection(cb: (connected: boolean) => void): () => void {
  connectionListeners.add(cb)
  cb(realtimeConnected)
  return () => connectionListeners.delete(cb)
}

/** A caller-owned controller bounds the whole refresh and cancels stale responses. */
export async function fetchDesktopTaskSnapshot(signal: AbortSignal): Promise<{ user: PublicUser | null; todos: Todo[]; running: RunningState | null }> {
  let user: PublicUser | null
  try {
    user = (await request<{ user: PublicUser }>('GET', '/auth/me', { signal })).user
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) return { user: null, todos: [], running: null }
    throw error
  }
  const [todos, running] = await Promise.all([
    request<Todo[]>('GET', '/todos', { signal }),
    request<RunningState | null>('GET', '/timer/running', { signal })
  ])
  return { user, todos, running }
}

export interface QuickProgressRequest {
  requestId: string
  expectedUserId: string
  todoId: string
  body: string
  stopTimer: boolean
  expectedStartTime?: string | null
}

export const postQuickProgress = (input: QuickProgressRequest): Promise<{ note: ProgressNote; workLog: WorkLog | null }> =>
  request('POST', '/desktop/quick-progress', { body: input, timeoutMs: 15000 })

export const stopDesktopTimer = (userId: string, running: RunningState): Promise<WorkLog> =>
  request('POST', '/desktop/timer/stop', { body: { expectedUserId: userId, todoId: running.todo_id, expectedStartTime: running.start_time }, timeoutMs: 15000 })

/** Takes from..to out of the running timer. It keeps running from to when resume is set, and stops now otherwise. */
export const cutDesktopTimer = (userId: string, running: RunningState, cut: { from: string; to: string; resume: boolean }): Promise<{ workLogs: WorkLog[]; running: RunningState | null }> =>
  request('POST', '/desktop/timer/cut', { body: { expectedUserId: userId, todoId: running.todo_id, expectedStartTime: running.start_time, ...cut }, timeoutMs: 15000 })

const NATIVE_SHORTCUT_KEYS = new Set<keyof DesktopPreferences>([
  'globalShortcutFocus', 'globalShortcutQuickAdd', 'globalShortcutExport', 'globalShortcutProgress'
])

// Browser-side stand-in for the desktop global shortcuts (Ctrl+Alt+N / Ctrl+Alt+E).
// These only fire while the tab is focused, which is the best a web app can do.
function installKeyboardShortcuts(): void {
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return
    const key = e.key.toLowerCase()
    if (key === 'n') {
      e.preventDefault()
      emit(quickAddListeners, undefined as void)
    } else if (key === 'e') {
      e.preventDefault()
      emit(exportListeners, undefined as void)
    }
  })
}

// ─── Clipboard / download helpers (markdown export) ───────────

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// A neutral default app icon, used in Settings where the desktop app would
// otherwise show a customizable tray icon.
const DEFAULT_ICON_DATA_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">' +
      '<rect width="128" height="128" rx="28" fill="#102034"/>' +
      '<rect x="28" y="31" width="40" height="15" rx="4.5" fill="#5bddc4"/>' +
      '<rect x="43" y="54" width="52" height="15" rx="4.5" fill="#a4e9dc"/>' +
      '<rect x="56" y="78" width="35" height="15" rx="4.5" fill="#fbbf24"/>' +
      '</svg>'
  )

// ─── The Api implementation ───────────────────────────────────

export const api: Api = {
  // Categories
  categoryGetAll: () => get<Category[]>('/categories'),
  categoryCreate: (name, color, isPrivate) => post<Category>('/categories', { name, color, isPrivate }),
  categoryUpdate: (id, data) => put<Category>(`/categories/${id}`, data),
  categoryDelete: (id) => del<void>(`/categories/${id}`),
  categoryRestore: (id) => post<void>(`/categories/${id}/restore`, {}),
  categoryReorder: (orderedIds) => post<void>('/categories/reorder', { orderedIds }),

  // Todos
  todoGetAll: () => get<Todo[]>('/todos'),
  todoCreate: (data: CreateTodoInput) => createOnce('todo', [data], (requestId) => post<Todo>('/todos', { ...data, requestId })),
  todoUpdate: (id, data: UpdateTodoInput) => put<Todo>(`/todos/${id}`, data),
  todoArchive: (id) => post<Pick<Todo, 'stopped_timer_seconds'>>(`/todos/${id}/archive`),
  todoUnarchive: (id, status) => post<void>(`/todos/${id}/unarchive`, status ? { status } : {}),
  todoSkipRecurrence: (id, expected) => post(`/todos/${id}/skip`, { expected }),
  todoUndoSkipRecurrence: (id, created) => post(`/todos/${id}/skip/undo`, { created }),
  todoDelete: (id) => del<void>(`/todos/${id}`),
  todoReorder: (orderedIds) => post<void>('/todos/reorder', { orderedIds }),
  ganttChange: (action) => post<string | null>('/gantt/change', action),
  todoDependencyGetAll: () => get<TodoDependency[]>('/dependencies'),
  todoDependencyCreate: (predecessorTodoId, successorTodoId, lagDays) =>
    post<TodoDependency>('/dependencies', { predecessorTodoId, successorTodoId, lagDays }),
  todoDependencyUpdate: (id, lagDays) => put<TodoDependency>(`/dependencies/${id}`, { lagDays }),
  todoDependencyDelete: (id) => del<void>(`/dependencies/${id}`),

  // SubTasks
  batchTodos: request=>post('/batch-todos',request),
  stepsGet: (todo) => get('/steps', todo ? { todo } : undefined),
  stepsEdit: (edit) => post('/steps', edit),
  subtaskGetByTodo: (todoId) => get<SubTask[]>(`/todos/${todoId}/subtasks`),
  subtaskGetAll: () => get<SubTask[]>('/subtasks'),
  subtaskGetForCalendar: () => get<CalendarSubTask[]>('/subtasks/calendar'),
  subtaskReorder: (todoId, orderedIds) => post<void>(`/todos/${todoId}/subtasks/reorder`, { orderedIds }),
  subtaskCreate: (todoId, data: CreateSubTaskInput) =>
    createOnce('subtask', [todoId, data], (requestId) => post<SubTask>(`/todos/${todoId}/subtasks`, { ...data, requestId })),
  subtaskUpdate: (id, data: UpdateSubTaskInput) => put<SubTask>(`/subtasks/${id}`, data),
  subtaskDelete: (id) => del<void>(`/subtasks/${id}`),
  // 前の版のサーバーにはない
  subtaskRestore: (id) => post<SubTask | null>(`/subtasks/${id}/restore`).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null
    throw error
  }),

  // Timer
  timerStart: (todoId) => post<RunningState>('/timer/start', { todoId }),
  timerStop: (note) => post<WorkLog>('/timer/stop', { note }),
  timerGetRunning: () => get<RunningState | null>('/timer/running'),

  // WorkLogs / overview
  worklogChange: (change) => post<{ token: string | null }>('/worklogs/change', change),
  worklogGetByTodo: (todoId) => get<WorkLog[]>(`/todos/${todoId}/worklogs`),
  worklogGetAll: () => get<WorkLogSummaryRow[]>('/worklogs/all'),
  worklogGetByDate: (dateStr) => get<WorkLogSummaryRow[]>('/worklogs/by-date', { date: dateStr }),
  worklogGetSummary: (days) => get<WorkLogSummaryRow[]>('/worklogs/summary', { days }),
  worklogGetMonthly: (from, to) => get<WorkLogMonths>('/worklogs/monthly', { from, to }),
  overviewGetData: (query: OverviewQuery = {}) => get<OverviewData>('/overview', {
    assigneeId: query.assigneeId === null ? undefined : query.assigneeId,
    includePrivate: query.includePrivate === false ? 'false' : undefined
  }),

  // Progress notes (shared) / digest (admin report)
  progressNoteGetByTodo: (todoId) => get<ProgressNote[]>(`/todos/${todoId}/progress-notes`),
  progressNoteGetByDate: (dateStr) => get<ProgressNote[]>('/progress-notes/timeline', { date: dateStr }),
  progressNoteGetByRange: (from, to) => get<ProgressNote[]>('/progress-notes/timeline', { from, to }),
  progressNoteGetTimeline: (from, to) => get<ProgressNote[]>('/progress-notes/activity-timeline', { from, to }),
  progressNoteGetLastActivity: () => get<TodoReportActivity[]>('/progress-notes/last-activity'),
  progressNoteGetOpenDiscussions: () => get<ProgressNote[]>('/progress-notes/discussions'),
  discussionAssign: (id,responder)=>put<ProgressNote>(`/progress-notes/${id}/responder`,{responder}),
  discussionResolve: (id,body)=>createOnce('resolve',[id,body.trim()],(requestId)=>post<ProgressNote>(`/progress-notes/${id}/comments`,{body,resolve:true,requestId})),
  progressNoteSetNeedsDiscussion: (id, value) => put<ProgressNote>(`/progress-notes/${id}/discussion`, { value }),
  todoChangeGetByRange: (from, to) => get<TodoChangeEntry[]>('/todo-changes', { from, to }),
  todoChangeGetByTodo: (todoId, options) => get<TodoHistoryEntry[]>(`/todos/${encodeURIComponent(todoId)}/changes`, { limit: options?.limit, offset: options?.offset }),
  subtaskCheckSummaryGetByRange: (from, to) => get<SubTaskCheckSummary[]>('/subtask-checks/summary', { from, to }),
  progressNoteCreate: (todoId, body, options) => {
    const send = (requestId: string): Promise<ProgressNote> => post<ProgressNote>(`/todos/${todoId}/progress-notes`, { ...options, body, requestId })
    return options?.requestId ? send(options.requestId) : sendOnce(noteSend(activeSession?.userId ?? null, todoId, body), send)
  },
  progressNoteUpdate: (id, body) => put<ProgressNote>(`/progress-notes/${id}`, { body }),
  progressNoteDelete: (id) => del<void>(`/progress-notes/${id}`),
  progressNoteCommentCreate: (noteId, body, parentCommentId) =>
    createOnce('reply', [noteId, parentCommentId ?? null, body.trim()], (requestId) => post<ProgressNote>(`/progress-notes/${noteId}/comments`, { body, parentCommentId, requestId })),
  progressNoteCommentUpdate: (id, body) => put<ProgressNote>(`/progress-note-comments/${id}`, { body }),
  progressNoteCommentDelete: (id) => del<ProgressNote>(`/progress-note-comments/${id}`),
  progressNoteReactionToggle: (noteId, emoji) => post<ProgressNote>(`/progress-notes/${noteId}/reactions`, { emoji }),
  progressNoteCommentReactionToggle: (commentId, emoji) => post<ProgressNote>(`/progress-note-comments/${commentId}/reactions`, { emoji }),
  tweetGetTimeline: (from, to) => get('/tweets', { from, to }),
  tweetGet: (id) => get(`/tweets/${id}`),
  tweetCreate: (body, parentId) => createOnce('tweet', [parentId ?? null, body.trim()], (requestId) => post('/tweets', { body, parentId: parentId ?? null, requestId })),
  tweetUpdate: (id, body) => put(`/tweets/${id}`, { body }),
  tweetDelete: (id) => del(`/tweets/${id}`),
  tweetMoveToNote: (id, todoId) => post(`/tweets/${id}/move`, { todoId }),
  progressNoteMoveToTweet: (id) => post(`/progress-notes/${id}/move`, {}),
  postRestore: (id) => post(`/posts/${id}/restore`, {}),
  tweetReactionToggle: (id, emoji) => post(`/tweets/${id}/reactions`, { emoji }),
  recordSearch: (query, { limit, hidePersonal }) => get('/records/search', { q: query, limit, hidePersonal: hidePersonal ? 1 : 0 }),

  companyDayList: () => get('/company-days'),
  companyDaySave: ({ id, ...input }) => id ? put(`/company-days/${id}`, input) : post('/company-days', input),
  companyDayDelete: (id) => del(`/company-days/${id}`),

  meetingGetOverview: () => get('/meetings/overview'),
  meetingList: () => get('/meetings'),
  meetingGet: (id) => get(`/meetings/${id}`),
  meetingStart: () => post('/meetings', {}),
  meetingSaveNote: (id, note) => put(`/meetings/${id}/note`, note),
  meetingAddTodo: (id, todoId, memberId) => post(`/meetings/${id}/todos`, { todoId, memberId }),
  meetingFinish: (id, keep) => post(`/meetings/${id}/finish`, { keep }),
  meetingDelete: (id) => del(`/meetings/${id}`),
  progressDigestGet: (query: ProgressDigestQuery) =>
    get<ProgressDigest>('/progress-digest', {
      from: query.from,
      to: query.to,
      userIds: query.userIds && query.userIds.length > 0 ? query.userIds.join(',') : undefined,
      includePrivate: query.includePrivate === false ? 'false' : undefined,
      personalTaskScope: query.personalTaskScope
    }),

  // Daily plan
  dailyPlanGetByDate: (dateStr) => get<DailyPlanItem[]>('/plan', { date: dateStr }),
  dailyPlanAdd: (dateStr, todoId, options) => post<DailyPlanItem>('/plan', { date: dateStr, todoId, options }),
  dailyPlanUpdate: (id, data: UpdateDailyPlanItemInput) => put<DailyPlanItem>(`/plan/${id}`, data),
  dailyPlanMove: (date, changes) => post<void>('/plan-moves', { date, changes }),
  dailyPlanShift: (id, deltaMinutes) => post<DailyPlanItem>(`/plan/${id}/shift`, { deltaMinutes }),
  dailyPlanDelete: (id) => del<void>(`/plan/${id}`),
  dailyPlanReorder: (dateStr, orderedIds) => post<void>('/plan/reorder', { date: dateStr, orderedIds }),

  // Markdown export — server generates the text; the browser handles I/O.
  markdownExport: async (mode): Promise<ExportResult> => {
    try {
      const { markdown } = await get<{ markdown: string }>('/markdown')
      if (mode === 'clipboard') {
        await copyTextToClipboard(markdown)
        return { success: true, message: 'クリップボードにコピーしました' }
      }
      downloadText(`worklog-${japanDateTime(serverNow()).slice(0, 10)}.md`, markdown)
      return { success: true, message: 'Markdownをダウンロードしました' }
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'エクスポートに失敗しました' }
    }
  },

  // Settings
  settingsGet: async (key) => {
    if (window.desktop && NATIVE_SHORTCUT_KEYS.has(key as keyof DesktopPreferences)) {
      const context = await window.desktop.getContext()
      return String(context.preferences[key as keyof DesktopPreferences])
    }
    const { value } = await get<{ value: string | null }>(`/settings/${encodeURIComponent(key)}`)
    return value
  },
  settingsSet: async (key, value) => {
    if (window.desktop && NATIVE_SHORTCUT_KEYS.has(key as keyof DesktopPreferences)) {
      await window.desktop.setPreferences({ [key]: value })
      return
    }
    await put<void>(`/settings/${encodeURIComponent(key)}`, { value })
  },

  // Users & team
  desktopDownloadStats: () => get<DesktopDownloadStat[]>('/desktop-release/stats'),

  userList: () => get<PublicUser[]>('/users'),
  teamGetDashboard: (includePrivate) => get<TeamDashboard>('/team', { includePrivate: includePrivate === false ? 'false' : undefined }),
  authGetCurrentUser: async (): Promise<PublicUser | null> => {
    try {
      const data = await request<{ user?: PublicUser }>('GET', '/auth/me', { timeoutMs: 10000 })
      return data?.user ?? null
    } catch (error) {
      if (error instanceof HttpError && error.status === 401 && !activeSession) return null
      throw error
    }
  },
  authLogout: async (): Promise<void> => {
    const session = activeSession
    if ((hasUnsavedChanges() || await window.desktop?.otherWindowHasDraft?.()) &&
        !await confirmAction('未保存の変更があります。ログアウトしますか？\n保存していない内容は失われます。', {
          confirmLabel: 'ログアウト', cancelLabel: '入力を続ける', danger: true
        })) return
    const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: sessionHeaders(session) })
    if (!response.ok) {
      if (response.status === 401) requireLogin(session)
      throw new Error('ログアウトできませんでした')
    }
    disconnectRealtime()
    // 共有PCでの次ユーザーへのデータ漏えいを防ぐため、localStorageに残る
    // 別ウィンドウ用レポートスナップショットをログアウト時に消す
    try {
      if (session) window.localStorage.removeItem(taskReportSnapshotKey(session.userId))
      window.localStorage.removeItem('task-report-snapshot')
    } catch { /* ログアウト自体は続ける */ }
    if (window.desktop) await window.desktop.publishState({ userId: null, taskId: null, taskTitle: '', startTime: null, online: false })
    session?.signedOut()
  },
  userCreate: (input: CreateUserInput) => post<PublicUser>('/users', input),
  userDeletePreview: (id: string) => get<UserDeletePreview>('/users/' + id + '/delete-preview'),
  userDelete: (id: string, confirmationUsername: string) => request<void>('DELETE', '/users/' + id, { body: { confirmationUsername } }),
  userUpdate: (id: string, input: UpdateUserInput) => put<PublicUser>(`/users/${id}`, input),
  userResetPassword: (id: string, password: string) =>
    post<void>(`/users/${id}/password`, { password }),
  authChangePassword: async (currentPassword: string, newPassword: string) => {
    await post<{ ok: true }>('/users/me/password', { currentPassword, newPassword })
  },
  adminBackupInfo: async (): Promise<AdminBackupInfo | null> => {
    const info = await get<Omit<AdminBackupInfo, 'downloadUrl'>>('/admin/backup/info')
    return { ...info, downloadUrl: buildUrl('/admin/backup') }
  },
  adminImportDesktopDb: async (data: ArrayBuffer, targetUserId: string, dryRun: boolean) => {
    const session = activeSession
    // JSONではなく todo.db のバイト列をそのまま送る
    const res = await fetch(
      buildUrl('/import/desktop-db', { userId: targetUserId, dryRun: dryRun ? '1' : undefined }),
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...sessionHeaders(session), 'Content-Type': 'application/octet-stream' },
        body: data
      }
    )
    if (res.status === 401) requireLogin(session)
    const text = await res.text()
    const json = text ? JSON.parse(text) : undefined
    if (!res.ok) {
      const message =
        (json && typeof json === 'object' && typeof json.error === 'string' ? json.error : null) ??
        `リクエストに失敗しました (${res.status})`
      throw new HttpError(res.status, message)
    }
    return json as DesktopImportResult
  },

  notificationList: () => get<UserNotification[]>('/notifications'),
  notificationUnreadCount: async () => {
    const { unread } = await get<{ unread: number }>('/notifications/unread-count')
    return unread
  },
  notificationMarkRead: (id) => post<UserNotification | null>(`/notifications/${id}/read`),
  notificationMarkAllRead: () => post<void>('/notifications/read-all'),
  notificationPreferencesGet: () => get<Record<string, NotificationLevel>>('/notification-levels'),
  notificationPreferenceSet: (type, level) => post<void>('/notification-levels', { type, level }),
  todoSubscriptionGet: (todoId) => get<{ subscribed: boolean }>(`/todos/${todoId}/subscription`),
  todoSubscriptionSet: (todoId, subscribed) => post<{ subscribed: boolean }>(`/todos/${todoId}/subscription`, { subscribed }),
  todoReminderGet: async (todoId) => (await get<{ remindAt: string | null }>(`/todos/${todoId}/reminder`)).remindAt,
  todoReminderSet: async (todoId, remindAt) => (await post<{ remindAt: string | null }>(`/todos/${todoId}/reminder`, { remindAt })).remindAt,

  // ─── Desktop-only surface: stubbed for the web build ─────────
  iconGetDataUrl: async () => DEFAULT_ICON_DATA_URL,
  iconPick: async (): Promise<IconPickResult> => ({ success: false, dataUrl: null }),
  iconReset: async () => DEFAULT_ICON_DATA_URL,
  shortcutsReregister: async () => {},
  dataGetDir: async () => 'サーバー上で管理されています',
  dataPickDir: async () => null,
  dataChangeDir: async () => ({ moved: false }),
  appIsFirstLaunch: async () => false,
  appGetDefaultDataDir: async () => '',
  appCompleteSetup: async () => {},
  windowOpenGantt: async () => {
    if (window.desktop) return window.desktop.openGantt()
    window.open(`${location.pathname}#gantt-only`, '_blank', 'noopener')
  },
  windowOpenTodo: async (todoId) => {
    if (window.desktop) return window.desktop.openMain(todoId)
    // 別ウィンドウのガントは詳細を持たないので、新しいタブで詳細を開く
    if (location.hash === '#gantt-only') {
      window.open(taskLinkFor('', location.pathname, todoId), '_blank', 'noopener')
      return
    }
    emit(navigateTodoListeners, todoId)
  },
  windowOpenTaskReport: async () => {
    if (window.desktop) return window.desktop.openReport()
    window.open(`${location.pathname}#task-report-only`, '_blank', 'noopener')
  },

  // ─── Event listeners ─────────────────────────────────────────
  onShortcutQuickAdd: (cb) => {
    quickAddListeners.add(cb)
    if (pendingQuickAdd) { pendingQuickAdd = false; queueMicrotask(cb) }
    return () => quickAddListeners.delete(cb)
  },
  onShortcutExport: (cb) => {
    exportListeners.add(cb)
    if (pendingExport) { pendingExport = false; queueMicrotask(cb) }
    return () => exportListeners.delete(cb)
  },
  onNavigateTodo: (cb) => {
    navigateTodoListeners.add(cb)
    if (pendingNavigation) { const todoId = pendingNavigation; pendingNavigation = null; queueMicrotask(() => cb(todoId)) }
    return () => navigateTodoListeners.delete(cb)
  },
  onNavigatePlan: () => () => {},
  onDataChanged: (cb) => {
    dataChangedListeners.add(cb)
    return () => dataChangedListeners.delete(cb)
  },
  onConnectionChange: (cb) => subscribeConnection(cb),
  onNotificationsChanged: (cb) => {
    notificationListeners.add(cb)
    return () => notificationListeners.delete(cb)
  },
  onOpenNotification: (cb) => {
    openNotificationListeners.add(cb)
    if (pendingOpenNotification !== undefined) {
      const notificationId = pendingOpenNotification
      pendingOpenNotification = undefined
      queueMicrotask(() => cb(notificationId))
    }
    return () => openNotificationListeners.delete(cb)
  }
}

if (window.desktop) {
  window.desktop.onCommand((command) => {
    if (command.type === 'quick-add') {
      if (quickAddListeners.size) emit(quickAddListeners, undefined as void)
      else pendingQuickAdd = true
    } else if (command.type === 'export') {
      if (exportListeners.size) emit(exportListeners, undefined as void)
      else pendingExport = true
    } else if (command.type === 'navigate') {
      if (navigateTodoListeners.size) emit(navigateTodoListeners, command.todoId)
      else pendingNavigation = command.todoId
    } else if (command.type === 'open-notification') {
      const notificationId = command.notificationId ?? null
      if (openNotificationListeners.size) emit(openNotificationListeners, notificationId)
      else pendingOpenNotification = notificationId
    }
  })
} else {
  installKeyboardShortcuts()
}
