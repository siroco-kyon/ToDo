import type Database from 'better-sqlite3'

export function normalizeTimeKey(value: string | null | undefined): string | null {
  if (!value) return null
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

export function shiftTimeKey(value: string, deltaMinutes: number): string {
  const normalized = normalizeTimeKey(value)
  if (!normalized) return value

  const [hours, minutes] = normalized.split(':').map(Number)
  const last = 23 * 60 + 45
  // 旧版で23:59になった予定も、最後の15分枠を基準に動かす。
  const start = Math.min(last, hours * 60 + minutes)
  const totalMinutes = Math.min(last, Math.max(0, start + deltaMinutes))
  const nextHours = Math.floor(totalMinutes / 60)
  const nextMinutes = totalMinutes % 60
  return `${String(nextHours).padStart(2, '0')}:${String(nextMinutes).padStart(2, '0')}`
}

export interface PlanMove { id: string; from: string; to: string }

// 途中で別の端末から時刻が変わった場合は、移動も取り消しもすべて見送る。
export function movePlanTimes(db: Database.Database, date: string, changes: PlanMove[], owner?: {
  id: string
  check: (todo: string) => void
}): void {
  if (typeof date !== 'string' || !Array.isArray(changes)) throw new Error('予定の指定が正しくありません')
  const update = db.prepare(`UPDATE DailyPlanItems SET scheduled_start = ?, updated_at = ?
    WHERE id = ? AND plan_date = ? AND scheduled_start = ?${owner ? ' AND user_id = ?' : ''}
    RETURNING todo_id`)
  db.transaction(() => {
    const now = new Date().toISOString()
    for (const { id, from, to } of changes) {
      if (typeof id !== 'string' || typeof from !== 'string' || typeof to !== 'string' ||
        normalizeTimeKey(from) !== from || normalizeTimeKey(to) !== to) throw new Error('予定の時刻が正しくありません')
      const row = update.get(to, now, id, date, from, ...(owner ? [owner.id] : [])) as { todo_id: string } | undefined
      if (!row) throw new Error('予定が変わったため、時刻を変更できませんでした。時間割を確認してください')
      owner?.check(row.todo_id)
    }
  })()
}
