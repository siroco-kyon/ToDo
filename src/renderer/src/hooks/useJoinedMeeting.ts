import { useEffect, useState } from 'react'
import type { MeetingOverview, MeetingRecord } from '../../../../server/src/shared/meetings'
import { readMeeting } from '../lib/meetingNotes'

export interface JoinedMeeting {
  /** 読み込むまでと、なくなったあとは null */
  record: MeetingRecord | null
  /** なくなった理由。discarded: 残さずに終わった、deleted: 終わったあとに記録が削除された */
  gone: 'discarded' | 'deleted' | null
}

/**
 * 入っている定例の記録。進行中のものと、いちばん新しい前回のものは overview から取る。
 * どちらでもなくなったら（次の定例が終わった・残さずに終わった・削除された）、書いていた文を送り終えて（flush）から読み直す。
 * 残さずに終わった定例も、文が届けば記録に戻る
 */
export function useJoinedMeeting(joinedId: string | null, overview: MeetingOverview | null, flush: () => Promise<unknown>): JoinedMeeting {
  const known = joinedId == null ? null : [overview?.current, overview?.previous].find((meeting) => meeting?.id === joinedId) ?? null
  const [seen, setSeen] = useState<{ id: string; record: MeetingRecord | null; ended: boolean } | null>(null)
  useEffect(() => {
    if (!overview || joinedId == null) return
    const keep = (record: MeetingRecord | null): void => setSeen((previous) => ({
      id: joinedId, record, ended: record?.ended_at != null || (previous?.id === joinedId && previous.ended)
    }))
    if (known) {
      keep(known)
      return
    }
    let active = true
    // つながらないときは前に読んだ内容のままにし、次に overview が変わったときに読み直す
    flush().then(() => readMeeting(joinedId)).then((record) => { if (active) keep(record) }, () => undefined)
    return () => { active = false }
  }, [flush, joinedId, known, overview])
  const last = seen != null && seen.id === joinedId ? seen : null
  return {
    record: known ?? last?.record ?? null,
    gone: known || !last || last.record ? null : last.ended ? 'deleted' : 'discarded'
  }
}
