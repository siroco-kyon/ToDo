import { movePlanTimes, type PlanMove } from '../../server/src/shared/plan-time'
import { changeGantt, moveGanttChild, undoScheduleAnd, type GanttChange } from '../../server/src/shared/gantt-undo'
import { batchTodos, getDb as stepDb } from './db'
import { steps, editSteps, type StepEdit } from '../../server/src/shared/steps'
import { searchRecords } from '../../server/src/shared/record-search'
import { createTweet, deleteTweet, getTweet, toggleTweetReaction, tweetTimeline, updateTweet } from '../../server/src/shared/tweets'
import { moveNoteToTweet, moveTweetToNote } from '../../server/src/shared/move-post'
import { getReminder, setReminder } from '../../server/src/shared/reminders'
import { showDueReminders } from './notifications'
import { deleteCompanyDay, listCompanyDays, saveCompanyDay, type CompanyDayInput } from '../../server/src/shared/company-days'
import { ipcMain, dialog, shell, BrowserWindow } from 'electron'
import fs from 'fs'
import type { NativeImage } from 'electron'
import {
  getAllCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  restoreCategory,
  reorderCategories,
  getAllTodos,
  createTodo,
  updateTodo,
  restoreSchedule,
  archiveTodo,
  unarchiveTodo,
  deleteTodo,
  getAllTodoDependencies,
  createTodoDependency,
  updateTodoDependency,
  deleteTodoDependency,
  reorderTodos,
  startTimer,
  stopTimer,
  getRunningState,
  editWorkLog,
  getWorkLogsByTodo,
  getAllWorkLogRows,
  getWorkLogsByDate,
  getWorkLogsSummary,
  getOverviewData,
  getDailyPlanItems,
  addDailyPlanItem,
  updateDailyPlanItem,
  shiftDailyPlanItem,
  deleteDailyPlanItem,
  reorderDailyPlanItems,
  getSubTasksByTodo,
  getAllSubTasks,
  getSubTasksForCalendar,
  reorderSubTasks,
  createSubTask,
  updateSubTask,
  deleteSubTask,
  restoreSubTask,
  promoteSubTask,
  undoPromoteSubTask,
  resetRecurringSubTasks,
  getSubTaskCheckSummaries,
  getProgressNotesByTodo,
  getProgressNotesByDate,
  getProgressNotesByRange,
  getProgressTimeline,
  getTodoReportActivity,
  getOpenDiscussionNotes,
  setProgressNoteNeedsDiscussion,
  getTodoChangesByRange,
  getTodoChangeHistory,
  createProgressNote,
  getProgressNote,
  updateProgressNote,
  deleteProgressNote,
  createProgressNoteComment,
  updateProgressNoteComment,
  deleteProgressNoteComment,
  toggleProgressNoteReaction,
  toggleProgressNoteCommentReaction,
  getProgressDigest,
  getSetting,
  setSetting,
  initDb
} from './db'
import type {
  AddDailyPlanItemOptions,
  CreateSubTaskInput,
  UpdateDailyPlanItemInput,
  UpdateSubTaskInput,
  OverviewQuery,
  ProgressDigestQuery
} from './db'
import { exportMarkdown } from './markdown'
import { pickAndSetIcon, resetIcon, getIconDataUrl } from './icon'
import { getDataDir, setDataDir, isFirstLaunch, getDefaultDataDir } from './config'
import { changeShortcut, isShortcutSetting, reregisterShortcuts } from './shortcuts'
import { runArchiveCleanupSafely } from './archive'
import { changeLocalDataDirectory } from './data-migration'
import { getLocalBackupInfo, runDailyBackup } from './local-backup'
import { toLocalDateKey } from '../../server/src/shared/recurring-period'

const applyGanttChange = (action: GanttChange): string | null => changeGantt(stepDb(), 'local', action, {
  access: () => {}, create: createTodoDependency, lag: updateTodoDependency, remove: deleteTodoDependency,
  child: updateSubTask, restore: restoreSchedule
})

