// デスクトップ版のポップアップを、いま出してよいかの決まり。
// 種類ごとの受け取り方（一覧だけ・ポップアップも）はサーバーの NotificationPreferences、ここはそれ以外の「出さないとき」。

export interface PopupRules {
  /** タイマーで計測しているあいだは出さない */
  quietWhileTiming: boolean
  /** この時刻のあいだだけ出す（このPCの時計。'09:00' の形）。null ならいつでも */
  hours: { from: string; to: string } | null
}

/** 人ごとにサーバーへ覚える設定のキー（別のPCでも同じ決まりになる） */
export const POPUP_RULES_SETTING = 'popupRules'
export const DEFAULT_POPUP_RULES: PopupRules = { quietWhileTiming: false, hours: null }
export const DEFAULT_POPUP_HOURS = { from: '09:00', to: '18:00' }

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

export function parsePopupRules(raw: string | null | undefined): PopupRules {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<PopupRules> | null
    const hours = value?.hours
    return {
      quietWhileTiming: value?.quietWhileTiming === true,
      hours: hours && CLOCK.test(hours.from) && CLOCK.test(hours.to) ? { from: hours.from, to: hours.to } : null
    }
  } catch {
    return DEFAULT_POPUP_RULES
  }
}

/** from と to が同じなら一日中、from のほうが遅ければ日をまたぐ時間とみなす */
function isInHours(hours: { from: string; to: string }, now: Date): boolean {
  const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  if (hours.from === hours.to) return true
  return hours.from < hours.to ? clock >= hours.from && clock < hours.to : clock >= hours.from || clock < hours.to
}

/** いまポップアップを出さないなら true。timing が null（計測中かまだ分からない）のときは、決まりがあれば待つ */
export function isPopupQuiet(rules: PopupRules, state: { timing: boolean | null; pausedUntil: number | null; now: Date }): boolean {
  if (state.pausedUntil != null && state.now.getTime() < state.pausedUntil) return true
  if (rules.quietWhileTiming && state.timing !== false) return true
  return rules.hours != null && !isInHours(rules.hours, state.now)
}

/** この画面でポップアップを出せるか（ブラウザと、通知に対応する前のデスクトップ版では出せない） */
export const canShowPopups = (): boolean => typeof window.desktop?.notify === 'function'

// ── しばらく止める（このPCだけ） ──
const PAUSE_EVENT = 'hakobi-popup-pause'
const pauseKey = (userId: string): string => `${PAUSE_EVENT}:${userId}`

export function readPopupPause(userId: string, now = Date.now()): number | null {
  try {
    const until = Number(window.localStorage.getItem(pauseKey(userId)))
    return Number.isFinite(until) && until > now ? until : null
  } catch {
    return null
  }
}

export function writePopupPause(userId: string, until: number | null): void {
  if (until == null) window.localStorage.removeItem(pauseKey(userId))
  else window.localStorage.setItem(pauseKey(userId), String(until))
  window.dispatchEvent(new Event(PAUSE_EVENT))
}

export function subscribePopupPause(listener: () => void): () => void {
  // 別ウィンドウのガントはスクロールのたびに localStorage へ書くので、止める時刻が変わったときだけ知らせる
  const onStorage = (event: StorageEvent): void => {
    if (!event.key || event.key.startsWith(PAUSE_EVENT)) listener()
  }
  window.addEventListener(PAUSE_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(PAUSE_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}
