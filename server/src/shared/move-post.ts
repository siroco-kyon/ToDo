import crypto from 'node:crypto'
import type Database from 'better-sqlite3'
import { MAX_LENGTH, requireOwn } from './tweets'

// 書く場所を間違えた投稿を、つぶやきと進捗ログの表の間で移す。サーバー版と個人用デスクトップ版で共通。
// 投稿・返信の ID と日時、リアクションはそのまま移す。ID が同じなので、読んだ印・返信の書きかけ・通知から開く先も続けて使える。
// beforeRemove は、元の行を消す前に呼ぶ（サーバー版は、ここで通知の行き先を付け替える。消したあとだと通知も一緒に消える）

interface MoveHooks { beforeRemove?: () => void }

export function moveTweetToNote(db: Database.Database, id: string, todoId: string, viewer: string | null, hooks: MoveHooks = {}): void {
  db.transaction(() => {
    requireOwn(db, id, viewer, '移動')
    if (!db.prepare('SELECT 1 FROM Tweets WHERE id = ? AND thread_id = id').get(id)) throw new Error('返信だけを移すことはできません')
    if (!db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(todoId)) throw new Error('移す先のタスクが見つかりません')
    db.prepare(`INSERT INTO ProgressNotes (id, todo_id, user_id, body, needs_discussion, created_at, updated_at)
      SELECT id, ?, user_id, body, 0, created_at, updated_at FROM Tweets WHERE id = ?`).run(todoId, id)
    // 返信より先に、返信先が必ず入る順（rowid）で写す
    db.prepare(`INSERT INTO ProgressNoteComments (id, note_id, parent_comment_id, user_id, body, created_at, updated_at)
      SELECT id, thread_id, NULLIF(parent_id, thread_id), user_id, body, created_at, updated_at
      FROM Tweets WHERE thread_id = ? AND id <> thread_id ORDER BY rowid`).run(id)
    const addNote = db.prepare('INSERT INTO ProgressNoteReactions (id, note_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    const addComment = db.prepare('INSERT INTO ProgressCommentReactions (id, comment_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    const reactions = db.prepare('SELECT r.* FROM TweetReactions r JOIN Tweets w ON w.id = r.tweet_id WHERE w.thread_id = ? ORDER BY r.created_at, r.rowid')
      .all(id) as Array<{ tweet_id: string; user_id: string | null; actor_key: string; emoji: string; created_at: string }>
    for (const row of reactions) {
      (row.tweet_id === id ? addNote : addComment).run(crypto.randomUUID(), row.tweet_id, row.user_id, row.actor_key, row.emoji, row.created_at)
    }
    hooks.beforeRemove?.()
    db.prepare('DELETE FROM Tweets WHERE id = ?').run(id)
  })()
}

export function moveNoteToTweet(db: Database.Database, id: string, viewer: string | null, hooks: MoveHooks = {}): void {
  db.transaction(() => {
    const note = db.prepare(`SELECT n.user_id, n.body, n.needs_discussion = 1 OR s.resolved_at IS NOT NULL AS discussed
      FROM ProgressNotes n LEFT JOIN DiscussionState s ON s.note = n.id WHERE n.id = ?`)
      .get(id) as { user_id: string | null; body: string; discussed: number } | undefined
    if (!note) throw new Error('この進捗ログは削除されています')
    if (note.user_id !== viewer) throw new Error('ほかの人の進捗ログは移動できません')
    // つぶやきには相談の記録を持つ所がないので、消さずに断る
    if (note.discussed) throw new Error('要相談にしたことのある進捗ログは、相談の記録が消えてしまうため、つぶやきに移せません')
    if (note.body.length > MAX_LENGTH) throw new Error(`${MAX_LENGTH}文字を超える進捗ログは、つぶやきに移せません`)
    db.prepare(`INSERT INTO Tweets (id, thread_id, parent_id, user_id, body, created_at, updated_at)
      SELECT id, id, NULL, user_id, body, created_at, updated_at FROM ProgressNotes WHERE id = ?`).run(id)
    // 返信先が見つからない返信は、進捗ログの表示と同じく、投稿への返信として写す
    db.prepare(`WITH RECURSIVE tree(id, parent, depth) AS (
        SELECT c.id, c.note_id, 0 FROM ProgressNoteComments c WHERE c.note_id = @id
          AND NOT EXISTS (SELECT 1 FROM ProgressNoteComments p WHERE p.id = c.parent_comment_id AND p.note_id = c.note_id)
        UNION ALL
        SELECT c.id, tree.id, tree.depth + 1 FROM ProgressNoteComments c JOIN tree ON c.parent_comment_id = tree.id WHERE c.note_id = @id
      )
      INSERT INTO Tweets (id, thread_id, parent_id, user_id, body, created_at, updated_at)
      SELECT c.id, c.note_id, tree.parent, c.user_id, c.body, c.created_at, c.updated_at
      FROM tree JOIN ProgressNoteComments c ON c.id = tree.id ORDER BY tree.depth, c.created_at, c.rowid`).run({ id })
    db.prepare(`INSERT INTO TweetReactions (tweet_id, actor_key, user_id, emoji, created_at)
      SELECT note_id, actor_key, user_id, emoji, created_at FROM ProgressNoteReactions WHERE note_id = @id
      UNION ALL
      SELECT r.comment_id, r.actor_key, r.user_id, r.emoji, r.created_at FROM ProgressCommentReactions r
        JOIN ProgressNoteComments c ON c.id = r.comment_id WHERE c.note_id = @id`).run({ id })
    hooks.beforeRemove?.()
    db.prepare('DELETE FROM ProgressNotes WHERE id = ?').run(id)
  })()
}
