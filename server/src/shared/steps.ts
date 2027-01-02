import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import HolidayJp from '@holiday-jp/holiday_jp'
import { isCheckStale, isItemRecurrence } from './recurring-period'
import { REQUEST_MISMATCH, requestedId } from './request-id'

export type Step = {
  id: string
  todo_id: string
  subtask_id: string | null
  title: string
  done: number
  rank: number
  today: string | null
  auto: number
}
export type StepAction =
  | { kind: 'add'; titles: string[] }
  | { kind: 'auto'; enabled: boolean }
  | { kind: 'finish'; includeChildren?: boolean }
  | { kind: 'demote'; title: string }
  | { kind: 'check'; id: string; done: boolean }
  | { kind: 'pin'; id: string; date: string | null }
  | { kind: 'rename'; id: string; title: string }
  | { kind: 'move'; id: string; target: string | null }
  | { kind: 'order'; id: string; to: string }
  | { kind: 'remove' | 'promote'; id: string }
/** requestId は、項目を足すときの送信番号（前の版の画面は送らない） */
export type StepEdit = { todo: string; sub: string | null; expected: string; action: StepAction; requestId?: string }

// 繰り返しで親と子を作った同じトランザクション内で呼ぶ。チェック日時と今日の印は移さない。
export function copyUncheckedSteps(db: Database.Database, source: string, next: string, children: Map<string, string>): void {
  const rows = db.prepare('SELECT subtask_id, title, rank FROM WorkSteps WHERE todo_id = ? ORDER BY rank, id')
    .all(source) as Pick<Step, 'subtask_id' | 'title' | 'rank'>[]
  const insert = db.prepare('INSERT INTO WorkSteps (id, todo_id, subtask_id, title, done, rank) VALUES (?, ?, ?, ?, 0, ?)')
  for (const row of rows) {
    const child = row.subtask_id == null ? null : children.get(row.subtask_id)
    if (child !== undefined) insert.run(crypto.randomUUID(), next, child, row.title, row.rank)
  }
}

