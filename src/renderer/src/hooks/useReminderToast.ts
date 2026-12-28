import { useEffect, useRef } from 'react'
import { POPUP_RULES_SETTING, canShowPopups, isPopupQuiet, parsePopupRules, readPopupPause } from '../lib/popupRules'
import { pendingReminders } from '../lib/reminder'
import type { UserNotification } from '../types'

/**
 * 「あとで知らせる」の時刻になったことを、画面を見ている人にも右下で知らせる。ブラウザにはポップアップがなく、
 * デスクトップ版も画面が前面にあるとポップアップを出さないので、未読の数が増えるだけでは気づけない。
 * 画面を開いたときに、その日の未読の分も出す。1件ずつ出し、残りは件数だけを添える（others）。なくなったら null を渡す。
 * 受け取り方が「ポップアップ」のときだけ。止めているあいだは出さない
 */
export function useReminderToast(userId: string | null, timing: boolean, show: (notification: UserNotification | null, others: number) => void): void {
  const latest = useRef(show)
  latest.current = show
  const recheck = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!userId) return
    const since = new Date(new Date().setHours(0, 0, 0, 0)).toISOString()
    // デスクトップ版で、画面を見ていないあいだに届いた分と、止めているあいだの分。OS のポップアップに任せて、右下には重ねない
    const byPopup = new Set<string>()
    let known: Set<string> | null = null
    let shown = ''
    let missed = false
    let request = 0
    const check = async (): Promise<void> => {
      const current = ++request
      const pending = pendingReminders(await window.api.notificationList(), since)
      if (current !== request) return
      const arrived = known ? pending.filter((item) => !known!.has(item.id)) : []
      known = new Set(pending.map((item) => item.id))
      const popups = canShowPopups()
      if (popups && !document.hasFocus()) arrived.forEach((item) => byPopup.add(item.id))
      const waiting = pending.filter((item) => !byPopup.has(item.id))
      const state = waiting.length === 0 ? '' : `${waiting[0].id} ${waiting.length}`
      if (state === shown) return
      if (state !== '') {
        if (!document.hasFocus()) { missed = true; return }
        const rules = parsePopupRules(await window.api.settingsGet(POPUP_RULES_SETTING))
        const running = rules.quietWhileTiming && Boolean(await window.api.timerGetRunning())
        if (current !== request) return
        if (isPopupQuiet(rules, { timing: running, pausedUntil: readPopupPause(userId), now: new Date() })) {
          if (popups) waiting.forEach((item) => byPopup.add(item.id))
          else missed = true
          return
        }
      }
      shown = state
      latest.current(waiting[0] ?? null, waiting.length - 1)
    }
    const run = (): void => { missed = false; void check().catch((error) => console.error('Failed to check reminders', error)) }
    recheck.current = () => { if (missed) run() }
    const onFocus = (): void => recheck.current()
    run()
    const stop = window.api.onNotificationsChanged(run)
    window.addEventListener('focus', onFocus)
    return () => { request++; stop(); recheck.current = () => undefined; window.removeEventListener('focus', onFocus) }
  }, [userId])
  // 計測しているあいだ止めていた分は、計測を止めたら出す
  useEffect(() => { if (!timing) recheck.current() }, [timing])
}
