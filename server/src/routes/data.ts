import { movePlanTimes } from '../shared/plan-time'
import { changeGantt, moveGanttChild, undoScheduleAnd, type GanttChange } from '../shared/gantt-undo'
import { steps, editSteps } from '../shared/steps'
import { deletedSubTaskTodo } from '../shared/subtask-delete'
import { searchRecords } from '../shared/record-search'
import { createTweet, deleteTweet, getTweet, toggleTweetReaction, tweetTimeline, updateTweet } from '../shared/tweets'
import { moveNoteToTweet, moveTweetToNote } from '../shared/move-post'
import { deletedPostTodo, POST_TASK_GONE, postRoot, restorePostIn } from '../shared/post-delete'
import { deleteCompanyDay, listCompanyDays, saveCompanyDay } from '../shared/company-days'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { Router, raw, type Request, type Response } from 'express'
import { mentionedIds } from '../mention'
import { requireAuth, requireAdmin } from '../auth'
import { hiddenTodoIds, excludedFromTeamReport, isPersonalTodo, requireTodoAccess, TodoAccessError } from '../db/todo-access'
import { broadcastDataChanged, sendNotificationChanged, type DataScope } from '../realtime'
import { generateDailyMarkdown } from '../markdown'
import {
  getAllCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  restoreCategory,
  reorderCategories
} from '../db/categories'
import {
  batchTodos,
  getAllTodos,
  getTodoById,
  createTodo,
  updateTodo,
  archiveTodo,
  unarchiveTodo,
  skipTodoRecurrence,
  undoSkipTodoRecurrence,
  deleteTodo,
  reorderTodos,
  restoreSchedule,
  getAllTodoDependencies,
  createTodoDependency,
  updateTodoDependency,
  deleteTodoDependency
} from '../db/todos'
import {
  getSubTasksByTodo,
  getAllSubTasks,
  getSubTasksForCalendar,
  reorderSubTasks,
  createSubTask,
  updateSubTask,
  deleteSubTask,
  restoreSubTask,
  getSubTaskCheckSummaries
} from '../db/subtasks'
import { startTimer, stopTimer, getRunningState } from '../db/timer'
import { createQuickProgress, cutExpectedTimer, stopExpectedTimer } from '../db/desktop'
import { changeWorkLog } from '../shared/worklog-edit'
import { getWorkLogsByTodo, getAllWorkLogRows, getWorkLogsByDate, getWorkLogsSummary, getWorkLogsMonthly } from '../db/worklogs'
import { getUserById, listUsers } from '../db/users'
import { getDb } from '../db/connection'
import { importDesktopDb } from '../import/import-desktop-db'
import { getBackupInfo, writeSnapshot } from '../backup'
import { getOverviewData } from '../db/overview'
import {
  getDailyPlanItems,
  addDailyPlanItem,
  updateDailyPlanItem,
  shiftDailyPlanItem,
  deleteDailyPlanItem,
  reorderDailyPlanItems
} from '../db/plan'
import { getSetting, setSetting, getUserSetting, setUserSetting } from '../db/settings'
import { getTeamDashboard } from '../db/team'
import { addMeetingTodo, deleteMeeting, finishMeeting, getMeeting, getMeetingOverview, listMeetings, saveMeetingNote, startMeeting } from '../db/meetings'
import {
  getProgressNotesByTodo,
  getProgressNotesByRange,
  getProgressTimeline,
  getTodoReportActivity,
  getOpenDiscussionNotes,
  setProgressNoteNeedsDiscussion,
  getTodoChangesByRange,
  getTodoChangeHistory,
  getProgressNote,
  createProgressNote,
  updateProgressNote,
  deleteProgressNote,
  getProgressNoteComment,
  createProgressNoteCommentWithId,
  updateProgressNoteComment,
  deleteProgressNoteComment,
  toggleProgressNoteReaction,
  toggleProgressNoteCommentReaction,
  getProgressDigest
} from '../db/progress'
import {
  listNotifications,
  countUnreadNotifications,
  createNotification,
  withdrawAssignment,
  restoreAssignment,
  markNotificationRead,
  markAllNotificationsRead,
  getNotificationLevels,
  setNotificationLevel,
  moveNoticesToNote,
  moveNoticesToTweet,
  toldOfPost, withdrawPostNotices,
  type PostRef,
  oneLine,
  QUOTE_LENGTH,
  SUBSCRIBED_TITLE,
  REPORT_MEETING_WEEKDAY_SETTING,
  type CreateNotificationInput
} from '../db/notifications'
import { getReminder, setReminder } from '../shared/reminders'
import { takeTouchedUsers } from '../db/task-events'
import { databaseErrorMessage } from '../db-error'
import type { ProgressNote, ProgressNoteComment, Todo } from '../db/types'

export const dataRouter = Router()
dataRouter.use(requireAuth)

/** 元のタスクより先に、その行だけが消えていることが多い。「タスクが見つかりません」と言わずに、何がなくなったのかを伝える */
const MISSING_CHILDREN = [
  ['/progress-note-comments/', '返信が見つかりません。削除された可能性があります'],
  ['/progress-notes/', '進捗ログが見つかりません。削除された可能性があります'],
  ['/subtasks/', 'サブタスクが見つかりません。削除された可能性があります'],
  ['/plan/', '予定が見つかりません。別の画面で外した可能性があります']
]

// Resolve child IDs to their task before a handler can read or change them.
dataRouter.all(['/todos/:todoId', '/todos/:todoId/:operation', '/todos/:todoId/:operation/:action',
  '/subtasks/:id', '/progress-notes/:id', '/progress-notes/:id/:action',
  '/progress-note-comments/:id', '/progress-note-comments/:id/:action', '/plan/:id', '/plan/:id/:action',
  '/timer/start', '/desktop/timer/stop', '/desktop/timer/cut', '/desktop/quick-progress'], (req, res, next) => {
  const write = req.method !== 'GET' && req.method !== 'HEAD'
  const db = getDb()
  const { todoId, id } = req.params
  const path = req.path.toLowerCase().replace(/\/$/, '')
  if (['/todos/reorder', '/subtasks/calendar', '/progress-notes/timeline', '/progress-notes/activity-timeline',
    '/progress-notes/last-activity', '/progress-notes/discussions', '/plan/reorder'].includes(path)) return next()
  try {
    if (todoId) {
      const cleanup = (req.method === 'DELETE' && !req.params.operation)
        || (req.method === 'POST' && req.params.operation === 'archive' && !req.params.action)
      requireTodoAccess(req.user!, todoId, cleanup ? 'cleanup' : write)
    } else if (path.startsWith('/timer/') || path.startsWith('/desktop/')) requireTodoAccess(req.user!, req.body?.todoId, true)
    else if (path.startsWith('/plan/')) {
      const row = db.prepare('SELECT todo_id FROM DailyPlanItems WHERE id = ? AND user_id = ?').get(id, req.user!.id) as { todo_id: string } | undefined
      requireTodoAccess(req.user!, row?.todo_id, write)
    } else if (id) {
      const lookup = path.startsWith('/subtasks/') ? 'SELECT todo_id FROM SubTasks WHERE id = ?'
        : path.startsWith('/progress-note-comments/') ? 'SELECT n.todo_id FROM ProgressNoteComments c JOIN ProgressNotes n ON c.note_id = n.id WHERE c.id = ?'
        : 'SELECT todo_id FROM ProgressNotes WHERE id = ?'
      const row = db.prepare(lookup).get(id) as { todo_id: string } | undefined
      requireTodoAccess(req.user!, row?.todo_id, write)
    }
    next()
  } catch (error) {
    if (!(error instanceof TodoAccessError)) return next(error)
    const missing = error.status === 404 && MISSING_CHILDREN.find(([prefix]) => path.startsWith(prefix))?.[1]
    res.status(error.status).json({ error: missing || error.message })
  }
})

