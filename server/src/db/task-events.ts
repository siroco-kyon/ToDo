import { isFinished, readySuccessors, type ReadySuccessor } from '../shared/ready-successors'
import { getDb } from './connection'
import { createNotification, type CreateNotificationInput } from './notifications'
import type { Todo } from './types'

// 通知を作った・消した人。保存が確定したあとに、ルート側が未読の件数を送る
const touched = new Set<string>()

export function takeTouchedUsers(): string[] {
  const users = [...touched]
  touched.clear()
  return users
}

export function touchNotified(userIds: string[]): void {
  for (const userId of userIds) touched.add(userId)
}

const shortDate = (key: string): string => key.split('-').slice(1).map(Number).join('/')

function readyText(finished: Todo, tasks: ReadySuccessor[]): string {
  const [first] = tasks
  const name = `「${first.title}」${tasks.length > 1 ? `ほか${tasks.length - 1}件` : ''}`
  return `「${finished.title}」が${finished.status === 'archived' ? 'アーカイブされました' : '終わりました'}。${
    first.from ? `${name}は${shortDate(first.from)}から始められます` : `${name}を${first.status === 'active' ? '進め' : '始め'}られます`}`
}

/** 終わったこと・取り消したことを、後続の主担当と、頼んだ人（作った人）に伝える。次に始められる後続を返す */
export function notifyTaskState(before: Todo, after: Todo, actorUserId: string | null): ReadySuccessor[] {
  const db = getDb()
  if (isFinished(before.status) === isFinished(after.status)) return []
  if (!isFinished(after.status)) {
    // 取り消したら、まだ読んでいない知らせも消す
    const gone = db.prepare(
      `DELETE FROM Notifications WHERE read_at IS NULL AND type IN ('task_ready', 'request_done')
         AND (cause_todo_id = @id OR type = 'task_ready' AND todo_id IN (SELECT successor_todo_id FROM TodoDependencies WHERE predecessor_todo_id = @id))
       RETURNING user_id`
    ).all({ id: after.id }) as Array<{ user_id: string }>
    for (const row of gone) touched.add(row.user_id)
    return []
  }
  if (after.personal_owner_id) return []

  const ready = readySuccessors(db, after.id)
  const byAssignee = new Map<string, ReadySuccessor[]>()
  for (const task of ready) {
    if (task.assignee_id) byAssignee.set(task.assignee_id, [...(byAssignee.get(task.assignee_id) ?? []), task])
  }
  // 頼んだ人が後続の担当でもあるときは、1件だけにする。用件の多い「始められます」を先に選ぶ
  const notices: Array<Pick<CreateNotificationInput, 'userId' | 'type' | 'todoId' | 'title' | 'body'>> = Array.from(byAssignee, ([userId, tasks]) => ({
    userId, type: 'task_ready', todoId: tasks[0].id, title: '始められるタスクがあります', body: readyText(after, tasks)
  }))
  if (after.status === 'done' && after.created_by && after.assignee_id && after.assignee_id !== after.created_by && !after.list_mode && !after.recurrence_source_id) {
    notices.push({ userId: after.created_by, type: 'request_done', todoId: after.id, title: '頼んだタスクが終わりました', body: `「${after.title}」が終わりました` })
  }
  const notified = new Set<string>()
  for (const level of ['popup', 'list'] as const) {
    for (const notice of notices) {
      if (notified.has(notice.userId) || !createNotification({ ...notice, actorUserId, causeTodoId: after.id }, level)) continue
      notified.add(notice.userId)
      touched.add(notice.userId)
    }
  }
  return ready
}
