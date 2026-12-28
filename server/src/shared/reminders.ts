import type Database from 'better-sqlite3'

// 「あとで知らせる」: 1つのタスクに1人1つ、決めた日時に本人だけへ知らせる。
// サーバー版と個人用デスクトップ版で共通。個人用は Users の表がないので、利用者は空文字にする

const LOCAL = ''

export function installReminders(db: Database.Database, options: { users: boolean }): void {
  db.exec(`CREATE TABLE IF NOT EXISTS TodoReminders (
    todo_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    remind_at TEXT NOT NULL,
    PRIMARY KEY (todo_id, user_id),
    FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    ${options.users ? ', FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE' : ''}
  )`)
}

export function getReminder(db: Database.Database, todoId: string, userId: string | null): string | null {
  const row = db.prepare('SELECT remind_at FROM TodoReminders WHERE todo_id = ? AND user_id = ?').get(todoId, userId ?? LOCAL) as { remind_at: string } | undefined
  return row?.remind_at ?? null
}

/** null で取り消す。もう決めてあれば置き換える */
export function setReminder(db: Database.Database, todoId: string, userId: string | null, remindAt: string | null, now = new Date()): string | null {
  if (remindAt === null) {
    db.prepare('DELETE FROM TodoReminders WHERE todo_id = ? AND user_id = ?').run(todoId, userId ?? LOCAL)
    return null
  }
  const time = typeof remindAt === 'string' ? Date.parse(remindAt) : NaN
  if (!Number.isFinite(time)) throw new Error('知らせる日時が不正です')
  if (time <= now.getTime()) throw new Error('今より後の日時を選んでください')
  const at = new Date(time).toISOString()
  db.prepare('INSERT INTO TodoReminders (todo_id, user_id, remind_at) VALUES (?, ?, ?) ON CONFLICT(todo_id, user_id) DO UPDATE SET remind_at = excluded.remind_at')
    .run(todoId, userId ?? LOCAL, at)
  return at
}

export interface DueReminder {
  todo_id: string
  user_id: string
  title: string
}

/** 時刻になった分を取り出して消す。止まっていた間の分もここで1回だけ出る。完了・アーカイブしたタスクの分は、出さずに消す */
export function takeDueReminders(db: Database.Database, now = new Date()): DueReminder[] {
  return db.transaction(() => {
    const at = now.toISOString()
    const rows = db.prepare(
      `SELECT r.todo_id, r.user_id, t.title FROM TodoReminders r JOIN Todos t ON t.id = r.todo_id
       WHERE r.remind_at <= ? AND t.status NOT IN ('done', 'archived') ORDER BY r.remind_at`
    ).all(at) as DueReminder[]
    db.prepare('DELETE FROM TodoReminders WHERE remind_at <= ?').run(at)
    return rows
  })()
}