function visibleRows<T extends { todo_id: string }>(viewer: NonNullable<Request['user']>, rows: T[]): T[] {
  const hidden = hiddenTodoIds(viewer)
  return rows.filter((row) => !hidden.has(row.todo_id))
}

/** Run a handler, broadcast a change scope on success, and map thrown errors to 400. */
function run<T>(res: Response, fn: () => T, scope?: DataScope | DataScope[] | ((result: T) => DataScope | DataScope[])): void {
  try {
    const result = fn()
    if (scope) {
      const changed = typeof scope === 'function' ? scope(result) : scope
      const scopes = Array.isArray(changed) ? changed : [changed]
      scopes.forEach(broadcastDataChanged)
    }
    notifyUnreadChanged(takeTouchedUsers())
    res.json(result === undefined ? { ok: true } : result)
  } catch (e) {
    const databaseError = databaseErrorMessage(e)
    if (databaseError) {
      console.error('[server] データベースのエラー', e)
      res.status(400).json({ error: databaseError })
      return
    }
    res.status(e instanceof TodoAccessError ? e.status : 400).json({ error: e instanceof Error ? e.message : 'エラーが発生しました' })
  }
}

function assignedUserIds(todo: Todo | null | undefined): Set<string> {
  const ids = new Set<string>()
  if (todo?.assignee_id) ids.add(todo.assignee_id)
  for (const coAssignee of todo?.co_assignees ?? []) {
    if (coAssignee.user_id) ids.add(coAssignee.user_id)
  }
  return ids
}

function notifyUnreadChanged(userIds: Iterable<string>): void {
  for (const userId of userIds) {
    try {
      sendNotificationChanged(userId, countUnreadNotifications(userId))
    } catch (error) {
      console.error('Failed to send notification update', error)
    }
  }
}

/** 担当を変えたとき・一括の担当変更を戻したとき、外れた人の、まだ読んでいない「担当に追加されました」を消す */
function retractAssignments(actorUserId: string, before: Set<string>, after: Todo): void {
  const current = assignedUserIds(after)
  notifyUnreadChanged([...before].filter((userId) => !current.has(userId) && withdrawAssignment(actorUserId, after.id, userId)))
}

function notifyNewAssignments(actorUserId: string, before: Set<string>, after: Todo): void {
  const changed = new Set<string>()
  for (const userId of assignedUserIds(after)) {
    if (before.has(userId) || userId === actorUserId) continue
    try {
      // 担当を選び間違えて戻しただけの人には、知らせ直さない
      const restored = restoreAssignment(actorUserId, after.id, userId)
      if (restored !== null) {
        if (restored) changed.add(userId)
        continue
      }
      const notification = createNotification({
        userId,
        type: 'task_assigned',
        actorUserId,
        todoId: after.id,
        title: '担当タスクが追加されました',
        body: `「${after.title}」の担当に追加されました`
      })
      if (notification) changed.add(userId)
    } catch (error) {
      console.error('Failed to create assignment notification', error)
    }
  }
  notifyUnreadChanged(changed)
}

/** 通知の宛先と文。1人に当てはまる理由が2つ以上あってもよい */
type Notice = { userId: string | null | undefined } & Pick<CreateNotificationInput, 'type' | 'title' | 'body'>

/**
 * 1人に1件だけ知らせる。理由が2つ以上ある人には、ポップアップで受け取る種類を先に選ぶ
 * （返信は一覧だけ・「@名前」はポップアップの人に、名前を入れて返信したときなど）。受け取り方が同じなら並びの先のもの
 */
function sendNotices(actorUserId: string, target: Omit<CreateNotificationInput, 'userId' | 'actorUserId' | 'type' | 'title' | 'body'>, notices: Notice[]): Set<string> {
  const notified = new Set<string>()
  for (const level of ['popup', 'list'] as const) {
    for (const { userId, ...notice } of notices) {
      if (!userId || notified.has(userId)) continue
      try {
        if (createNotification({ ...target, ...notice, userId, actorUserId }, level)) notified.add(userId)
      } catch (error) {
        console.error('Failed to create notification', error)
      }
    }
  }
  return notified
}

function mentionNotices(written: string, title: string, body: string, before = ''): Notice[] {
  const users = listUsers()
  const added = mentionedIds(written, users)
  for (const id of mentionedIds(before, users)) added.delete(id)
  return Array.from(added, userId => ({ userId, type: 'mention', title, body }))
}

// 編集時は追加の宛先だけ。元の投稿者・購読者には返信の通知を送り直さない。
function notifyAddedMentions(actor: string, note: ProgressNote, before: string, written: string, reply?: ProgressReply): void {
  const target = { todoId: note.todo_id, progressNoteId: note.id, progressCommentId: reply?.commentId }
  const post: PostRef = reply ? { commentId: reply.commentId } : { noteId: note.id }
  const gone = withdrawMentions(post, before, written, reply ? null : note.responder)
  notifyUnreadChanged(new Set([
    ...gone,
    ...sendNotices(actor, target, mentionNotices(written, '進捗でメンションされました', `「${note.todo_title}」の進捗であなたがメンションされました`, before)),
    ...sendNotices(actor, target, otherReasons(post, gone, progressNotices(note, written, reply)))
  ]))
}

/** 直して名前を消した人の、まだ読んでいないメンションの知らせを消す。メンションで回答者になった人（1件で済ませている）と、回答の依頼は残す */
function withdrawMentions(post: PostRef, before: string, written: string, responder: string | null | undefined): string[] {
  const users = listUsers()
  const named = mentionedIds(written, users)
  const removed = new Set([...mentionedIds(before, users)].filter((id) => !named.has(id) && id !== responder))
  return removed.size ? withdrawPostNotices(post, 'mention', (row) => !removed.has(row.user_id) || row.title === RESPONDER_TITLE) : []
}

/** メンションの1件で済ませていた人には、ほかの理由（返信先・更新通知）の知らせを代わりに出す */
function otherReasons(post: PostRef, gone: string[], notices: Notice[]): Notice[] {
  // 名前をあとから足して消したときなど、初めの知らせがもう届いていれば重ねない
  const told = toldOfPost(post)
  return notices.filter((notice) => notice.type !== 'mention' && gone.includes(notice.userId ?? '') && !told.has(notice.userId ?? ''))
}

/** 更新通知をオンにした人への知らせ */
function subscriberNotices(note: ProgressNote): Notice[] {
  const rows = getDb().prepare('SELECT user_id FROM TodoSubscriptions WHERE todo_id = ?').all(note.todo_id) as Array<{ user_id: string }>
  return rows.map((row) => ({ userId: row.user_id, type: 'progress_reply', title: SUBSCRIBED_TITLE, body: `「${note.todo_title}」に進捗が追加されました` }))
}

type ProgressReply = { commentId: string; parent: ProgressNoteComment | undefined }

/** 進捗ログの投稿・返信を、返信先の人・「@名前」で呼ばれた人・更新通知をオンにした人に知らせる */
function notifyProgress(actorUserId: string, note: ProgressNote, written: string, reply?: ProgressReply): void {
  notifyUnreadChanged(sendNotices(actorUserId, { todoId: note.todo_id, progressNoteId: note.id, progressCommentId: reply?.commentId }, progressNotices(note, written, reply)))
}

function progressNotices(note: ProgressNote, written: string, reply?: ProgressReply): Notice[] {
  const task = `「${note.todo_title}」`
  return [
    ...(reply ? [
      { userId: reply.parent?.user_id, type: 'progress_reply' as const, title: '返信に返信がありました', body: `${task}の返信に返信がありました` },
      { userId: note.user_id, type: 'progress_reply' as const, title: '進捗に返信がありました', body: `${task}の進捗に返信がありました` }
    ] : []),
    ...mentionNotices(written, '進捗でメンションされました', `${task}の進捗であなたがメンションされました`),
    ...subscriberNotices(note)
  ]
}

