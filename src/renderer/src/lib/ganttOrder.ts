/** ガントの行の並べ方。list は左のタスク一覧と同じ並び（手動で並べた順もこれ） */
export type GanttOrder = 'start' | 'due' | 'priority' | 'list'
export const GANTT_ORDERS: ReadonlyArray<{ key: GanttOrder; label: string; title: string }> = [
  { key: 'start', label: '開始日', title: '開始日の早い順。同じ日なら期限の早い順' },
  { key: 'due', label: '期限', title: '期限の早い順' },
  { key: 'priority', label: '優先度', title: '優先度の高い順。同じなら開始日の早い順' },
  { key: 'list', label: '一覧と同じ', title: '左のタスク一覧と同じ並び。手動で並べた順もここで見られます' }
]

export interface GanttOrderKey { start: string | null; due: string | null; priority: number }

/** 保存した並べ方。まだ選んでいなければ開始日順。一覧を手動で並べていた人は、その並びのままにする */
export function readGanttOrder(saved: unknown, listSort: string | null): GanttOrder {
  const known = GANTT_ORDERS.find((order) => order.key === saved)
  if (known) return known.key
  try {
    return (JSON.parse(listSort ?? 'null') as { field?: unknown } | null)?.field === 'sort_order' ? 'list' : 'start'
  } catch {
    return 'start'
  }
}

/**
 * 並べるのに使う日付と優先度を、初めて見たときの値で控える。バーを動かしたり期限を直したりしても、
 * その行を今の場所に残すため（日付のなかった行だけは、日付が付いたときに控え直す）
 */
export function keepGanttOrderKeys(kept: Map<string, GanttOrderKey>, rows: ReadonlyArray<{ id: string } & GanttOrderKey>): void {
  for (const { id, start, due, priority } of rows) {
    const known = kept.get(id)
    if (!known || (!known.start && !known.due && (start || due))) kept.set(id, { start, due, priority })
  }
}

const LAST = '9999-12-31'

export function compareGanttRows(order: GanttOrder, a: GanttOrderKey, b: GanttOrderKey): number {
  if (order === 'list') return 0
  const byStart = (a.start ?? a.due ?? LAST).localeCompare(b.start ?? b.due ?? LAST)
  const byDue = (a.due ?? LAST).localeCompare(b.due ?? LAST)
  const byPriority = b.priority - a.priority
  if (order === 'start') return byStart || byDue || byPriority
  if (order === 'due') return byDue || byStart || byPriority
  return byPriority || byStart || byDue
}
