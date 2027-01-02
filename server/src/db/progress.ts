import { insertProgressNote, type ProgressPostOptions } from '../shared/progress-create'
import { REQUEST_MISMATCH, requestedId } from '../shared/request-id'
import crypto from 'crypto'
import { CHANGES_BY_RANGE_SQL } from '../shared/change-history'
import { getDb } from './connection'
import type {
  ProgressNote,
  ProgressNoteComment,
  ProgressNoteReaction,
  ProgressNoteReactionActor,
  ProgressDigest,
  ProgressDigestComment,
  ProgressDigestCompletedTodo,
  ProgressDigestNote,
  ProgressDigestSubTask,
  ProgressDigestTaskChange,
  ProgressDigestTodo,
  ProgressDigestUser,
  TodoChangeEntry,
  TodoHistoryEntry,
  TodoReportActivity
} from './types'

const NOTE_SELECT = `SELECT pn.id, pn.todo_id, pn.user_id, pn.body, pn.needs_discussion,
              (SELECT responder FROM DiscussionState WHERE note=pn.id) AS responder,
              (SELECT resolved_at FROM DiscussionState WHERE note=pn.id) AS resolved_at, pn.created_at, pn.updated_at,
              t.title AS todo_title, c.name AS category_name, c.color AS category_color,
              u.display_name AS author_name, u.color AS author_color,
              COUNT(pnc.id) AS comment_count,
              MAX(pnc.created_at) AS last_reply_at,
              MAX(pn.created_at, COALESCE(MAX(pnc.created_at), pn.created_at)) AS last_activity_at
       FROM ProgressNotes pn
       JOIN Todos t ON pn.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       LEFT JOIN Users u ON pn.user_id = u.id
       LEFT JOIN ProgressNoteComments pnc ON pnc.note_id = pn.id`

const COMMENT_SELECT = `SELECT pnc.id, pnc.note_id, pnc.parent_comment_id, pnc.user_id, pnc.body, pnc.created_at, pnc.updated_at,
              u.display_name AS author_name, u.color AS author_color
       FROM ProgressNoteComments pnc
       LEFT JOIN Users u ON pnc.user_id = u.id`

function actorKey(userId: string | null | undefined): string {
  return userId ?? 'desktop'
}

