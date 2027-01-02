import type Database from 'better-sqlite3'

// サブタスク（ToDoリストの項目）の削除と「元に戻す」。サーバー版・デスクトップ版で共通。
// 作り直すと、実施の記録・変更履歴・完了した日時が消えるので、同じ行をそのまま入れ直す

type Row = Record<string, unknown>
interface Entry {
  row: Row & { id: string; todo_id: string; sort_order: number; created_at: string }
  /** 消したときに、この行より後ろにあった行（先に消した行も含む） */
  following: Set<string>
  checks: Row[]
  logs: Row[]
  steps: Array<{ id: string; done: number }>
  auto: boolean
}
type Placed = Pick<Entry['row'], 'id' | 'sort_order' | 'created_at'>

// 「元に戻す」のための控え。アプリ（サーバー）が動いているあいだだけ持つ
const kept = new WeakMap<Database.Database, Map<string, Entry>>()
const KEEP_LIMIT = 200

const ORDER = 'SELECT id, sort_order, created_at FROM SubTasks WHERE todo_id = ? ORDER BY sort_order ASC, created_at ASC'
const LINKED_STEPS = 'SELECT id, done FROM WorkSteps WHERE subtask_id = ? ORDER BY id'

export function insertRow(db: Database.Database, table: string, row: Row): void {
  // 計算で出す列（status）は table_info に出ない
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((column) => column.name).filter((name) => name in row)
  db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((name) => `@${name}`).join(', ')})`).run(row)
}

export function deleteSubTaskIn(db: Database.Database, id: string): void {
  db.transaction(() => {
    const row = db.prepare('SELECT * FROM SubTasks WHERE id = ?').get(id) as Entry['row'] | undefined
    if (!row) return
    const entries = kept.get(db) ?? new Map<string, Entry>()
    kept.set(db, entries)
    const live = db.prepare(ORDER).all(row.todo_id) as Placed[]
    const placed: Placed[] = [
      ...live,
      ...[...entries.values()].filter((entry) => entry.row.todo_id === row.todo_id && !live.some((item) => item.id === entry.row.id)).map((entry) => entry.row)
    ].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
    const entry: Entry = {
      row,
      following: new Set(placed.slice(placed.findIndex((item) => item.id === id) + 1).map((item) => item.id)),
      checks: db.prepare('SELECT * FROM SubTaskChecks WHERE subtask_id = ?').all(id) as Row[],
      logs: db.prepare('SELECT * FROM SubTaskChangeLogs WHERE subtask_id = ? ORDER BY rowid').all(id) as Row[],
      steps: db.prepare(LINKED_STEPS).all(id) as Entry['steps'],
      auto: Boolean(db.prepare('SELECT 1 FROM StepAuto WHERE sub = ?').get(id))
    }
    db.prepare('DELETE FROM SubTasks WHERE id = ?').run(id)
    entries.delete(id)
    entries.set(id, entry)
    if (entries.size > KEEP_LIMIT) entries.delete(entries.keys().next().value!)
  })()
}

/** 消したサブタスクが付いていたタスク。控えがなければ undefined */
export function deletedSubTaskTodo(db: Database.Database, id: string): string | undefined {
  return kept.get(db)?.get(id)?.row.todo_id
}

/** 消したサブタスクを、記録ごと元の位置に戻す。控えがない（再起動したあとなど）か、親がもうなければ false */
export function restoreSubTaskIn(db: Database.Database, id: string): boolean {
  // 「元に戻す」を二度押したときなど、もう戻っていれば何もしない
  if (db.prepare('SELECT 1 FROM SubTasks WHERE id = ?').get(id)) return true
  // 1つのタスクに変えたあと（subtask-promote.ts）に戻すと、同じ仕事が2つになる
  if (db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(id)) throw new Error('このサブタスクは、1つのタスクになっています')
  const entry = kept.get(db)?.get(id)
  const parent = entry && db.prepare('SELECT list_mode FROM Todos WHERE id = ?').get(entry.row.todo_id) as { list_mode: number } | undefined
  if (!entry || !parent) return false
  db.transaction(() => {
    // 消しているあいだに種類（タスク／ToDoリスト）が変わっていたら、その種類で持てない値は戻さない
    insertRow(db, 'SubTasks', { ...entry.row, ...(parent.list_mode ? { work_state: null } : { recurrence: null, recurrence_workdays: 0, recurrence_day: null }) })
    for (const check of entry.checks) insertRow(db, 'SubTaskChecks', check)
    for (const log of entry.logs) insertRow(db, 'SubTaskChangeLogs', log)
    // 親の直下に残っているチェック項目を付け直す（ほかへ移したものは、そのまま）
    const link = db.prepare('UPDATE WorkSteps SET subtask_id = ? WHERE id = ? AND todo_id = ? AND subtask_id IS NULL')
    for (const step of entry.steps) link.run(id, step.id, entry.row.todo_id)
    // 自動計算は、項目が消す前のままのときだけ戻す（進捗と食い違わないように）
    if (entry.auto && JSON.stringify(db.prepare(LINKED_STEPS).all(id)) === JSON.stringify(entry.steps)) db.prepare('INSERT INTO StepAuto VALUES (?)').run(id)
    const ids = (db.prepare(ORDER).all(entry.row.todo_id) as Placed[]).map((item) => item.id)
    const next = ids.filter((other) => other !== id)
    const index = next.findIndex((other) => entry.following.has(other))
    if (index >= 0) next.splice(index, 0, id)
    if (index < 0 || ids.every((other, i) => other === next[i])) return
    const move = db.prepare('UPDATE SubTasks SET sort_order = ? WHERE id = ?')
    next.forEach((other, i) => move.run(i, other))
  })()
  // 呼び出し側の取り消し（ロールバック）に備えて、控えは消さない。もう戻っている行には使わない
  return true
}
