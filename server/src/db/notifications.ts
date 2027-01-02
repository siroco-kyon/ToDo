import crypto from 'crypto'
import { getDb } from './connection'
import { isPersonalTodo } from './todo-access'
import { getSetting } from './settings'
import { recurrenceOffDays } from '../shared/recurrence-copy'
import { takeDueReminders } from '../shared/reminders'
import type { NotificationLevel, NotificationType, UserNotification } from './types'

export interface CreateNotificationInput {
  userId: string
  type: NotificationType
  actorUserId?: string | null
  todoId?: string | null
  progressNoteId?: string | null
  progressCommentId?: string | null
  /** つぶやき、またはつぶやきへの返信 */
  tweetId?: string | null
  /** 終わったタスク（先行・頼んだタスク）。完了を取り消したら、まだ読んでいない知らせを消す */
  causeTodoId?: string | null
  title: string
  body: string
}

/** 選んでいない人の受け取り方。リアクションは数が多いので一覧だけ、新しいつぶやきは選んだ人だけに知らせる */
const DEFAULT_LEVELS: Record<NotificationType, NotificationLevel> = {
  task_assigned: 'popup', mention: 'popup', progress_reply: 'popup', progress_reaction: 'list', task_due: 'popup', report_reminder: 'popup', tweet: 'off',
  task_ready: 'list', request_done: 'list', reminder: 'popup'
}

export function getNotificationLevels(userId: string): Record<NotificationType, NotificationLevel> {
  const rows = getDb().prepare('SELECT type, enabled, popup FROM NotificationPreferences WHERE user_id = ?')
    .all(userId) as Array<{ type: NotificationType; enabled: number; popup: number }>
  const levels = { ...DEFAULT_LEVELS }
  for (const row of rows) if (row.type in levels) levels[row.type] = !row.enabled ? 'off' : row.popup ? 'popup' : 'list'
  return levels
}

export function setNotificationLevel(userId: string, type: string, level: string): void {
  if (!(type in DEFAULT_LEVELS)) throw new Error('通知種別が不正です')
  if (level !== 'off' && level !== 'list' && level !== 'popup') throw new Error('通知の受け取り方が不正です')
  getDb().prepare(
    `INSERT INTO NotificationPreferences (user_id, type, enabled, popup) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, type) DO UPDATE SET enabled = excluded.enabled, popup = excluded.popup`
  ).run(userId, type, level === 'off' ? 0 : 1, level === 'popup' ? 1 : 0)
}

// 投稿の文は、通知を作ったときのものではなく、読むたびに元の投稿から取る（直した文は直したあとで出し、消えた投稿の文は残さない）。
// ほかの人の「自分だけ」のタスクの投稿は、通知が残っていても文を取らない。管理者にも、通知では出さない
const NOTIFICATION_SELECT = `
  SELECT n.*,
         actor.display_name AS actor_name,
         actor.color AS actor_color,
         t.title AS todo_title,
         CASE
           WHEN n.tweet_id IS NOT NULL THEN tweet.body
           WHEN t.id IS NULL OR (t.personal_owner_id IS NOT NULL AND t.personal_owner_id <> n.user_id) THEN NULL
           WHEN n.progress_comment_id IS NOT NULL THEN (SELECT c.body FROM ProgressNoteComments c JOIN ProgressNotes p ON p.id = c.note_id
             WHERE c.id = n.progress_comment_id AND p.todo_id = n.todo_id)
           ELSE (SELECT p.body FROM ProgressNotes p WHERE p.id = n.progress_note_id AND p.todo_id = n.todo_id)
         END AS written,
         CASE WHEN n.title LIKE '返信に返信%' THEN parent.body ELSE thread.body END AS replied_to
  FROM Notifications n
  LEFT JOIN Users actor ON n.actor_user_id = actor.id
  LEFT JOIN Todos t ON n.todo_id = t.id
  LEFT JOIN Tweets tweet ON n.tweet_id = tweet.id
  LEFT JOIN Tweets parent ON parent.id = tweet.parent_id
  LEFT JOIN Tweets thread ON thread.id = tweet.thread_id
`

type NotificationRow = Omit<UserNotification, 'popup' | 'excerpt'> & { written: string | null; replied_to: string | null }