function hydrateNotes(notes: ProgressNote[], currentUserId?: string | null): ProgressNote[] {
  if (notes.length === 0) return []

  const db = getDb()
  const noteIds = notes.map((note) => note.id)
  const placeholders = noteIds.map(() => '?').join(', ')

  const commentRows = db
    .prepare(`${COMMENT_SELECT} WHERE pnc.note_id IN (${placeholders}) ORDER BY pnc.created_at ASC`)
    .all(...noteIds) as Array<Omit<ProgressNoteComment, 'replies' | 'reactions'>>

  const reactionRows = db
    .prepare(
      `SELECT note_id, emoji, COUNT(*) AS count,
              SUM(CASE WHEN actor_key = ? THEN 1 ELSE 0 END) AS reacted_by_me
       FROM ProgressNoteReactions
       WHERE note_id IN (${placeholders})
       GROUP BY note_id, emoji
       ORDER BY emoji ASC`
    )
    .all(actorKey(currentUserId), ...noteIds) as Array<ProgressNoteReaction & { note_id: string }>

  const noteReactorRows = db
    .prepare(
      `SELECT pr.note_id, pr.emoji, pr.user_id,
              COALESCE(u.display_name, '不明なユーザー') AS display_name,
              u.color
       FROM ProgressNoteReactions pr
       LEFT JOIN Users u ON pr.user_id = u.id
       WHERE pr.note_id IN (${placeholders})
       ORDER BY pr.created_at ASC`
    )
    .all(...noteIds) as Array<ProgressNoteReactionActor & { note_id: string; emoji: string }>

  const commentIds = commentRows.map((row) => row.id)
  const commentReactionRows = commentIds.length === 0 ? [] : db
    .prepare(
      `SELECT comment_id, emoji, COUNT(*) AS count,
              SUM(CASE WHEN actor_key = ? THEN 1 ELSE 0 END) AS reacted_by_me
       FROM ProgressCommentReactions
       WHERE comment_id IN (${commentIds.map(() => '?').join(', ')})
       GROUP BY comment_id, emoji
       ORDER BY emoji ASC`
    )
    .all(actorKey(currentUserId), ...commentIds) as Array<ProgressNoteReaction & { comment_id: string }>

  const commentReactorRows = commentIds.length === 0 ? [] : db
    .prepare(
      `SELECT pr.comment_id, pr.emoji, pr.user_id,
              COALESCE(u.display_name, '不明なユーザー') AS display_name,
              u.color
       FROM ProgressCommentReactions pr
       LEFT JOIN Users u ON pr.user_id = u.id
       WHERE pr.comment_id IN (${commentIds.map(() => '?').join(', ')})
       ORDER BY pr.created_at ASC`
    )
    .all(...commentIds) as Array<ProgressNoteReactionActor & { comment_id: string; emoji: string }>

  const noteReactorsByReaction = new Map<string, ProgressNoteReactionActor[]>()
  for (const row of noteReactorRows) {
    const key = `${row.note_id}\u0000${row.emoji}`
    const reactor = { user_id: row.user_id, display_name: row.display_name, color: row.color }
    const list = noteReactorsByReaction.get(key)
    if (list) list.push(reactor)
    else noteReactorsByReaction.set(key, [reactor])
  }

  const commentReactorsByReaction = new Map<string, ProgressNoteReactionActor[]>()
  for (const row of commentReactorRows) {
    const key = `${row.comment_id}\u0000${row.emoji}`
    const reactor = { user_id: row.user_id, display_name: row.display_name, color: row.color }
    const list = commentReactorsByReaction.get(key)
    if (list) list.push(reactor)
    else commentReactorsByReaction.set(key, [reactor])
  }

  const commentReactionsByComment = new Map<string, ProgressNoteReaction[]>()
  for (const row of commentReactionRows) {
    const reaction: ProgressNoteReaction = {
      emoji: row.emoji,
      count: Number(row.count),
      reacted_by_me: Boolean(row.reacted_by_me),
      reactors: commentReactorsByReaction.get(`${row.comment_id}\u0000${row.emoji}`) ?? []
    }
    const list = commentReactionsByComment.get(row.comment_id)
    if (list) list.push(reaction)
    else commentReactionsByComment.set(row.comment_id, [reaction])
  }

  const commentById = new Map<string, ProgressNoteComment>()
  for (const row of commentRows) {
    commentById.set(row.id, { ...row, replies: [], reactions: commentReactionsByComment.get(row.id) ?? [] })
  }

  const commentsByNote = new Map<string, ProgressNoteComment[]>()
  for (const comment of commentById.values()) {
    if (comment.parent_comment_id && commentById.has(comment.parent_comment_id)) {
      commentById.get(comment.parent_comment_id)!.replies.push(comment)
      continue
    }

    const list = commentsByNote.get(comment.note_id)
    if (list) list.push(comment)
    else commentsByNote.set(comment.note_id, [comment])
  }

  const reactionsByNote = new Map<string, ProgressNoteReaction[]>()
  for (const row of reactionRows) {
    const reaction: ProgressNoteReaction = {
      emoji: row.emoji,
      count: Number(row.count),
      reacted_by_me: Boolean(row.reacted_by_me),
      reactors: noteReactorsByReaction.get(`${row.note_id}\u0000${row.emoji}`) ?? []
    }
    const list = reactionsByNote.get(row.note_id)
    if (list) list.push(reaction)
    else reactionsByNote.set(row.note_id, [reaction])
  }

  return notes.map((note) => ({
    ...note,
    comment_count: Number(note.comment_count),
    comments: commentsByNote.get(note.id) ?? [],
    reactions: reactionsByNote.get(note.id) ?? []
  }))
}

