// 定例の進み具合（この端末だけ）。見ているページと、1人ずつに使った時間（React 非依存）。
// チーム用のメモと決まったことはサーバーに保存する。個人用は、ここに入れて端末に残す

/** 個人用の定例。サーバーの記録がないので、どの定例かは区別しない */
export const LOCAL_MEETING = 'local'
/** これより前に始めたもの（前の定例の残り）は使わない */
const KEEP_MS = 12 * 60 * 60 * 1000

/** 決まったことをタスクにする欄の書きかけ */
export interface DecisionDraft {
  title: string
  due: string | null
  /** 選び直したときだけ入る（入れなければ、ページごとの初めの値） */
  assigneeId?: string | null
  categoryId?: string | null
}

export type MeetingPage = 'start' | 'person' | 'end'

export interface MeetingProgress {
  /** 入っている定例。見ているだけのときは null（時間は計らない） */
  meetingId: string | null
  page: MeetingPage
  /** 最後に見ていた人（まとまり）。並びや絞り込みが変わっても同じ人のままにするため、順番では持たない */
  memberId: string | null
  /** 今の人を見せ始めた時刻 */
  shownAt: number
  /** 1人ずつに使った秒数（前の人に戻ったときは足していく） */
  spentSeconds: Record<string, number>
  targetMinutes: number
  startedAt: number
  /** 閉じた時刻（開いているあいだは null） */
  pausedAt: number | null
  /** 閉じていた時間の合計（会議の時間に入れない） */
  pausedMs: number
  /** 個人用だけ */
  notes: Record<string, string>
  /** 個人用だけ。その場で作ったタスク */
  createdTasks: Record<string, Array<{ id: string; title: string }>>
  /** 決まったことの書きかけ（まとまりごと）。詳細を見に行っても消えないように、ページと一緒に残す */
  decisions: Record<string, DecisionDraft>
}

export function createMeetingProgress(meetingId: string | null, now = Date.now()): MeetingProgress {
  return {
    meetingId, page: 'start', memberId: null, shownAt: now, spentSeconds: {}, targetMinutes: 3,
    startedAt: now, pausedAt: null, pausedMs: 0, notes: {}, createdTasks: {}, decisions: {}
  }
}

/** 今の人の分まで足した、1人ずつに使った秒数 */
export function spentSecondsOf(progress: MeetingProgress, now = Date.now()): Record<string, number> {
  const { meetingId, page, memberId, pausedAt, shownAt, spentSeconds } = progress
  if (meetingId == null || page !== 'person' || memberId == null || pausedAt != null) return spentSeconds
  return { ...spentSeconds, [memberId]: (spentSeconds[memberId] ?? 0) + Math.max(0, now - shownAt) / 1000 }
}

/** ページを移る。それまでの時間は前の人に足す */
export function goToPage(progress: MeetingProgress, page: MeetingPage, memberId = progress.memberId, now = Date.now()): MeetingProgress {
  return { ...progress, spentSeconds: spentSecondsOf(progress, now), shownAt: now, page, memberId }
}

/** 見ているあいだに始まった定例に入る。見ていたページはそのままにして、時間はここから計る */
export function joinMeeting(progress: MeetingProgress, meetingId: string, now = Date.now()): MeetingProgress {
  const { page, memberId, targetMinutes, decisions } = progress
  return { ...createMeetingProgress(meetingId, now), page, memberId, targetMinutes, decisions }
}

/** 入っていた定例がなくなった（残さずに終わった・記録が削除された）。1人のページを見ていれば、書きかけの返信が消えないように、そのまま「見るだけ」に戻す */
export function leaveMeeting(progress: MeetingProgress, now = Date.now()): MeetingProgress {
  const { page, memberId, targetMinutes, decisions } = progress
  return { ...createMeetingProgress(null, now), targetMinutes, decisions, ...(page === 'person' ? { page, memberId } : {}) }
}

export function pauseMeeting(progress: MeetingProgress, now = Date.now()): MeetingProgress {
  if (progress.pausedAt != null) return progress
  return { ...progress, spentSeconds: spentSecondsOf(progress, now), pausedAt: now }
}

/** 開き直す。閉じていた時間は、会議の時間にも今の人の時間にも入れない */
export function resumeMeeting(progress: MeetingProgress, now = Date.now()): MeetingProgress {
  if (progress.pausedAt == null) return progress
  return { ...progress, shownAt: now, pausedAt: null, pausedMs: progress.pausedMs + Math.max(0, now - progress.pausedAt) }
}

// 旧版の定例は page を持たず、名前・メモ・決まったタスクを端末にだけ保存していた。
// 元の値は期限を過ぎても上書きせず、進行中の定例と別々に読み書きする。
export function previousMeetingMemo(key: string): string | null {
  try {
    const old = JSON.parse(window.localStorage.getItem(key) ?? 'null') as {
      page?: unknown; labels?: Record<string, string>; notes?: Record<string, string>; createdTasks?: Record<string, string[]>
    } | null
    if (!old || old.page !== undefined || (!old.notes && !old.createdTasks)) return null
    const members = new Set([...Object.keys(old.notes ?? {}), ...Object.keys(old.createdTasks ?? {})])
    const lines: string[] = []
    for (const member of members) {
      const note = old.notes?.[member]
      const tasks = old.createdTasks?.[member]
      const parts = typeof note === 'string' && note.trim() ? [note] : []
      if (Array.isArray(tasks)) {
        for (const title of tasks) if (typeof title === 'string' && title.trim()) parts.push(`・${title}`)
      }
      if (parts.length) lines.push([old.labels?.[member] || member, ...parts].join('\n'))
    }
    return lines.join('\n\n')
  } catch {
    // 読めなかったデータも保護する
    return ''
  }
}

function progressKey(key: string): string {
  return previousMeetingMemo(key) == null ? key : `${key}:v2`
}

export function readMeetingProgress(key: string, now = Date.now()): MeetingProgress | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(progressKey(key)) ?? 'null') as MeetingProgress | null
    if (!stored || !['start', 'person', 'end'].includes(stored.page) || !(now - stored.startedAt < KEEP_MS)) return null
    // 前の版が残したものには decisions がない
    const progress: MeetingProgress = { ...stored, decisions: stored.decisions ?? {} }
    // 開いたまま離れた（閉じた時刻がない）ときは、読んだ時刻から止まっていたことにする
    return progress.pausedAt == null ? { ...progress, pausedAt: now } : progress
  } catch {
    return null
  }
}

export function writeMeetingProgress(key: string, progress: MeetingProgress | null): void {
  try {
    const destination = progressKey(key)
    if (progress) window.localStorage.setItem(destination, JSON.stringify(progress))
    else window.localStorage.removeItem(destination)
  } catch { /* 覚えられなくても定例は続けられる */ }
}
