import type { Todo, UpdateTodoInput } from '../types'
import { isBehindDialog } from './openDialog'
import { withSteps } from './stepCompletion'
import { withStopNote } from './stopNoteDraft'

interface ScheduleDraft { todoId: string; place: string; form: { readonly current: Element | null }; onHold: boolean; save: () => Promise<boolean> }

const scheduleDrafts = new Set<ScheduleDraft>()

/** 開いている日程の欄（詳細・報告のカード）を控える。save は、保存できたか、保存するものがなければ true を返す */
export function holdScheduleDraft(draft: ScheduleDraft): () => void {
  scheduleDrafts.add(draft)
  return () => { scheduleDrafts.delete(draft) }
}

/**
 * タスクを保存する。完了にするときは、残ったチェック項目を確かめてから、日程の欄の書きかけを先に保存する
 * （次回分は、完了にした時点の日程と繰り返しで作られる）
 */
export async function saveTodo(id: string, data: UpdateTodoInput): Promise<Todo> {
  const checked = await withSteps(id, null, data)
  // 完了の取り消しを「元に戻す」ときは次回分を作らないので、書きかけはそのまま残す
  const completes = data.status ? data.status === 'done' && !data.restore_completed_at : (data.progress ?? 0) >= 100
  // 保存中の描き直しで控えは入れ替わるので、写しを見る（同じ欄を2回送ると、自分の変更とぶつかる）
  for (const draft of completes ? [...scheduleDrafts] : []) {
    // 保留中は、進捗を100%にしても完了にならない
    if (draft.todoId !== id || (!data.status && draft.onHold)) continue
    // 定例モードなどの後ろに隠れた欄は、見えないまま保存したり完了を止めたりせず、書きかけのまま残す
    if (draft.form.current && isBehindDialog(draft.form.current)) continue
    if (!(await draft.save())) throw new Error(`${draft.place}に書きかけの日程があり、保存できないため、完了にしていません`)
  }
  const saved = await withStopNote(id, checked, (patch) => window.api.todoUpdate(id, patch))
  return checked.stepDecision?.finish ? { ...saved, steps_finished: true } : saved
}