export function getProgressNotesByTodo(todoId: string, currentUserId?: string | null): ProgressNote[] {
  const notes = getDb()
    .prepare(`${NOTE_SELECT} WHERE pn.todo_id = ? GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all(todoId) as ProgressNote[]
  return hydrateNotes(notes, currentUserId)
}

export function getProgressNotesByDate(dateStr: string, currentUserId?: string | null): ProgressNote[] {
  return getProgressNotesByRange(dateStr, dateStr, currentUserId)
}

export function getProgressNotesByRange(from: string, to: string, currentUserId?: string | null): ProgressNote[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('進捗タイムラインの期間が不正です')
  }
  const notes = getDb()
    .prepare(`${NOTE_SELECT} WHERE date(pn.created_at, 'localtime') BETWEEN ? AND ? GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all(from, to) as ProgressNote[]
  return hydrateNotes(notes, currentUserId)
}

/** 進捗タブ専用。最新の投稿・返信日時で期間を絞る（報告用の投稿期間とは別）。 */
export function getProgressTimeline(from: string, to: string, currentUserId?: string | null): ProgressNote[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('進捗タイムラインの期間が不正です')
  }
  const notes = getDb()
    .prepare(`${NOTE_SELECT} GROUP BY pn.id
      HAVING date(last_activity_at, 'localtime') BETWEEN ? AND ?
      ORDER BY last_activity_at DESC, pn.created_at DESC, pn.id ASC`)
    .all(from, to) as ProgressNote[]
  return hydrateNotes(notes, currentUserId)
}