/** 「要相談」の本文で @ した相手が1人だけなら、その人を回答者にする（すでに決まっていれば変えない）。決めた相手を返す。
 * 「指定なし」を選んだあとに勝手に戻さないよう、投稿したとき・初めて印を付けたとき・@ を足したときだけ呼ぶ */
function assignMentionedResponder(note: ProgressNote): string | null {
  if (!note.needs_discussion || note.responder || excludedFromTeamReport(note.todo_id)) return null
  const other = onlyMentioned(note)
  if (!other) return null
  getDb().prepare('INSERT INTO DiscussionState(note,responder) VALUES(?,?) ON CONFLICT(note) DO UPDATE SET responder=excluded.responder').run(note.id, other)
  return other
}

/** 本文で @ した、書いた人以外の相手。1人だけのときに返す */
function onlyMentioned(note: Pick<ProgressNote, 'body' | 'user_id'>): string | null {
  const others = [...mentionedIds(note.body, listUsers())].filter((id) => id !== note.user_id)
  return others.length === 1 ? others[0] : null
}

/** 投稿を直す・消すと、届いていた通知の文や件数も変わる。受け取った人の通知を読み直させる（開いている一覧に、消した文が残らないように） */
function refreshNoticeReaders<T>(where: string, params: string[], change: () => T): T {
  const readers = getDb().prepare(`SELECT DISTINCT user_id FROM Notifications WHERE ${where}`).all(...params) as Array<{ user_id: string }>
  const result = change()
  notifyUnreadChanged(readers.map((row) => row.user_id))
  return result
}

const RESPONDER_TITLE = '回答を依頼されました'

/** 回答者を替えたら、前の人の、まだ読んでいない依頼を消す */
function retractResponder(noteId: string, responder: string | null): void {
  const gone = getDb().prepare("DELETE FROM Notifications WHERE read_at IS NULL AND type = 'mention' AND title = ? AND progress_note_id = ? AND user_id IS NOT ? RETURNING user_id")
    .all(RESPONDER_TITLE, noteId, responder) as Array<{ user_id: string }>
  notifyUnreadChanged(gone.map((row) => row.user_id))
}

function notifyResponder(actorUserId: string, note: ProgressNote, responder: string): void {
  if (responder === actorUserId) return
  const notification = createNotification({ userId: responder, type: 'mention', actorUserId, todoId: note.todo_id,
    progressNoteId: note.id, title: RESPONDER_TITLE, body: `「${note.todo_title}」の相談を確認してください` })
  if (notification) notifyUnreadChanged([responder])
}

function findCommentInTree(comments: ProgressNoteComment[], commentId: string): ProgressNoteComment | undefined {
  for (const comment of comments) {
    if (comment.id === commentId) return comment
    const found = findCommentInTree(comment.replies, commentId)
    if (found) return found
  }
  return undefined
}

/** 通知の文言。👍 はこれまでどおり「いいね」、それ以外は絵文字をそのまま出す */
function reactionWord(emoji: string): string {
  return emoji === '👍' ? 'いいね' : `${emoji} のリアクション`
}

/** リアクションを外したら、まだ読んでいないその知らせも消す（付け直すたびに増えないように） */
function withdrawReaction(actorUserId: string, post: PostRef, emoji: string): void {
  // 投稿を移すと「進捗に」が「つぶやきに」に変わるので、そのあとの文だけで比べる
  const title = `に${reactionWord(emoji)}がありました`
  notifyUnreadChanged(withdrawPostNotices(post, 'progress_reaction', (row) => row.actor_user_id !== actorUserId || !row.title.endsWith(title)))
}

function notifyProgressReaction(actorUserId: string, note: ProgressNote | undefined, emoji: string): void {
  if (!note?.user_id || note.user_id === actorUserId) return
  try {
    const notification = createNotification({
      userId: note.user_id,
      type: 'progress_reaction',
      actorUserId,
      todoId: note.todo_id,
      progressNoteId: note.id,
      title: `進捗に${reactionWord(emoji)}がありました`,
      body: `「${note.todo_title}」の進捗に${reactionWord(emoji)}がありました`
    })
    if (notification) notifyUnreadChanged([note.user_id])
  } catch (error) {
    console.error('Failed to create progress reaction notification', error)
  }
}

function notifyCommentReaction(actorUserId: string, note: ProgressNote | undefined, comment: ProgressNoteComment | undefined, emoji: string): void {
  if (!comment?.user_id || comment.user_id === actorUserId) return
  try {
    const notification = createNotification({
      userId: comment.user_id,
      type: 'progress_reaction',
      actorUserId,
      todoId: note?.todo_id ?? null,
      progressNoteId: note?.id ?? null,
      progressCommentId: comment.id,
      title: `返信に${reactionWord(emoji)}がありました`,
      body: `「${note?.todo_title ?? ''}」の返信に${reactionWord(emoji)}がありました`
    })
    if (notification) notifyUnreadChanged([comment.user_id])
  } catch (error) {
    console.error('Failed to create comment reaction notification', error)
  }
}

// ─── Categories ───────────────────────────────────────────────
dataRouter.get('/categories', (_req, res) => run(res, () => getAllCategories()))
dataRouter.post('/categories', (req, res) => run(res, () => createCategory(req.body.name, req.body.color, req.body.isPrivate), 'category'))
dataRouter.put('/categories/:id', (req, res) =>
  run(res, () => updateCategory(req.params.id, req.body), 'category'))
dataRouter.delete('/categories/:id', (req, res) => run(res, () => deleteCategory(req.params.id), 'category'))
dataRouter.post('/categories/:id/restore', (req, res) => run(res, () => restoreCategory(req.params.id), 'category'))
dataRouter.post('/categories/reorder', (req, res) => run(res, () => reorderCategories(req.body.orderedIds), 'category'))

// ─── Todos ────────────────────────────────────────────────────
dataRouter.get('/todos', (req, res) => run(res, () => {
  const hidden = hiddenTodoIds(req.user!)
  return getAllTodos().filter((todo) => !hidden.has(todo.id))
}))
dataRouter.post('/todos', (req, res) =>
  run(res, () => {
    return createTodo(req.body, req.user!.id, (created) => notifyNewAssignments(req.user!.id, new Set(), created))
  }, 'todo'))
dataRouter.put('/todos/:id', (req, res) =>
  run(res, () => {
    const before = assignedUserIds(getTodoById(req.params.id))
    const { undo_schedule, ...data } = req.body
    const save = (): Todo => updateTodo(req.params.id, data, req.user!.id)
    const updated = undo_schedule
      ? undoScheduleAnd(getDb(), String(undo_schedule), () => applyGanttChange(req.user!, { kind: 'undo', id: String(undo_schedule) }), save)
      : save()
    retractAssignments(req.user!.id, before, updated)
    notifyNewAssignments(req.user!.id, before, updated)
    return updated
    // 日程が動くと後続の子も動き、繰り返しの次回分は子を引き継ぐ。共有にすると子も見えるようになり、終えた ToDoリストを再開すると前の周期のチェックが戻る
  }, (updated) => req.body.undo_schedule || updated.gantt_undo_id || updated.recurrence_created_id || req.body.stepDecision || req.body.list_mode !== undefined
    || req.body.is_personal !== undefined || (updated.list_mode && req.body.status !== undefined) ? ['todo', 'subtask'] : 'todo'))
