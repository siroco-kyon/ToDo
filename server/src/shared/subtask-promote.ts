import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { deleteSubTaskIn, insertRow } from './subtask-delete'

// サブタスクを1つのタスクに変える操作と「元に戻す」。サーバー版・デスクトップ版で共通。
// タスクの id はサブタスクの id をそのまま使う。同じ要求が2回届いても、2つできない

type Row = Record<string, unknown>

// 「元に戻す」のための控え。変えた直後のタスクの中身を覚え、そのままのときだけ戻す。アプリ（サーバー）が動いているあいだだけ持つ
const kept = new WeakMap<Database.Database, Map<string, { parent: string; state: string }>>()
const KEEP_LIMIT = 200

const exists = (db: Database.Database, table: 'Todos' | 'SubTasks', id: string): boolean =>
  Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id))

/** タスク・チェック項目・変更履歴の中身。並び順は、ほかのタスクを動かしても変わるので見ない */
function stateOf(db: Database.Database, id: string): string {
  const { sort_order: _order, ...todo } = db.prepare('SELECT * FROM Todos WHERE id = ?').get(id) as Row
  return JSON.stringify([
    todo,
    db.prepare('SELECT * FROM WorkSteps WHERE todo_id = ? ORDER BY id').all(id),
    db.prepare('SELECT id FROM TodoChangeLogs WHERE todo_id = ? ORDER BY id').all(id)
  ])
}

/** 進捗ログ・作業時間・予定・依存関係など、タスクにあとから付いたものがあるか。タスクを指す表をすべて見るので、表が増えても漏れない */
function hasAdditions(db: Database.Database, id: string): boolean {
  // チェック項目と履歴は stateOf で比べる。通知はタスクと一緒に消えてよい
  const known = ['WorkSteps', 'TodoChangeLogs', 'Notifications']
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]
  return tables.some((table) => !known.includes(table)
    && (db.pragma(`foreign_key_list(${table})`) as Array<{ table: string; from: string }>)
      .some((key) => key.table === 'Todos' && db.prepare(`SELECT 1 FROM ${table} WHERE ${key.from} = ?`).get(id)))
}

