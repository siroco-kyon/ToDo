// Ctrl+K で「期限」と打ったときに出す、期限の候補（React 非依存）
import { formatShortDate, shiftDateKey } from './dueDate'
import { hasTerms, normalizeText, searchTerms, searchText } from './textSearch'
import { readTypedDate } from './typedDate'

export interface DueChoice {
  date: string
  /** 「期限を○○にする」の○○ */
  label: string
  /** その日にできない理由。日付を指して打ったときだけ、理由を付けて出す */
  blocked?: string
}

/**
 * 「期限」なら今日・明日・1週間後、「期限 1/8」「期限を1/8」ならその日。期限の話でなければ空。
 * 年を省いた日付は、日付の欄と同じく今日と開始日の遅いほう以降で読む
 */
export function dueChoices(query: string, todo: { start_date: string | null; due_date: string | null }, today: string): DueChoice[] {
  const text = normalizeText(query)
  if (!text.includes('期限')) return []
  const rest = text.replace('期限', ' ').trim().replace(/^[をは]\s*/, '').replace(/^(\d{1,2})月(\d{1,2})日?$/, '$1/$2')
  const start = todo.start_date?.slice(0, 10) ?? null
  const typed = readTypedDate(rest, '', { start, today })
  const choices = typed ? [{ date: typed, label: formatShortDate(typed) }] : [
    { date: today, label: `今日（${formatShortDate(today)}）` },
    { date: shiftDateKey(today, 1), label: `明日（${formatShortDate(shiftDateKey(today, 1))}）` },
    { date: shiftDateKey(today, 7), label: `1週間後（${formatShortDate(shiftDateKey(today, 7))}）` }
  ].filter((choice) => hasTerms(searchText(choice.label), searchTerms(rest)))
  return choices.map((choice) => ({
    ...choice,
    blocked: choice.date === todo.due_date?.slice(0, 10) ? '今の期限と同じです'
      : start && choice.date < start ? `開始日（${formatShortDate(start)}）より前にはできません` : undefined
  })).filter((choice) => rest !== '' || !choice.blocked)
}