/** 書かれた文を出す種類。リアクションと期限などは、文がなくても用件が分かる */
const EXCERPT_TYPES: ReadonlySet<NotificationType> = new Set(['mention', 'progress_reply', 'tweet'])
/** 画面では2行で切る。それより少し長く返す */
const EXCERPT_LENGTH = 160
/** つぶやきの通知の本文に「」で入れる、つぶやきの冒頭 */
export const QUOTE_LENGTH = 30

/** 改行を空白にして、冒頭だけを残す */
export function oneLine(text: string, length: number): string {
  const letters = Array.from(text.replace(/\s+/g, ' ').trim())
  return letters.length > length ? `${letters.slice(0, length).join('')}…` : letters.join('')
}

function toNotification({ written, replied_to: repliedTo, ...row }: NotificationRow, levels: Record<NotificationType, NotificationLevel>): UserNotification {
  // つぶやきの通知の本文は「元の文」であなたが… の形で残っているので、「」の中を今の文に置き換える
  const quoted = row.type === 'progress_reply' ? repliedTo : written
  return {
    ...row,
    body: row.tweet_id ? (quoted ? row.body.replace(/^「[\s\S]*」/, () => `「${oneLine(quoted, QUOTE_LENGTH)}」`) : row.title) : row.body,
    excerpt: EXCERPT_TYPES.has(row.type) && written ? oneLine(written, EXCERPT_LENGTH) : null,
    popup: levels[row.type] === 'popup'
  }
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 50
  return Math.min(100, Math.max(1, Math.floor(limit)))
}

function getNotificationForUser(userId: string, id: string): UserNotification | undefined {
  const row = getDb()
    .prepare(`${NOTIFICATION_SELECT} WHERE n.user_id = ? AND n.id = ?`)
    .get(userId, id) as NotificationRow | undefined
  return row && toNotification(row, getNotificationLevels(userId))
}

