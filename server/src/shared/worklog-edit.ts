import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { WORKLOG_UNDO_ORDER } from './worklog-undo-order'

type Db = Database.Database
type Log = {
  id: string
  todo_id: string
  user_id?: string
  start_time: string
  end_time: string
  edit_version: string | null
  duration_seconds: number
  note: string | null
  created_at: string
}
type Expected = Pick<Log, 'id' | 'start_time' | 'end_time' | 'edit_version'>
export type WorkLogChange =
  | { kind: 'edit'; expected: Expected; start: string; end: string; todoId?: string }
  | { kind: 'delete'; expected: Expected }
  | { kind: 'undo'; token: string }

export function installWorkLogVersion(db: Db): void {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('WorkLogs') WHERE name='edit_version'").get()) {
    db.exec('ALTER TABLE WorkLogs ADD COLUMN edit_version TEXT')
  }
}

// 削除した行の復元は、操作した本人が控えの番号を返したときだけ。画面から行の追加は受け付けない。
type Undo = { before: Log; after: Expected | null }
const histories = new WeakMap<Db, Map<string, Undo>>()
const conflict = '別の画面で作業ログが変更または削除されました。最新の記録を確認してください。'

function matches(log: Log | undefined, expected: Expected): boolean {
  return !!log && log.id === expected.id && log.edit_version === expected.edit_version
    && log.start_time === expected.start_time && log.end_time === expected.end_time
}

/** この控えのあとに、ここから同じ記録をもう一度変えていて、今もそのままか（別の画面の変更ではないか） */
function changedAgainHere(history: Map<string, Undo>, undo: Undo, current: Log | undefined): boolean {
  const entries = [...history.values()]
  let last = undo
  for (;;) {
    const next = last.after && entries.find((entry) => matches(entry.before, last.after!))
    if (!next) break
    last = next
  }
  return last !== undo && (last.after ? matches(current, last.after) : !current)
}

// 画面で入力した分が同じなら、元の秒とミリ秒を保持する。
function asMinute(value: string, original: string): number {
  const ms = Date.parse(value)
  if (typeof value !== 'string' || !Number.isFinite(ms) || new Date(ms).toISOString() !== value || ms % 60000 !== 0) {
    throw new Error('開始と終了の日付・時刻を分単位で入力してください。')
  }
  const stored = Date.parse(original)
  return Math.floor(stored / 60000) === ms / 60000 ? stored : ms
}

type Neighbor = { title: string; start_time: string; end_time: string | null }

function checkInterval(db: Db, log: Log, start: number, end: number, undo: boolean) {
  if (!(end > start || (undo && end === start))) throw new Error('終了は開始より後にしてください。')
  if (end > Date.now()) throw new Error('終了を今より先にはできません。')
  const owner = log.user_id === undefined ? '' : 'AND w.user_id = @user'
  const rows = db.prepare(`
    SELECT t.title, w.start_time, w.end_time FROM WorkLogs w JOIN Todos t ON t.id = w.todo_id
    WHERE w.id <> @id ${owner} AND w.start_time < @end AND w.end_time > @start
    UNION ALL
    SELECT t.title, w.start_time, NULL FROM RunningState w JOIN Todos t ON t.id = w.todo_id
    WHERE w.start_time < @end ${owner}
    ORDER BY start_time
  `).all({ id: log.id, user: log.user_id, start: new Date(start).toISOString(), end: new Date(end).toISOString() }) as Neighbor[]
  for (const row of rows) {
    const from = Date.parse(row.start_time)
    const to = row.end_time ? Date.parse(row.end_time) : Infinity
    if (from >= end || to <= start) continue
    // 分入力で隣の端に少しかかった場合だけ、入力した側を合わせる。取り消しでは時刻を変えない。
    if (!undo && start !== Date.parse(log.start_time) && from < start && to - start < 60000 && to < end) {
      start = to
    } else if (!undo && end !== Date.parse(log.end_time) && from > start && end - from < 60000 && end <= to) {
      end = from
    } else {
      const time = (iso: string) => new Date(iso).toLocaleString('ja-JP')
      throw new Error(`「${row.title}」の${row.end_time ? '記録' : '計測中の時間'}（${time(row.start_time)}〜${row.end_time ? time(row.end_time) : ''}）と重なります。`)
    }
  }
  return { start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
    duration_seconds: Math.floor((end - start) / 1000) }
}