export function registerIpcHandlers(
  mainWindow: BrowserWindow,
  updateTray: (img: NativeImage) => void,
  openGanttWindow: () => void,
  openTodoInMainWindow: (todoId: string) => void,
  openTaskReportWindow: () => void,
  onSetupComplete: () => void = () => {},
  restoreBackup: (name: unknown) => Promise<boolean> = async () => false
): void {
  const broadcastDataChange = (scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'calendar'): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send('data:changed', scope)
    }
  }

  const handleMutation = <TArgs extends unknown[], TResult>(
    scope: 'category' | 'todo' | 'subtask' | 'plan' | 'progress' | 'calendar' | Array<'category' | 'todo' | 'subtask' | 'plan' | 'progress'>,
    action: (...args: TArgs) => TResult
  ) => (_event: Electron.IpcMainInvokeEvent, ...args: TArgs): TResult => {
    const result = action(...args)
    const scopes = Array.isArray(scope) ? scope : [scope]
    scopes.forEach(broadcastDataChange)
    return result
  }

  // ToDoリストの繰り返しの項目は、日付が変わったら未チェックに戻して画面に取り直してもらう。
  // unref: アプリはウィンドウとトレイで動き続けるので、この点検でプロセスの終了を引き止めない（テストのプロセスも終われる）
  let lastDayKey = toLocalDateKey(new Date())
  // 「あとで知らせる」。アプリを閉じていた間の分は、開いたときに出す
  const remind = (): void => { if (!isFirstLaunch() && showDueReminders(openTodoInMainWindow)) broadcastDataChange('todo') }
  remind()
  const dayCheck = setInterval(() => {
    // 日付が変わったときの片付けより前の状態を残す
    if (!isFirstLaunch()) runDailyBackup()
    remind()
    const dayKey = toLocalDateKey(new Date())
    if (dayKey === lastDayKey) return
    lastDayKey = dayKey
    try {
      resetRecurringSubTasks()
      broadcastDataChange('subtask')
    } catch (error) {
      console.error('ToDoリストの項目を未チェックに戻せませんでした', error)
    }
  }, 60 * 1000)
  dayCheck.unref()

  // Categories
  ipcMain.handle('category:getAll', () => getAllCategories())
  ipcMain.handle('category:create', handleMutation('category', (name: string, color: string, isPrivate: boolean) => createCategory(name, color, isPrivate)))
  ipcMain.handle('category:update', handleMutation('category', (id: string, data: Parameters<typeof updateCategory>[1]) => updateCategory(id, data)))
  ipcMain.handle('category:delete', handleMutation('category', (id: string) => deleteCategory(id)))
  ipcMain.handle('category:restore', handleMutation('category', (id: string) => restoreCategory(id)))
  ipcMain.handle('category:reorder', handleMutation('category', (orderedIds: string[]) => reorderCategories(orderedIds)))

  // Todos
  ipcMain.handle('todo:getAll', () => getAllTodos())
  ipcMain.handle('todo:create', handleMutation('todo', (data) => createTodo(data)))
  ipcMain.handle('todo:update', (_, id: string, data: Parameters<typeof updateTodo>[1]) => {
    const { undo_schedule, ...patch } = data
    const updated = undo_schedule
      ? undoScheduleAnd(stepDb(), undo_schedule, () => applyGanttChange({ kind: 'undo', id: undo_schedule }), () => updateTodo(id, patch))
      : updateTodo(id, patch)
    broadcastDataChange('todo')
    // 日程が動くと後続の子も動き、繰り返しの次回分は子を引き継ぐ。終えた ToDoリストを再開すると、前の周期のチェックが戻る
    if (undo_schedule || updated.gantt_undo_id || updated.recurrence_created_id || data.stepDecision || data.list_mode !== undefined
      || data.is_personal !== undefined || (updated.list_mode && data.status !== undefined)) broadcastDataChange('subtask')
    return updated
  })
  ipcMain.handle('todo:archive', handleMutation('todo', (id: string) => archiveTodo(id)))
  ipcMain.handle('todo:unarchive', handleMutation(['todo', 'subtask'], (id: string, status?: 'not_started' | 'active' | 'on_hold' | 'done') => unarchiveTodo(id, status)))
  ipcMain.handle('todo:delete', handleMutation('todo', (id: string) => deleteTodo(id)))
  ipcMain.handle('todoReminder:get', (_, id: string) => getReminder(stepDb(), id, null))
  ipcMain.handle('todoReminder:set', handleMutation('todo', (id: string, remindAt: string | null) => setReminder(stepDb(), id, null, remindAt)))
  ipcMain.handle('todo:reorder', handleMutation('todo', (orderedIds: string[]) => reorderTodos(orderedIds)))
  ipcMain.handle('gantt:change', handleMutation(['todo', 'subtask'], applyGanttChange))
  ipcMain.handle('todoDependency:getAll', () => getAllTodoDependencies())
  ipcMain.handle('todoDependency:create', handleMutation(['todo', 'subtask'], (predecessorTodoId: string, successorTodoId: string, lagDays: number) => createTodoDependency(predecessorTodoId, successorTodoId, lagDays)))
  ipcMain.handle('todoDependency:update', handleMutation(['todo', 'subtask'], (id: string, lagDays: number) => updateTodoDependency(id, lagDays)))
  ipcMain.handle('todoDependency:delete', handleMutation(['todo', 'subtask'], (id: string) => deleteTodoDependency(id)))

  ipcMain.handle('todo:batch', (_,request:Parameters<typeof batchTodos>[0])=>{
    const result=batchTodos(request)
    if('undo' in request||request.expected){broadcastDataChange('todo');broadcastDataChange('subtask')}
    return result
  })
  ipcMain.handle('steps:get', (_, todo?: string) => steps(stepDb(), 'local', todo))
  ipcMain.handle('steps:edit', handleMutation(['subtask','todo'], (edit: StepEdit) =>
    editSteps(stepDb(), 'local', edit, { create: createSubTask, update: updateSubTask, remove: deleteSubTask })))
  // SubTasks
  ipcMain.handle('subtask:getByTodo', (_, todoId: string) => getSubTasksByTodo(todoId))
  ipcMain.handle('subtask:getAll', () => getAllSubTasks())
  ipcMain.handle('subtask:getForCalendar', () => getSubTasksForCalendar())
  ipcMain.handle('subtask:reorder', handleMutation('subtask', (todoId: string, orderedIds: string[]) => reorderSubTasks(todoId, orderedIds)))
  ipcMain.handle('subtask:create', handleMutation(['subtask', 'todo'], (todoId: string, data: CreateSubTaskInput) => createSubTask(todoId, data)))
  ipcMain.handle('subtask:update', handleMutation(['subtask', 'todo'], (id: string, data: UpdateSubTaskInput) =>
    data.gantt_move ? moveGanttChild(stepDb(), 'local', id, () => updateSubTask(id, data)) : updateSubTask(id, data)))
  ipcMain.handle('subtask:delete', handleMutation('subtask', (id: string) => deleteSubTask(id)))
  ipcMain.handle('subtask:restore', handleMutation(['subtask', 'todo'], (id: string) => restoreSubTask(id)))
  ipcMain.handle('subtask:promote', handleMutation(['subtask', 'todo'], (id: string) => promoteSubTask(id)))
  ipcMain.handle('subtask:promoteUndo', handleMutation(['subtask', 'todo'], (id: string) => undoPromoteSubTask(id)))

  // Timer
  ipcMain.handle('timer:start', handleMutation('todo', (todoId: string) => startTimer(todoId)))
  ipcMain.handle('timer:stop', handleMutation('todo', (note?: string) => stopTimer(note)))
  ipcMain.handle('timer:getRunning', () => getRunningState() ?? null)

  // WorkLogs
  ipcMain.handle('worklog:change', handleMutation('todo', editWorkLog))
  ipcMain.handle('worklog:getByTodo', (_, todoId: string) => getWorkLogsByTodo(todoId))
  ipcMain.handle('worklog:getAll', () => getAllWorkLogRows())
  ipcMain.handle('worklog:getByDate', (_, dateStr: string) => getWorkLogsByDate(dateStr))
  ipcMain.handle('worklog:getSummary', (_, days: number) => getWorkLogsSummary(days))
  ipcMain.handle('overview:getData', (_, query: OverviewQuery = {}) => getOverviewData(query))

  // Daily plan
  ipcMain.handle('dailyPlan:getByDate', (_, dateStr: string) => getDailyPlanItems(dateStr))
  ipcMain.handle('dailyPlan:add', handleMutation('plan', (dateStr: string, todoId: string, options?: AddDailyPlanItemOptions) => addDailyPlanItem(dateStr, todoId, options)))
  ipcMain.handle('dailyPlan:update', handleMutation('plan', (id: string, data: UpdateDailyPlanItemInput) => updateDailyPlanItem(id, data)))
  ipcMain.handle('dailyPlan:move', handleMutation('plan', (date: string, changes: PlanMove[]) => movePlanTimes(stepDb(), date, changes)))
  ipcMain.handle('dailyPlan:shift', handleMutation('plan', (id: string, deltaMinutes: number) => shiftDailyPlanItem(id, deltaMinutes)))
  ipcMain.handle('dailyPlan:delete', handleMutation('plan', (id: string) => deleteDailyPlanItem(id)))
  ipcMain.handle('dailyPlan:reorder', handleMutation('plan', (dateStr: string, orderedIds: string[]) => reorderDailyPlanItems(dateStr, orderedIds)))

  // Markdown export
  ipcMain.handle('markdown:export', (_, mode: 'clipboard' | 'file') => exportMarkdown(mode))

  // Users & team — single-user desktop build has no team, so report none.
  // (The web server provides the real multi-user implementations.)
  ipcMain.handle('desktop:downloadStats', () => [])
  ipcMain.handle('user:list', () => [])
  ipcMain.handle('team:getDashboard', () => ({ now: [], overdue: [], dueSoon: [], workloads: [] }))
  ipcMain.handle('auth:getCurrentUser', () => null)
  ipcMain.handle('auth:logout', () => undefined)
  const userManagementUnavailable = (): never => {
    throw new Error('ユーザー管理はサーバー版でのみ利用できます')
  }
  ipcMain.handle('user:create', userManagementUnavailable)
  ipcMain.handle('user:update', userManagementUnavailable)
  ipcMain.handle('user:deletePreview', userManagementUnavailable)
  ipcMain.handle('user:delete', userManagementUnavailable)
  ipcMain.handle('user:resetPassword', userManagementUnavailable)
  ipcMain.handle('auth:changePassword', (): never => {
    throw new Error('パスワードの変更はサーバー版でのみ利用できます')
  })
  ipcMain.handle('admin:importDesktopDb', (): never => {
    throw new Error('デスクトップDBの取り込みはサーバー版でのみ利用できます')
  })

  // Progress notes (shared) / digest (desktop = single bucket)
  ipcMain.handle('progressNote:getByTodo', (_, todoId: string) => getProgressNotesByTodo(todoId))
  ipcMain.handle('progressNote:getByDate', (_, dateStr: string) => getProgressNotesByDate(dateStr))
  ipcMain.handle('progressNote:getByRange', (_, from: string, to: string) => getProgressNotesByRange(from, to))
  ipcMain.handle('progressNote:getTimeline', (_, from: string, to: string) => getProgressTimeline(from, to))
  ipcMain.handle('progressNote:getLastActivity', () => getTodoReportActivity())
  ipcMain.handle('progressNote:getOpenDiscussions', () => getOpenDiscussionNotes())
  ipcMain.handle('discussion:assign',handleMutation('progress',(id:string)=>setProgressNoteNeedsDiscussion(id,true)))
  ipcMain.handle('discussion:resolve',handleMutation('progress',(id:string,body:string)=>stepDb().transaction(()=>{
    if(!stepDb().prepare('SELECT 1 FROM ProgressNotes WHERE id=? AND needs_discussion=1').get(id))throw new Error('相談はすでに解決済みです')
    createProgressNoteComment(id,body)
    return setProgressNoteNeedsDiscussion(id,false)
  })()))
  ipcMain.handle('progressNote:setNeedsDiscussion', handleMutation('progress', (id: string, value: boolean) => setProgressNoteNeedsDiscussion(id, value)))
  ipcMain.handle('todoChange:getByRange', (_, from: string, to: string) => getTodoChangesByRange(from, to))
  ipcMain.handle('todoChange:getByTodo', (_, todoId: string, options?: { limit?: number; offset?: number }) => getTodoChangeHistory(todoId, options ?? {}))
  ipcMain.handle('subtaskCheck:getSummary', (_, from: string, to: string) => getSubTaskCheckSummaries(from, to))
  ipcMain.handle('progressNote:create', handleMutation('progress', createProgressNote))
  ipcMain.handle('progressNote:update', handleMutation('progress', (id: string, body: string) => updateProgressNote(id, body)))
  ipcMain.handle('progressNote:delete', handleMutation('progress', (id: string) => deleteProgressNote(id)))
  ipcMain.handle('progressNoteComment:create', handleMutation('progress', (noteId: string, body: string, parentCommentId?: string | null) => createProgressNoteComment(noteId, body, parentCommentId)))
  ipcMain.handle('progressNoteComment:update', handleMutation('progress', (id: string, body: string) => updateProgressNoteComment(id, body)))
  ipcMain.handle('progressNoteComment:delete', handleMutation('progress', (id: string) => deleteProgressNoteComment(id)))
  ipcMain.handle('progressNoteReaction:toggle', handleMutation('progress', (noteId: string, emoji: string) => toggleProgressNoteReaction(noteId, emoji)))
  ipcMain.handle('progressNoteCommentReaction:toggle', handleMutation('progress', (commentId: string, emoji: string) => toggleProgressNoteCommentReaction(commentId, emoji)))
  ipcMain.handle('tweet:getTimeline', (_, from: string, to: string) => tweetTimeline(stepDb(), from, to, null))
  ipcMain.handle('tweet:get', (_, id: string) => getTweet(stepDb(), id, null))
  ipcMain.handle('tweet:create', handleMutation('progress', (body: string, parentId: string | null) => createTweet(stepDb(), body, parentId, null).tweet))
  ipcMain.handle('tweet:update', handleMutation('progress', (id: string, body: string) => updateTweet(stepDb(), id, body, null)))
  ipcMain.handle('tweet:delete', handleMutation('progress', (id: string) => deleteTweet(stepDb(), id, null)))
  ipcMain.handle('tweet:moveToNote', handleMutation('progress', (id: string, todoId: string) => {
    moveTweetToNote(stepDb(), id, todoId, null)
    return getProgressNote(id)
  }))
  ipcMain.handle('progressNote:moveToTweet', handleMutation('progress', (id: string) => {
    moveNoteToTweet(stepDb(), id, null)
    return getTweet(stepDb(), id, null)
  }))
  ipcMain.handle('tweet:toggleReaction', handleMutation('progress', (id: string, emoji: string) => toggleTweetReaction(stepDb(), id, emoji, null).tweet))
  ipcMain.handle('record:search', (_, query: string, options: { limit: number; hidePersonal: boolean }) => searchRecords(stepDb(), { query, ...options }, null))
  ipcMain.handle('companyDay:list', () => listCompanyDays(stepDb()))
  ipcMain.handle('companyDay:save', handleMutation('calendar', (input: CompanyDayInput) => saveCompanyDay(stepDb(), input)))
  ipcMain.handle('companyDay:delete', handleMutation('calendar', (id: string) => deleteCompanyDay(stepDb(), id)))
  ipcMain.handle('progressDigest:get', (_, query: ProgressDigestQuery) => getProgressDigest(query))

  // Settings
  ipcMain.handle('settings:get', (_, key: string) => getSetting(key) ?? null)
  ipcMain.handle('settings:set', (_, key: string, value: string) => isShortcutSetting(key) ? changeShortcut(key, value) : setSetting(key, value))

  // Icon
  ipcMain.handle('icon:getDataUrl', () => getIconDataUrl())
  ipcMain.handle('icon:pick', () => pickAndSetIcon(mainWindow, updateTray))
  ipcMain.handle('icon:reset', () => resetIcon(mainWindow, updateTray))

  // Shortcuts
  ipcMain.handle('shortcuts:reregister', () => reregisterShortcuts())

  // Data directory
  ipcMain.handle('data:getDir', () => getDataDir())

  ipcMain.handle('data:pickDir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'データ保存フォルダを選択',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  // App setup (first launch)
  ipcMain.handle('app:isFirstLaunch', () => isFirstLaunch())
  ipcMain.handle('app:getDefaultDataDir', () => getDefaultDataDir())
  ipcMain.handle('app:completeSetup', async (_, newDir: string | null) => {
    if (newDir) {
      setDataDir(newDir)
    } else {
      // デフォルト保存場所を確定してconfig.jsonを生成
      const dir = getDefaultDataDir()
      setDataDir(dir)
    }
    initDb()
    runDailyBackup()
    const warning = runArchiveCleanupSafely()
    if (warning) void dialog.showMessageBox(mainWindow, { type: 'warning', title: 'HAKOBI — データ保持期間', message: 'データの整理をスキップしました', detail: warning, buttons: ['閉じる'] }).catch(console.error)
    onSetupComplete()
  })

  ipcMain.handle('data:changeDir', (_, newDir: string) => changeLocalDataDirectory(newDir))
  ipcMain.handle('dataBackup:info', () => getLocalBackupInfo())
  ipcMain.handle('dataBackup:restore', (_, name: unknown) => restoreBackup(name))
  ipcMain.handle('dataBackup:openFolder', async () => {
    const { directory } = getLocalBackupInfo()
    if (!fs.existsSync(directory)) throw new Error('バックアップのフォルダは、まだありません')
    if (await shell.openPath(directory)) throw new Error('フォルダを開けませんでした')
  })

  // Window navigation
  ipcMain.handle('window:openGantt', () => {
    openGanttWindow()
  })
  ipcMain.handle('window:openTodo', (_, todoId: string) => {
    openTodoInMainWindow(todoId)
  })
  ipcMain.handle('window:openTaskReport', () => {
    openTaskReportWindow()
  })
}
