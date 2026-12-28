// 依存関係を足すときの待機日数の初期値（React に依存しない）
import type { Todo } from '../types'

type Dates = Pick<Todo, 'start_date' | 'due_date'>
const day = (key: string): number => Date.parse(`${key}T00:00:00Z`) / 86400000

/** 日程の初めと終わり。片方だけの日付は1日、日付がなければ null */
function span(todo: Dates | undefined): { start: string; end: string } | null {
  const keys = [todo?.start_date, todo?.due_date].flatMap((value) => value ? [value.slice(0, 10)] : []).sort()
  return keys.length ? { start: keys[0], end: keys[keys.length - 1] } : null
}

/** いまの2つのタスクの間隔。ガントで線を引いたときと同じで、足しただけでは後続を動かさない（重なっているときは 0、長くても 60） */
export function suggestedDependencyLag(predecessor: Dates | undefined, successor: Dates | undefined): number {
  const before = span(predecessor)
  const after = span(successor)
  if (!before || !after) return 0
  return Math.min(60, Math.max(0, day(after.start) - day(before.end) - 1))
}
