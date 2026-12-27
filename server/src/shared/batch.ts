import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import HolidayJp from '@holiday-jp/holiday_jp'
import { scheduleImpact, type DatedChild } from './schedule-impact'
import { moveChildren } from './save-schedule'

export type BatchRequest = { ids: string[]; expected?: string; reason?: string } & (
  | { kind: 'shift'; days: number; business: boolean }
  | { kind: 'category' | 'assign'; value: string | null }
)
export type BatchPreview = {
  signature: string
  changes: {
    id: string
    title: string
    who: string
    direct: boolean
    before: string
    after: string
    child?: boolean
  }[]
}
type Dates = { start_date: string | null; due_date: string | null }
type Task = Dates & {
  status: string
  id: string
  title: string
  list_mode: number
  category_name: string | null
  category_id: string | null
  assignee_id?: string | null
  assignee_name?: string | null
  personal_owner_id?: string | null
}
type Patch = Partial<Dates> & { category_id?: string | null; assignee_id?: string | null }

function delta(start: string, days: number, business: boolean): number {
  if (!business) return days
  const date = new Date(start.slice(0, 10) + 'T12:00:00')
  let n = 0
  for (let left = Math.abs(days); left > 0; ) {
    n += Math.sign(days)
    date.setDate(date.getDate() + Math.sign(days))
    if (!Number.isFinite(date.getTime())) throw new Error('日付が不正です')
    if (date.getDay() !== 0 && date.getDay() !== 6 && !HolidayJp.isHoliday(date)) left--
  }
  return n
}
function shift(date: string | null, n: number): string | null {
  if (!date) return null
  return new Date(Date.parse(date.slice(0, 10) + 'T00:00:00Z') + 86400000 * n).toISOString().slice(0, 10)
}
function fmt(d: Dates): string {
  return [d.start_date || '未定', d.due_date || '未定'].join(' 〜 ')
}

// 予告も確定も同じ関数を通す。更新するID・日付はDBから組み立てる。
export function runBatch<T extends Task>(
  db: Database.Database,
  req: BatchRequest,
  lookup: (id: string) => T,
  write: (task: T, patch: Patch, op: string, now: string, direct: boolean) => void,
  user?: string
): BatchPreview {
  return db.transaction(() => {
    if (
      !Array.isArray(req.ids) ||
      !req.ids.length ||
      req.ids.length > 200 ||
      req.ids.some((id) => typeof id !== 'string' || !id) ||
      new Set(req.ids).size !== req.ids.length
    )
      throw new Error('対象を1〜200件選んでください')
    if (req.reason !== undefined && (typeof req.reason !== 'string' || req.reason.length > 300))
      throw new Error('理由は300文字以内で入力してください')
    const selected = new Set(req.ids)
    const cache = new Map<string, T>()
    function read(id: string): T {
      if (!cache.has(id)) cache.set(id, lookup(id))
      const row = cache.get(id)
      if (!row) throw new Error('対象のタスクが見つかりません')
      return row
    }
    const changes: BatchPreview['changes'] = []
    const patches = new Map<string, Patch>()
    const op = crypto.randomUUID(),
      now = new Date().toISOString()
    let move = (): void => {}
    const push = (id: string, patch: Patch, before: string, after: string): void => {
      const task = read(id)
      changes.push({ id, title: task.title, who: task.assignee_name || '', direct: selected.has(id), before, after })
      patches.set(id, patch)
    }
    if (req.kind === 'shift') {
      if (!Number.isInteger(req.days) || !req.days || Math.abs(req.days) > 365 || typeof req.business !== 'boolean')
        throw new Error('移動は前後1〜365日で指定してください')
      const edits = new Map(
        req.ids.map((id) => {
          const task = read(id),
            anchor = task.start_date || task.due_date
          if (!anchor) throw new Error('日付のない「' + task.title + '」を選択から外してください')
          const n = delta(anchor, req.days, req.business)
          return [id, { start_date: shift(task.start_date, n), due_date: shift(task.due_date, n), move: true }]
        })
      )
      const edges = db
        .prepare('SELECT predecessor_todo_id,successor_todo_id,lag_days FROM TodoDependencies ORDER BY created_at,id')
        .all() as Parameters<typeof scheduleImpact>[1]
      const children = db.prepare('SELECT id,todo_id,title,start_date,due_date FROM SubTasks WHERE todo_id=? ORDER BY id')
      const childMap = new Map<string, DatedChild & { title: string }>()
      const list = (id: string) => {
        const rows = children.all(id) as (DatedChild & { title: string })[]
        for (const child of rows) childMap.set(child.id, child)
        return rows
      }
      const impact = scheduleImpact(
        '',
        edges,
        read,
        (id) =>
          list(id)
            .map((s) => s.due_date)
            .filter(Boolean)
            .sort()
            .pop() || null,
        list,
        undefined,
        edits
      )
      for (const row of impact.tasks) push(row.id, row.after, fmt(row.before), fmt(row.after))
      for (const row of impact.children) {
        const child = childMap.get(row.id)!
        changes.push({
          id: row.id,
          title: read(child.todo_id).title + ' › ' + child.title,
          who: '',
          child: true,
          direct: false,
          before: fmt(row.before),
          after: fmt(row.after)
        })
      }
      move = () => moveChildren(db, impact, op, now, user)
    } else {
      if (req.kind !== 'assign' && req.kind !== 'category') throw new Error('変更の種類が不正です')
      if (req.kind === 'assign' && !user) throw new Error('担当変更はチーム接続専用です')
      const sql =
        req.kind === 'assign'
          ? 'SELECT display_name AS name FROM Users WHERE id=? AND is_active=1 AND deleted_at IS NULL'
          : 'SELECT name FROM Categories WHERE id=?'
      const dest = req.value === null ? { name: '未設定' } : (db.prepare(sql).get(req.value) as { name: string } | undefined)
      if (!dest) throw new Error('変更先が見つかりません')
      for (const id of selected) {
        const task = read(id)
        if (req.kind === 'assign') {
          if (task.personal_owner_id) throw new Error('自分だけのタスクは担当を変更できません')
          if (task.assignee_id !== req.value) push(id, { assignee_id: req.value }, task.assignee_name || '未設定', dest.name)
        } else if (task.category_id !== req.value)
          push(id, { category_id: req.value }, task.category_name || '未設定', dest.name)
      }
    }
    const signature = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          req.kind,
          req.ids,
          changes,
          [...cache.values()].map((t) => [t.id, t.category_id, t.assignee_id, t.start_date, t.due_date]),
          [...patches]
        ])
      )
      .digest('hex')
    if (req.expected !== undefined) {
      if (signature !== req.expected) throw new Error('予告の後に変更がありました。もう一度確認してください')
      for (const [id, patch] of patches) write(read(id), patch, op, now, selected.has(id))
      move()
      if (req.reason?.trim())
        db.prepare('UPDATE TodoChangeLogs SET reason_text=? WHERE operation_id=?').run(req.reason.trim(), op)
    }
    return { signature, changes }
  })()
}
