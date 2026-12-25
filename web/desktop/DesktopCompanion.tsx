import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunningState, Todo, WorkLogSummaryRow } from '@renderer/types'
import { useCurrentUser } from '../auth/UserContext'
import { useDesktopTask } from './useDesktopTask'
import { pickRecentTasks, readNotifiedMark, selectNewNotifications, toDesktopNotifications, writeNotifiedMark } from './desktopFeed'
import { api, stopDesktopTimer, subscribeConnection } from '../lib/client'
import { POPUP_RULES_SETTING, isPopupQuiet, parsePopupRules, readPopupPause, subscribePopupPause, writePopupPause } from '@renderer/lib/popupRules'
import { serverClockOffset, serverDesktopProtocol } from '@renderer/lib/serverClock'
import type { DesktopTaskShortcut } from '../../src/shared/desktop'

const RECENT_LOG_DAYS = 14
// What the app can ask this Web UI to do. The tray's pause stays on this PC, but an older server
// can neither store a tweet (/tweets) nor take out time without input (/desktop/timer/cut).
const FEATURES = ['pause-popups']
const SERVER_FEATURES = ['tweet', 'away']
const SERVER_FEATURES_PROTOCOL = 2
// Due-date notifications are created when the list is read, so check again even without realtime events.
const NOTIFICATION_POLL_MS = 5 * 60 * 1000

/**
 * Shows new team notifications as OS notifications and returns the unread count for the badge.
 * timing is null until the running timer is known. While pop-ups are quiet the mark stays put,
 * so the same items are still new when they are allowed again.
 */
function useDesktopNotifications(userId: string, timing: boolean | null): number | undefined {
  const [unread, setUnread] = useState<number>()
  const timingRef = useRef(timing)
  timingRef.current = timing
  const checkRef = useRef<() => void>(() => {})
  useEffect(() => { checkRef.current() }, [timing])
  useEffect(() => {
    let held = false
    let pauseTimer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    let queue = Promise.resolve()
    const check = (): void => {
      queue = queue.then(async () => {
        if (disposed) return
        const items = await api.notificationList()
        if (disposed) return
        // The list holds every unread notification, so it also gives the badge count.
        setUnread(items.filter((item) => item.read_at == null).length)
        const { show, next } = selectNewNotifications(items, readNotifiedMark(userId))
        const popups = show.filter((item) => item.popup !== false)
        if (popups.length > 0) {
          const rules = parsePopupRules(await api.settingsGet(POPUP_RULES_SETTING))
          if (disposed) return
          if (isPopupQuiet(rules, { timing: timingRef.current, pausedUntil: readPopupPause(userId), now: new Date() })) {
            // Still loading the timer is not a hold: the check runs again as soon as it is known.
            if (timingRef.current !== null) held = true
            return
          }
          // The desktop app drops pop-ups while the main window is in front, so a held summary waits until the user looks away.
          if (held && document.hasFocus()) return
        }
        writeNotifiedMark(userId, next)
        const notifications = toDesktopNotifications(popups, held)
        held = false
        for (const notification of notifications) await window.desktop?.notify?.(notification)
      }).catch((error) => console.error('[HAKOBI] 通知を確認できませんでした', error))
    }
    checkRef.current = check
    check()
    // Check again as soon as a pause ends, not at the next poll.
    const watchPause = (): void => {
      clearTimeout(pauseTimer)
      const until = readPopupPause(userId)
      if (until != null) pauseTimer = setTimeout(() => { watchPause(); check() }, Math.min(until - Date.now() + 1000, NOTIFICATION_POLL_MS))
    }
    watchPause()
    const unsubscribePause = subscribePopupPause(() => { watchPause(); check() })
    let wasConnected: boolean | null = null
    const unsubscribeConnection = subscribeConnection((connected) => {
      // Notifications created while the PC slept or the server was unreachable arrive on reconnect.
      if (connected && wasConnected === false) check()
      wasConnected = connected
    })
    const unsubscribeChanges = api.onNotificationsChanged(() => check())
    const onBlur = (): void => { if (held) check() }
    window.addEventListener('blur', onBlur)
    const interval = setInterval(check, NOTIFICATION_POLL_MS)
    return () => {
      disposed = true
      clearTimeout(pauseTimer)
      unsubscribePause()
      unsubscribeConnection()
      unsubscribeChanges()
      window.removeEventListener('blur', onBlur)
      clearInterval(interval)
    }
  }, [userId])
  return unread
}

