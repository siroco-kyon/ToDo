import { Notification } from 'electron'
import { takeDueReminders } from '../../server/src/shared/reminders'
import { getAllTodos, getDb, getSetting } from './db'

// 出しているあいだ手放さない（片付けられると、押しても開かない）
const shown = new Set<Notification>()

/** 「あとで知らせる」の時刻になったタスクを知らせる。押すとタスクを開く。出したら true */
export function showDueReminders(openTodo: (todoId: string) => void): boolean {
  try {
    const due = takeDueReminders(getDb())
    for (const { todo_id: todoId, title } of due) {
      const notification = new Notification({ title: '知らせる時刻になりました', body: `「${title}」` })
      shown.add(notification)
      notification.on('click', () => { shown.delete(notification); openTodo(todoId) })
      notification.on('close', () => shown.delete(notification))
      notification.show()
    }
    return due.length > 0
  } catch (error) {
    console.error('「あとで知らせる」を確かめられませんでした', error)
    return false
  }
}

/** 期限の近いタスクを知らせる。押すと、出したタスクの ID を渡す */
export function checkDueNotifications(open: (todoIds: string[]) => void): void {
  let beforeDays: number
  try {
    const val = getSetting('notifyBeforeDays') ?? '0'
    beforeDays = parseInt(val, 10)
  } catch {
    return
  }
  if (isNaN(beforeDays) || beforeDays < 0) return

  const checkDate = new Date()
  checkDate.setDate(checkDate.getDate() + beforeDays)
  const checkStr = `${checkDate.getFullYear()}-${String(checkDate.getMonth() + 1).padStart(2, '0')}-${String(checkDate.getDate()).padStart(2, '0')}`

  let todos: ReturnType<typeof getAllTodos>
  try {
    todos = getAllTodos()
  } catch {
    return
  }

  const dueTodos = todos.filter(
    (t) => t.status !== 'done' && t.status !== 'archived' && t.due_date?.startsWith(checkStr)
  )
  if (dueTodos.length === 0) return

  const label = beforeDays === 0 ? '今日が期限' : `${beforeDays}日後が期限`
  const body = dueTodos
    .slice(0, 5)
    .map((t) => `• ${t.title}`)
    .join('\n') + (dueTodos.length > 5 ? `\n他${dueTodos.length - 5}件` : '')

  const notification = new Notification({ title: `📋 ${label}のタスク (${dueTodos.length}件)`, body })
  shown.add(notification)
  notification.on('click', () => { shown.delete(notification); open(dueTodos.map((todo) => todo.id)) })
  notification.on('close', () => shown.delete(notification))
  notification.show()
}

let dueCheck: NodeJS.Timeout | null = null

/** 期限の確認を、いまと1時間ごとに行う。初めての設定が終わったときにも始めるので、2回呼んでも1つだけにする */
export function startDueNotifications(open: (todoIds: string[]) => void): void {
  if (dueCheck) return
  const check = (): void => { try { checkDueNotifications(open) } catch { /* ignore */ } }
  dueCheck = setInterval(check, 60 * 60 * 1000)
  check()
}
