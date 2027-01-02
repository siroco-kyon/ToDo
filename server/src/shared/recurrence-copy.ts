import type Database from 'better-sqlite3'
import HolidayJp from '@holiday-jp/holiday_jp'
import { listCompanyDays } from './company-days'
import { activeRecurrenceRule, type OffDays } from './recurrence-rule'
import { nextRecurrenceDateKey, nextRecurrenceDates, nextRuleDates, type TodoRecurrence } from './todo-recurrence'

type Source = {
  id: string; title: string; category_id: string | null
  assignee_id?: string | null; personal_owner_id?: string | null; is_personal?: number
  start_date: string | null; due_date: string | null; recurrence_basis?: string | null; recurrence_rule?: string | null
  recurrence_skip_weekends: number; recurrence_skip_holidays: number
}

const publicHolidays: OffDays = { has: (dateKey) => HolidayJp.isHoliday(new Date(dateKey + 'T00:00:00')) }

/** 祝日と、登録してある会社の休業日 */
export function recurrenceOffDays(db: Database.Database): OffDays {
  const closed = listCompanyDays(db).filter((day) => day.kind === 'closed')
  return { has: (dateKey) => publicHolidays.has(dateKey) || closed.some((day) => day.start_date <= dateKey && dateKey <= day.end_date) }
}

/** offDays は「最終営業日」と「祝日・休業日をスキップする」で除く日。既定は日本の祝日 */
export function recurrenceDates(source: Source, recurrence: TodoRecurrence, offDays: OffDays = publicHolidays) {
  const adjust = (candidate: string): string => {
    for (;;) {
      const date = new Date(candidate + 'T00:00:00')
      if (!(source.recurrence_skip_weekends && [0, 6].includes(date.getDay())) &&
          !(source.recurrence_skip_holidays && offDays.has(candidate))) return candidate
      candidate = nextRecurrenceDateKey(candidate, 'daily')
    }
  }
  const rule = activeRecurrenceRule({ recurrence, recurrence_rule: source.recurrence_rule })
  return (row: Parameters<typeof nextRecurrenceDates>[0]) => rule
    ? nextRuleDates(row, source, recurrence, rule, offDays, adjust)
    : nextRecurrenceDates(row, recurrence, adjust, source)
}

type RecurringCopy = { id: string; status: string; completed_at: string | null; start_date: string | null; due_date: string | null }

/** この回から作られた次回分と、そこから続く先の回すべて（近い回から） */
export function recurringCopies(db: Database.Database, id: string): RecurringCopy[] {
  const copies: RecurringCopy[] = []
  const find = db.prepare('SELECT id, status, completed_at, start_date, due_date FROM Todos WHERE recurrence_source_id = ? ORDER BY rowid')
  const seen = new Set([id])
  for (const from of seen) {
    for (const copy of find.all(from) as RecurringCopy[]) {
      if (seen.has(copy.id)) continue
      seen.add(copy.id)
      copies.push(copy)
    }
  }
  return copies
}

const isDropped = (copy: RecurringCopy): boolean => copy.status === 'archived' && !copy.completed_at

/** この回の続きで、まだ終わっていない回 */
export function openRecurringCopy(db: Database.Database, id: string): Pick<RecurringCopy, 'id' | 'start_date' | 'due_date'> | undefined {
  const next = recurringCopies(db, id).find((copy) => copy.status !== 'done' && copy.status !== 'archived')
  return next && { id: next.id, start_date: next.start_date, due_date: next.due_date }
}

// 新しい行は次回分の名前・日程が変わっても元の ID で見つける。
// 旧版の行（基準の列も NULL）だけは元の行より後か、日程・担当・カテゴリなども同じかを確かめる。
// 終わっていないままアーカイブした次回分は数えない（完了を取り消して次回分を片付けたあと、もう一度完了にすると次回分が作られず、繰り返しが止まっていた）。
// ただし、飛ばした回のように、そこから先の回が続いていれば数える（前の回を完了にし直しても、同じ繰り返しが2本にならないように）。
export function recurringCopyExists(db: Database.Database, team: boolean, source: Source,
  recurrence: TodoRecurrence, dates: ReturnType<typeof nextRecurrenceDates>): boolean {
  const owner = team ? 'personal_owner_id IS ? AND assignee_id IS ?' : 'is_personal = ?'
  const args = team ? [source.personal_owner_id ?? null, source.assignee_id ?? null] : [source.is_personal ?? 0]
  if (recurringCopies(db, source.id).some((copy) => !isDropped(copy))) return true
  const old = db.prepare(
    `SELECT id, status, completed_at, start_date, due_date FROM Todos WHERE recurrence_source_id IS NULL AND recurrence_basis IS NULL
       AND rowid > (SELECT rowid FROM Todos WHERE id = ?) AND title = ? AND recurrence = ?
       AND COALESCE(substr(start_date, 1, 10), '') = ? AND COALESCE(substr(due_date, 1, 10), '') = ?
       AND category_id IS ? AND ${owner}`
  ).all(source.id, source.title, recurrence, dates.start_date ?? '', dates.due_date ?? '', source.category_id, ...args) as RecurringCopy[]
  return old.some((copy) => !isDropped(copy) || recurringCopies(db, copy.id).some((next) => !isDropped(next)))
}
