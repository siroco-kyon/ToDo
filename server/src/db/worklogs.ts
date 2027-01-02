import { getDb } from './connection'
import { getWorkLogMonths, type WorkLogMonths } from '../shared/worklog-months'
import type { TodayWorkLog, WorkLog, WorkLogSummaryRow } from './types'

/** All time logged against a single todo, across the whole team. */
export function getWorkLogsByTodo(todoId: string): WorkLog[] {
  return getDb()
    .prepare(`SELECT wl.*, u.display_name AS user_name FROM WorkLogs wl LEFT JOIN Users u ON u.id = wl.user_id
      WHERE wl.todo_id = ? ORDER BY wl.start_time DESC`)
    .all(todoId) as WorkLog[]
}

export function getTodayWorkLogs(userId: string): TodayWorkLog[] {
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayEnd = new Date()
  todayEnd.setHours(23, 59, 59, 999)

  return getDb()
    .prepare(
      `SELECT wl.*, t.title, c.name AS category
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.user_id = ? AND wl.start_time >= ? AND wl.start_time <= ?
       ORDER BY t.id, wl.start_time`
    )
    .all(userId, todayStart.toISOString(), todayEnd.toISOString()) as TodayWorkLog[]
}

/** CSVエクスポート用: 本人の全作業ログをタスク名・カテゴリ付きで返す。 */
export function getAllWorkLogRows(userId: string): WorkLogSummaryRow[] {
  return getDb()
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name AS category_name, c.color AS category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.user_id = ?
       ORDER BY wl.start_time ASC`
    )
    .all(userId) as WorkLogSummaryRow[]
}

export function getWorkLogsByDate(userId: string, dateStr: string): WorkLogSummaryRow[] {
  return getDb()
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name AS category_name, c.color AS category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.user_id = ? AND date(wl.start_time, 'localtime') = ?
       ORDER BY wl.start_time ASC`
    )
    .all(userId, dateStr) as WorkLogSummaryRow[]
}

export function getWorkLogsSummary(userId: string, days: number): WorkLogSummaryRow[] {
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  from.setHours(0, 0, 0, 0)

  return getDb()
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name AS category_name, c.color AS category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.user_id = ? AND wl.start_time >= ?
       ORDER BY wl.start_time DESC`
    )
    .all(userId, from.toISOString()) as WorkLogSummaryRow[]
}

/** 月別の合計（YYYY-MM から YYYY-MM まで）。本人の分だけ */
export function getWorkLogsMonthly(userId: string, fromMonth: string, toMonth: string): WorkLogMonths {
  return getWorkLogMonths(getDb(), userId, fromMonth, toMonth)
}
