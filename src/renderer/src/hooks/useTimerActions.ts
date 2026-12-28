import { useCallback, useRef, useState } from 'react'
import type { ToastMessage } from '../components/Toast'
import type { Todo, WorkLog } from '../types'
import { recordedText } from '../lib/workLog'
import { takeStopNote } from '../lib/stopNoteDraft'
import type { useTimer } from './useTimer'

interface ToastAction { label: string; run: () => void }
type ShowToast = (message: string, type?: ToastMessage['type'], action?: Partial<ToastAction> & { key?: string; also?: ToastAction }) => void

interface Options {
  timer: Pick<ReturnType<typeof useTimer>, 'runningTodoId' | 'startTime' | 'start' | 'stop'>
  todos: Todo[]
  /** 名前を出さないタスク（自分だけのタスクを隠しているとき） */
  isHidden: (todoId: string) => boolean
  /** 自分の利用者 ID。個人用は null */
  userId: string | null
  showToast: ShowToast
  onOpenTodo: (id: string) => void
}

/** 止めた・切り替えた知らせは1枚だけ出す（「元のタスクに戻る」は直前の1件だけ） */
const TIMER_TOAST_KEY = 'timer'
const short = (title: string): string => title.length > 12 ? `${title.slice(0, 11)}…` : title

/** 計測の開始・停止と、その知らせ（「時刻を直す」「元のタスクに戻る」） */
export function useTimerActions(options: Options): {
  start: (todoId: string) => Promise<void>
  /** 失敗したら知らせたうえで投げ直す（停止メモを残すため） */
  stop: (note?: string) => Promise<void>
  /** 失敗しても投げない（上の帯・計画の一覧から止めるとき） */
  stopQuietly: () => void
  /** 「時刻を直す」で開いている記録 */
  editingLog: WorkLog | null
  closeEditor: () => void
} {
  const latest = useRef(options)
  latest.current = options
  const [editingLog, setEditingLog] = useState<WorkLog | null>(null)
  const { runningTodoId, startTime, start: startTimer, stop: stopTimer } = options.timer
  const { showToast } = options
  const titleOf = (todoId: string): string | undefined => latest.current.isHidden(todoId) ? undefined
    : latest.current.todos.find((todo) => todo.id === todoId)?.title

  const stop = useCallback(async (note?: string) => {
    let log: WorkLog | null
    // 上の帯・一覧・Ctrl+K から止めたときも、詳細に書いた停止メモを残す
    const memo = note === undefined && runningTodoId ? takeStopNote(runningTodoId) : null
    try {
      log = await stopTimer(memo?.note ?? note)
      memo?.clear()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '計測を停止できませんでした', 'error')
      // The caller keeps the stop memo on failure. List/detail handlers consume this rejection.
      throw error
    }
    if (!log) return
    const stopped = log
    showToast(`計測を止めました（${recordedText(stopped.duration_seconds)}を記録）`, 'success', {
      key: TIMER_TOAST_KEY,
      ...(!latest.current.isHidden(stopped.todo_id) && { label: '時刻を直す', run: () => setEditingLog(stopped) })
    })
  }, [runningTodoId, showToast, stopTimer])

  const stopQuietly = useCallback(() => { void stop().catch(() => { /* 失敗は stop が知らせる */ }) }, [stop])

  /** 切り替えで止まった記録。計測の開始は記録を返さないので、押したときに探す */
  const editStopped = async (todoId: string, startedAt: string | null): Promise<void> => {
    try {
      const mine = (await window.api.worklogGetByTodo(todoId))
        .filter((log) => !latest.current.userId || log.user_id === latest.current.userId)
      const log = mine.find((row) => row.start_time === startedAt)
      if (!log) throw new Error('記録が見つかりませんでした。「作業時間」で確かめてください')
      setEditingLog(log)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '記録を開けませんでした', 'error')
    }
  }

  const start = useCallback(async (todoId: string) => {
    if (latest.current.todos.find((todo) => todo.id === todoId)?.status === 'on_hold') {
      latest.current.onOpenTodo(todoId)
      showToast('保留中のタスクは、進行中に戻してから計測を開始してください')
      return
    }
    const previousId = runningTodoId !== todoId ? runningTodoId : null
    try {
      // 切り替えで止まるタスクに書きかけの停止メモがあれば、その記録に残す
      const memo = previousId ? takeStopNote(previousId) : null
      if (memo) {
        await stopTimer(memo.note)
        memo.clear()
      }
      await startTimer(todoId)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '計測を開始できませんでした', 'error')
      return
    }
    if (!previousId) return
    // 別のタスクを計測中だったときは、止めて切り替えたことを知らせる（黙って止まると記録が分かれたことに気付けない）
    const previous = titleOf(previousId)
    const next = titleOf(todoId)
    showToast(`${previous ? `「${previous}」` : '前のタスク'}の計測を止めて、${next ? `「${next}」` : 'このタスク'}の計測を始めました`, 'success', {
      key: TIMER_TOAST_KEY,
      label: `${previous ? `「${short(previous)}」` : '前のタスク'}に戻る`,
      run: () => void startRef.current(previousId),
      also: previous ? { label: '時刻を直す', run: () => void editStopped(previousId, startTime) } : undefined
    })
  }, [runningTodoId, showToast, startTime, startTimer, stopTimer])
  const startRef = useRef(start)
  startRef.current = start

  return { start, stop, stopQuietly, editingLog, closeEditor: useCallback(() => setEditingLog(null), []) }
}
