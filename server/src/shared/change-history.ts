// 既存の履歴は理由不明（NULL）のまま残す。新しい操作はタスク・子・後続で同じIDを使う。
export function migrateChangeHistory(db: { prepare(sql: string): { all(): unknown[]; run(): unknown } }): void {
  for (const table of ['TodoChangeLogs', 'SubTaskChangeLogs']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (!columns.some((column) => column.name === 'operation_id')) {
      db.prepare(`ALTER TABLE ${table} ADD COLUMN operation_id TEXT`).run()
    }
    if (table === 'TodoChangeLogs' && !columns.some(column=>column.name==='reason_text')) {
      db.prepare('ALTER TABLE TodoChangeLogs ADD COLUMN reason_text TEXT').run()
    }
    if (table === 'TodoChangeLogs' && !columns.some((column) => column.name === 'change_reason')) {
      db.prepare('ALTER TABLE TodoChangeLogs ADD COLUMN change_reason TEXT').run()
    }
  }
}

// 同じミリ秒内の調整や取り消しも、同一項目について書き込んだ順で返す。
// メモは更新があったことだけが必要なので本文は返さない。
export const CHANGES_BY_RANGE_SQL = `
  SELECT id, todo_id, subtask_id, field, old_value, new_value, created_at, operation_id, change_reason
  FROM (
    SELECT id, todo_id, NULL AS subtask_id, field,
           CASE WHEN field = 'memo' THEN NULL ELSE old_value END AS old_value,
           CASE WHEN field = 'memo' THEN NULL ELSE new_value END AS new_value,
           created_at, operation_id, change_reason, rowid AS seq
    FROM TodoChangeLogs
    WHERE field IN ('progress', 'start_date', 'due_date', 'memo') AND date(created_at, 'localtime') BETWEEN ? AND ?
    UNION ALL
    SELECT id, todo_id, subtask_id, field, old_value, new_value, created_at, operation_id,
           CASE WHEN operation_id IS NOT NULL THEN 'direct' END, rowid AS seq
    FROM SubTaskChangeLogs
    WHERE field IN ('progress', 'due_date') AND date(created_at, 'localtime') BETWEEN ? AND ?
  )
  ORDER BY created_at ASC, seq ASC`
