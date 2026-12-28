// 詳細の依存関係からたどったタスクの道筋（React 非依存）

export interface LinkTrail {
  /** この道筋で開いたタスク。ほかの方法で別のタスクを開いたら、道筋は使わない */
  at: string
  /** たどってきたタスク。最後がひとつ前 */
  from: readonly string[]
}

/** current の依存関係から next を開いたあとの道筋。すでに通ったタスクへ来たら、そこまで戻ったことにする */
export function followLink(trail: LinkTrail | null, current: string, next: string): LinkTrail {
  const from = [...(trail?.at === current ? trail.from : []), current]
  const seen = from.indexOf(next)
  return { at: next, from: seen < 0 ? from : from.slice(0, seen) }
}

/** ひとつ前に戻る先。道筋から外れているときは null */
export function linkOrigin(trail: LinkTrail | null, current: string | null): string | null {
  return trail && trail.at === current ? trail.from[trail.from.length - 1] ?? null : null
}
