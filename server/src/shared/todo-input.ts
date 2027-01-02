const STATUSES: readonly unknown[] = ['not_started', 'active', 'on_hold', 'done']

/** 保存する前に、画面が描けなくなる値（知らない状態・空のタスク名）を断り、進捗率を 0〜100 に収める */
export function checkTodoInput<T extends { title?: unknown; status?: unknown; progress?: unknown }>(data: T, creating = false): T {
  if ((creating || data.title !== undefined) && (typeof data.title !== 'string' || !data.title.trim())) throw new Error('タスク名を入力してください')
  // 新しく作るときの null は、省略したのと同じ。アーカイブは、あるタスクだけにできる
  const omitted = (value: unknown): boolean => value === undefined || (creating && value === null)
  if (!omitted(data.status) && !STATUSES.includes(data.status) && (creating || data.status !== 'archived')) throw new Error('状態が不正です')
  if (omitted(data.progress)) return data
  const progress = data.progress === null || data.progress === '' ? NaN : Number(data.progress)
  if (!Number.isFinite(progress)) throw new Error('進捗率が不正です')
  return { ...data, progress: Math.max(0, Math.min(100, Math.round(progress))) }
}