/** 未解決の「要相談」進捗ログ（期間に関係なく全件、新しい順） */
export function getOpenDiscussionNotes(currentUserId?: string | null): ProgressNote[] {
  const notes = getDb()
    .prepare(`${NOTE_SELECT} WHERE pn.needs_discussion = 1 GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all() as ProgressNote[]
  return hydrateNotes(notes, currentUserId)
}

export function setProgressNoteNeedsDiscussion(id: string, value: boolean, currentUserId?: string | null): ProgressNote {
  getDb().prepare('UPDATE ProgressNotes SET needs_discussion = ? WHERE id = ?').run(value ? 1 : 0, id)
  const note = getProgressNote(id, currentUserId)
  if (!note) throw new Error('進捗ログが見つかりません')
  return note
}

/** 期間内（ローカル日付）のタスク・サブタスクの進捗率・期限の変更履歴。古い順 */
// タスク詳細の変更履歴（新しい順）。説明・メモは長い本文になるので値を返さない。変えた人の表示名も返す
export function getTodoChangeHistory(todoId: string, options: { limit?: number; offset?: number } = {}): TodoHistoryEntry[] {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 20), 1), 200)
  const offset = Math.max(Math.floor(options.offset ?? 0), 0)
  return getDb()
    .prepare(
      `SELECT l.id, l.field,
              CASE WHEN l.field IN ('description', 'memo') THEN NULL ELSE l.old_value END AS old_value,
              CASE WHEN l.field IN ('description', 'memo') THEN NULL ELSE l.new_value END AS new_value,
              l.created_at, l.operation_id, l.change_reason, l.reason_text, u.display_name AS user_name
       FROM TodoChangeLogs l
       LEFT JOIN Users u ON u.id = l.user_id
       WHERE l.todo_id = ?
       ORDER BY l.created_at DESC, l.rowid DESC
       LIMIT ? OFFSET ?`
    )
    .all(todoId, limit, offset) as TodoHistoryEntry[]
}

export function getTodoChangesByRange(from: string, to: string): TodoChangeEntry[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('変更履歴の期間が不正です')
  }
  return getDb()
    .prepare(CHANGES_BY_RANGE_SQL)
    .all(from, to, from, to) as TodoChangeEntry[]
}

/** 全タスクの最終報告日時（進捗ログの最新投稿・メモの最終変更）。報告のないタスクは両方 null */
export function getTodoReportActivity(): TodoReportActivity[] {
  return getDb()
    .prepare(
      `SELECT t.id AS todo_id,
              (SELECT MAX(pn.created_at) FROM ProgressNotes pn WHERE pn.todo_id = t.id) AS last_note_at,
              (SELECT MAX(tcl.created_at) FROM TodoChangeLogs tcl WHERE tcl.todo_id = t.id AND tcl.field = 'memo') AS last_memo_at
       FROM Todos t`
    )
    .all() as TodoReportActivity[]
}

export function getProgressNote(id: string, currentUserId?: string | null): ProgressNote | undefined {
  const note = getDb()
    .prepare(`${NOTE_SELECT} WHERE pn.id = ? GROUP BY pn.id`)
    .get(id) as ProgressNote | undefined
  return note ? hydrateNotes([note], currentUserId)[0] : undefined
}

export function createProgressNote(
  todoId: string, userId: string, body: string, options?: ProgressPostOptions, onCreated?: (note: ProgressNote) => void
): ProgressNote {
  const { id, inserted } = insertProgressNote(getDb(), todoId, userId, body, options)
  const note = getProgressNote(id, userId) as ProgressNote
  if (inserted) onCreated?.(note)
  return note
}

export function updateProgressNote(id: string, body: string, currentUserId: string): ProgressNote {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('進捗ログの内容を入力してください')
  const now = new Date().toISOString()
  getDb()
    .prepare('UPDATE ProgressNotes SET body = ?, updated_at = ? WHERE id = ?')
    .run(trimmed, now, id)
  return getProgressNote(id, currentUserId) as ProgressNote
}

export function deleteProgressNote(id: string): void {
  getDb().prepare('DELETE FROM ProgressNotes WHERE id = ?').run(id)
}

export function getProgressNoteComment(id: string): ProgressNoteComment | undefined {
  return getDb().prepare(`${COMMENT_SELECT} WHERE pnc.id = ?`).get(id) as ProgressNoteComment | undefined
}

export function createProgressNoteCommentWithId(
  noteId: string,
  userId: string,
  body: string,
  parentCommentId?: string | null,
  requestId?: unknown
): { note: ProgressNote; commentId: string; inserted: boolean } {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('コメントを入力してください')
  const parentId = parentCommentId || null
  const id = requestedId(requestId)
  const posted = getProgressNoteComment(id)
  if (posted) {
    // 届いたあとで直した1件を返すと、いま送った文が残らないまま「投稿した」ことになる
    if (posted.user_id !== userId || posted.note_id !== noteId || posted.parent_comment_id !== parentId || posted.body !== trimmed) throw new Error(REQUEST_MISMATCH)
    return { note: getProgressNote(noteId, userId) as ProgressNote, commentId: id, inserted: false }
  }
  if (parentId) {
    const parent = getProgressNoteComment(parentId)
    if (!parent || parent.note_id !== noteId) throw new Error('返信先の投稿は削除されています')
  }
  const now = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO ProgressNoteComments (id, note_id, parent_comment_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, noteId, parentId, userId, trimmed, now, now)
  return { note: getProgressNote(noteId, userId) as ProgressNote, commentId: id, inserted: true }
}

export function createProgressNoteComment(noteId: string, userId: string, body: string, parentCommentId?: string | null): ProgressNote {
  return createProgressNoteCommentWithId(noteId, userId, body, parentCommentId).note
}

export function updateProgressNoteComment(id: string, body: string, currentUserId: string): ProgressNote {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('コメントを入力してください')
  const comment = getProgressNoteComment(id)
  if (!comment) throw new Error('コメントが見つかりません')
  const now = new Date().toISOString()
  getDb()
    .prepare('UPDATE ProgressNoteComments SET body = ?, updated_at = ? WHERE id = ?')
    .run(trimmed, now, id)
  return getProgressNote(comment.note_id, currentUserId) as ProgressNote
}

export function deleteProgressNoteComment(id: string, currentUserId: string): ProgressNote {
  const comment = getProgressNoteComment(id)
  if (!comment) throw new Error('コメントが見つかりません')
  getDb()
    .prepare(
      `WITH RECURSIVE comment_tree(id) AS (
         SELECT id FROM ProgressNoteComments WHERE id = ?
         UNION ALL
         SELECT c.id FROM ProgressNoteComments c
         JOIN comment_tree ct ON c.parent_comment_id = ct.id
       )
       DELETE FROM ProgressNoteComments WHERE id IN (SELECT id FROM comment_tree)`
    )
    .run(id)
  return getProgressNote(comment.note_id, currentUserId) as ProgressNote
}

export function toggleProgressNoteReaction(noteId: string, userId: string, emoji: string): ProgressNote {
  const normalizedEmoji = emoji.trim()
  if (!normalizedEmoji) throw new Error('リアクションを選択してください')
  const key = actorKey(userId)
  const db = getDb()
  const existing = db
    .prepare('SELECT id FROM ProgressNoteReactions WHERE note_id = ? AND actor_key = ? AND emoji = ?')
    .get(noteId, key, normalizedEmoji) as { id: string } | undefined

  if (existing) {
    db.prepare('DELETE FROM ProgressNoteReactions WHERE id = ?').run(existing.id)
  } else {
    db.prepare('INSERT INTO ProgressNoteReactions (id, note_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), noteId, userId, key, normalizedEmoji, new Date().toISOString())
  }

  return getProgressNote(noteId, userId) as ProgressNote
}

export function toggleProgressNoteCommentReaction(commentId: string, userId: string, emoji: string): ProgressNote {
  const normalizedEmoji = emoji.trim()
  if (!normalizedEmoji) throw new Error('リアクションを選択してください')
  const comment = getProgressNoteComment(commentId)
  if (!comment) throw new Error('コメントが見つかりません')
  const key = actorKey(userId)
  const db = getDb()
  const existing = db
    .prepare('SELECT id FROM ProgressCommentReactions WHERE comment_id = ? AND actor_key = ? AND emoji = ?')
    .get(commentId, key, normalizedEmoji) as { id: string } | undefined

  if (existing) {
    db.prepare('DELETE FROM ProgressCommentReactions WHERE id = ?').run(existing.id)
  } else {
    db.prepare('INSERT INTO ProgressCommentReactions (id, comment_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), commentId, userId, key, normalizedEmoji, new Date().toISOString())
  }

  return getProgressNote(comment.note_id, userId) as ProgressNote
}

/**
 * Admin progress report: for each target member, what they added (tasks +
 * subtasks), what they completed, the progress notes they authored, and the
 * time they logged, all within the inclusive [from, to] local-date range.
 * Everything is attributed to the member who did it; only legacy rows without
 * a recorded creator / completer fall back to the (parent) task's assignee.
 */
export function getProgressDigest(from: string, to: string, userIds?: string[], includePrivate = true, personalTasks?: { kind: 'own'; userId: string } | { kind: 'team' }): ProgressDigest {
  const db = getDb()
  // 全体レンズ時はプライベートカテゴリのタスク由来の集計を除外する
  const catJoin = includePrivate ? '' : 'LEFT JOIN Categories c ON t.category_id = c.id'
  const catClause = 'AND (t.personal_owner_id IS NULL OR ? = 1 OR t.personal_owner_id = ?) AND t.legacy_excluded = 0' + (includePrivate ? '' : ' AND COALESCE(c.is_private, 0) = 0')

  let targets: Array<{ id: string; display_name: string; color: string }>
  const ownPersonalUserId = personalTasks?.kind === 'own' ? personalTasks.userId : null
  const personalFilter = [personalTasks?.kind === 'team' ? 1 : 0, ownPersonalUserId] as const
  const targetIds = ownPersonalUserId ? [ownPersonalUserId] : userIds
  if (targetIds && targetIds.length > 0) {
    const placeholders = targetIds.map(() => '?').join(', ')
    targets = db
      .prepare(
        `SELECT id, display_name, color FROM Users WHERE id IN (${placeholders}) ORDER BY display_name ASC`
      )
      .all(...targetIds) as typeof targets
  } else {
    targets = db
      .prepare('SELECT id, display_name, color FROM Users WHERE is_active = 1 ORDER BY display_name ASC')
      .all() as typeof targets
  }

  const addedTodosStmt = db.prepare(
    `SELECT t.id, t.title, t.status, t.progress, t.memo,
            c.name AS category_name, c.color AS category_color, t.created_at, t.completed_at
     FROM Todos t
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE COALESCE(t.created_by, t.assignee_id) = ? AND date(t.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
     ORDER BY t.created_at ASC`
  )

  // 完了にした人で数える。完了操作は completed_at と status → done の履歴を同じ時刻で書くので、
  // まず完了日時と一致する履歴の操作者を使う（アーカイブからの復元は完了日時を変えないので、
  // 元の完了操作の履歴が選ばれる）。完了で作ったタスクには履歴がないので、作った人で数える。一致しない古いデータは、アーカイブからの復元を除いた
  // 最後の done 履歴、それもなければ主担当で数える。
  const completedTodosStmt = db.prepare(
    `SELECT t.id, t.title, t.status, t.progress, t.memo,
            c.name AS category_name, c.color AS category_color, t.completed_at
     FROM Todos t
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE COALESCE(
             (SELECT tcl.user_id FROM TodoChangeLogs tcl
              WHERE tcl.todo_id = t.id AND tcl.field = 'status' AND tcl.new_value = 'done'
                AND tcl.created_at = t.completed_at
              ORDER BY tcl.rowid DESC LIMIT 1),
             CASE WHEN t.completed_at = t.created_at THEN t.created_by END,
             (SELECT tcl.user_id FROM TodoChangeLogs tcl
              WHERE tcl.todo_id = t.id AND tcl.field = 'status' AND tcl.new_value = 'done'
                AND COALESCE(tcl.old_value, '') != 'archived'
              ORDER BY tcl.created_at DESC, tcl.rowid DESC LIMIT 1),
             t.assignee_id
           ) = ?
       AND t.status IN ('done', 'archived') AND t.completed_at IS NOT NULL
       AND date(t.completed_at, 'localtime') BETWEEN ? AND ? ${catClause}
     ORDER BY t.completed_at ASC`
  )

  // 追加した人で数える。追加者を記録する前のサブタスクは親タスクの主担当で数える。
  const addedSubTasksStmt = db.prepare(
    `SELECT st.id, st.title, st.todo_id, t.title AS todo_title, st.done, st.created_at
     FROM SubTasks st
     JOIN Todos t ON st.todo_id = t.id
     ${catJoin}
     WHERE COALESCE(st.created_by, t.assignee_id) = ? AND date(st.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
     ORDER BY st.created_at ASC`
  )

  const notesStmt = db.prepare(
    `SELECT pn.id, pn.todo_id, t.title AS todo_title, pn.body, pn.created_at
     FROM ProgressNotes pn
     JOIN Todos t ON pn.todo_id = t.id
     ${catJoin}
     WHERE pn.user_id = ? AND date(pn.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
     ORDER BY pn.created_at ASC`
  )

  const taskChangesStmt = db.prepare(
    `SELECT tcl.id, tcl.todo_id, t.title AS todo_title,
            c.name AS category_name, c.color AS category_color,
            tcl.field, tcl.old_value, tcl.new_value, tcl.created_at
     FROM TodoChangeLogs tcl
     JOIN Todos t ON tcl.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE (tcl.user_id = ? OR (tcl.user_id IS NULL AND t.assignee_id = ?))
       AND date(tcl.created_at, 'localtime') BETWEEN ? AND ?
       AND (tcl.change_reason IS NULL OR tcl.change_reason <> 'dependency') ${catClause}
     ORDER BY tcl.created_at ASC`
  )

  const commentsStmt = db.prepare(
    `SELECT pnc.id, pnc.note_id, pn.todo_id, t.title AS todo_title,
            pnc.parent_comment_id, pnc.body, pnc.created_at
     FROM ProgressNoteComments pnc
     JOIN ProgressNotes pn ON pnc.note_id = pn.id
     JOIN Todos t ON pn.todo_id = t.id
     ${catJoin}
     WHERE pnc.user_id = ? AND date(pnc.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
     ORDER BY pnc.created_at ASC`
  )

  const workStmt = db.prepare(
    `SELECT COALESCE(SUM(wl.duration_seconds), 0) AS seconds, COUNT(*) AS cnt
     FROM WorkLogs wl
     JOIN Todos t ON wl.todo_id = t.id
     ${catJoin}
     WHERE wl.user_id = ? AND date(wl.start_time, 'localtime') BETWEEN ? AND ? ${catClause}`
  )

  const users: ProgressDigestUser[] = targets.map((u) => {
    const work = workStmt.get(u.id, from, to, ...personalFilter) as { seconds: number; cnt: number }
    return {
      user_id: u.id,
      display_name: u.display_name,
      color: u.color,
      added_todos: addedTodosStmt.all(u.id, from, to, ...personalFilter) as ProgressDigestTodo[],
      completed_todos: completedTodosStmt.all(u.id, from, to, ...personalFilter) as ProgressDigestCompletedTodo[],
      added_subtasks: addedSubTasksStmt.all(u.id, from, to, ...personalFilter) as ProgressDigestSubTask[],
      task_changes: taskChangesStmt.all(u.id, u.id, from, to, ...personalFilter) as ProgressDigestTaskChange[],
      notes: notesStmt.all(u.id, from, to, ...personalFilter) as ProgressDigestNote[],
      comments: commentsStmt.all(u.id, from, to, ...personalFilter) as ProgressDigestComment[],
      work_minutes: Math.round(work.seconds / 60),
      work_log_count: work.cnt
    }
  })

  return { from, to, users }
}
