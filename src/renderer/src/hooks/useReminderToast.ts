import { useEffect, useRef } from 'react'
import { POPUP_RULES_SETTING, canShowPopups, isPopupQuiet, parsePopupRules, readPopupPause } from '../lib/popupRules'
import type { UserNotification } from '../types'

/**
 * 「あとで知らせる」の時刻になったことを、画面を見ている人にも右下で知らせる。ブラウザにはポップアップがなく、
 * デスクトップ版も画面が前面にあるとポップアップを出さないので、未読の数が増えるだけでは気づけない。
 * 受け取り方が「ポップアップ」のときだけ。止めているあいだは出さない
 */
export function useReminderToast(userId: string | null, timing: boolean, show: (notification: UserNotification) => void): void {
  const latest = useRef({ timing, show })
  latest.current = { timing, show }
  useEffect(() => {
    if (!userId) return
    const since = new Date(Date.now() - 60_000).toISOString()
    const seen = new Set<string>()
    let missed = false
    const check = async (): Promise<void> => {
      const fresh = (await window.api.notificationList())
        .filter((item) => item.type === 'reminder' && item.popup && item.read_at == null && item.created_at >= since && !seen.has(item.id))
      if (fresh.length === 0) return
      if (!document.hasFocus() && !canShowPopups()) { missed = true; return }
      fresh.forEach((item) => seen.add(item.id))
      if (!document.hasFocus()) return
      const rules = parsePopupRules(await window.api.settingsGet(POPUP_RULES_SETTING))
      if (isPopupQuiet(rules, { timing: latest.current.timing, pausedUntil: readPopupPause(userId), now: new Date() })) return
      fresh.forEach((item) => latest.current.show(item))
    }
    const run = (): void => { missed = false; void check().catch((error) => console.error('Failed to check reminders', error)) }
    const onFocus = (): void => { if (missed) run() }
    const stop = window.api.onNotificationsChanged(run)
    window.addEventListener('focus', onFocus)
    return () => { stop(); window.removeEventListener('focus', onFocus) }
  }, [userId])
}