dataRouter.post('/todos/reorder', (req, res) => run(res, () => {
  for (const id of req.body.orderedIds) requireTodoAccess(req.user!, id, true)
  return reorderTodos(req.body.orderedIds)
}, 'todo'))
dataRouter.post('/todos/:id/archive', (req, res) => run(res, () => {
  const actor = req.user!.id
  const todo = getTodoById(req.params.id)
  const result = archiveTodo(req.params.id, actor)
  // 作った本人が片付けたら（まとめて追加の「元に戻す」など）、本人が出した、まだ読んでいない担当の知らせも消す
  if (todo?.created_by === actor) notifyUnreadChanged([...assignedUserIds(todo)].filter((userId) => userId !== actor && withdrawAssignment(actor, todo.id, userId, actor)))
  return result
}, 'todo'))
dataRouter.post('/todos/:id/unarchive', (req, res) => run(res, () => {
  const restoreStatus = ['not_started', 'active', 'on_hold', 'done'].includes(req.body?.status) ? req.body.status : undefined
  unarchiveTodo(req.params.id, req.user!.id, restoreStatus)
  // 片付けたときに消した担当の知らせも戻す
  notifyUnreadChanged([...assignedUserIds(getTodoById(req.params.id))].filter((userId) => restoreAssignment(null, req.params.id, userId)))
}, ['todo', 'subtask']))
dataRouter.post('/todos/:id/skip', (req, res) => run(res, () => {
  const result = skipTodoRecurrence(req.params.id, req.body?.expected, req.user!.id)
  // 前に作った次回分が、ほかの人の「自分だけ」になっていることがある
  return result.next && hiddenTodoIds(req.user!).has(result.next.id) ? { ...result, next: null } : result
}, ['todo', 'subtask']))
dataRouter.post('/todos/:id/skip/undo', (req, res) =>
  run(res, () => undoSkipTodoRecurrence(req.params.id, req.body?.created ?? null, req.user!.id), ['todo', 'subtask']))
dataRouter.delete('/todos/:id', (req, res) => run(res, () => deleteTodo(req.params.id), 'todo'))

// ─── Dependencies ─────────────────────────────────────────────
dataRouter.post('/gantt/change', (req, res) => run(res, () => applyGanttChange(req.user!, req.body), ['todo', 'subtask']))
function applyGanttChange(actor: NonNullable<Request['user']>, action: GanttChange): string | null {
  return changeGantt(getDb(), actor.id, action, {
    access: id => requireTodoAccess(actor, id, true),
    create: (from, to, lag) => createTodoDependency(from, to, lag, actor.id),
    lag: (id, lag) => updateTodoDependency(id, lag, actor.id),
    remove: id => deleteTodoDependency(id, actor.id),
    child: (id, dates) => updateSubTask(id, dates, actor.id),
    restore: impact => restoreSchedule(impact, actor.id)
  })
}
dataRouter.get('/dependencies', (req, res) => run(res, () => {
  const hidden = hiddenTodoIds(req.user!)
  return getAllTodoDependencies().filter((edge) => !hidden.has(edge.predecessor_todo_id) && !hidden.has(edge.successor_todo_id))
}))
dataRouter.post('/dependencies', (req, res) =>
  run(res, () => {
    requireTodoAccess(req.user!, req.body.predecessorTodoId, true)
    requireTodoAccess(req.user!, req.body.successorTodoId, true)
    return createTodoDependency(req.body.predecessorTodoId, req.body.successorTodoId, req.body.lagDays ?? 0, req.user!.id)
  }, ['todo', 'subtask']))
dataRouter.put('/dependencies/:id', (req, res) =>
  run(res, () => updateTodoDependency(req.params.id, req.body.lagDays, req.user!.id), ['todo', 'subtask']))
dataRouter.delete('/dependencies/:id', (req, res) => run(res, () => deleteTodoDependency(req.params.id, req.user!.id), ['todo', 'subtask']))

// ─── SubTasks ─────────────────────────────────────────────────
dataRouter.post('/batch-todos',(req,res)=>run(res,()=>{
  const actor=req.user!
  const assigned=new Map<string, Set<string>>()
  const result=batchTodos(req.body,actor.id,id=>{
    requireTodoAccess(actor,id,true)
    if(req.body.undo || req.body.expected && req.body.kind==='assign')assigned.set(id,assignedUserIds(getTodoById(id)))
  })
  for(const [id,before] of assigned){
    const after=getTodoById(id)
    retractAssignments(actor.id,before,after)
    // 取り消しで担当に戻った人には、消した知らせがあれば戻すだけで、新しくは知らせない
    if(req.body.undo)notifyUnreadChanged([...assignedUserIds(after)].filter(id=>!before.has(id)&&restoreAssignment(actor.id,after.id,id)))
    else notifyNewAssignments(actor.id,before,after)
  }
  return result
},req.body?.expected||req.body?.undo?['todo','subtask']:undefined))
dataRouter.get('/steps', (req, res) => run(res, () => {
  const todo = req.query.todo ? String(req.query.todo) : undefined
  if (todo) requireTodoAccess(req.user!, todo, false)
  return visibleRows(req.user!, steps(getDb(), req.user!.id, todo))
}))
dataRouter.post('/steps', (req, res) => run(res, () => {
  const actor = req.user!
  requireTodoAccess(actor, req.body.todo, true)
  return editSteps(getDb(), actor.id, req.body, {
    create: (todo, data) => createSubTask(todo, data, actor.id),
    update: (id, data) => updateSubTask(id, data, actor.id), remove: deleteSubTask
  })
}, ['subtask','todo']))
dataRouter.get('/subtasks', (req, res) => run(res, () => visibleRows(req.user!, getAllSubTasks())))
dataRouter.get('/subtasks/calendar', (req, res) => run(res, () => visibleRows(req.user!, getSubTasksForCalendar())))
dataRouter.get('/subtask-checks/summary', (req, res) =>
  run(res, () => visibleRows(req.user!, getSubTaskCheckSummaries(String(req.query.from ?? ''), String(req.query.to ?? '')))))
dataRouter.get('/todos/:todoId/subtasks', (req, res) => run(res, () => getSubTasksByTodo(req.params.todoId)))
dataRouter.get('/todos/:todoId/subscription', (req, res) => run(res, () => ({ subscribed: Boolean(getDb().prepare('SELECT 1 FROM TodoSubscriptions WHERE user_id = ? AND todo_id = ?').get(req.user!.id, req.params.todoId)) })))
dataRouter.post('/todos/:todoId/subscription', (req, res) => run(res, () => {
  if (req.body.subscribed) getDb().prepare('INSERT OR IGNORE INTO TodoSubscriptions (user_id, todo_id, created_at) VALUES (?, ?, ?)').run(req.user!.id, req.params.todoId, new Date().toISOString())
  else getDb().prepare('DELETE FROM TodoSubscriptions WHERE user_id = ? AND todo_id = ?').run(req.user!.id, req.params.todoId)
  return { subscribed: Boolean(req.body.subscribed) }
}))
dataRouter.get('/todos/:todoId/reminder', (req, res) => run(res, () => ({ remindAt: getReminder(getDb(), req.params.todoId, req.user!.id) })))
dataRouter.post('/todos/:todoId/reminder', (req, res) => run(res, () => {
  const remindAt = setReminder(getDb(), req.params.todoId, req.user!.id, req.body.remindAt ?? null)
  // 同じ人のほかの窓の詳細にも、予定を出し直してもらう
  notifyUnreadChanged([req.user!.id])
  return { remindAt }
}))
dataRouter.post('/todos/:todoId/subtasks/reorder', (req, res) =>
  run(res, () => reorderSubTasks(req.params.todoId, req.body.orderedIds), 'subtask'))
dataRouter.post('/todos/:todoId/subtasks', (req, res) =>
  run(res, () => createSubTask(req.params.todoId, req.body, req.user!.id), ['subtask', 'todo']))
dataRouter.put('/subtasks/:id', (req, res) => run(res, () => {
  const save = () => updateSubTask(req.params.id, req.body, req.user!.id)
  return req.body?.gantt_move ? moveGanttChild(getDb(), req.user!.id, req.params.id, save) : save()
}, ['subtask', 'todo']))
dataRouter.delete('/subtasks/:id', (req, res) => run(res, () => deleteSubTask(req.params.id), 'subtask'))
dataRouter.post('/subtasks/:id/restore', (req, res) => run(res, () => {
  const todoId = deletedSubTaskTodo(getDb(), req.params.id)
    ?? (getDb().prepare('SELECT todo_id FROM SubTasks WHERE id = ?').pluck().get(req.params.id) as string | undefined)
  if (!todoId) return null
  requireTodoAccess(req.user!, todoId, true)
  return restoreSubTask(req.params.id, req.user!.id)
}, ['subtask', 'todo']))

