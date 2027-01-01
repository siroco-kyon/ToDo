import type { Todo, UpdateTodoInput } from '../types'
import { withSteps } from './stepCompletion'
import { withStopNote } from './stopNoteDraft'

interface ScheduleDraft { todoId: string; save: () => Promise<boolean> }

let scheduleDraft: ScheduleDraft | null = null

/** 詳細で開いている日程の欄を控える。save は、保存できたか、保存するものがなければ true を返す */
export function holdScheduleDraft(next: ScheduleDraft): () => void {
  scheduleDraft = next
  return () => { if (scheduleDraft === next) scheduleDraft = null }
}

/**
 * タスクを保存する。完了にするときは、残ったチェック項目を確かめてから、日程の欄の書きかけを先に保存する
 * （次回分は、完了にした時点の日程と繰り返しで作られる）
 */
export async function saveTodo(id: string, data: UpdateTodoInput): Promise<Todo> {
  const checked = await withSteps(id, null, data)
  // 完了の取り消しを「元に戻す」ときは次回分を作らないので、書きかけはそのまま残す
  const completes = (data.status === 'done' || (data.progress ?? 0) >= 100) && !data.restore_completed_at
  if (completes && scheduleDraft?.todoId === id && !(await scheduleDraft.save())) {
    throw new Error('日程の変更を保存できないため、完了にしていません')
  }
  return withStopNote(id, checked, (patch) => window.api.todoUpdate(id, patch))
}
