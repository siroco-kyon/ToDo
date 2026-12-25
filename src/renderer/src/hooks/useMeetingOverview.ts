import { useCallback, useEffect, useRef, useState } from 'react'
import type { MeetingOverview } from '../../../../server/src/shared/meetings'

export interface MeetingOverviewState {
  /** 読み込むまでは null */
  overview: MeetingOverview | null
  /** 最後の読み込みに失敗した */
  failed: boolean
  reload: () => void
  /** 始める・終えるの応答で受け取った内容に入れ替える */
  apply: (overview: MeetingOverview) => void
}

/** 進行中の定例・前回の記録・前回の宿題（チーム用）。open（定例モードを開いている）のあいだは、宿題のタスクの進み具合にも合わせる */
export function useMeetingOverview(enabled: boolean, open: boolean): MeetingOverviewState {
  const [state, setState] = useState<{ overview: MeetingOverview | null; failed: boolean }>({ overview: null, failed: false })
  const requestRef = useRef(0)
  const reload = useCallback(() => {
    const request = ++requestRef.current
    window.api.meetingGetOverview().then(
      (overview) => { if (request === requestRef.current) setState({ overview, failed: false }) },
      () => { if (request === requestRef.current) setState((previous) => ({ ...previous, failed: true })) }
    )
  }, [])
  const apply = useCallback((overview: MeetingOverview) => {
    requestRef.current += 1
    setState({ overview, failed: false })
  }, [])
  useEffect(() => { if (enabled) reload() }, [enabled, open, reload])
  useEffect(() => {
    if (!enabled) return
    return window.api.onDataChanged((scope) => { if (scope === 'meeting' || (open && scope === 'todo')) reload() })
  }, [enabled, open, reload])
  return { ...state, reload, apply }
}
