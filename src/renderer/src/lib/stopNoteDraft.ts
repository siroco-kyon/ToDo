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
