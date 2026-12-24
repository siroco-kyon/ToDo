import crypto from 'crypto'
import { getDb } from './connection'
import type { RunningState, WorkLog } from './types'

export function startTimer(userId: string, todoId: string): RunningState {
  const db = getDb()
  return db.transaction(() => {
    // 切替先を先に検証し、旧タイマーの停止だけが確定する部分更新を防ぐ。
    const target = db.prepare('SELECT id, status FROM Todos WHERE id = ?').get(todoId) as { id: string; status: string } | undefined
    if (!target) throw new Error('開始するタスクが見つかりません')
    if (target.status === 'on_hold') throw new Error('保留中のタスクは、進行中に戻してから計測を開始してください')

    // 実行中のタイマーがあれば自動停止（WorkLog 記録）してから開始する。
    // 同じタスクを再度開始した場合は計測中のものを維持する（リセットしない）。
    const existing = db.prepare('SELECT * FROM RunningState WHERE user_id = ?').get(userId) as RunningState | undefined
    if (existing) {
      if (existing.todo_id === todoId) return existing
      stopTimer(userId)
    }
    const now = new Date().toISOString()
    db.prepare('INSERT INTO RunningState (user_id, todo_id, start_time) VALUES (?, ?, ?)').run(userId, todoId, now)
    return { user_id: userId, todo_id: todoId, start_time: now }
  })()
}

export function stopTimer(userId: string, note?: string): WorkLog {
  const db = getDb()
  return db.transaction(() => {
    const running = db.prepare('SELECT * FROM RunningState WHERE user_id = ?').get(userId) as RunningState | undefined
    if (!running) {
      throw new Error('実行中のタイマーがありません')
    }
    const workLog = recordWork(running, new Date().toISOString(), note ?? '')
    db.prepare('DELETE FROM RunningState WHERE user_id = ?').run(userId)
    return workLog
  })()
}

function recordWork(running: RunningState, endTime: string, note: string): WorkLog {
  const db = getDb()
  const durationSeconds = Math.floor((Date.parse(endTime) - Date.parse(running.start_time)) / 1000)
  const id = crypto.randomUUID()
  db.prepare(
    `INSERT INTO WorkLogs (id, todo_id, user_id, start_time, end_time, duration_seconds, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, running.todo_id, running.user_id, running.start_time, endTime, durationSeconds, note, new Date().toISOString())
  return db.prepare('SELECT * FROM WorkLogs WHERE id = ?').get(id) as WorkLog
}

/** 席に戻ってから答えるまでの時間。これより短ければ、作業の続きとはみなさない */
const ANSWER_MS = 60000

/**
 * 計測の途中の from〜to（席を離れていた時間）を作業時間から除く。from までを作業ログにし、
 * resume なら to から計測を続ける。そうでなければ、to から今までの作業も作業ログにして計測を止める。
 */
export function cutTimer(userId: string, from: number, to: number, resume: boolean): { workLogs: WorkLog[]; running: RunningState | null } {
  const db = getDb()
  return db.transaction(() => {
    const running = getRunningState(userId)
    if (!running) throw new Error('実行中のタイマーがありません')
    const start = Date.parse(running.start_time)
    // 端末との時計の差で、開始より少し前や、今より少し先の時刻が届くことがある
    const now = Date.now()
    const cutFrom = Math.max(from, start)
    const cutTo = Math.min(to, now)
    if (!(cutFrom <= cutTo)) throw new Error('除く時間の指定が不正です')
    const workLogs: WorkLog[] = []
    if (cutFrom - start >= 1000) workLogs.push(recordWork(running, new Date(cutFrom).toISOString(), ''))
    const resumed = { ...running, start_time: new Date(cutTo).toISOString() }
    if (resume) db.prepare('UPDATE RunningState SET start_time = ? WHERE user_id = ?').run(resumed.start_time, userId)
    else {
      if (now - cutTo >= ANSWER_MS) workLogs.push(recordWork(resumed, new Date(now).toISOString(), ''))
      db.prepare('DELETE FROM RunningState WHERE user_id = ?').run(userId)
    }
    return { workLogs, running: getRunningState(userId) ?? null }
  })()
}

export function getRunningState(userId: string): RunningState | undefined {
  return getDb().prepare('SELECT * FROM RunningState WHERE user_id = ?').get(userId) as RunningState | undefined
}