// ─── Timer (per-user) ─────────────────────────────────────────
dataRouter.post('/timer/start', (req, res) => run(res, () => startTimer(req.user!.id, req.body.todoId), 'todo'))
dataRouter.post('/timer/stop', (req, res) => run(res, () => stopTimer(req.user!.id, req.body.note), 'todo'))
dataRouter.get('/timer/running', (req, res) => run(res, () => getRunningState(req.user!.id) ?? null))

// HAKOBI auxiliary windows use the timer instance they displayed, so a stale
// window cannot stop a newly switched timer on another device.
dataRouter.post('/desktop/timer/stop', (req, res) => run(res, () => {
  if (req.body.expectedUserId !== req.user!.id) throw new Error('ログイン中のユーザーが変更されました')
  return getDb().transaction(() => stopExpectedTimer(req.user!.id, req.body.todoId, req.body.expectedStartTime))()
}, 'todo'))

dataRouter.post('/desktop/timer/cut', (req, res) => run(res, () => {
  if (req.body.expectedUserId !== req.user!.id) throw new Error('ログイン中のユーザーが変更されました')
  return getDb().transaction(() => cutExpectedTimer(req.user!.id, req.body))()
}, 'todo'))

dataRouter.post('/desktop/quick-progress', (req, res) => run(res, () => getDb().transaction(() => {
  if (req.body.expectedUserId !== req.user!.id) throw new Error('ログイン中のユーザーが変更されました')
  const { result, replayed } = createQuickProgress(req.user!.id, req.body)
  if (!replayed) {
    notifyProgress(req.user!.id, result.note, result.note.body)
  }
  return result
})(), ['progress', 'todo']))

// ─── WorkLogs ─────────────────────────────────────────────────
dataRouter.get('/todos/:todoId/worklogs', (req, res) => run(res, () => getWorkLogsByTodo(req.params.todoId)))
dataRouter.post('/worklogs/change', (req, res) => run(res, () =>
  changeWorkLog(getDb(), req.user!.id, req.body, (id) => requireTodoAccess(req.user!, id, true)), 'todo'))
dataRouter.get('/worklogs/all', (req, res) => run(res, () => getAllWorkLogRows(req.user!.id)))
dataRouter.get('/worklogs/by-date', (req, res) =>
  run(res, () => getWorkLogsByDate(req.user!.id, String(req.query.date ?? ''))))
dataRouter.get('/worklogs/summary', (req, res) =>
  run(res, () => getWorkLogsSummary(req.user!.id, Number(req.query.days ?? 7))))
dataRouter.get('/worklogs/monthly', (req, res) =>
  run(res, () => getWorkLogsMonthly(req.user!.id, String(req.query.from ?? ''), String(req.query.to ?? ''))))

// ─── Overview ─────────────────────────────────────────────────
dataRouter.get('/overview', (req, res) => run(res, () => getOverviewData({
  assigneeId: req.query.assigneeId == null ? undefined : String(req.query.assigneeId),
  includePrivate: req.query.includePrivate !== 'false'
})))

// ─── Daily plan (per-user) ────────────────────────────────────
dataRouter.get('/plan', (req, res) =>
  run(res, () => getDailyPlanItems(req.user!.id, String(req.query.date ?? ''))))
dataRouter.post('/plan', (req, res) =>
  run(res, () => {
    requireTodoAccess(req.user!, req.body.todoId, true)
    return addDailyPlanItem(req.user!.id, req.body.date, req.body.todoId, req.body.options)
  }, 'plan'))
dataRouter.post('/plan-moves', (req, res) =>
  run(res, () => movePlanTimes(getDb(), req.body.date, req.body.changes, {
    id: req.user!.id, check: (todo) => requireTodoAccess(req.user!, todo, true)
  }), 'plan'))
dataRouter.post('/plan/reorder', (req, res) =>
  run(res, () => reorderDailyPlanItems(req.user!.id, req.body.date, req.body.orderedIds), 'plan'))
dataRouter.put('/plan/:id', (req, res) => run(res, () => updateDailyPlanItem(req.params.id, req.body), 'plan'))
dataRouter.post('/plan/:id/shift', (req, res) =>
  run(res, () => shiftDailyPlanItem(req.params.id, req.body.deltaMinutes), 'plan'))
dataRouter.delete('/plan/:id', (req, res) => run(res, () => deleteDailyPlanItem(req.params.id), 'plan'))

// ─── Markdown export ──────────────────────────────────────────
dataRouter.get('/markdown', (req, res) => run(res, () => ({ markdown: generateDailyMarkdown(req.user!.id) })))

// ─── Settings（表示設定と手順テンプレートは利用者ごと） ──
const PER_USER_SETTING_KEYS = new Set(['themeMode', 'fontFamily', 'fontScale', 'workStepTemplates', 'popupRules', 'workHours'])

dataRouter.get('/settings/:key', (req, res) =>
  run(res, () => {
    const key = req.params.key
    const value = PER_USER_SETTING_KEYS.has(key)
      ? getUserSetting(req.user!.id, key)
      : getSetting(key)
    return { value: value ?? null }
  }))

dataRouter.put('/settings/:key', (req, res) => {
  const key = req.params.key
  // 定例の曜日はチーム全員のリマインドを決めるので、管理者だけが変えられる
  if (key === REPORT_MEETING_WEEKDAY_SETTING) {
    if (req.user!.role !== 'admin') {
      res.status(403).json({ error: '定例の曜日は管理者だけが変更できます' })
      return
    }
    if (typeof req.body.value !== 'string' || !/^[0-6]?$/.test(req.body.value)) {
      res.status(400).json({ error: '定例の曜日が不正です' })
      return
    }
  }
  run(res, () => {
    if (PER_USER_SETTING_KEYS.has(key)) setUserSetting(req.user!.id, key, req.body.value)
    else setSetting(key, req.body.value)
  })
})

// ─── Notifications (per-user) ─────────────────────────────────
dataRouter.get('/notifications', (req, res) =>
  run(res, () => listNotifications(req.user!.id, Number(req.query.limit ?? 50))))
dataRouter.get('/notifications/unread-count', (req, res) =>
  run(res, () => ({ unread: countUnreadNotifications(req.user!.id) })))
dataRouter.post('/notifications/:id/read', (req, res) =>
  run(res, () => {
    const notification = markNotificationRead(req.user!.id, req.params.id)
    notifyUnreadChanged([req.user!.id])
    return notification ?? null
  }))
dataRouter.post('/notifications/read-all', (req, res) =>
  run(res, () => {
    markAllNotificationsRead(req.user!.id)
    notifyUnreadChanged([req.user!.id])
  }))
dataRouter.get('/notification-levels', (req, res) => run(res, () => getNotificationLevels(req.user!.id)))
dataRouter.post('/notification-levels', (req, res) =>
  run(res, () => setNotificationLevel(req.user!.id, String(req.body.type ?? ''), String(req.body.level ?? ''))))
// サーバーを更新する前から開いたままの画面は、オンとオフだけでやり取りする
dataRouter.get('/notification-preferences', (req, res) => run(res, () =>
  Object.fromEntries(Object.entries(getNotificationLevels(req.user!.id)).map(([type, level]) => [type, level !== 'off']))))
dataRouter.post('/notification-preferences', (req, res) =>
  run(res, () => setNotificationLevel(req.user!.id, String(req.body.type ?? ''), req.body.enabled ? 'popup' : 'off')))

