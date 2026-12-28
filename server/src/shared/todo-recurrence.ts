// タスクの繰り返し（完了にすると次回分を作る）の種類と、次回の日付の計算。サーバー版とデスクトップ版の両方で使う。
// 次回の日付は、完了した日ではなく前回の開始日・期限から1周期ずらす。
// 毎月・毎年は、その月にない日を末日に丸める（1/31 の次の月は 2/28、2/29 の次の年は平年なら 2/28）。
// 画面の予告と両 DB で同じ計算を使う。

import { addDaysToKey, daysBetweenKeys, formatRecurrenceRule, lastDayOfMonth, nextRuleDateKey, type OffDays, type RecurrenceRule } from './recurrence-rule'

export type TodoRecurrence = 'daily' | 'weekly' | 'monthly' | 'yearly'

export const TODO_RECURRENCES: readonly TodoRecurrence[] = ['daily', 'weekly', 'monthly', 'yearly']

export function isTodoRecurrence(value: unknown): value is TodoRecurrence {
  return typeof value === 'string' && (TODO_RECURRENCES as readonly string[]).includes(value)
}

/**
 * 保存する前に繰り返しの値を確かめる。null・undefined・空文字は「なし」（null）。
 * 知らない値はエラーにする（画面の選択肢と DB の制約にない値を保存しない）
 */
export function normalizeTodoRecurrence(value: unknown): TodoRecurrence | null {
  if (value === null || value === undefined || value === '') return null
  if (isTodoRecurrence(value)) return value
  throw new Error('繰り返しの指定が正しくありません。毎日・毎週・毎月・毎年・なしから選んでください')
}

function toKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** 日付（YYYY-MM-DD）を繰り返しの1周期ぶんずらす */
export function nextRecurrenceDateKey(dateKey: string, recurrence: TodoRecurrence, preferredDay?: number): string {
  const [year, month, day] = dateKey.slice(0, 10).split('-').map(Number)
  if (recurrence === 'daily' || recurrence === 'weekly') {
    const date = new Date(Date.UTC(year, month - 1, day + (recurrence === 'daily' ? 1 : 7)))
    return toKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
  }
  const targetYear = recurrence === 'yearly' ? year + 1 : year + Math.floor(month / 12)
  const targetMonth = recurrence === 'yearly' ? month : (month % 12) + 1
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate()
  return toKey(targetYear, targetMonth, Math.min(preferredDay ?? day, lastDay))
}

/**
 * 繰り返しの値の DB 制約。古い DB にも付けられるよう、表を作り直さずトリガーで確かめる。
 * 選択肢が増えたときに合わせられるよう、起動のたびに今の選択肢で作り直す。
 * 既にある行の値は変えない（繰り返しを書き換えるときだけ確かめる）
 */
export function installTodoRecurrenceConstraint(db: { exec(sql: string): unknown }): void {
  const allowed = TODO_RECURRENCES.map((value) => `'${value}'`).join(', ')
  const check = `WHEN NEW.recurrence IS NOT NULL AND NEW.recurrence NOT IN (${allowed})
    BEGIN SELECT RAISE(ABORT, '繰り返しの指定が正しくありません'); END`
  db.exec(`
    DROP TRIGGER IF EXISTS todos_recurrence_insert_check;
    DROP TRIGGER IF EXISTS todos_recurrence_update_check;
    CREATE TRIGGER todos_recurrence_insert_check BEFORE INSERT ON Todos ${check};
    CREATE TRIGGER todos_recurrence_update_check BEFORE UPDATE OF recurrence ON Todos ${check};
  `)
}

type Basis = { scheduled: string; actual: string; day: number }
type Dates = { start_date: string | null; due_date: string | null; recurrence_basis?: string | null }
type StoredBasis = { recurrence: TodoRecurrence; rule?: string; start: Basis | null; due: Basis | null }

function readBasis(source: Dates, recurrence: TodoRecurrence, rule?: string): StoredBasis | null {
  if (!source.recurrence_basis) return null
  try {
    const saved = JSON.parse(source.recurrence_basis)
    return saved?.recurrence === recurrence && (saved.rule ?? undefined) === rule ? saved : null
  } catch { return null }
}

