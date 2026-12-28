import { useEffect, useState } from 'react'
import { MIN_RECORD_QUERY, type RecordSearchResult } from '../../../../server/src/shared/record-search'

/** 打ち終わるのを待つ時間 */
const WAIT_MS = 250

/**
 * 過去の記録を探す。打つたびには問い合わせず、少し待ってから探す。
 * result は読めるまで（と、語が短いとき）null。同じ語で件数だけを増やすあいだは、前の結果のまま
 */
export function useRecordSearch(terms: readonly string[], limit: number, hidePersonal: boolean): { result: RecordSearchResult | null; searching: boolean; failed: boolean } {
  const query = terms.join(' ')
  const active = terms.join('').length >= MIN_RECORD_QUERY
  const [found, setFound] = useState<{ query: string; result: RecordSearchResult | null } | null>(null)
  useEffect(() => {
    if (!active) return
    let current = true
    const timer = window.setTimeout(() => {
      window.api.recordSearch(query, { limit, hidePersonal }).then(
        (result) => { if (current) setFound({ query, result }) },
        () => { if (current) setFound({ query, result: null }) }
      )
    }, WAIT_MS)
    return () => { current = false; window.clearTimeout(timer) }
  }, [active, hidePersonal, limit, query])
  const ready = active && found?.query === query ? found : null
  return { result: ready?.result ?? null, searching: active && !ready, failed: ready !== null && ready.result === null }
}