// ─── Progress notes (shared) ──────────────────────────────────
dataRouter.get('/todos/:todoId/progress-notes', (req, res) =>
  run(res, () => getProgressNotesByTodo(req.params.todoId, req.user!.id)))
dataRouter.get('/progress-notes/timeline', (req, res) =>
  run(res, () => {
    const date = String(req.query.date ?? '')
    const from = String(req.query.from ?? date)
    const to = String(req.query.to ?? date)
    return visibleRows(req.user!, getProgressNotesByRange(from, to, req.user!.id))
  }))
dataRouter.get('/progress-notes/activity-timeline', (req, res) =>
  run(res, () => visibleRows(req.user!, getProgressTimeline(String(req.query.from ?? ''), String(req.query.to ?? ''), req.user!.id))))

dataRouter.get('/progress-notes/last-activity', (req, res) =>
  run(res, () => visibleRows(req.user!, getTodoReportActivity())))
dataRouter.get('/progress-notes/discussions', (req, res) =>
  run(res, () => visibleRows(req.user!, getOpenDiscussionNotes(req.user!.id)).filter((note) => !excludedFromTeamReport(note.todo_id))))
// 要相談の付け外しは会議で誰でも行えるようにする（投稿者以外が「相談済み」にすることがある）
dataRouter.put('/progress-notes/:id/responder',(req,res)=>run(res,()=>{
  const {responder}=req.body
  const actor=req.user!.id
  const before=getProgressNote(req.params.id,actor)
  if(!before || excludedFromTeamReport(before.todo_id)) throw new Error('この相談には回答者を指定できません')
  if(responder!==null && (typeof responder!=='string'|| !getUserById(responder)?.is_active))throw new Error('回答者を選び直してください')
  const note=getDb().transaction(()=>{
    getDb().prepare('INSERT INTO DiscussionState(note,responder) VALUES(?,?) ON CONFLICT(note) DO UPDATE SET responder=excluded.responder').run(req.params.id,responder)
    return setProgressNoteNeedsDiscussion(req.params.id,true,actor)
  })()
  retractResponder(note.id, responder)
  if(responder && (before.responder!==responder||!before.needs_discussion)) notifyResponder(actor,note,responder)
  return note
},'progress'))
dataRouter.put('/progress-notes/:id/discussion', (req, res) =>
  run(res, () => getDb().transaction(() => {
    const actor = req.user!.id
    // 印を変えるとトリガーが行を作るので、先に確かめる。行があれば、前に印や回答者を変えたことがある
    const decided = getDb().prepare('SELECT 1 FROM DiscussionState WHERE note = ?').get(req.params.id)
    const note = setProgressNoteNeedsDiscussion(req.params.id, Boolean(req.body.value), actor)
    const responder = decided ? null : assignMentionedResponder(note)
    if (!responder) return note
    notifyResponder(actor, note, responder)
    return getProgressNote(note.id, actor)
  })(), 'progress'))
// タスク詳細の変更履歴（新しい順）
dataRouter.get('/todos/:id/changes', (req, res) =>
  run(res, () => getTodoChangeHistory(req.params.id, { limit: Number(req.query.limit ?? 20), offset: Number(req.query.offset ?? 0) })))
dataRouter.get('/todo-changes', (req, res) =>
  run(res, () => visibleRows(req.user!, getTodoChangesByRange(String(req.query.from ?? ''), String(req.query.to ?? '')))))
dataRouter.post('/todos/:todoId/progress-notes', (req, res) =>
  run(res, () => getDb().transaction(() => {
    const note = createProgressNote(req.params.todoId, req.user!.id, req.body.body, req.body, (created) => {
      // 回答者への知らせは、メンションの通知1件で足りる
      assignMentionedResponder(created)
      notifyProgress(req.user!.id, created, created.body)
    })
    return getProgressNote(note.id, req.user!.id)
  })(), 'progress'))
dataRouter.put('/progress-notes/:id', (req, res) =>
  run(res, () => {
    const note = getProgressNote(req.params.id, req.user!.id)
    if (!note) throw new Error('進捗ログが見つかりません')
    if (note.user_id !== req.user!.id) {
      throw new Error('この進捗ログを編集する権限がありません')
    }
    const updated = refreshNoticeReaders('progress_note_id = ?', [note.id], () => updateProgressNote(req.params.id, req.body.body, req.user!.id))
    const added = mentionNotices(updated.body, '', '', note.body).length > 0
    // @ の相手を間違えて直したときは、回答者も直した相手に替える（手で選んだ回答者は、本文の @ と違うので変わらない）
    const corrected = updated.responder && onlyMentioned(note) === updated.responder && !mentionedIds(updated.body, listUsers()).has(updated.responder)
    const responder = added && assignMentionedResponder(corrected ? { ...updated, responder: null } : updated)
    // 回答者を替えてから知らせる（外れた人には、メンションの知らせも残さない）
    const saved = responder ? getProgressNote(updated.id, req.user!.id)! : updated
    notifyAddedMentions(req.user!.id, saved, note.body, saved.body)
    if (responder) retractResponder(updated.id, responder)
    return saved
  }, 'progress'))
dataRouter.delete('/progress-notes/:id', (req, res) =>
  run(res, () => {
    const note = getProgressNote(req.params.id, req.user!.id)
    if (!note) throw new Error('進捗ログが見つかりません')
    if (note.user_id !== req.user!.id) {
      throw new Error('この進捗ログを削除する権限がありません')
    }
    refreshNoticeReaders('progress_note_id = ?', [note.id], () => deleteProgressNote(req.params.id, req.user!.id))
  }, 'progress'))

// ─── Progress comments/reactions ──────────────────────────────
dataRouter.post('/progress-notes/:id/comments', (req, res) =>
  run(res, () => {
    const note = getProgressNote(req.params.id, req.user!.id)
    const parentComment = req.body.parentCommentId
      ? getProgressNoteComment(req.body.parentCommentId)
      : undefined
    const created = getDb().transaction(()=>{
      const actor=req.user!.id
      const {requestId}=req.body
      // 送り直しなら、解決まで前の1回で済んでいる
      const posted=typeof requestId==='string' && getProgressNoteComment(requestId)
      if(req.body.resolve && !posted && !note?.needs_discussion)throw new Error('相談はすでに解決済みです')
      const result=createProgressNoteCommentWithId(req.params.id, actor, req.body.body, req.body.parentCommentId, requestId)
      if(req.body.resolve && result.inserted)result.note=setProgressNoteNeedsDiscussion(req.params.id,false,actor)
      return result
    })()
    if (note && created.inserted) notifyProgress(req.user!.id, note, req.body.body, { commentId: created.commentId, parent: parentComment })
    return created.note
  }, 'progress'))
dataRouter.put('/progress-note-comments/:id', (req, res) =>
  run(res, () => {
    const comment = getProgressNoteComment(req.params.id)
    if (!comment) throw new Error('コメントが見つかりません')
    if (comment.user_id !== req.user!.id) {
      throw new Error('このコメントを編集する権限がありません')
    }
    const updated = refreshNoticeReaders('progress_comment_id = ?', [comment.id], () => updateProgressNoteComment(req.params.id, req.body.body, req.user!.id))
    notifyAddedMentions(req.user!.id, updated, comment.body, req.body.body.trim(),
      { commentId: comment.id, parent: comment.parent_comment_id ? getProgressNoteComment(comment.parent_comment_id) : undefined })
    return updated
  }, 'progress'))
dataRouter.delete('/progress-note-comments/:id', (req, res) =>
  run(res, () => {
    const comment = getProgressNoteComment(req.params.id)
    if (!comment) throw new Error('コメントが見つかりません')
    if (comment.user_id !== req.user!.id) {
      throw new Error('このコメントを削除する権限がありません')
    }
    // 返信を消すと、その下の返信の通知も消える
    return refreshNoticeReaders('progress_comment_id IS NOT NULL AND progress_note_id = (SELECT note_id FROM ProgressNoteComments WHERE id = ?)', [comment.id],
      () => deleteProgressNoteComment(req.params.id, req.user!.id))
  }, 'progress'))
