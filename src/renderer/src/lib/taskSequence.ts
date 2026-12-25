// 右のパネルの「前のタスク」「次のタスク」で移る順（React 非依存）

export interface TaskPosition {
  /** 何件目か（1から） */
  index: number
  total: number
  previous: string | null
  next: string | null
}

/**
 * 画面に並んでいるタスク（上から）を1回ずつにする。同じタスクが何度も出る画面（進捗の投稿、計画の時間割と再確認など）では、
 * 押した所（at 番目）にいちばん近いものだけを残す。離れた所にある同じタスクへ飛ばず、上下に続けて進める
 */
export function orderAround(ids: readonly string[], at: number): string[] {
  const nearest = new Map<string, number>()
  ids.forEach((id, index) => {
    const kept = nearest.get(id)
    if (kept === undefined || Math.abs(index - at) <= Math.abs(kept - at)) nearest.set(id, index)
  })
  return [...nearest].sort((a, b) => a[1] - b[1]).map(([id]) => id)
}

/**
 * order は、詳細を開いたときに画面に並んでいた順（orderAround）。途中で状態や期限を変えて並びが動いても、この順のまま進む。
 * 消えたタスクは飛ばす。並びに今のタスクがない（通知から開いたなど）ときと、ほかにタスクがないときは null
 */
export function taskPosition(order: readonly string[], currentId: string, exists: (id: string) => boolean): TaskPosition | null {
  const ids = order.filter((id) => id === currentId || exists(id))
  const at = ids.indexOf(currentId)
  if (at < 0 || ids.length < 2) return null
  return { index: at + 1, total: ids.length, previous: ids[at - 1] ?? null, next: ids[at + 1] ?? null }
}