/** サブタスクを、同じ id のタスクに変える。もう変わっていれば何もせずに false を返す */
export function promoteSubTaskIn(db: Database.Database, id: string, userId: string | null): boolean {
  return db.transaction(() => {
    const sub = db.prepare('SELECT * FROM SubTasks WHERE id = ?').get(id) as Row & { todo_id: string } | undefined
    if (!sub) {
      if (exists(db, 'Todos', id)) return false
      throw new Error('サブタスクが見つかりません。削除された可能性があります')
    }
    // 同じ id の行が両方あるデータ（前の版で取り込み直したときなど）では、二重に作らない
    if (exists(db, 'Todos', id)) throw new Error('このサブタスクから作ったタスクが、もうあります')
    const parent = db.prepare('SELECT * FROM Todos WHERE id = ?').get(sub.todo_id) as Row
    if (parent.list_mode) throw new Error('ToDoリストの項目は、1つのタスクにできません')
    if (parent.status === 'archived') throw new Error('アーカイブしたタスクのサブタスクは、1つのタスクにできません')
    const now = new Date().toISOString()
    const done = Boolean(sub.done)
    const owner = parent.personal_owner_id
    // どちらかの版にしかない列は insertRow が落とす
    insertRow(db, 'Todos', {
      id,
      title: sub.title,
      description: sub.description ?? '',
      category_id: parent.category_id,
      assignee_id: owner ?? sub.assignee_id ?? parent.assignee_id,
      created_by: sub.created_by ?? parent.created_by,
      personal_owner_id: owner,
      is_personal: parent.is_personal,
      legacy_excluded: parent.legacy_excluded,
      status: sub.status,
      priority: parent.priority,
      progress: done ? 100 : Math.min(Number(sub.progress) || 0, 99),
      start_date: sub.start_date,
      due_date: sub.due_date,
      sort_order: (db.prepare('SELECT COALESCE(MIN(sort_order), 0) FROM Todos').pluck().get() as number) - 1,
      recurrence_basis: '{}',
      created_at: sub.created_at,
      updated_at: now,
      completed_at: done ? sub.completed_at ?? now : null,
      on_hold_since: sub.status === 'on_hold' ? now : null
    })
    const steps = db.prepare('SELECT id FROM WorkSteps WHERE subtask_id = ?').pluck().all(id) as string[]
    const logs = db.prepare('SELECT * FROM SubTaskChangeLogs WHERE subtask_id = ? ORDER BY rowid').all(id) as Row[]
    // 先に消す（チェック項目が付いたままの姿が、元に戻すための控えに入る）
    deleteSubTaskIn(db, id)
    const move = db.prepare('UPDATE WorkSteps SET todo_id = ?, subtask_id = NULL WHERE id = ?')
    for (const step of steps) move.run(id, step)
    for (const log of logs) insertRow(db, 'TodoChangeLogs', { ...log, todo_id: id, change_reason: log.operation_id ? 'direct' : null })
    insertRow(db, 'TodoChangeLogs', {
      id: crypto.randomUUID(), todo_id: id, user_id: userId, field: 'parent_task',
      // 「自分だけ」の親の名前は残さない（あとで共有にすると、ほかの人にも見える）
      old_value: owner || parent.is_personal ? '自分だけのタスク' : parent.title, new_value: null,
      created_at: now, operation_id: crypto.randomUUID(), change_reason: 'direct'
    })
    const entries = kept.get(db) ?? new Map<string, { parent: string; state: string }>()
    kept.set(db, entries)
    entries.delete(id)
    entries.set(id, { parent: sub.todo_id, state: stateOf(db, id) })
    if (entries.size > KEEP_LIMIT) entries.delete(entries.keys().next().value!)
    return true
  })()
}

/** タスクに変える前の親。控えがなければ undefined */
export function promotedSubTaskParent(db: Database.Database, id: string): string | undefined {
  return kept.get(db)?.get(id)?.parent
}

/** 変えた直後のままなら、タスクを消してサブタスクに戻す。restore は控えた行を戻す処理（それぞれの版の restoreSubTask） */
export function undoPromoteIn<T>(db: Database.Database, id: string, restore: () => T | null): T {
  return db.transaction(() => {
    // 二度押したときなど、もう戻っていれば今のサブタスクを返す
    if (!exists(db, 'SubTasks', id) || exists(db, 'Todos', id)) {
      if (exists(db, 'SubTasks', id)) throw new Error('同じサブタスクがもうあるので、戻せません')
      const entry = kept.get(db)?.get(id)
      if (!entry) throw new Error('戻すための控えがもうないので、サブタスクに戻せません')
      const parent = db.prepare('SELECT status, list_mode FROM Todos WHERE id = ?').get(entry.parent) as { status: string; list_mode: number } | undefined
      if (!parent) throw new Error('元のタスクがもうないので、サブタスクに戻せません')
      if (parent.status === 'archived' || parent.list_mode) throw new Error('元のタスクがアーカイブされたか、ToDoリストに変わったので、サブタスクに戻せません')
      if (!exists(db, 'Todos', id) || stateOf(db, id) !== entry.state || hasAdditions(db, id)) throw new Error('あとから変更されたので、サブタスクに戻せません')
      // 項目はタスクと一緒に消えるので、先に親の直下へ移す。restore がサブタスクに付け直す
      db.prepare('UPDATE WorkSteps SET todo_id = ? WHERE todo_id = ?').run(entry.parent, id)
      db.prepare('DELETE FROM Todos WHERE id = ?').run(id)
    }
    const restored = restore()
    if (!restored) throw new Error('戻すための控えがもうないので、サブタスクに戻せません')
    return restored
  })()
}
