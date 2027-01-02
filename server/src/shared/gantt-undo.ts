import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { dependencyCascadeOrder } from './dependency-order'
import { canRestoreSchedule, reverseSchedule, scheduleContext, type ScheduleContext } from './schedule-restore'
import type { ScheduleImpact } from './schedule-impact'

export type GanttChange =
  | { kind: 'create'; from: string; to: string; lag: number }
  | { kind: 'lag'; id: string; previous: number; lag: number }
  | { kind: 'remove'; id: string; previous: number }
  | { kind: 'undo'; id: string }

type Db = Database.Database
type Dates = { start_date: string | null; due_date: string | null }
type Edge = { id: string; predecessor_todo_id: string; successor_todo_id: string; lag_days: number }
type Actions = {
  access: (id: string) => void
  create: (from: string, to: string, lag: number) => Edge
  lag: (id: string, lag: number) => void
  remove: (id: string) => void
  child: (id: string, dates: Dates) => void
  /** 計算し直さずに、渡した日付をそのまま書く */
  restore: (impact: ScheduleImpact) => void
}
type EdgeChange = Exclude<GanttChange, { kind: 'undo' }>
// 外した依存関係は、元の ID で戻す（ID が変わると、その前の操作を「元に戻す」が断られる）
type Reverse = { kind: 'child'; id: string; dates: Dates } | Exclude<EdgeChange, { kind: 'create' }> | (Extract<EdgeChange, { kind: 'create' }> & { id: string })

const conflict = '日程または依存関係が変更されたため元に戻せません。最新の予定を確認してください。'

// 先行条件と、予定が連鎖する範囲だけを照合する。タスク名などの編集は妨げない。
function snapshot(db: Db, root: string, from?: string) {
  const edges = db.prepare('SELECT id, predecessor_todo_id, successor_todo_id, lag_days FROM TodoDependencies ORDER BY id').all() as Edge[]
  const ids = new Set(dependencyCascadeOrder(root, edges))
  const task = db.prepare('SELECT id, start_date, due_date, list_mode FROM Todos WHERE id = ?')
  const children = db.prepare('SELECT id, start_date, due_date FROM SubTasks WHERE todo_id = ? ORDER BY id')
  const tasks = [...ids].map(id => {
    const row = task.get(id) as (Dates & { id: string; list_mode: number }) | undefined
    if (!row) throw new Error(conflict)
    return row
  })
  const inbound = edges.filter(edge => ids.has(edge.successor_todo_id))
  // 動かないほうの先行（外した・つないだ相手も）の日程。変わっていたら、控えの日付は先行と食い違う
  const outside = [...new Set([...inbound.map(edge => edge.predecessor_todo_id), ...(from ? [from] : [])])].filter(id => !ids.has(id)).sort()
  return {
    tasks,
    children: [...ids].map(id => children.all(id)),
    edges: inbound,
    predecessors: outside.map(id => task.get(id))
  }
}

type Snapshot = ReturnType<typeof snapshot>

function changesBetween(now: Snapshot, before: Snapshot): ScheduleImpact {
  type Row = Dates & { id: string }
  const changed = (rows: Row[], originals: Row[]): ScheduleImpact['tasks'] => {
    const current = new Map(rows.map((row) => [row.id, row]))
    return originals.flatMap(({ id, start_date, due_date }) => {
      const row = current.get(id)
      if (!row || (row.start_date === start_date && row.due_date === due_date)) return []
      return [{ id, before: { start_date: row.start_date, due_date: row.due_date }, after: { start_date, due_date } }]
    })
  }
  return { tasks: changed(now.tasks, before.tasks), children: changed(now.children.flat() as Row[], before.children.flat() as Row[]) }
}
type Entry = { owner: string } & (
  | { root: string; from?: string; before: Snapshot; after: Snapshot; reverse: Reverse }
  | { impact: ScheduleImpact; context: ScheduleContext })
// 画面には操作IDだけを返す。DBを替えたときや再起動後は以前の控えを使わない。
const history = new WeakMap<Db, Map<string, Entry>>()

function add(db: Db, entry: Entry): string {
  const entries = history.get(db) ?? new Map<string, Entry>()
  history.set(db, entries)
  const key = randomUUID()
  entries.set(key, entry)
  if (entries.size > 128) entries.delete(entries.keys().next().value!)
  return key
}

function remember(db: Db, owner: string, root: string, before: Snapshot, reverse: Reverse, from?: string): string {
  return add(db, { owner, root, from, before, after: snapshot(db, root, from), reverse })
}

/** タスクの日程を保存した直後（同じトランザクションの中）に呼ぶ。後続・サブタスクまで、変える前の日付に戻せるようにする */
export function rememberSchedule(db: Db, owner: string, impact: ScheduleImpact): string | undefined {
  if (impact.tasks.length === 0) return undefined
  return add(db, { owner, impact, context: scheduleContext(db, impact) })
}

