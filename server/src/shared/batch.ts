import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import HolidayJp from '@holiday-jp/holiday_jp'
import { scheduleImpact, type DatedChild, type ScheduleImpact } from './schedule-impact'
import { moveChildren } from './save-schedule'
import { canRestoreSchedule, reverseSchedule, scheduleContext, type ScheduleContext } from './schedule-restore'
import { listCompanyDays, type CompanyDay } from './company-days'
import { toLocalDateKey } from './recurring-period'

export type BatchRequest = { ids: string[]; expected?: string; reason?: string } & (
  | { kind: 'shift'; days: number; business: boolean }
  | { kind: 'category' | 'assign'; value: string | null }
)
/** 一括変更を元に戻す。undo は、確定したときに返した undo_id */
export type BatchUndo = { undo: string }
export type BatchPreview = {
  signature: string
  /** 確定したときだけ。元に戻すときに渡す */
  undo_id?: string
  /** 元に戻したときだけ。あとから変わっていたので戻さなかった件数 */
  skipped?: number
  /** 日程の移動だけ。日付がないので対象から外した件数 */
  undated?: number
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

function delta(start: string, days: number, business: boolean, closed: CompanyDay[]): number {
  if (!business) return days
  const date = new Date(start.slice(0, 10) + 'T12:00:00')
  let n = 0
  for (let left = Math.abs(days); left > 0; ) {
    n += Math.sign(days)
    date.setDate(date.getDate() + Math.sign(days))
    if (!Number.isFinite(date.getTime())) throw new Error('日付が不正です')
    const key = toLocalDateKey(date)
    if (date.getDay() !== 0 && date.getDay() !== 6 && !HolidayJp.isHoliday(date) && !closed.some((day) => day.start_date <= key && key <= day.end_date)) left--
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
const days = (d: Dates): Dates => ({ start_date: d.start_date?.slice(0, 10) || null, due_date: d.due_date?.slice(0, 10) || null })
const sameDates = (a: Dates, b: Dates): boolean => fmt(days(a)) === fmt(days(b))

type Write<T> = (task: T, patch: Patch, op: string, now: string, direct: boolean) => void
type Field = 'category_id' | 'assignee_id'
type Entry = { owner: string; undo:
  | { kind: 'shift'; tasks: ScheduleImpact['tasks']; children: ScheduleImpact['children']; context?: ScheduleContext }
  | { kind: Field; rows: { id: string; before: string | null; after: string | null }[] } }
// gantt-undo と同じく、控えはメモリだけに持つ。DBを替えたときや再起動後は戻せない
const history = new WeakMap<Database.Database, Map<string, Entry>>()
function remember(db: Database.Database, entry: Entry): string {
  const entries = history.get(db) ?? new Map<string, Entry>()
  history.set(db, entries)
  const id = crypto.randomUUID()
  entries.set(id, entry)
  if (entries.size > 32) entries.delete(entries.keys().next().value!)
  return id
}
const EDGES = 'SELECT predecessor_todo_id,successor_todo_id,lag_days FROM TodoDependencies ORDER BY created_at,id'
const CHILDREN = 'SELECT id,todo_id,title,start_date,due_date FROM SubTasks WHERE todo_id=? ORDER BY id'

/** 変えた直後の値のままのものだけを、変える前に戻す。あとから変わった分は残して件数を返す */
function undoBatch<T extends Task>(db: Database.Database, id: string, lookup: (id: string) => T, write: Write<T>, user?: string): BatchPreview {
  return db.transaction(() => {
    const entry = history.get(db)?.get(id)
    if (!entry || entry.owner !== (user ?? '')) throw new Error('変更直後の控えがないため元に戻せません。')
    const { undo } = entry
    const op = crypto.randomUUID(),
      now = new Date().toISOString()
    const changes: BatchPreview['changes'] = []
    // 消したタスクと、見られなくなったタスクは戻さない
    const find = (taskId: string): T | undefined => {
      try { return lookup(taskId) } catch { return undefined }
    }
    let skipped = 0
    if (undo.kind === 'shift' && undo.context && undo.tasks.every((row) => find(row.id)) && canRestoreSchedule(db, undo, undo.context)) {
      // まわりも変わっていなければ、控えの日付をそのまま書く（連鎖を計算し直すと、完了した後続などが元の日付に戻らない）
      const impact = reverseSchedule(undo)
      for (const row of impact.tasks) {
        const task = lookup(row.id)
        changes.push({ id: row.id, title: task.title, who: task.assignee_name || '', direct: true, before: fmt(row.before), after: fmt(row.after) })
        write(task, row.after, op, now, true)
      }
      moveChildren(db, impact, op, now, user)
    } else if (undo.kind === 'shift') {
      const current = new Map<string, DatedChild & { title: string }>()
      const list = (taskId: string): (DatedChild & { title: string })[] => {
        const rows = db.prepare(CHILDREN).all(taskId) as (DatedChild & { title: string })[]
        for (const row of rows) current.set(row.id, row)
        return rows
      }
      const kids = new Map(undo.children.map((row) => [row.id, row]))
      const moved = (child: DatedChild): boolean => kids.has(child.id) && sameDates(kids.get(child.id)!.after, child)
      const edits = new Map<string, Dates & { move: true; keep: boolean; delta: number }>()
      for (const row of undo.tasks) {
        const task = find(row.id)
        if (!task || !sameDates(task, row.after)) { skipped++; continue }
        const from = row.after.start_date ?? row.after.due_date, to = row.before.start_date ?? row.before.due_date
        edits.set(row.id, { ...row.before, move: true, keep: ['done', 'archived'].includes(task.status), delta: from && to ? (Date.parse(to) - Date.parse(from)) / 86400000 : 0 })
      }
      const impact = scheduleImpact('', db.prepare(EDGES).all() as Parameters<typeof scheduleImpact>[1], lookup,
        (taskId) => {
          // 動かさないサブタスクの期限より前には、親の期限を戻さない（計算の中で足される分を先に引いておく）
          const delta = edits.get(taskId)?.delta
          return list(taskId).map((child) => delta && !moved(child) ? shift(child.due_date, -delta) : child.due_date).filter(Boolean).sort().pop() || null
        },
        (taskId) => list(taskId).filter((child) => !edits.has(taskId) || moved(child)), undefined, edits)
      for (const row of impact.tasks) {
        const task = lookup(row.id)
        changes.push({ id: row.id, title: task.title, who: task.assignee_name || '', direct: edits.has(row.id), before: fmt(row.before), after: fmt(row.after) })
      }
      // 先行の日程に合わせて、元の日付にならなかったものも「戻していない」に数える
      const landed = new Map(impact.tasks.map((row) => [row.id, row.after]))
      skipped += undo.tasks.filter((row) => edits.has(row.id) && !sameDates(landed.get(row.id) ?? row.after, row.before)).length
      const restored = new Set(impact.children.map((row) => row.id))
      skipped += undo.children.filter((row) => !restored.has(row.id)).length
      for (const row of impact.tasks) write(lookup(row.id), row.after, op, now, edits.has(row.id))
      moveChildren(db, impact, op, now, user)
    } else {
      const table = undo.kind === 'assignee_id' ? 'Users WHERE is_active=1 AND deleted_at IS NULL AND id=?' : 'Categories WHERE id=?'
      for (const row of undo.rows) {
        const task = find(row.id)
        const gone = row.before !== null && !db.prepare('SELECT 1 FROM ' + table).get(row.before)
        if (!task || gone || (undo.kind === 'assignee_id' && task.personal_owner_id) || (task[undo.kind] ?? null) !== row.after) { skipped++; continue }
        changes.push({ id: row.id, title: task.title, who: task.assignee_name || '', direct: true, before: row.after ?? '', after: row.before ?? '' })
        write(task, { [undo.kind]: row.before }, op, now, true)
      }
    }
    db.prepare('UPDATE TodoChangeLogs SET reason_text=? WHERE operation_id=?').run('一括変更を元に戻しました', op)
    history.get(db)?.delete(id)
    return { signature: '', changes, skipped }
  })()
}

// 予告も確定も同じ関数を通す。更新するID・日付はDBから組み立てる。
export function runBatch<T extends Task>(
  db: Database.Database,
  req: BatchRequest | BatchUndo,
  lookup: (id: string) => T,
  write: Write<T>,
  user?: string
): BatchPreview {
  if ('undo' in req) return undoBatch(db, req.undo, lookup, write, user)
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
    let undo: Entry['undo']
    let undated: number | undefined
    const push = (id: string, patch: Patch, before: string, after: string): void => {
      const task = read(id)
      changes.push({ id, title: task.title, who: task.assignee_name || '', direct: selected.has(id), before, after })
      patches.set(id, patch)
    }
    if (req.kind === 'shift') {
      if (!Number.isInteger(req.days) || !req.days || Math.abs(req.days) > 365 || typeof req.business !== 'boolean')
        throw new Error('移動は前後1〜365日で指定してください')
      const closed = req.business ? listCompanyDays(db).filter((day) => day.kind === 'closed') : []
      // 日付のないタスクは動かせないので外し、残りだけを動かす
      const dated = req.ids.filter((id) => read(id).start_date || read(id).due_date)
      if (!dated.length) throw new Error('日付のない「' + read(req.ids[0]).title + '」を選択から外してください')
      undated = req.ids.length - dated.length
      const edits = new Map(
        dated.map((id) => {
          const task = read(id),
            anchor = (task.start_date || task.due_date)!
          const n = delta(anchor, req.days, req.business, closed)
          return [id, { start_date: shift(task.start_date, n), due_date: shift(task.due_date, n), move: true }]
        })
      )
      const edges = db.prepare(EDGES).all() as Parameters<typeof scheduleImpact>[1]
      const children = db.prepare(CHILDREN)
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
      for (const id of req.ids) if (!edits.has(id)) selected.delete(id)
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
      const shifted: Extract<Entry['undo'], { kind: 'shift' }> = { kind: 'shift', ...impact }
      undo = shifted
      move = () => {
        moveChildren(db, impact, op, now, user)
        shifted.context = scheduleContext(db, impact)
      }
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
      const field = req.kind === 'assign' ? 'assignee_id' : 'category_id'
      undo = { kind: field, rows: [...patches.keys()].map((id) => ({ id, before: read(id)[field] ?? null, after: req.value })) }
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
      return { signature, changes, undated, undo_id: remember(db, { owner: user ?? '', undo }) }
    }
    return { signature, changes, undated }
  })()
}
