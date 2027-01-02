import { getDb } from './connection'

type Viewer = { id: string; role: string }

export class TodoAccessError extends Error {
  constructor(readonly status: 404 | 403) {
    super(status === 404 ? 'タスクが見つかりません' : 'このタスクは閲覧のみです')
  }
}

export function requireTodoAccess(viewer: Viewer, id: unknown, write: boolean | 'cleanup'): void {
  const todo = typeof id === 'string' ? getDb().prepare('SELECT personal_owner_id FROM Todos WHERE id = ?')
    .get(id) as { personal_owner_id: string | null } | undefined : undefined
  if (!todo) throw new TodoAccessError(404)
  if (todo.personal_owner_id == null || todo.personal_owner_id === viewer.id) return
  if (viewer.role !== 'admin') throw new TodoAccessError(404)
  // 一時的な無効化は退職とみなさない。持ち主の削除をDBで確認した場合のみ。
  if (write === 'cleanup' && getDb().prepare('SELECT 1 FROM Users WHERE id = ? AND deleted_at IS NOT NULL').get(todo.personal_owner_id)) return
  if (write) throw new TodoAccessError(403)
}

export function hiddenTodoIds(viewer: Viewer): Set<string> {
  if (viewer.role === 'admin') return new Set()
  const rows = getDb().prepare('SELECT id FROM Todos WHERE personal_owner_id IS NOT NULL AND personal_owner_id <> ?')
    .all(viewer.id) as Array<{ id: string }>
  return new Set(rows.map((row) => row.id))
}

export function isPersonalTodo(id: string): boolean {
  return Boolean(getDb().prepare('SELECT 1 FROM Todos WHERE id = ? AND personal_owner_id IS NOT NULL').get(id))
}

export function excludedFromTeamReport(id: string): boolean {
  return Boolean(getDb().prepare('SELECT 1 FROM Todos WHERE id = ? AND (personal_owner_id IS NOT NULL OR legacy_excluded = 1)').get(id))
}

export function assertCanMakePersonal(id: string, owner: string, db = getDb()): void {
  // 頼んだ人や定例の参加者から、知らせもなくタスクが消えないように
  const author = db.prepare('SELECT u.display_name AS name FROM Todos t JOIN Users u ON u.id = t.created_by WHERE t.id = ? AND u.id <> ? AND u.deleted_at IS NULL')
    .get(id, owner) as { name: string } | undefined
  if (author) throw new Error(`${author.name}さんが作ったタスクなので、自分だけに変更できません`)
  if (db.prepare('SELECT 1 FROM MeetingTodos WHERE todo_id = ?').get(id)) throw new Error('定例で決まったタスクなので、自分だけに変更できません')
  const incompatible = db.prepare(`SELECT
    EXISTS (SELECT 1 FROM TodoDependencies WHERE predecessor_todo_id = @id OR successor_todo_id = @id)
    OR EXISTS (SELECT 1 FROM TodoCoAssignees WHERE todo_id = @id AND user_id <> @owner)
    OR EXISTS (SELECT 1 FROM SubTasks WHERE todo_id = @id AND (assignee_id IS NOT NULL AND assignee_id <> @owner OR created_by IS NOT NULL AND created_by <> @owner))
    OR EXISTS (SELECT 1 FROM ProgressNotes WHERE todo_id = @id AND user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM ProgressNoteComments c JOIN ProgressNotes n ON n.id = c.note_id WHERE n.todo_id = @id AND c.user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM ProgressNoteReactions r JOIN ProgressNotes n ON n.id = r.note_id WHERE n.todo_id = @id AND r.user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM ProgressCommentReactions r JOIN ProgressNoteComments c ON c.id = r.comment_id JOIN ProgressNotes n ON n.id = c.note_id WHERE n.todo_id = @id AND r.user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM WorkLogs WHERE todo_id = @id AND user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM RunningState WHERE todo_id = @id AND user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM DailyPlanItems WHERE todo_id = @id AND user_id IS NOT @owner)
    OR EXISTS (SELECT 1 FROM SubTaskChecks WHERE todo_id = @id AND user_id IS NOT NULL AND user_id <> @owner)
    AS present`).get({ id, owner }) as { present: number }
  if (incompatible.present) throw new Error('共同作業の記録または依存関係があるため、自分だけに変更できません')
}