// 休日補正前の日付と、短い月で丸める前の日を別に持つ。実際に保存した値と違えば、
// その欄は手で変更されたので新しい基準にする。毎日は休日明けに同じ日を繰り返さない。
// 長い休みで後ろへずれた前回と同じ日にならないよう、タスク本体（parent）の期限（なければ開始日）が
// 前回の実際の日付より後になるまで周期を進める。開始日とサブタスクも、本体と同じ周期の数だけ進める。
export function nextRecurrenceDates(source: Dates, recurrence: TodoRecurrence, adjust: (day: string) => string, parent: Dates = source) {
  function advance(value: string | null, previous: Basis | null | undefined, cycles: number): Basis | null {
    if (!value) return null
    const current = value.slice(0, 10)
    const keep = previous && previous.actual === current && recurrence !== 'daily'
      && /^\d{4}-\d{2}-\d{2}$/.test(previous.scheduled) && Number.isInteger(previous.day) && previous.day >= 1 && previous.day <= 31
    const day = keep ? previous.day : Number(current.slice(8))
    let scheduled = keep ? previous.scheduled : current
    for (let cycle = 0; cycle < cycles; cycle += 1) scheduled = nextRecurrenceDateKey(scheduled, recurrence, day)
    return { scheduled, actual: adjust(scheduled), day }
  }
  const parentBasis = readBasis(parent, recurrence)
  const anchor = parent.due_date ?? parent.start_date
  let cycles = 1
  while (anchor && advance(anchor, parent.due_date ? parentBasis?.due : parentBasis?.start, cycles)!.actual <= anchor.slice(0, 10)) cycles += 1
  const saved = readBasis(source, recurrence)
  const start = advance(source.start_date, saved?.start, cycles)
  const due = advance(source.due_date, saved?.due, cycles)
  return {
    start_date: start?.actual ?? null, due_date: due?.actual ?? null,
    recurrence_basis: JSON.stringify({ recurrence, start, due } satisfies StoredBasis)
  }
}

const isDateKey = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

/**
 * 細かい決まりのある繰り返しの次回分。期限（なければ開始日）を決まりに当たる次の日へ動かし、
 * ほかの日付（開始日・サブタスク）は同じ日数だけ動かして間隔を保つ。
 * parent は基準にするタスク本体。サブタスクの日付を計算するときも、本体と同じ日数だけ動かす
 */
export function nextRuleDates(source: Dates, parent: Dates, recurrence: TodoRecurrence, rule: RecurrenceRule,
  offDays: OffDays, adjust: (day: string) => string) {
  const ruleText = formatRecurrenceRule(rule)
  const dayOf = (value: string | null): string | null => value ? value.slice(0, 10) : null
  // 休日などでずらした日付がそのままなら、ずらす前の日付から数える（手で変えた日付は、その日付から）
  const baseOf = (current: string, previous?: Basis | null): string =>
    previous?.actual === current && isDateKey(previous.scheduled) ? previous.scheduled : current
  const anchor = parent.due_date || parent.start_date ? parent : source
  const saved = readBasis(anchor, recurrence, ruleText)
  const previous = anchor.due_date ? saved?.due : saved?.start
  const current = dayOf(anchor.due_date) ?? dayOf(anchor.start_date)
  let days = 0
  if (current) {
    const base = baseOf(current, previous)
    let next = nextRuleDateKey(base, rule, offDays)
    // 期限を同じ回の中で早めただけのときに、同じ月の分をもう一度作らない
    if (rule.kind !== 'weeks' && isDateKey(previous?.scheduled) && previous.scheduled.slice(0, 7) === next.slice(0, 7)) {
      next = nextRuleDateKey(lastDayOfMonth(next), rule, offDays)
    }
    days = daysBetweenKeys(base, next)
  }
  const own = readBasis(source, recurrence, ruleText)
  const advance = (value: string | null, before?: Basis | null): Basis | null => {
    const from = dayOf(value)
    if (!from) return null
    const scheduled = addDaysToKey(baseOf(from, before), days)
    return { scheduled, actual: adjust(scheduled), day: Number(scheduled.slice(8)) }
  }
  const start = advance(source.start_date, own?.start)
  const due = advance(source.due_date, own?.due)
  return {
    start_date: start?.actual ?? null, due_date: due?.actual ?? null,
    recurrence_basis: JSON.stringify({ recurrence, rule: ruleText, start, due } satisfies StoredBasis)
  }
}
