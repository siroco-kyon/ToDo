import { useState, useSyncExternalStore } from 'react'
import type { CreateSubTaskInput, SubTask } from '../types'

type State = { pending: boolean; failures: CreateSubTaskInput[] }
type OnCreated = (created: SubTask) => void | Promise<void>
type Notify = (message: string, type: 'error') => void

/** ガントはタブを離れても送信を続け、戻ったときに未確認の入力を受け取る。 */
export function createSubtaskQueue() {
  const queue: CreateSubTaskInput[] = []
  const listeners = new Set<() => void>()
  let state: State = { pending: false, failures: [] }
  const update = (next: State): void => {
    state = next
    listeners.forEach(listener => listener())
  }
  const send = async (todoId: string, onCreated: OnCreated, notify: Notify): Promise<void> => {
    update({ ...state, pending: true })
    try {
      while (queue.length) {
        const created = await window.api.subtaskCreate(todoId, queue[0])
        queue.shift()
        await onCreated(created)
      }
    } catch (error) {
      // 送れなかった分を次の入力と混ぜない。通信が切れた場合も自動で再送しない。
      update({ pending: true, failures: [...state.failures, ...queue.splice(0)] })
      notify(error instanceof Error ? error.message : '追加できませんでした', 'error')
    } finally {
      update({ ...state, pending: false })
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    snapshot: () => state,
    async waitForAdds(): Promise<void> {
      while (state.pending) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            if (state.pending) return
            listeners.delete(done)
            resolve()
          }
          listeners.add(done)
        })
      }
    },
    enqueue(inputs: CreateSubTaskInput[], todoId: string, onCreated: OnCreated, notify: Notify) {
      if (!inputs.length) return
      queue.push(...inputs)
      if (!state.pending) void send(todoId, onCreated, notify)
    },
    dismissFailure(input: CreateSubTaskInput) {
      update({ ...state, failures: state.failures.filter(item => item !== input) })
    }
  }
}

/** 送信時の担当や日付を1件ずつ固定する。応答を待つ間も次の名前を書ける。 */
export function useSubtaskQueue(todoId: string, onCreated: OnCreated, onShowToast: Notify, shared?: ReturnType<typeof createSubtaskQueue>) {
  const [local] = useState(createSubtaskQueue)
  const store = shared ?? local
  const state = useSyncExternalStore(store.subscribe, store.snapshot)
  const enqueue = (inputs: CreateSubTaskInput[]): void => store.enqueue(inputs, todoId, onCreated, onShowToast)
  return { ...state, enqueue, dismissFailure: store.dismissFailure }
}