export function installSteps(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS DiscussionState (
      note TEXT PRIMARY KEY REFERENCES ProgressNotes(id) ON DELETE CASCADE,
      responder TEXT, resolved_at TEXT
    );
    CREATE TRIGGER IF NOT EXISTS discussion_status AFTER UPDATE OF needs_discussion ON ProgressNotes
      WHEN OLD.needs_discussion <> NEW.needs_discussion
      BEGIN
        INSERT INTO DiscussionState(note,resolved_at) VALUES(NEW.id,
          CASE WHEN NEW.needs_discussion=0 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END)
        ON CONFLICT(note) DO UPDATE SET resolved_at=excluded.resolved_at;
      END;
    CREATE TABLE IF NOT EXISTS WorkSteps (
      id TEXT PRIMARY KEY, todo_id TEXT NOT NULL REFERENCES Todos(id) ON DELETE CASCADE,
      subtask_id TEXT REFERENCES SubTasks(id) ON DELETE SET NULL,
      title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, rank INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS work_steps_owner ON WorkSteps(todo_id,subtask_id,rank);
    CREATE INDEX IF NOT EXISTS work_steps_checked ON WorkSteps(subtask_id) WHERE done=1;
    CREATE TABLE IF NOT EXISTS StepPins (
      item TEXT NOT NULL REFERENCES WorkSteps(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, today TEXT NOT NULL, PRIMARY KEY(item,actor)
    );
    CREATE TABLE IF NOT EXISTS StepAuto (
      sub TEXT PRIMARY KEY REFERENCES SubTasks(id) ON DELETE CASCADE
    );
    DROP TRIGGER IF EXISTS steps_list_guard;
    CREATE TRIGGER IF NOT EXISTS steps_list_conversion_guard BEFORE UPDATE OF list_mode ON Todos
      WHEN OLD.list_mode=0 AND NEW.list_mode=1 AND EXISTS(SELECT 1 FROM WorkSteps WHERE todo_id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'チェックリストのあるタスクは種類を変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS steps_manual_guard BEFORE UPDATE OF progress,done ON SubTasks
      WHEN EXISTS(SELECT 1 FROM StepAuto WHERE sub=NEW.id)
      AND (NEW.progress<>OLD.progress OR NEW.done<>OLD.done)
      AND NOT (NEW.progress=100 AND NEW.done=1 AND NOT EXISTS(
        SELECT 1 FROM WorkSteps WHERE subtask_id=NEW.id AND done=0))
      BEGIN SELECT RAISE(ABORT,'チェックリストで進捗を自動計算中です。手動に切り替えてください'); END;
  `)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('WorkSteps') WHERE name='checked_at'").get()) {
    db.exec('ALTER TABLE WorkSteps ADD COLUMN checked_at TEXT')
  }
}

// 項目自体が未完了でも、手順ごとのチェック日時を基準に同じ周期で戻す。
export function resetRecurringSteps(db: Database.Database, now = new Date()): void {
  const rows = db.prepare(`
    SELECT w.id, w.checked_at, s.recurrence, s.recurrence_workdays, s.recurrence_day
    FROM SubTasks s JOIN Todos t ON t.id=s.todo_id JOIN WorkSteps w ON w.subtask_id=s.id
    WHERE t.list_mode=1 AND t.status NOT IN ('done','archived') AND s.recurrence IS NOT NULL AND w.done=1
  `).all() as Array<{
    id: string; checked_at: string | null; recurrence: string; recurrence_workdays: number; recurrence_day: number | null
  }>
  const stale = rows.filter(row => isItemRecurrence(row.recurrence) &&
    isCheckStale(row.recurrence, !!row.recurrence_workdays, row.checked_at, now, d => HolidayJp.isHoliday(d), row.recurrence_day))
  if (!stale.length) return
  const reset = db.prepare('UPDATE WorkSteps SET done=0, checked_at=NULL WHERE id=? AND checked_at IS ?')
  db.transaction(() => { for (const row of stale) reset.run(row.id, row.checked_at) })()
}

export function steps(db: Database.Database, actor: string, todo?: string): Step[] {
  resetRecurringSteps(db)
  return db
    .prepare(
      `SELECT s.*,p.today, a.sub IS NOT NULL AS auto FROM WorkSteps s
    LEFT JOIN StepPins p ON p.item=s.id AND p.actor=?
    LEFT JOIN StepAuto a ON a.sub=s.subtask_id
    ${todo ? 'WHERE s.todo_id=?' : ''} ORDER BY s.rank,s.id`
    )
    .all(actor, ...(todo ? [todo] : [])) as Step[]
}

type Hooks = {
  create: (todo: string, data: { title: string; progress: number; assignee_id?: string | null }) => unknown
  update: (id: string, data: { progress: number }) => unknown
  remove: (id: string) => void
}
type Child = {
  title: string
  progress: number
  done: number
  description: string
  start_date: string | null
  due_date: string | null
  assignee_id: string | null
  work_state: string | null
}
const invalid = (): never => {
  throw new Error('項目が変わりました。確認してからやり直してください')
}
function clean(title: string): string {
  if (typeof title !== 'string' || !title.trim() || title.length > 500 || /[\r\n]/.test(title))
    throw new Error('項目名は1行、500文字以内で入力してください')
  return title.trim()
}

export function editSteps(db: Database.Database, actor: string, edit: StepEdit, hooks: Hooks): Step[] {
  return db.transaction(() => {
    const { todo, sub, action: op } = edit
    const parent = db.prepare('SELECT list_mode FROM Todos WHERE id=?').get(todo) as { list_mode: number } | undefined
    if (!parent) return invalid()
    // リストでは完了履歴は項目のチェックで記録する。進捗率や種類の変換は使わない。
    if (parent.list_mode && (op.kind === 'auto' || op.kind === 'demote' || op.kind === 'promote' ||
      (op.kind === 'add' && !sub) || (op.kind === 'move' && !op.target))) return invalid()
    const child = (id: string): Child =>
      (db.prepare('SELECT * FROM SubTasks WHERE id=? AND todo_id=?').get(id, todo) as Child) || invalid()
    if (sub !== null) child(sub)
    const all = steps(db, actor, todo)
    const request = requestedId(op.kind === 'add' ? edit.requestId : undefined)
    // 応答が途切れて送り直された追加なら、もう足してあるので今の中身を返す
    const posted = op.kind === 'add' && Array.isArray(op.titles)
      ? op.titles.map((_, index) => db.prepare('SELECT todo_id, title FROM WorkSteps WHERE id=?').get(request + '-' + index) as Pick<Step, 'todo_id' | 'title'> | undefined) : []
    if (op.kind === 'add' && posted.some(Boolean)) {
      // 1件でも直されたり消されたりしていたら、送った項目がそろわないまま「足した」ことにしない
      if (posted.some((row, index) => row?.todo_id !== todo || row.title !== clean(op.titles[index]))) throw new Error(REQUEST_MISMATCH)
      return all
    }
    if (JSON.stringify(all) !== edit.expected) return invalid()
    const list = all.filter((row) => row.subtask_id === sub)
    const affected = new Set([sub])
    let rank = all.length ? all[all.length - 1].rank : 0
    const add = (parent: string | null, title: string, done = 0, id: string = crypto.randomUUID()): void => {
      db.prepare('INSERT INTO WorkSteps(id,todo_id,subtask_id,title,done,rank) VALUES(?,?,?,?,?,?)').run(
        id,
        todo,
        parent,
        clean(title),
        done,
        ++rank
      )
    }
    if (op.kind === 'add') {
      if (!Array.isArray(op.titles) || !op.titles.length || op.titles.length > 200)
        throw new Error('一度に追加できるのは1〜200件です')
      op.titles.forEach((title, index) => add(sub, title, 0, request + '-' + index))
    } else if (op.kind === 'finish') {
      const includeChildren = !sub && op.includeChildren === true
      db.prepare('UPDATE WorkSteps SET done=1, checked_at=? WHERE done=0 AND todo_id=? AND (? OR subtask_id IS ?)').run(
        new Date().toISOString(),
        todo,
        Number(includeChildren),
        sub
      )
      if (includeChildren) for (const row of all) affected.add(row.subtask_id)
    } else if (op.kind === 'auto') {
      if (!sub || !list.length || typeof op.enabled !== 'boolean') return invalid()
      db.prepare(op.enabled ? 'INSERT OR IGNORE INTO StepAuto VALUES(?)' : 'DELETE FROM StepAuto WHERE sub=?').run(sub)
    } else if (op.kind === 'demote') {
      if (!sub) return invalid()
      const task = child(sub)
      if (
        task.title !== op.title ||
        list.length ||
        task.description ||
        task.start_date ||
        task.due_date ||
        task.assignee_id ||
        task.work_state ||
        (task.progress !== 0 && task.progress !== 100) ||
        db.prepare('SELECT 1 FROM SubTaskChangeLogs WHERE subtask_id=?').get(sub)
      ) {
        throw new Error('日程・担当・説明・進行中などの状態・途中の進捗・履歴・項目があるサブタスクは変換できません')
      }
      add(null, task.title, task.done)
      hooks.remove(sub)
    } else {
      const item = list.find((row) => row.id === op.id) ?? invalid()
      switch (op.kind) {
        case 'check':
          if (typeof op.done !== 'boolean') return invalid()
          db.prepare('UPDATE WorkSteps SET done=?, checked_at=? WHERE id=?').run(
            Number(op.done), op.done ? new Date().toISOString() : null, item.id
          )
          break
        case 'pin':
          if (op.date === null) db.prepare('DELETE FROM StepPins WHERE item=? AND actor=?').run(item.id, actor)
          else if (/^\d{4}-\d{2}-\d{2}$/.test(op.date))
            db.prepare('INSERT OR REPLACE INTO StepPins VALUES(?,?,?)').run(item.id, actor, op.date)
          else return invalid()
          break
        case 'rename':
          db.prepare('UPDATE WorkSteps SET title=? WHERE id=?').run(clean(op.title), item.id)
          break
        case 'move':
          if (op.target !== null) child(op.target)
          affected.add(op.target)
          db.prepare('UPDATE WorkSteps SET subtask_id=?,rank=? WHERE id=?').run(op.target, ++rank, item.id)
          break
        case 'order': {
          const index = list.findIndex((row) => row.id === op.to)
          if (index < 0) return invalid()
          list.splice(list.indexOf(item), 1)
          list.splice(index, 0, item)
          const set = db.prepare('UPDATE WorkSteps SET rank=? WHERE id=?')
          list.forEach((row, i) => set.run(i, row.id))
          break
        }
        case 'promote':
          hooks.create(todo, {
            title: item.title,
            progress: item.done ? 100 : 0,
            assignee_id: sub ? child(sub).assignee_id : null
          })
          db.prepare('DELETE FROM WorkSteps WHERE id=?').run(item.id)
          break
        case 'remove':
          db.prepare('DELETE FROM WorkSteps WHERE id=?').run(item.id)
          break
        default:
          return invalid()
      }
    }
    for (const id of affected) {
      if (!id || !db.prepare('DELETE FROM StepAuto WHERE sub=?').run(id).changes) continue
      const { n, d } = db.prepare('SELECT COUNT(*) n, SUM(done) d FROM WorkSteps WHERE subtask_id=?').get(id) as {
        n: number
        d: number
      }
      if (!n) continue
      const progress = d === n ? 100 : Math.min(99, Math.round((100 * d) / n))
      if (child(id).progress !== progress) hooks.update(id, { progress })
      db.prepare('INSERT INTO StepAuto VALUES(?)').run(id)
    }
    return steps(db, actor, todo)
  })()
}

export function applyStepDecision(
  db: Database.Database,
  actor: string,
  todo: string,
  sub: string | null,
  decision: { expected: string; finish: boolean },
  hooks: Hooks
): void {
  if (!decision || typeof decision.finish !== 'boolean') return invalid()
  if (decision.finish && sub) {
    // 子の進捗と履歴は呼び出し元が保存する。二重に更新しない。
    if (JSON.stringify(steps(db, actor, todo)) !== decision.expected) return invalid()
    db.prepare('UPDATE WorkSteps SET done=1, checked_at=? WHERE done=0 AND todo_id=? AND subtask_id=?')
      .run(new Date().toISOString(), todo, sub)
  } else if (decision.finish) {
    editSteps(
      db,
      actor,
      { todo, sub, expected: decision.expected, action: { kind: 'finish', includeChildren: true } },
      hooks
    )
  } else {
    if (JSON.stringify(steps(db, actor, todo)) !== decision.expected) return invalid()
    if (sub) db.prepare('DELETE FROM StepAuto WHERE sub=?').run(sub)
  }
}
