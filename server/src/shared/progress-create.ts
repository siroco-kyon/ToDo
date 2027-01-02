import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'

export interface ProgressPostOptions {
  needsDiscussion?: boolean
  requestId?: string
}

/** 本文と印は1行で保存する。応答が途切れて同じ報告が届いたら、元の1件を返す。 */
export function insertProgressNote(
  db: Database.Database, todoId: string, userId: string | null, body: string, options?: ProgressPostOptions
): { id: string; inserted: boolean } {
  const text = body.trim()
  if (!text) throw new Error('進捗ログの内容を入力してください')
  const key = options?.requestId
  if (key !== undefined && (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key))) throw new Error('報告の送信番号が不正です')
  const id = key ? 'report-' + key : randomUUID()
  // 届いたあとでつぶやきに移した投稿の送り直しで、同じ ID を2か所に作らない
  if (key && db.prepare('SELECT 1 FROM Tweets WHERE id = ?').get(id)) throw new Error('この報告はもう投稿されていて、つぶやきに移されています')
  const now = new Date().toISOString()
  const result = db.prepare(`INSERT INTO ProgressNotes (id, todo_id, user_id, body, needs_discussion, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
    .run(id, todoId, userId, text, options?.needsDiscussion === true ? 1 : 0, now, now)
  if (!result.changes && !db.prepare('SELECT 1 FROM ProgressNotes WHERE id = ? AND todo_id = ? AND user_id IS ? AND body = ?')
    .get(id, todoId, userId, text)) throw new Error('別の報告と送信番号が重なりました。投稿内容を確認してください')
  return { id, inserted: result.changes > 0 }
}