export function changeWorkLog(db: Db, userId: string | null, change: WorkLogChange, canWrite?: (todoId: string) => void): { token: string | null } {
  const history = histories.get(db) ?? new Map<string, Undo>()
  histories.set(db, history)
  const read = (id: string) => db.prepare('SELECT * FROM WorkLogs WHERE id = ?').get(id) as Log | undefined
  const save = (log: Log) => db.prepare(`UPDATE WorkLogs SET todo_id=@todo_id, start_time=@start_time, end_time=@end_time,
    duration_seconds=@duration_seconds, edit_version=@edit_version WHERE id=@id`).run(log)

  const undo = db.transaction((): Undo | null => {
    if (change?.kind === 'undo') {
      const stored = history.get(change.token)
      if (!stored || (stored.before.user_id ?? null) !== userId) throw new Error('この操作はもう元に戻せません。')
      const { before, after } = stored
      const current = read(before.id)
      if (after ? !matches(current, after) || (current?.user_id ?? null) !== userId : current) {
        throw new Error(changedAgainHere(history, stored, current) ? WORKLOG_UNDO_ORDER : conflict)
      }
      if (!db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(before.todo_id)) throw new Error('タスクが削除されたため元に戻せません。')
      canWrite?.(before.todo_id)
      // タスクだけ移したときは時刻が変わらないので、前からの重なりで止めない
      if (!after || after.start_time !== before.start_time || after.end_time !== before.end_time) {
        checkInterval(db, before, Date.parse(before.start_time), Date.parse(before.end_time), true)
      }
      const restored = { ...before, edit_version: randomUUID() }
      if (after) save(restored)
      else {
        const fields = 'id, todo_id, start_time, end_time, duration_seconds, note, created_at, edit_version' + (userId === null ? '' : ', user_id')
        const params = fields.split(', ').map((field) => '@' + field).join(', ')
        db.prepare(`INSERT INTO WorkLogs (${fields}) VALUES (${params})`).run(restored)
      }
      return null
    }
    if ((change?.kind !== 'edit' && change?.kind !== 'delete') || typeof change.expected?.id !== 'string') {
      throw new Error('作業ログを選び直してください。')
    }
    const before = read(change.expected.id)
    if (!before) throw new Error(conflict)
    if ((before.user_id ?? null) !== userId) throw new Error('自分の作業ログだけ直せます。')
    canWrite?.(before.todo_id)
    if (!matches(before, change.expected)) throw new Error(conflict)
    if (change.kind === 'delete') {
      db.prepare('DELETE FROM WorkLogs WHERE id=?').run(before.id)
      return { before, after: null }
    }
    // 計測を始めるタスクを間違えたときのために、記録を別のタスクへ移せる
    const todoId = change.todoId ?? before.todo_id
    if (todoId !== before.todo_id) {
      const target = db.prepare('SELECT status FROM Todos WHERE id = ?').get(todoId) as { status: string } | undefined
      if (!target || target.status === 'archived') throw new Error('移す先のタスクが見つかりません。選び直してください。')
      canWrite?.(todoId)
    }
    const start = asMinute(change.start, before.start_time)
    const end = asMinute(change.end, before.end_time)
    // 時刻を変えていなければ、重なりは調べ直さない（タスクだけ移すときに、前からの重なりで止めない）
    const sameTime = start === Date.parse(before.start_time) && end === Date.parse(before.end_time)
    const after = { ...before, ...(sameTime ? {} : checkInterval(db, before, start, end, false)), todo_id: todoId, edit_version: randomUUID() }
    save(after)
    return { before, after }
  }).immediate()
  if (change.kind === 'undo') {
    const { before } = history.get(change.token)!
    history.delete(change.token)
    // 戻した記録には新しい番号が付く。その前の変更の控えも新しい番号に合わせて、続けて戻せるようにする
    const current = read(before.id)
    for (const { after } of history.values()) {
      if (current && after?.id === before.id && after.edit_version === before.edit_version) after.edit_version = current.edit_version
    }
  }
  if (!undo) return { token: null }
  const token = randomUUID()
  history.set(token, undo)
  if (history.size > 64) history.delete(history.keys().next().value!)
  return { token }
}
