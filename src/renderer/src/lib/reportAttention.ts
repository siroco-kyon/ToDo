// 報告タブの「気になる順」の区分（React 非依存）。1件は、上から順に最初に当たった1つの区分だけに入れる

export type AttentionSection = 'discussion' | 'overdue' | 'behind' | 'dueToday' | 'needsReport' | 'onHold' | 'onTrack' | 'upcoming' | 'done' | 'undated'

/** 開いた行は元の区分に残る。分類をやり直さず、実際にほかの区分に置いた未報告を数える。 */
export function missingInOtherSections(sections: readonly { key: AttentionSection | 'filtered'; rows: readonly { needsReport: boolean }[] }[]): number {
  let count = 0
  for (const section of sections) {
    if (section.key === 'needsReport' || section.key === 'filtered') continue
    for (const row of section.rows) if (row.needsReport) count++
  }
  return count
}

export const ATTENTION_SECTIONS: ReadonlyArray<{ key: AttentionSection; title: string; folded?: boolean }> = [
  { key: 'discussion', title: '相談したい' },
  { key: 'overdue', title: '期限を過ぎた' },
  { key: 'behind', title: '進みが遅れている' },
  { key: 'dueToday', title: '今日が期限' },
  { key: 'needsReport', title: 'まだ報告がない' },
  { key: 'onHold', title: '保留中' },
  { key: 'onTrack', title: '順調' },
  { key: 'upcoming', title: 'これから始まる', folded: true },
  // 過去の期間では、期間のあとに完了したものも入る
  { key: 'done', title: '完了', folded: true },
  { key: 'undated', title: '日付なし・ToDoリスト', folded: true }
]

export interface AttentionFacts {
  status: string
  isList: boolean
  hasDate: boolean
  hasOpenDiscussion: boolean
  isOverdue: boolean
  isDueToday: boolean
  isBehind: boolean
  needsReport: boolean
  /** 未着手で、まだ報告を求めない（開始日が先・開始日なし） */
  isNotStarted: boolean
}

export function attentionSectionOf(facts: AttentionFacts): AttentionSection {
  if (facts.hasOpenDiscussion) return 'discussion'
  if (facts.status === 'done') return 'done'
  if (facts.isOverdue) return 'overdue'
  if (facts.isList) return 'undated'
  if (facts.isBehind) return 'behind'
  if (facts.needsReport) return 'needsReport'
  if (facts.status === 'on_hold') return 'onHold'
  if (facts.isNotStarted && facts.isDueToday) return 'dueToday'
  if (facts.isNotStarted) return facts.hasDate ? 'upcoming' : 'undated'
  return 'onTrack'
}

/** 区分ごとに分ける。pinned は開いている行の区分（書いている途中で行が動かないよう、開いたときの区分に留める） */
export function groupByAttention<T>(rows: T[], idOf: (row: T) => string, sectionOf: (row: T) => AttentionSection, pinned: ReadonlyMap<string, AttentionSection>): Array<{ key: AttentionSection; title: string; folded: boolean; rows: T[] }> {
  const buckets = new Map<AttentionSection, T[]>()
  for (const row of rows) {
    const key = pinned.get(idOf(row)) ?? sectionOf(row)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(row)
    else buckets.set(key, [row])
  }
  return ATTENTION_SECTIONS.flatMap(({ key, title, folded }) => {
    const bucket = buckets.get(key)
    return bucket ? [{ key, title, folded: Boolean(folded), rows: bucket }] : []
  })
}
