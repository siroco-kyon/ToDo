// サブタスク（ToDoリストの項目）の削除を「元に戻す」（React に依存しない。詳細と ToDoリストの画面で共通）。
import type { SubTask } from '../types'

// 続けて消して続けて戻しても並びが入れ替わらないよう、1件ずつ戻す
let chain: Promise<unknown> = Promise.resolve()
/** 作り直したものの、消す前の並び順（作り直すと新しいIDになるので、次に戻すものとの前後はここから決める） */
const recreatedOrders = new Map<string, number>()

export interface RestoredSubTask { subTask: SubTask; message: string; failed: boolean }

/** 消す前に呼んで控える。返した関数を「元に戻す」で呼ぶ（二度押しても戻すのは1回） */
export function prepareSubTaskRestore(items: SubTask[], target: SubTask, listMode: boolean): () => Promise<RestoredSubTask> {
  const following = new Set(items.slice(items.indexOf(target) + 1).map((item) => item.id))
  let running: Promise<RestoredSubTask> | null = null
  return () => running ??= (chain = chain.catch(() => undefined).then(() => restore(target, following, listMode)).catch((error: unknown) => {
    running = null
    throw error
  })) as Promise<RestoredSubTask>
}

async function restore(target: SubTask, following: Set<string>, listMode: boolean): Promise<RestoredSubTask> {
  const name = listMode ? '項目' : 'サブタスク'
  const restored = await window.api.subtaskRestore(target.id)
  if (restored) return { subTask: restored, message: `${name}を元の位置へ戻しました`, failed: false }

  // サーバーを再起動したあとなど、控えがないときは作り直す。実施の記録や変更履歴は戻らない
  const completed = target.done && target.completed_at ? { restore_completed_at: target.completed_at } : {}
  const created = await window.api.subtaskCreate(target.todo_id, {
    title: target.title,
    description: target.description,
    assignee_id: target.assignee_id,
    start_date: target.start_date,
    due_date: target.due_date,
    progress: target.progress,
    ...(!listMode && { status: target.status }),
    ...completed,
    recurrence: target.recurrence,
    recurrence_workdays: target.recurrence_workdays,
    recurrence_day: target.recurrence_day
  })
  recreatedOrders.set(created.id, target.sort_order)
  try {
    if (target.done && !created.done) await window.api.subtaskUpdate(created.id, { done: true, ...completed })
    const ids = (await window.api.subtaskGetByTodo(target.todo_id)).map((item) => item.id).filter((id) => id !== created.id)
    const next = ids.findIndex((id) => following.has(id) || (recreatedOrders.get(id) ?? -1) > target.sort_order)
    ids.splice(next < 0 ? ids.length : next, 0, created.id)
    await window.api.subtaskReorder(target.todo_id, ids)
    return { subTask: created, message: `${name}を作り直しました。変更履歴・実施の記録・チェック項目は戻せませんでした`, failed: false }
  } catch (error) {
    return { subTask: created, message: `${name}は戻りましたが、状態か並び順を復元できませんでした。${error instanceof Error ? error.message : ''}`, failed: true }
  }
}
