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

// 新しい行は次回分の名前・日程が変わっても元の ID で見つける。
// 旧版の行（基準の列も NULL）だけは元の行より後か、日程・担当・カテゴリなども同じかを確かめる。
// 終わっていないままアーカイブした次回分は数えない（完了を取り消して次回分を片付けたあと、もう一度完了にすると次回分が作られず、繰り返しが止まっていた）。
export function recurringCopyExists(db: Database.Database, team: boolean, source: Source,
  recurrence: TodoRecurrence, dates: ReturnType<typeof nextRecurrenceDates>): boolean {
  const owner = team ? 'personal_owner_id IS ? AND assignee_id IS ?' : 'is_personal = ?'
  const args = team ? [source.personal_owner_id ?? null, source.assignee_id ?? null] : [source.is_personal ?? 0]
  return Boolean(db.prepare(
    `SELECT 1 FROM Todos WHERE NOT (status = 'archived' AND completed_at IS NULL) AND (recurrence_source_id = ? OR (
       recurrence_source_id IS NULL AND recurrence_basis IS NULL
       AND rowid > (SELECT rowid FROM Todos WHERE id = ?) AND title = ? AND recurrence = ?
       AND COALESCE(substr(start_date, 1, 10), '') = ? AND COALESCE(substr(due_date, 1, 10), '') = ?
       AND category_id IS ? AND ${owner}
     )) LIMIT 1`
  ).get(source.id, source.id, source.title, recurrence, dates.start_date ?? '', dates.due_date ?? '', source.category_id, ...args))
}
