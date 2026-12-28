// 計画の「実際」（その日に計測した時間。React 非依存）
import type { WorkLogSummaryRow } from '../types'
import { toDateKey } from './dueDate'

/** 計測中の作業 */
export interface RunningWork {
  todoId: string
  startTime: string
}

/**
 * タスクごとの、その日の作業時間（秒）。計測中の分も足す。
 * 日をまたいだ計測は、作業時間の画面と同じく、始めた日に数える
 */
export function actualSeconds(logs: Array<Pick<WorkLogSummaryRow, 'todo_id' | 'duration_seconds'>>, running: RunningWork | null, date: string, now: number): Map<string, number> {
  const total = new Map<string, number>()
  const add = (id: string, seconds: number): void => { if (seconds > 0) total.set(id, (total.get(id) ?? 0) + seconds) }
  for (const log of logs) add(log.todo_id, log.duration_seconds)
  if (running && toDateKey(new Date(running.startTime)) === date) add(running.todoId, Math.max(1, Math.floor((now - Date.parse(running.startTime)) / 1000)))
  return total
}

/** 予定の行に出す時間。同じタスクを2回予定に入れた日は、合計を先の行にだけ出す（両方に出すと、足した数が合わない） */
export function actualByItem(items: Array<{ id: string; todo_id: string }>, actual: ReadonlyMap<string, number>): Map<string, number> {
  const shown = new Set<string>()
  const byItem = new Map<string, number>()
  for (const { id, todo_id: todoId } of items) {
    const seconds = actual.get(todoId)
    if (seconds && !shown.has(todoId)) byItem.set(id, seconds)
    shown.add(todoId)
  }
  return byItem
}