function useRecentTasks(userId: string, todos: Todo[], running: RunningState | null): DesktopTaskShortcut[] {
  const [logs, setLogs] = useState<WorkLogSummaryRow[]>([])
  // Starting or stopping the timer is what adds this user's work logs.
  useEffect(() => {
    let disposed = false
    void api.worklogGetSummary(RECENT_LOG_DAYS).then((rows) => { if (!disposed) setLogs(rows) })
      .catch((error) => console.error('[HAKOBI] 最近のタスクを読み込めませんでした', error))
    return () => { disposed = true }
  }, [userId, running?.todo_id, running?.start_time])
  return useMemo(() => pickRecentTasks({ userId, todos, logs, runningTodoId: running?.todo_id ?? null }),
    [userId, todos, logs, running?.todo_id])
}

/** The main window supplies the tray state even while hidden, and runs the tray's timer commands. */
export function DesktopCompanion(): null {
  const { user } = useCurrentUser()
  const { todos, running, connected, loading, now, refresh } = useDesktopTask()
  const taskTitle = todos.find((todo) => todo.id === running?.todo_id)?.title ?? ''
  const unreadCount = useDesktopNotifications(user.id, loading ? null : running != null)
  const recentTasks = useRecentTasks(user.id, todos, running)
  // Kept in state so that a pause reaches the tray at once. The ticking clock below reports its end.
  const [pausedUntil, setPausedUntil] = useState<number | null>(null)
  useEffect(() => {
    const read = (): void => setPausedUntil(readPopupPause(user.id))
    read()
    return subscribePopupPause(read)
  }, [user.id])
  const latest = useRef({ running, refresh })
  latest.current = { running, refresh }

  useEffect(() => {
    void window.desktop?.publishState({
      userId: user.id,
      taskId: running?.todo_id ?? null,
      taskTitle,
      startTime: running?.start_time ?? null,
      online: connected,
      clockOffsetMs: serverClockOffset(),
      recentTasks,
      unreadCount,
      features: serverDesktopProtocol() >= SERVER_FEATURES_PROTOCOL ? [...FEATURES, ...SERVER_FEATURES] : FEATURES,
      popupsPausedUntil: pausedUntil !== null && pausedUntil > Date.now() ? pausedUntil : null
    })
  }, [user.id, running?.todo_id, running?.start_time, taskTitle, connected, now, recentTasks, unreadCount, pausedUntil])

  useEffect(() => {
    const bridge = window.desktop
    if (!bridge) return undefined
    const run = (action: () => Promise<unknown>, failure: string): void => {
      void action().catch((error) => {
        const reason = error instanceof Error && error.message ? error.message : 'サーバーに接続できません'
        void bridge.showError?.(`${failure}。${reason}`.slice(0, 500))
      }).finally(() => { void latest.current.refresh() })
    }
    return bridge.onCommand((command) => {
      if (command.type === 'timer-start') {
        run(() => api.timerStart(command.todoId), '計測を開始できませんでした')
      } else if (command.type === 'timer-stop') {
        // Stop only the timer the tray showed, so a timer switched on another PC keeps running.
        const current = latest.current.running
        if (current) run(() => stopDesktopTimer(user.id, current), '計測を停止できませんでした')
        else void latest.current.refresh()
      } else if (command.type === 'pause-popups') {
        writePopupPause(user.id, command.until)
      }
    })
  }, [user.id])
  return null
}
