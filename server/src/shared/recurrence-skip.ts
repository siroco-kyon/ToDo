import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { openRecurringCopy, recurringCopies } from './recurrence-copy'
import { isTodoRecurrence } from './todo-recurrence'

// 繰り返しのタスクで「今回は飛ばす」。今回分をアーカイブし、完了にしたときと同じ計算で次回分を作る（両版共通）。
// 日付を前へ動かすと、期限の延期に数えられ、後続も動き、進捗や記録が次の回に混ざるので、そうしない。
// 完了の日時は付けない（完了の件数・報告・「終わりました」の知らせに入らない）。

/** 押した画面に出ていた日程と繰り返し。違っていたら、見えていた次回の日付と変わるので断る */
export interface SkipExpected {
  start_date: string | null
  due_date: string | null
  recurrence: string | null
  recurrence_rule?: string | null
  recurrence_skip_weekends?: number | boolean
  recurrence_skip_holidays?: number | boolean
}
/** 飛ばして作った次回分と、作った直後の内容の印（元に戻すときに、手が付いたかを見分ける） */
export interface SkipCreated { id: string; mark: string }
export interface SkippedRecurrence {
  /** 次の回。もう完了しているときなど、開ける回がなければ null */
  next: { id: string; start_date: string | null; due_date: string | null } | null
  /** 前に作った次回分が残っていて、新しく作らなかったときは null */
  created: SkipCreated | null
  stopped_timer_seconds?: number
}
export interface SkipUndone {
  /** 次回分にもう手が付いていたので、消さずに残した */
  next_kept: boolean
}

type SkipTodo = SkipExpected & { id: string; status: string; list_mode: number }

const SKIPPED = '今回は飛ばした'
const SKIP_UNDONE = '飛ばしたのを元に戻した'

function assertSkippable(todo: SkipTodo | undefined, expected: SkipExpected): asserts todo {
  if (!todo) throw new Error('タスクが見つかりません。再読み込みしてください')
  if (todo.status === 'archived') throw new Error('この回は、もう飛ばしたかアーカイブされています。次の回を一覧で確かめてください')
  if (todo.status === 'done') throw new Error('この回は、もう完了になっています。次の回を一覧で確かめてください')
  const day = (value: unknown): string | null => typeof value === 'string' && value ? value.slice(0, 10) : null
  if (!expected || day(expected.start_date) !== day(todo.start_date) || day(expected.due_date) !== day(todo.due_date)
    || (expected.recurrence || null) !== (todo.recurrence || null) || (expected.recurrence_rule || null) !== (todo.recurrence_rule || null)
    || Boolean(expected.recurrence_skip_weekends) !== Boolean(todo.recurrence_skip_weekends) || Boolean(expected.recurrence_skip_holidays) !== Boolean(todo.recurrence_skip_holidays)) {
    throw new Error('ほかの人か別の画面で、日程か繰り返しが変わっています。最新の内容を確かめてから、もう一度押してください')
  }
  if (todo.list_mode || !isTodoRecurrence(todo.recurrence)) throw new Error('繰り返しのタスクではないので、飛ばせません')
  if (!todo.start_date && !todo.due_date) throw new Error('開始日も期限もないので、次の回へ進められません')
}

function lastStatusChange(db: Database.Database, id: string): { id: string; reason_text: string | null } | undefined {
  return db.prepare("SELECT id, reason_text FROM TodoChangeLogs WHERE todo_id = ? AND field = 'status' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(id) as { id: string; reason_text: string | null } | undefined
}

/** いま残した状態の変更履歴に、ふつうのアーカイブと見分ける言葉を添える */
function noteReason(db: Database.Database, id: string, reason: string): void {
  db.prepare('UPDATE TodoChangeLogs SET reason_text = ? WHERE id = ?').run(reason, lastStatusChange(db, id)?.id)
}

// 中身に関わらないもの。並び順・更新日時・自動で出る期限の通知と、戻せば元どおりになる変更の履歴
const IGNORED_TABLES = ['Notifications', 'TodoChangeLogs', 'SubTaskChangeLogs']
const IGNORED_COLUMNS = ['updated_at', 'sort_order']

/** タスクと、付いているもの（サブタスク・手順・進捗ログ・作業時間・予定など）すべての内容の印。あとで表が増えても漏れない */
function contentMark(db: Database.Database, id: string): string | null {
  const todo = db.prepare('SELECT * FROM Todos WHERE id = ?').get(id) as Record<string, unknown> | undefined
  if (!todo) return null
  for (const column of IGNORED_COLUMNS) delete todo[column]
  const links = (db.prepare(
    `SELECT m.name AS tbl, c.name AS col FROM sqlite_master m JOIN pragma_table_info(m.name) c
     WHERE m.type = 'table' AND c.name IN ('todo_id', 'predecessor_todo_id', 'successor_todo_id') ORDER BY 1, 2`
  ).all() as Array<{ tbl: string; col: string }>).filter(({ tbl }) => !IGNORED_TABLES.includes(tbl))
  const content = [
    todo,
    ...links.map(({ tbl, col }) => [tbl, col, db.prepare(`SELECT * FROM "${tbl}" WHERE ${col} = ? ORDER BY rowid`).all(id)]),
    db.prepare('SELECT p.* FROM StepPins p JOIN WorkSteps s ON s.id = p.item WHERE s.todo_id = ? ORDER BY p.item, p.actor').all(id),
    db.prepare('SELECT a.* FROM StepAuto a JOIN SubTasks s ON s.id = a.sub WHERE s.todo_id = ? ORDER BY a.sub').all(id),
    recurringCopies(db, id)
  ]
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex')
}

export function skipRecurrence<T extends SkipTodo>(db: Database.Database, id: string, expected: SkipExpected, hooks: {
  read: (id: string) => T | undefined
  /** アーカイブして、止めた計測の秒数を返す */
  archive: (id: string) => Pick<SkippedRecurrence, 'stopped_timer_seconds'>
  /** 完了にしたときと同じ次回分を作る */
  spawn: (todo: T) => string | undefined
}): SkippedRecurrence {
  return db.transaction(() => {
    const todo = hooks.read(id)
    assertSkippable(todo, expected)
    const stopped = hooks.archive(id)
    noteReason(db, id, SKIPPED)
    const createdId = hooks.spawn(todo)
    return {
      next: openRecurringCopy(db, id) ?? null,
      created: createdId ? { id: createdId, mark: contentMark(db, createdId)! } : null,
      ...stopped
    }
  })()
}

/** 飛ばす前の状態に戻し、作った次回分を片付ける。手が付いていた次回分は消さない */
export function undoSkipRecurrence(db: Database.Database, id: string, created: SkipCreated | null, hooks: {
  restore: (id: string) => void
  remove: (id: string) => void
}): SkipUndone {
  return db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(id)) throw new Error('タスクが見つかりません。再読み込みしてください')
    if (lastStatusChange(db, id)?.reason_text !== SKIPPED) throw new Error('このあとにほかの操作があったので、元に戻しませんでした。今の状態のままにしています')
    hooks.restore(id)
    noteReason(db, id, SKIP_UNDONE)
    const next = created && db.prepare('SELECT id FROM Todos WHERE id = ? AND recurrence_source_id = ?').get(created.id, id)
    if (!next) return { next_kept: false }
    if (contentMark(db, created.id) !== created.mark) return { next_kept: true }
    hooks.remove(created.id)
    return { next_kept: false }
  })()
}
