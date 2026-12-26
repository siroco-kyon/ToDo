import { useRef, useState } from 'react'
import type { CreateSubTaskInput, SubTask } from '../types'

/** 送信時の担当や日付を1件ずつ固定する。応答を待つ間も次の名前を書ける。 */
export function useSubtaskQueue(
  todoId: string,
  onCreated: (created: SubTask) => void | Promise<void>,
  onShowToast: (message: string, type: 'error') => void
) {
  const queue = useRef<CreateSubTaskInput[]>([])
  const [pending, setPending] = useState(false)
  const [failures, setFailures] = useState<CreateSubTaskInput[]>([])

  const send = async (): Promise<void> => {
    setPending(true)
    try {
      while (queue.current.length) {
        const created = await window.api.subtaskCreate(todoId, queue.current[0])
        await onCreated(created)
        queue.current.shift()
      }
    } catch (error) {
      // 送れなかった分を次の入力と混ぜない。通信が切れた場合も自動で再送しない。
      const rest = queue.current.splice(0)
      setFailures((previous) => [...previous, ...rest])
      onShowToast(error instanceof Error ? error.message : '追加できませんでした', 'error')
    } finally {
      setPending(false)
    }
  }

  const enqueue = (inputs: CreateSubTaskInput[]): void => {
    if (!inputs.length) return
    const idle = queue.current.length === 0
    queue.current.push(...inputs)
    if (idle) void send()
  }
  const dismissFailure = (input: CreateSubTaskInput): void => {
    setFailures((previous) => previous.filter((item) => item !== input))
  }
  return { enqueue, pending, failures, dismissFailure }
}
