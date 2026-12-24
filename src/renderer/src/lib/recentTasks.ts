// 詳細を開いたタスクの記録（React 非依存）。Ctrl+K で「最近開いたタスク」を先に出すために、見ている人ごとに端末へ覚える
const MAX_RECENT_TASKS = 10

export function recentTasksKey(userId: string | null | undefined): string {
  return `hakobi-recent-tasks:${userId ?? 'local'}`
}

export function parseRecentTasks(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string').slice(0, MAX_RECENT_TASKS) : []
  } catch {
    return []
  }
}

/** 開いたタスクを先頭に移す（同じタスクは1つだけ残す） */
export function pushRecentTask(ids: string[], id: string): string[] {
  return [id, ...ids.filter((item) => item !== id)].slice(0, MAX_RECENT_TASKS)
}