function localDateKey(offsetDays = 0, base = new Date()): string {
  const date = new Date(base)
  date.setDate(date.getDate() + offsetDays)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localDayStartIso(base = new Date()): string {
  const date = new Date(base)
  date.setHours(0, 0, 0, 0)
  return date.toISOString()
}

/** 定例の曜日（0=日〜6=土）の設定のキー。管理者が設定画面で選ぶ。空なら報告のリマインドを出さない */
export const REPORT_MEETING_WEEKDAY_SETTING = 'reportMeetingWeekday'
/** 定例の前日の、この時刻（サーバーの時計の時）を過ぎたらリマインドを出す */
export const REPORT_REMINDER_HOUR = 17
/** 今日を含むこの日数のあいだ、進捗ログもメモの更新もない担当タスクを「報告がまだ」とする */
export const REPORT_REMINDER_LOOKBACK_DAYS = 7

/**
 * 報告がまだの担当タスク。直近7日に、担当（主・副）の進捗ログもメモの更新もない、進行中・開始日を過ぎた未着手のタスク
 * （保留中・完了・ToDoリスト・まだ始まらないタスク・今日から始めるタスクは除く）。報告のリマインドと「メンバー」の「報告なし」で使う。
 * 報告タブの「報告なし」（ReportView.tsx の buildRow）と同じ条件にする（報告タブは期間を選べる点だけが違う）
 */
export function listUnreportedTodos(userId: string, now = new Date(), includePrivate = true): Array<{ id: string; title: string }> {
  // 報告タブの「直近7日」と同じく、今日を含む7日（6日前の0時から）で数える
  const since = new Date(now)
  since.setHours(0, 0, 0, 0)
  since.setDate(since.getDate() - (REPORT_REMINDER_LOOKBACK_DAYS - 1))
  const sinceIso = since.toISOString()
  const privateClause = includePrivate ? '' : 'AND COALESCE(c.is_private, 0) = 0'
  return getDb().prepare(
    `SELECT t.id, t.title FROM Todos t LEFT JOIN Categories c ON t.category_id = c.id
     WHERE t.personal_owner_id IS NULL AND t.legacy_excluded = 0 AND t.assignee_id = ? AND t.status IN ('not_started', 'active') AND COALESCE(t.list_mode, 0) = 0
       AND (t.status = 'active' OR (t.start_date IS NOT NULL AND substr(t.start_date, 1, 10) < ?))
       AND NOT EXISTS (
         SELECT 1 FROM ProgressNotes n WHERE n.todo_id = t.id AND n.created_at >= ?
           AND (n.user_id = t.assignee_id OR n.user_id IN (SELECT ca.user_id FROM TodoCoAssignees ca WHERE ca.todo_id = t.id))
       )
       AND NOT EXISTS (SELECT 1 FROM TodoChangeLogs l WHERE l.todo_id = t.id AND l.field = 'memo' AND l.created_at >= ?)
       ${privateClause}
     ORDER BY t.due_date IS NULL, t.due_date, t.title`
  ).all(userId, localDateKey(0, now), sinceIso, sinceIso) as Array<{ id: string; title: string }>
}

/**
 * 報告のリマインド。定例の前日の17時を過ぎたら（定例の日が祝日・休業日なら出さない）、直近7日に進捗ログもメモの更新もない担当タスク
 * （未着手・進行中。保留中・完了・ToDoリスト・まだ始まらないタスクは除く）がある人に1日1回知らせる
 */
export function ensureReportReminder(userId: string, now = new Date()): UserNotification | null {
  const setting = getSetting(REPORT_MEETING_WEEKDAY_SETTING)
  if (setting == null || !/^[0-6]$/.test(setting)) return null
  const reminderWeekday = (Number(setting) + 6) % 7
  if (now.getDay() !== reminderWeekday || now.getHours() < REPORT_REMINDER_HOUR) return null

  const db = getDb()
  const sent = db.prepare("SELECT 1 FROM Notifications WHERE user_id = ? AND type = 'report_reminder' AND created_at >= ? LIMIT 1")
    .get(userId, localDayStartIso(now))
  if (sent) return null

  const meeting = localDateKey(1, now)
  if (recurrenceOffDays(db).has(meeting)) return null

  const rows = listUnreportedTodos(userId, now)
  if (rows.length === 0) return null

  return createNotification({
    userId,
    type: 'report_reminder',
    // 次の日や、休み明けに読んでも日がずれないように、日付で書く
    title: `${shortDate(meeting)}（${'日月火水木金土'[Number(setting)]}）は定例です`,
    body: `報告がまだのタスクが${rows.length}件あります（「${rows[0].title}」${rows.length > 1 ? 'ほか' : ''}）`
  })
}

/** 有効なメンバー全員の報告のリマインドを確かめ、出した人の ID を返す（サーバーの1分ごとの点検から呼ぶ） */
export function runReportReminders(now = new Date()): string[] {
  const userIds = (getDb().prepare('SELECT id FROM Users WHERE is_active = 1').all() as Array<{ id: string }>).map((row) => row.id)
  return userIds.filter((userId) => ensureReportReminder(userId, now) != null)
}

/** 「あとで知らせる」の時刻になった分を通知にし、出した人の ID を返す（サーバーの1分ごとの点検と、起動したときに呼ぶ） */
export function runReminders(now = new Date()): string[] {
  const db = getDb()
  const mayRead = db.prepare('SELECT 1 FROM Todos t, Users u WHERE t.id = ? AND u.id = ? AND u.is_active = 1 AND (t.personal_owner_id IS NULL OR t.personal_owner_id = u.id)')
  return [...new Set(takeDueReminders(db, now)
    .filter((row) => mayRead.get(row.todo_id, row.user_id))
    // 受け取らない人でも、詳細に出している予定が消えたことは知らせる
    .map((row) => {
      createNotification({ userId: row.user_id, type: 'reminder', todoId: row.todo_id, title: '知らせる時刻になりました', body: `「${row.title}」` })
      return row.user_id
    }))]
}

/** 画面と同じ「10/22」の書き方 */
function shortDate(dateKey: string): string {
  const [, month, day] = dateKey.slice(0, 10).split('-').map(Number)
  return `${month}/${day}`
}

/** 期限の通知の見出しと本文（今の期限で書く） */
function dueNotificationText(title: string, dueDate: string, today: string): { title: string; body: string } {
  return {
    title: dueDate.slice(0, 10) < today ? '期限を過ぎたタスクがあります' : '期限が近いタスクがあります',
    body: `「${title}」の期限は${shortDate(dueDate)}です`
  }
}

function ensureDueNotifications(userId: string): void {
  const db = getDb()
  const today = localDateKey()
  const rows = db.prepare(
    `SELECT DISTINCT t.id, t.title, t.due_date
     FROM Todos t LEFT JOIN TodoCoAssignees ca ON ca.todo_id = t.id
     WHERE t.status NOT IN ('done', 'archived') AND t.due_date IS NOT NULL
       AND t.due_date <= ? AND (t.assignee_id = ? OR ca.user_id = ?)`
  ).all(localDateKey(3), userId, userId) as Array<{ id: string; title: string; due_date: string }>
  const current = new Map(rows.map((row) => [row.id, row]))

  // まだ読んでいない期限の通知を、今のタスクに合わせる。完了した・期限を延ばした・担当を外れたタスクの通知は既読にし、
  // 期限や名前が変わっただけなら今の内容に書き直す（古い期限のまま知らせ続けないように）
  const unread = db.prepare(
    "SELECT id, todo_id, title, body FROM Notifications WHERE user_id = ? AND type = 'task_due' AND read_at IS NULL"
  ).all(userId) as Array<{ id: string; todo_id: string | null; title: string; body: string }>
  const markRead = db.prepare('UPDATE Notifications SET read_at = ? WHERE id = ?')
  const rewrite = db.prepare('UPDATE Notifications SET title = ?, body = ? WHERE id = ?')
  const now = new Date().toISOString()
  for (const notification of unread) {
    const todo = notification.todo_id ? current.get(notification.todo_id) : undefined
    if (!todo) {
      markRead.run(now, notification.id)
      continue
    }
    const text = dueNotificationText(todo.title, todo.due_date, today)
    if (text.title !== notification.title || text.body !== notification.body) rewrite.run(text.title, text.body, notification.id)
  }

  const exists = db.prepare("SELECT 1 FROM Notifications WHERE user_id = ? AND type = 'task_due' AND todo_id = ? AND created_at >= ? LIMIT 1")
  // 同じタスクの前の日の期限の通知は、今日の分を出すときに既読にする（毎日1件ずつ増えて、未読が同じタスクで埋まっていた）
  const supersede = db.prepare("UPDATE Notifications SET read_at = ? WHERE user_id = ? AND type = 'task_due' AND todo_id = ? AND read_at IS NULL AND created_at < ?")
  for (const row of rows) {
    if (exists.get(userId, row.id, localDayStartIso())) continue
    supersede.run(now, userId, row.id, localDayStartIso())
    createNotification({ userId, type: 'task_due', todoId: row.id, ...dueNotificationText(row.title, row.due_date, today) })
  }
}

export function listNotifications(userId: string, limit = 50): UserNotification[] {
  ensureDueNotifications(userId)
  ensureReportReminder(userId)
  const db = getDb()
  const unread = db
    .prepare(`${NOTIFICATION_SELECT} WHERE n.user_id = ? AND n.read_at IS NULL ORDER BY n.created_at DESC`)
    .all(userId) as NotificationRow[]
  const recent = db
    .prepare(`${NOTIFICATION_SELECT} WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT ?`)
    .all(userId, clampLimit(limit)) as NotificationRow[]
  const levels = getNotificationLevels(userId)
  return Array.from(new Map([...unread, ...recent].map((notification) => [notification.id, toNotification(notification, levels)])).values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

export function countUnreadNotifications(userId: string): number {
  ensureDueNotifications(userId)
  ensureReportReminder(userId)
  return (
    getDb()
      .prepare('SELECT COUNT(*) AS count FROM Notifications WHERE user_id = ? AND read_at IS NULL')
      .get(userId) as { count: number }
  ).count
}

/** only を渡すと、この種類をその受け取り方にしている人にだけ作る */
export function createNotification(input: CreateNotificationInput, only?: NotificationLevel): UserNotification | null {
  if (!input.userId || input.userId === input.actorUserId) return null
  if (input.todoId && isPersonalTodo(input.todoId) && input.type !== 'task_due' && input.type !== 'reminder') return null
  const level = getNotificationLevels(input.userId)[input.type]
  if (level === 'off' || (only && level !== only)) return null

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  getDb()
    .prepare(
      `INSERT INTO Notifications (
        id, user_id, type, actor_user_id, todo_id, progress_note_id,
        progress_comment_id, tweet_id, cause_todo_id, title, body, created_at, read_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    )
    .run(
      id,
      input.userId,
      input.type,
      input.actorUserId ?? null,
      input.todoId ?? null,
      input.progressNoteId ?? null,
      input.progressCommentId ?? null,
      input.tweetId ?? null,
      input.causeTodoId ?? null,
      input.title,
      input.body,
      now
    )

  return getNotificationForUser(input.userId, id) ?? null
}

/** 更新通知をオンにしたタスクの投稿の知らせ */
export const SUBSCRIBED_TITLE = '購読中のタスクに更新があります'

const MOVE_NOTICE = `UPDATE Notifications SET title = @title, body = @body, todo_id = @todoId,
  progress_note_id = @noteId, progress_comment_id = @commentId, tweet_id = @tweetId WHERE id = @id`

/**
 * つぶやきを進捗ログに移したとき、届いている知らせの行き先と文を合わせる（新しくは出さず、読んだ印もそのまま）。
 * onlyFor を渡すと、ほかの人の分は消す（自分だけのタスクに移して、読めなくなったとき）。受け取っていた人の ID を返す
 */
export function moveNoticesToNote(id: string, todo: { id: string; title: string }, onlyFor: string | null): string[] {
  const db = getDb()
  const rows = db.prepare('SELECT id, user_id, type, title, tweet_id FROM Notifications WHERE tweet_id IN (SELECT id FROM Tweets WHERE thread_id = ?)')
    .all(id) as Array<Pick<UserNotification, 'id' | 'user_id' | 'type' | 'title' | 'tweet_id'>>
  const update = db.prepare(MOVE_NOTICE)
  const remove = db.prepare('DELETE FROM Notifications WHERE id = ?')
  for (const row of rows) {
    if (onlyFor && row.user_id !== onlyFor) {
      remove.run(row.id)
      continue
    }
    const title = row.title.replace(/^つぶやき/, '進捗')
    const body = row.type === 'tweet' ? 'の進捗ログに移されました'
      : row.title === SUBSCRIBED_TITLE ? 'に進捗が追加されました'
        : row.type === 'mention' ? 'の進捗であなたがメンションされました' : `の${title}`
    update.run({ id: row.id, title, body: `「${todo.title}」${body}`, todoId: todo.id, noteId: id, commentId: row.tweet_id === id ? null : row.tweet_id, tweetId: null })
  }
  return [...new Set(rows.map((row) => row.user_id))]
}

/** 進捗ログをつぶやきに移したとき、届いている知らせの行き先と文を合わせる。「」の中は、一覧で返すときに元の文から入れる */
export function moveNoticesToTweet(id: string): string[] {
  const db = getDb()
  const rows = db.prepare('SELECT id, user_id, type, title, progress_comment_id FROM Notifications WHERE progress_note_id = ?')
    .all(id) as Array<Pick<UserNotification, 'id' | 'user_id' | 'type' | 'title' | 'progress_comment_id'>>
  const update = db.prepare(MOVE_NOTICE)
  for (const row of rows) {
    const title = row.title.replace(/^進捗/, 'つぶやき')
    const body = row.type === 'tweet' ? '' : row.title === SUBSCRIBED_TITLE ? 'はつぶやきに移されました'
      : row.type === 'mention' ? 'であなたがメンションされました' : title.replace(/^(つぶやき|返信)/, '')
    update.run({ id: row.id, title, body: `「…」${body}`, todoId: null, noteId: null, commentId: null, tweetId: row.progress_comment_id ?? id })
  }
  return [...new Set(rows.map((row) => row.user_id))]
}

/** 投稿・返信・つぶやきの1件に届いた知らせの探し方 */
export type PostRef = { noteId: string } | { commentId: string } | { tweetId: string }

const postWhere = (post: PostRef): [string, string] => 'tweetId' in post ? ['tweet_id = ?', post.tweetId] : 'commentId' in post ? ['progress_comment_id = ?', post.commentId]
  : ['progress_note_id = ? AND progress_comment_id IS NULL', post.noteId]

/** この1件の返信・更新・新しいつぶやきの知らせが、もう届いている人（読んだ分も含む） */
export function toldOfPost(post: PostRef): Set<string> {
  const [where, id] = postWhere(post)
  return new Set(getDb().prepare(`SELECT user_id FROM Notifications WHERE type IN ('progress_reply', 'tweet') AND ${where}`).pluck().all(id) as string[])
}

/** まだ読んでいないリアクション・メンションの知らせのうち、keep が false を返したものを消す。消えた人の ID を返す */
export function withdrawPostNotices(post: PostRef, type: 'progress_reaction' | 'mention', keep: (row: Pick<UserNotification, 'user_id' | 'actor_user_id' | 'title'>) => boolean): string[] {
  const db = getDb()
  const [where, id] = postWhere(post)
  const rows = (db.prepare(`SELECT id, user_id, actor_user_id, title FROM Notifications WHERE read_at IS NULL AND type = ? AND ${where}`)
    .all(type, id) as Array<Pick<UserNotification, 'id' | 'user_id' | 'actor_user_id' | 'title'>>).filter((row) => !keep(row))
  const remove = db.prepare('DELETE FROM Notifications WHERE id = ?')
  for (const row of rows) remove.run(row.id)
  return [...new Set(rows.map((row) => row.user_id))]
}

/** 知らせを消してから、同じ人が間違いを戻したときに、消した分だけを元に戻すための控え */
interface Withdrawn { actor: string; at: number; rows: Array<Record<string, unknown>> }
const withdrawn = new Map<string, Withdrawn>()
const WITHDRAWN_LIMIT = 500
/** 担当を外してからこの時間のうちに同じ人が戻したら、選び間違いを直したとみなす */
const REASSIGN_MS = 5 * 60_000
const withdrawnKey = (todoId: string, userId: string): string => `${todoId} ${userId}`

/** 担当を外れた人・片付けたタスクの担当の、まだ読んでいない「担当に追加されました」を消す。sentBy を渡すと、その人が出した分だけ。消した分があれば true */
export function withdrawAssignment(actorUserId: string, todoId: string, userId: string, sentBy: string | null = null): boolean {
  const rows = getDb().prepare(
    "DELETE FROM Notifications WHERE read_at IS NULL AND type = 'task_assigned' AND todo_id = ? AND user_id = ? AND (? IS NULL OR actor_user_id = ?) RETURNING *"
  ).all(todoId, userId, sentBy, sentBy) as Withdrawn['rows']
  const key = withdrawnKey(todoId, userId)
  withdrawn.delete(key)
  withdrawn.set(key, { actor: actorUserId, at: Date.now(), rows })
  if (withdrawn.size > WITHDRAWN_LIMIT) withdrawn.delete(withdrawn.keys().next().value!)
  return rows.length > 0
}

/** 外された人が自分で担当に戻ったとき、控えを捨てる（あとで片付けて戻したときに、前の知らせが出てこないように） */
export function forgetWithdrawnAssignment(todoId: string, userId: string): void {
  withdrawn.delete(withdrawnKey(todoId, userId))
}

/**
 * 外した担当を同じ人がすぐ戻したとき、消した知らせを、届いた時刻もそのままで戻す。読んでいた人には何も出さない。
 * actorUserId が null なら、だれがいつ戻してもよい（片付けたタスクを戻したとき）。控えがなければ null（新しく知らせる）、戻した知らせがあれば true
 */
export function restoreAssignment(actorUserId: string | null, todoId: string, userId: string): boolean | null {
  const key = withdrawnKey(todoId, userId)
  const kept = withdrawn.get(key)
  withdrawn.delete(key)
  if (!kept || (actorUserId !== null && (kept.actor !== actorUserId || Date.now() - kept.at > REASSIGN_MS))) return null
  try {
    for (const row of kept.rows) {
      const fields = Object.keys(row)
      getDb().prepare(`INSERT INTO Notifications (${fields.join(', ')}) VALUES (${fields.map((field) => '@' + field).join(', ')})`).run(row)
    }
  } catch (error) {
    // 担当や状態の変更はもう終わっているので、知らせを戻せなくても失敗にしない
    console.error('Failed to restore assignment notification', error)
  }
  return kept.rows.length > 0
}

export function markNotificationRead(userId: string, id: string): UserNotification | undefined {
  const notification = getNotificationForUser(userId, id)
  if (!notification) return undefined
  getDb()
    .prepare('UPDATE Notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ? AND id = ?')
    .run(new Date().toISOString(), userId, id)
  return getNotificationForUser(userId, id)
}

export function markAllNotificationsRead(userId: string): void {
  getDb()
    .prepare('UPDATE Notifications SET read_at = COALESCE(read_at, ?) WHERE user_id = ?')
    .run(new Date().toISOString(), userId)
}