export function moveGanttChild<T extends object>(db: Db, owner: string, id: string, save: () => T): T & { gantt_undo_id: string } {
  return db.transaction(() => {
    const row = db.prepare('SELECT todo_id, start_date, due_date FROM SubTasks WHERE id = ?').get(id) as (Dates & { todo_id: string }) | undefined
    if (!row) throw new Error('サブタスクが見つかりません。再読み込みしてください')
    const { todo_id, ...dates } = row
    const before = snapshot(db, todo_id)
    const updated = save()
    return { ...updated, gantt_undo_id: remember(db, owner, todo_id, before, { kind: 'child', id, dates }) }
  })()
}

function changeEdge(db: Db, action: EdgeChange, ops: Actions): Exclude<Reverse, { kind: 'child' }> {
  if (action.kind === 'create') {
    ops.access(action.from)
    ops.access(action.to)
    const saved = ops.create(action.from, action.to, action.lag)
    return { kind: 'remove', id: saved.id, previous: saved.lag_days }
  }
  const edge = db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(action.id) as Edge | undefined
  if (!edge || edge.lag_days !== action.previous) throw new Error('依存関係が変更されました。最新の予定を確認してください。')
  ops.access(edge.predecessor_todo_id)
  ops.access(edge.successor_todo_id)
  if (action.kind === 'lag') {
    ops.lag(action.id, action.lag)
    return { kind: 'lag', id: edge.id, previous: action.lag, lag: edge.lag_days }
  }
  if (action.kind !== 'remove') throw new Error('不正な操作です')
  ops.remove(edge.id)
  return { kind: 'create', id: edge.id, from: edge.predecessor_todo_id, to: edge.successor_todo_id, lag: edge.lag_days }
}

export function changeGantt(db: Db, owner: string, action: GanttChange, ops: Actions): string | null {
  return db.transaction(() => {
    if (action.kind !== 'undo') {
      const root = action.kind === 'create' ? action.to : (db.prepare('SELECT successor_todo_id FROM TodoDependencies WHERE id = ?')
        .get(action.id) as Edge | undefined)?.successor_todo_id
      const from = action.kind === 'create' ? action.from : (db.prepare('SELECT predecessor_todo_id FROM TodoDependencies WHERE id = ?')
        .get(action.id) as Edge | undefined)?.predecessor_todo_id
      if (!root) throw new Error('依存関係が見つかりません')
      ops.access(root)
      const before = snapshot(db, root)
      return remember(db, owner, root, before, changeEdge(db, action, ops), from)
    }

    const entry = history.get(db)?.get(action.id)
    if (!entry || entry.owner !== owner) throw new Error('変更直後の日程を確認できないため元に戻せません。')
    if ('impact' in entry) {
      for (const task of entry.impact.tasks) {
        if (!db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(task.id)) throw new Error(conflict)
        ops.access(task.id)
      }
      if (!canRestoreSchedule(db, entry.impact, entry.context)) throw new Error(conflict)
      ops.restore(reverseSchedule(entry.impact))
      history.get(db)?.delete(action.id)
      return null
    }
    const { root, from, before, after, reverse } = entry
    for (const task of after.tasks) ops.access(task.id)
    if (JSON.stringify(snapshot(db, root, from)) !== JSON.stringify(after)) throw new Error(conflict)

    // 逆操作でも連鎖する。まだ元と異なる日程は、後続・サブタスクとも控えの日付をそのまま書く。
    if (reverse.kind === 'child') ops.child(reverse.id, reverse.dates)
    else {
      const { id } = changeEdge(db, reverse, ops)
      if (reverse.kind === 'create') db.prepare('UPDATE TodoDependencies SET id = ? WHERE id = ?').run(reverse.id, id)
    }
    ops.restore(changesBetween(snapshot(db, root), before))
    const restored = snapshot(db, root)
    if (JSON.stringify(restored.tasks) !== JSON.stringify(before.tasks) ||
        JSON.stringify(restored.children) !== JSON.stringify(before.children)) throw new Error(conflict)
    history.get(db)?.delete(action.id)
    return null
  })()
}

/** 日程の「元に戻す」と、同じ操作で変えた項目の保存を、1つのトランザクションで行う。
 *  保存を断られて日程も巻き戻ったときは、控えも残してもう一度戻せるようにする */
export function undoScheduleAnd<T>(db: Db, id: string, undo: () => unknown, save: () => T): T {
  const entry = history.get(db)?.get(id)
  try {
    return db.transaction(() => { undo(); return save() })()
  } catch (error) {
    if (entry) history.get(db)?.set(id, entry)
    throw error
  }
}