dataRouter.post('/progress-notes/:id/reactions', (req, res) =>
  run(res, () => {
    const updated = toggleProgressNoteReaction(req.params.id, req.user!.id, req.body.emoji)
    const emoji = String(req.body.emoji).trim()
    if (updated.reactions.find((reaction) => reaction.emoji === emoji)?.reacted_by_me) notifyProgressReaction(req.user!.id, updated, emoji)
    else withdrawReaction(req.user!.id, { noteId: updated.id }, emoji)
    return updated
  }, 'progress'))
dataRouter.post('/progress-note-comments/:id/reactions', (req, res) =>
  run(res, () => {
    const updated = toggleProgressNoteCommentReaction(req.params.id, req.user!.id, req.body.emoji)
    const comment = findCommentInTree(updated.comments, req.params.id)
    const emoji = String(req.body.emoji).trim()
    if (comment?.reactions.find((reaction) => reaction.emoji === emoji)?.reacted_by_me) notifyCommentReaction(req.user!.id, updated, comment, emoji)
    else withdrawReaction(req.user!.id, { commentId: req.params.id }, emoji)
    return updated
  }, 'progress'))

// ─── つぶやき（タスクに付かない投稿。進捗タブだけに出し、報告・集計には入れない） ──
/** 通知に出す、つぶやきの冒頭 */
const tweetExcerpt = (body: string): string => oneLine(body, QUOTE_LENGTH)

const tweetRow = (id: string): { user_id: string | null; body: string; parent_id: string | null } | undefined =>
  getDb().prepare('SELECT user_id, body, parent_id FROM Tweets WHERE id = ?').get(id) as { user_id: string | null; body: string; parent_id: string | null } | undefined

/** 返信先の人・元のつぶやきの人・「@名前」で呼ばれた人に知らせる。新しいつぶやきは、受け取ると選んだ人だけに届く */
function tweetNotices(tweetId: string, threadId: string, parentId: string | null): Notice[] {
  const written = tweetRow(tweetId)?.body ?? ''
  const parent = parentId && parentId !== threadId ? tweetRow(parentId) : undefined
  const thread = parentId ? tweetRow(threadId) : undefined
  return [
    { userId: parent?.user_id, type: 'progress_reply', title: '返信に返信がありました', body: `「${tweetExcerpt(parent?.body ?? '')}」に返信がありました` },
    { userId: thread?.user_id, type: 'progress_reply', title: 'つぶやきに返信がありました', body: `「${tweetExcerpt(thread?.body ?? '')}」に返信がありました` },
    ...mentionNotices(written, 'つぶやきでメンションされました', `「${tweetExcerpt(written)}」であなたがメンションされました`),
    ...(parentId ? [] : listUsers().filter((user) => user.is_active)
      .map((user) => ({ userId: user.id, type: 'tweet' as const, title: '新しいつぶやき', body: `「${tweetExcerpt(written)}」` })))
  ]
}

dataRouter.get('/tweets', (req, res) =>
  run(res, () => tweetTimeline(getDb(), String(req.query.from ?? ''), String(req.query.to ?? ''), req.user!.id)))
dataRouter.get('/tweets/:id', (req, res) =>
  run(res, () => getTweet(getDb(), req.params.id, req.user!.id)))
dataRouter.post('/tweets', (req, res) =>
  run(res, () => {
    const parentId: string | null = req.body.parentId ?? null
    const { tweet, notified } = getDb().transaction(() => {
      const created = createTweet(getDb(), req.body.body, parentId, req.user!.id, req.body.requestId)
      return { tweet: created.tweet, notified: created.inserted ? sendNotices(req.user!.id, { tweetId: created.id }, tweetNotices(created.id, created.tweet.id, parentId)) : [] }
    })()
    notifyUnreadChanged(notified)
    return tweet
  }, 'progress'))
dataRouter.put('/tweets/:id', (req, res) =>
  run(res, () => {
    const before = tweetRow(req.params.id)
    const updated = refreshNoticeReaders('tweet_id = ?', [req.params.id], () => updateTweet(getDb(), req.params.id, req.body.body, req.user!.id))
    const written = req.body.body.trim()
    const gone = withdrawMentions({ tweetId: req.params.id }, before?.body ?? '', written, null)
    notifyUnreadChanged(new Set([
      ...gone,
      ...sendNotices(req.user!.id, { tweetId: req.params.id },
        mentionNotices(written, 'つぶやきでメンションされました', `「${tweetExcerpt(written)}」であなたがメンションされました`, before?.body)),
      ...sendNotices(req.user!.id, { tweetId: req.params.id }, otherReasons({ tweetId: req.params.id }, gone, tweetNotices(req.params.id, updated.id, before?.parent_id ?? null)))
    ]))
    return updated
  }, 'progress'))
dataRouter.delete('/tweets/:id', (req, res) =>
  run(res, () => refreshNoticeReaders('tweet_id IN (SELECT id FROM Tweets WHERE thread_id = (SELECT thread_id FROM Tweets WHERE id = ?))', [req.params.id],
    () => deleteTweet(getDb(), req.params.id, req.user!.id)), 'progress'))
// 書く場所を間違えた投稿を移す。届いている知らせは行き先と文を合わせるだけで、同じ投稿を2回知らせない
dataRouter.post('/tweets/:id/move', (req, res) =>
  run(res, () => {
    const db = getDb()
    const viewer = req.user!
    const { id } = req.params
    const todoId: unknown = req.body.todoId
    requireTodoAccess(viewer, todoId, true)
    const todo = getTodoById(todoId as string)!
    const personal = isPersonalTodo(todo.id)
    // 自分だけのタスクには、ほかの人が書いたものを入れない（本人が読めなくなる）
    if (personal && db.prepare(`SELECT 1 FROM Tweets WHERE thread_id = @id AND user_id IS NOT @viewer
      UNION ALL SELECT 1 FROM TweetReactions r JOIN Tweets w ON w.id = r.tweet_id WHERE w.thread_id = @id AND r.user_id IS NOT @viewer`).get({ id, viewer: viewer.id })) {
      throw new Error('ほかの人の返信やリアクションがあるつぶやきは、自分だけのタスクに移せません')
    }
    const { note, readers } = db.transaction(() => {
      let moved: string[] = []
      moveTweetToNote(db, id, todo.id, viewer.id, { beforeRemove: () => { moved = moveNoticesToNote(id, todo, personal ? viewer.id : null) } })
      const note = getProgressNote(id, viewer.id)!
      // タスクの更新を待っている人には、この投稿の知らせがまだ何もないときだけ知らせる
      const told = new Set(moved)
      const added = sendNotices(viewer.id, { todoId: todo.id, progressNoteId: id }, subscriberNotices(note).filter((notice) => !told.has(notice.userId!)))
      return { note, readers: new Set([...moved, ...added]) }
    })()
    notifyUnreadChanged(readers)
    return note
  }, 'progress'))
dataRouter.post('/progress-notes/:id/move', (req, res) =>
  run(res, () => {
    const db = getDb()
    const { id } = req.params
    const note = getProgressNote(id)
    const { tweet, readers } = db.transaction(() => {
      const personal = Boolean(note && isPersonalTodo(note.todo_id))
      let moved: string[] = []
      moveNoteToTweet(db, id, req.user!.id, { beforeRemove: () => { moved = moveNoticesToTweet(id) } })
      const tweet = getTweet(db, id, req.user!.id)!
      // 自分だけのタスクの「@名前」はまだ誰にも知らせていないので、チームに見えるようになったここで知らせる
      const added = personal ? sendNotices(req.user!.id, { tweetId: id }, mentionNotices(tweet.body, 'つぶやきでメンションされました', `「${tweetExcerpt(tweet.body)}」であなたがメンションされました`)) : []
      return { tweet, readers: new Set([...moved, ...added]) }
    })()
    notifyUnreadChanged(readers)
    return tweet
  }, 'progress'))
