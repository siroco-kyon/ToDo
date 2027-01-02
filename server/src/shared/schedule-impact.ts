import { dependencyCascadeOrder } from './dependency-order'

type Dates = { start_date: string | null; due_date: string | null }
type Task = Dates & { id: string; status: string; list_mode: number }
type Edge = { predecessor_todo_id: string; successor_todo_id: string; lag_days: number }
export type DatedChild = Dates & { id: string; todo_id: string }
export type ScheduleChange = { id: string; before: Dates; after: Dates }
/** keep は、先行の日程に合わせず、渡した日付のまま置く（完了したタスクを元の日付に戻すとき） */
export type ScheduleEdit = Dates & { move: boolean; keep?: boolean }
export type ScheduleImpact = { tasks: ScheduleChange[]; children: ScheduleChange[] }

const day = (value: string): number => Date.parse(value.slice(0, 10) + 'T00:00:00Z') / 86400000
const plus = (value: string, days: number): string => new Date((day(value) + days) * 86400000).toISOString().slice(0, 10)
const dates = (value: Dates): Dates => ({ start_date: value.start_date?.slice(0, 10) || null, due_date: value.due_date?.slice(0, 10) || null })
const later = (a: string | null, b: string | null): string | null => !b || (a && a > b) ? a : b

function shiftDays(before: Dates, after: Dates): number {
  const start = before.start_date && after.start_date ? day(after.start_date) - day(before.start_date) : null
  const end = before.due_date && after.due_date ? day(after.due_date) - day(before.due_date) : null
  if (start !== null && end !== null) return start === end ? start : 0
  if (!before.start_date && !after.start_date) return end ?? 0
  if (!before.due_date && !after.due_date) return start ?? 0
  return 0
}

// 画面と両DBで同じ順序・日付計算を使う。依存先を読むときは計算済みの値を優先。
export function scheduleImpact(
  root: string, edges: Edge[], lookup: (id: string) => Task | undefined,
  latestChildDue: (id: string) => string | null, childrenOf: (id: string) => DatedChild[],
  edit?: ScheduleEdit, edits?: Map<string, ScheduleEdit>,
  /** 日付の欄を直して、もう書いてあるとき。起点の、変える前の日付と、サブタスクに合わせて延ばす前の（欄に入れた）期限 */
  written?: Dates & { asked_due?: string | null }
): ScheduleImpact {
  const incoming = new Map<string, Edge[]>()
  for (const edge of edges) {
    if (!incoming.has(edge.successor_todo_id)) incoming.set(edge.successor_todo_id, [])
    incoming.get(edge.successor_todo_id)!.push(edge)
  }
  const result: ScheduleImpact = { tasks: [], children: [] }
  const calculated = new Map<string, Dates>()
  const read = (id: string): Task => {
    const task = lookup(id)
    if (!task) throw new Error('関連する日程を確認できません。表示範囲や最新の情報を確認してください。')
    return task
  }
  // 複数の起点を仮の頂点につなぎ、合流する後続も一度だけ計算する。
  const order = edits ? dependencyCascadeOrder('', [...edges,...Array.from(edits.keys(), id=>({
    predecessor_todo_id:'',successor_todo_id:id,lag_days:0
  }))]).slice(1) : dependencyCascadeOrder(root,edges)
  for (const id of order) {
    const direct=edits?.get(id) ?? (id===root ? edit : undefined)
    const task = read(id)
    const before = dates(task)
    // 完了・保管後の日程は後続の自動調整から外す。さらに先の依存は記録済みの日付から計算する。
    if (!direct && (task.status === 'done' || task.status === 'archived')) {
      calculated.set(id, before)
      continue
    }
    const after = direct ? dates(direct) : { ...before }
    // 日付を直接変えたタスクの、変える前の日付（連鎖だけで動くタスクは undefined）
    const was = direct ? before : id === root && written ? dates(written) : undefined
    let required: string | null = null
    for (const edge of direct?.keep ? [] : incoming.get(id) ?? []) {
      const prior = calculated.get(edge.predecessor_todo_id) ?? dates(read(edge.predecessor_todo_id))
      const end = later(prior.start_date, prior.due_date)
      if (end) required = later(required, plus(end, 1 + Math.max(0, Math.min(60, Math.round(edge.lag_days || 0)))))
    }
    const first = after.start_date && after.due_date && after.due_date < after.start_date
      ? after.due_date : after.start_date ?? after.due_date
    const constrained = required && first !== required
    if (required && constrained && direct?.move && first && !(after.start_date && after.due_date)) {
      // 開始日か期限だけのタスクは、日程ごと動かしても、もう片方を書き込まない
      if (after.start_date) after.start_date = required
      else after.due_date = required
    } else if (required && constrained) {
      // 長さは、欄に入れた日付で測る。サブタスクに合わせて延ばした期限で測ると、早めたのに期限と後続が後ろへずれる
      const asked = was && written?.asked_due?.slice(0, 10)
      const end = asked && after.start_date && asked >= after.start_date ? asked : after.due_date
      const duration = after.start_date && end ? Math.abs(day(end) - day(after.start_date)) : 0
      // 開始だけを変えて先行の日程に合わせ直すときは、期限を動かさない（変えた日数だけ、期限と後続までずれてしまう）
      const startOnly = was && after.start_date !== was.start_date && after.due_date && after.due_date === was.due_date
      after.start_date = required
      if (!startOnly) {
        if (!task.list_mode || after.due_date) after.due_date = plus(required, duration)
      } else if (required > after.due_date!) {
        // 期限より後まで押されるときは、元の長さのまま後ろへずらす
        after.due_date = plus(required, was.start_date ? Math.abs(day(was.due_date!) - day(was.start_date)) : 0)
      }
    }
    // 直接変えたタスクの子は、日程ごと動かしたときだけ動かす。連鎖で動くタスクの子は、いつも同じ日数だけ動かす
    const delta = was ? (direct?.move ? shiftDays(before, after) : 0) : constrained && first ? day(required!) - day(first) : 0
    if (!task.list_mode && (constrained || direct)) {
      const max = latestChildDue(id)
      const childDue = max && delta ? plus(max, delta) : max
      // 期限がないときに子の期限を入れても、開始より前にしない
      after.due_date = later(after.due_date, childDue && !after.due_date ? later(childDue, after.start_date) : childDue)
    }
    calculated.set(id, after)
    if (before.start_date === after.start_date && before.due_date === after.due_date) continue
    result.tasks.push({ id, before, after })
    if (delta) {
      for (const child of childrenOf(id)) {
        if (!child.start_date && !child.due_date) continue
        result.children.push({ id: child.id, before: dates(child), after: {
          start_date: child.start_date && plus(child.start_date, delta),
          due_date: child.due_date && plus(child.due_date, delta)
        } })
      }
    }
  }
  return result
}

// 保存するIDや日付をクライアントに決めさせず、DBの再計算結果と比較するだけに使う。
export function scheduleSignature(impact: ScheduleImpact): string {
  const ordered = (changes: ScheduleChange[]): ScheduleChange[] => changes.slice().sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1)
  return JSON.stringify([ordered(impact.tasks), ordered(impact.children)])
}
