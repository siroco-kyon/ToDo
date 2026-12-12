import type { ProgressNote, Todo, TodoChangeEntry } from '../types'

export interface Checkpoint { through: number; seen: string[] }
export interface MeetingSnapshot {
  todos: Todo[]
  changes: TodoChangeEntry[]
  discussions: ProgressNote[]
  since: Checkpoint
  through: number
}

export function meetingKey(user: string | null, filters: unknown): string {
  // 検索語そのものをキーに残さない。接続先は localStorage のオリジンで分離される。
  let hash = 14695981039346656037n
  for (const char of JSON.stringify(filters)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n)
  }
  return 'hakobi-meeting-since:' + (user ?? 'local') + ':' + hash.toString(16)
}

export function readCheckpoint(key: string): Checkpoint | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    return raw && Number.isFinite(raw.through) && raw.through > 0 && Array.isArray(raw.seen) ? raw : null
  } catch { return null }
}

export function meetingChanges(snapshot: MeetingSnapshot, visible: Todo[]) {
  const allowed = new Set(visible.filter(todo => !todo.is_personal && !todo.legacy_excluded).map(todo => todo.id))
  const todos = new Map(snapshot.todos.filter(todo => allowed.has(todo.id) && !todo.is_personal && !todo.legacy_excluded).map(todo => [todo.id, todo]))
  const { since, through } = snapshot
  const seen = new Set(through === since.through ? since.seen : [])
  const previous = new Set(since.seen)
  const inWindow = (iso: string, id: string): boolean => {
    const time = Date.parse(iso)
    if (time === through) seen.add(id)
    return time <= through && (time > since.through || (time === since.through && !previous.has(id)))
  }
  const discussion = snapshot.discussions.flatMap(note => {
    const todo = todos.get(note.todo_id)
    if (!todo || !note.needs_discussion || Date.parse(note.created_at) > through) return []
    return [todo.title + '　' + note.body.trim().replace(/\s+/g, ' ')]
  })
  const groups = new Map<string, Map<string, TodoChangeEntry[]>>()
  for (const change of snapshot.changes) {
    if (change.subtask_id || !todos.has(change.todo_id) || (change.field !== 'start_date' && change.field !== 'due_date')) continue
    if (!inWindow(change.created_at, change.id)) continue
    const key = change.operation_id ?? change.id
    if (!groups.has(key)) groups.set(key, new Map())
    const group = groups.get(key)!
    if (!group.has(change.todo_id)) group.set(change.todo_id, [])
    group.get(change.todo_id)!.push(change)
  }
  const moved = [...groups.values()].map(group => {
    const lines = [...group.entries()].sort(([, a], [, b]) => Number(a[0].change_reason === 'dependency') - Number(b[0].change_reason === 'dependency'))
    return lines.map(([id, entries]) => {
      const prefix = entries[0].change_reason === 'dependency' ? '連動　' : ''
      const changes = entries.map(entry => (entry.field === 'due_date' ? '期限 ' : '開始 ') + (entry.old_value ?? 'なし') + ' → ' + (entry.new_value ?? 'なし'))
      return prefix + todos.get(id)!.title + '　' + changes.join('、')
    }).join('\n  ')
  })
  const done = [...todos.values()].flatMap(todo => {
    if (todo.status !== 'done' || !todo.completed_at || todo.list_mode || !inWindow(todo.completed_at, 'done:' + todo.id)) return []
    return [todo.title + (todo.assignee_name ? '（' + todo.assignee_name + '）' : '')]
  })
  return {
    sections: [{ title: '決めたいこと', lines: discussion }, { title: '予定の変更', lines: moved }, { title: '完了', lines: done }],
    checkpoint: { through, seen: [...seen] }
  }
}