/** 消した投稿・返信を、消した本人が元に戻す。届いていた知らせも同じ行で戻し、新しくは知らせない */
dataRouter.post('/posts/:id/restore', (req, res) =>
  run(res, () => {
    const db = getDb()
    const { id } = req.params
    const todoId = deletedPostTodo(db, id)
    try {
      if (todoId) requireTodoAccess(req.user!, todoId, true)
    } catch (error) {
      if (error instanceof TodoAccessError && error.status === 404) return { gone: POST_TASK_GONE }
      throw error
    }
    const onlyFor = todoId ? db.prepare('SELECT personal_owner_id FROM Todos WHERE id = ?').pluck().get(todoId) as string | null : null
    const { gone, readers } = restorePostIn(db, id, req.user!.id, onlyFor)
    if (gone) return { gone }
    notifyUnreadChanged(readers)
    const root = postRoot(db, id)!
    return 'noteId' in root ? { note: getProgressNote(root.noteId, req.user!.id) } : { tweet: getTweet(db, root.tweetId, req.user!.id) }
  }, (result) => result.gone ? [] : 'progress'))
dataRouter.post('/tweets/:id/reactions', (req, res) =>
  run(res, () => {
    const { tweet, added } = toggleTweetReaction(getDb(), req.params.id, req.body.emoji, req.user!.id)
    const target = tweetRow(req.params.id)
    if (added && target?.user_id) {
      const word = reactionWord(String(req.body.emoji).trim())
      const notification = createNotification({
        userId: target.user_id, type: 'progress_reaction', actorUserId: req.user!.id, tweetId: req.params.id,
        title: `${req.params.id === tweet.id ? 'つぶやき' : '返信'}に${word}がありました`, body: `「${tweetExcerpt(target.body)}」に${word}がありました`
      })
      if (notification) notifyUnreadChanged([target.user_id])
    } else if (!added) withdrawReaction(req.user!.id, { tweetId: req.params.id }, String(req.body.emoji).trim())
    return tweet
  }, 'progress'))

// 過去の記録を文で探す（Ctrl+K）
dataRouter.get('/records/search', (req, res) =>
  run(res, () => searchRecords(getDb(), { query: String(req.query.q ?? ''), limit: Number(req.query.limit ?? 8), hidePersonal: req.query.hidePersonal === '1' }, req.user!.id)))

// ─── 定例の記録（全員で1つ。メモはだれでも読み書きできる） ─────────────────────
dataRouter.get('/meetings', (_req, res) => run(res, () => listMeetings()))
dataRouter.get('/meetings/overview', (_req, res) => run(res, () => getMeetingOverview()))
dataRouter.get('/meetings/:id', (req, res) => run(res, () => getMeeting(req.params.id)))
dataRouter.post('/meetings', (req, res) => run(res, () => startMeeting(req.user!), 'meeting'))
dataRouter.put('/meetings/:id/note', (req, res) =>
  run(res, () => {
    const { changed, ...result } = saveMeetingNote(req.user!, req.params.id, req.body)
    if (changed) broadcastDataChanged('meeting')
    return result
  }))
dataRouter.post('/meetings/:id/todos', (req, res) => run(res, () => addMeetingTodo(req.user!, req.params.id, req.body), 'meeting'))
dataRouter.post('/meetings/:id/finish', (req, res) => run(res, () => finishMeeting(req.user!, req.params.id, req.body.keep !== false), 'meeting'))
dataRouter.delete('/meetings/:id', (req, res) => run(res, () => deleteMeeting(req.user!, req.params.id), 'meeting'))

// ─── Progress digest (team activity or the signed-in user's personal report) ──
dataRouter.get('/progress-digest', (req, res) => {
  const scope = req.query.personalTaskScope
  if (scope === 'team' && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'チーム全体の「自分だけ」タスクを集計できるのは管理者だけです' })
    return
  }
  run(res, () => {
    const from = String(req.query.from ?? '')
    const to = String(req.query.to ?? '')
    const rawIds = req.query.userIds
    const userIds =
      typeof rawIds === 'string' && rawIds.length > 0 ? rawIds.split(',').filter(Boolean) : undefined
    const includePrivate = req.query.includePrivate !== 'false'
    const personalTasks = scope === 'own' ? { kind: 'own' as const, userId: req.user!.id }
      : scope === 'team' ? { kind: 'team' as const } : undefined
    return getProgressDigest(from, to, userIds, includePrivate, personalTasks)
  })
})

// ─── 休業日・行事（見るのは全員、登録・変更・削除は管理者） ───
dataRouter.get('/company-days', (_req, res) => run(res, () => listCompanyDays(getDb())))
dataRouter.post('/company-days', requireAdmin, (req, res) =>
  run(res, () => saveCompanyDay(getDb(), { ...req.body, id: undefined }), 'calendar'))
dataRouter.put('/company-days/:id', requireAdmin, (req, res) =>
  run(res, () => saveCompanyDay(getDb(), { ...req.body, id: req.params.id }), 'calendar'))
dataRouter.delete('/company-days/:id', requireAdmin, (req, res) =>
  run(res, () => deleteCompanyDay(getDb(), req.params.id), 'calendar'))

// ─── Backup (admin) ───────────────────────────────────────────
// 今の DB のスナップショットをダウンロードする。一時ファイルに書き出してから送り、送り終えたら消す
dataRouter.get('/admin/backup', requireAdmin, async (_req, res) => {
  const file = path.join(os.tmpdir(), `hakobi-download-${crypto.randomUUID()}.db`)
  try {
    await writeSnapshot(file)
  } catch (error) {
    fs.rmSync(file, { force: true })
    console.error('[backup] バックアップを作れませんでした', error)
    res.status(500).json({ error: 'バックアップを作れませんでした' })
    return
  }
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  res.download(file, `hakobi-backup-${stamp}.db`, () => {
    fs.rmSync(file, { force: true })
  })
})
dataRouter.get('/admin/backup/info', requireAdmin, (_req, res) => run(res, () => getBackupInfo()))

// ─── Desktop DB import (admin) ────────────────────────────────
// Body is the raw bytes of a desktop todo.db. Written to a temp file because
// better-sqlite3 only opens databases from a path.
dataRouter.post(
  '/import/desktop-db',
  requireAdmin,
  raw({ type: () => true, limit: '500mb' }),
  (req, res) => {
    try {
      const targetUserId = String(req.query.userId ?? '')
      const dryRun = req.query.dryRun === '1'
      if (!targetUserId || !getUserById(targetUserId)) {
        throw new Error('取り込み先のユーザーが見つかりません')
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new Error('ファイルが空か、読み込めませんでした')
      }

      const tmpPath = path.join(os.tmpdir(), `desktop-import-${crypto.randomUUID()}.db`)
      fs.writeFileSync(tmpPath, req.body)
      try {
        const result = importDesktopDb({
          webDb: getDb(),
          sourceDbPath: tmpPath,
          targetUserId,
          dryRun
        })
        if (!dryRun) {
          broadcastDataChanged('category')
          broadcastDataChanged('todo')
          broadcastDataChanged('subtask')
          broadcastDataChanged('plan')
          broadcastDataChanged('progress')
        }
        res.json(result)
      } finally {
        try { fs.unlinkSync(tmpPath) } catch { /* 一時ファイルの削除失敗は無視 */ }
      }
    } catch (e) {
      res.status(e instanceof TodoAccessError ? e.status : 400).json({ error: e instanceof Error ? e.message : 'エラーが発生しました' })
    }
  }
)

// ─── Team dashboard ───────────────────────────────────────────
dataRouter.get('/team', (req, res) => run(res, () => getTeamDashboard(req.query.includePrivate !== 'false')))
