import type { UpdateTodoInput } from '../types'

interface StopNoteDraft { todoId: string; note: string; clear: () => void }

let draft: StopNoteDraft | null = null

/** 詳細で書きかけの停止メモを控える。別のタスクの計測に切り替えて止まるときにも、記録に残すため */
export function holdStopNote(next: StopNoteDraft): () => void {
  draft = next
  return () => { if (draft === next) draft = null }
}

export function takeStopNote(todoId: string): StopNoteDraft | null {
  return draft?.todoId === todoId && draft.note.trim() ? draft : null
}

/** 完了・保留にすると計測も止まるので、書きかけの停止メモを添えて送る。送れたら欄を空にする */
export async function withStopNote<T>(todoId: string, data: UpdateTodoInput, send: (data: UpdateTodoInput) => Promise<T>): Promise<T> {
  const stops = data.status === 'done' || data.status === 'on_hold' || (data.progress ?? 0) >= 100
  const memo = stops ? takeStopNote(todoId) : null
  const result = await send(memo ? { ...data, stop_note: memo.note } : data)
  memo?.clear()
  return result
}
