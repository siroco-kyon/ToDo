import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createMeetingProgress, pauseMeeting, previousMeetingMemo, readMeetingProgress, writeMeetingProgress, type MeetingProgress } from '../lib/meetingProgress'

export type UpdateMeetingProgress = (update: (previous: MeetingProgress) => MeetingProgress | null) => void

/**
 * 定例の進み具合。ほかの画面を見に行っても、読み込み直しても続けられるよう、見ている人ごとに端末に覚える。
 * 読み込み直した直後はログイン中の人がまだ分からず、保存先が変わる。変わったら、その人の進み具合を読み直す
 */
export function useMeetingProgress(userId: string | null): [MeetingProgress | null, UpdateMeetingProgress, string | null] {
  const key = `report.meeting:${userId ?? 'local'}`
  const previousMemo = useMemo(() => previousMeetingMemo(key), [key])
  const [store, setStore] = useState(() => ({ key, progress: readMeetingProgress(key) }))
  if (store.key !== key) setStore({ key, progress: readMeetingProgress(key) })
  const progress = store.key === key ? store.progress : null
  const update = useCallback<UpdateMeetingProgress>((change) => {
    setStore((previous) => {
      const progress = change(previous.progress ?? createMeetingProgress(null))
      return progress === previous.progress ? previous : { key: previous.key, progress }
    })
  }, [])
  useEffect(() => writeMeetingProgress(key, progress), [key, progress])
  // 開いたままほかの画面へ移ったときは、その時刻から止まっていたことにする
  const latestRef = useRef(store)
  latestRef.current = store
  useEffect(() => () => {
    // 見ている人が変わったときは、もう新しい人の進み具合になっている
    const latest = latestRef.current
    if (latest.key === key && latest.progress) writeMeetingProgress(key, pauseMeeting(latest.progress))
  }, [key])
  return [progress, update, previousMemo]
}
