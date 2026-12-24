// 報告タブの「気になる順」の区分（React 非依存）。1件は、上から順に最初に当たった1つの区分だけに入れる

export type AttentionSection = 'discussion' | 'overdue' | 'behind' | 'needsReport' | 'onHold' | 'onTrack' | 'upcoming' | 'done' | 'undated'

export const ATTENTION_SECTIONS: ReadonlyArray<{ key: AttentionSection; title: string; /** 要約の1行に出す短い名前。確かめたい区分だけに付ける */ short?: string; folded?: boolean }> = [
  { key: 'discussion', title: '相談したい', short: '相談' },
  { key: 'overdue', title: '期限を過ぎた', short: '期限超過' },
  { key: 'behind', title: '進みが遅れている', short: '遅れ' },
  { key: 'needsReport', title: 'まだ報告がない', short: '報告なし' },
  { key: 'onHold', title: '保留中' },
  { key: 'onTrack', title: '順調' },
  { key: 'upcoming', title: 'これから始まる', folded: true },
  { key: 'done', title: 'この期間に完了', folded: true },
  { key: 'undated', title: '日付なし・ToDoリスト', folded: true }
]

export interface AttentionFacts {
  status: string
  isList: boolean
  hasDate: boolean
  hasOpenDiscussion: boolean
  isOverdue: boolean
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

/** 「相談1・期限超過4」のような要約と、確かめたい件数 */
export function attentionSummary(sections: AttentionSection[]): { count: number; text: string } {
  const parts = ATTENTION_SECTIONS.flatMap(({ key, short }) => {
    const count = short ? sections.filter((section) => section === key).length : 0
    return count > 0 ? [{ count, text: `${short}${count}` }] : []
  })
  return { count: parts.reduce((sum, part) => sum + part.count, 0), text: parts.map((part) => part.text).join('・') }
}
