import { isFinished } from '../shared/ready-successors'
import { getDb } from './connection'
import { createNotification, getNotificationLevels } from './notifications'
import { touchNotified } from './task-events'
import type { Todo } from './types'

// 頼んだタスクの期限が延びたことを、頼んだ人（作った人）に伝える。
// 保存の途中では、変える前の期限を控えるだけにする。1回の操作が終わったところ（ルートの run）で今の期限と比べるので、
// 入れ子の保存でも1回だけになり、巻き戻った分は知らせない。

type Change = { due: string | null; actor: string | null; asked: boolean }
const pending = new Map<string, Change>()
let undoing = false

/** before は変える前のタスク。asked は、人がこのタスクの日程を変えたとき（先行に合わせて動いただけなら false） */
export function trackDelay(before: Pick<Todo, 'id' | 'due_date'>, actor: string | null, asked: boolean): void {
  const first = pending.get(before.id)
  pending.set(before.id, { due: first ? first.due : day(before.due_date), actor, asked: asked || Boolean(first?.asked) })
}

/** 「元に戻す」で期限が後ろに戻っても、新しくは知らせない（前倒しは知らせていないので） */
export function markUndo(): void {
  undoing = true
}

/** 知らせに入っているタスクと、延びる前の期限。今の期限は持たず、書き直すたびにタスクから読む */
type Item = { id: string; from: string }
type Notice = { id: string; actor: string | null; created_at: string; items: Item[]; changed: boolean }

/** 未読の知らせから外した分の控え。why が state なら完了・担当の変更を戻したとき、date なら日程を「元に戻す」で戻したときに、知らせも戻す */
type Kept = { actor: string | null; created_at: string; from: string; why: 'state' | 'date' }
const kept = new Map<string, Kept>()
const KEPT_LIMIT = 500

const day = (value: string | null): string | null => value?.slice(0, 10) || null

/** 画面の短い日付と同じく、今年でなければ年を付ける */
function shortDate(key: string): string {
  const [year, month, date] = key.split('-').map(Number)
  return year === new Date().getFullYear() ? `${month}/${date}` : `${year}/${month}/${date}`
}

/** request_done と同じ「頼んだタスク」のうち、まだ終わっていないもの */
const isAsked = (todo: Todo): boolean => Boolean(todo.created_by && todo.assignee_id) && todo.assignee_id !== todo.created_by
  && !todo.list_mode && !todo.recurrence_source_id && !todo.personal_owner_id && !isFinished(todo.status)

const findTodo = (id: string): Todo | undefined => getDb().prepare('SELECT * FROM Todos WHERE id = ?').get(id) as Todo | undefined

function unreadNotices(userId: string): Notice[] {
  const rows = getDb().prepare(
    `SELECT id, actor_user_id AS actor, created_at, delayed_tasks FROM Notifications
     WHERE user_id = ? AND read_at IS NULL AND type = 'request_delayed' AND delayed_tasks IS NOT NULL`
  ).all(userId) as Array<Omit<Notice, 'items' | 'changed'> & { delayed_tasks: string }>
  // 前の版で消したタスクは、まとめの中に残っている
  return rows.map(({ delayed_tasks, ...row }) => ({ ...row, items: (JSON.parse(delayed_tasks) as Item[]).filter((item) => findTodo(item.id)), changed: false }))
}

function noticeText([first, ...others]: Item[]): { title: string; body: string } {
  const { title, due_date } = findTodo(first.id)!
  const due = day(due_date)
  if (others.length > 0) return { title: '頼んだタスクの期限が延びました', body: `「${title}」ほか${others.length}件の期限が延びました` }
  return due
    ? { title: '頼んだタスクの期限が延びました', body: `「${title}」の期限が${shortDate(first.from)}から${shortDate(due)}に延びました` }
    : { title: '頼んだタスクの期限がなくなりました', body: `「${title}」の期限（${shortDate(first.from)}）がなくなりました` }
}

/** 中身に合わせて行を書き直す。1件も残らなければ消す */
function writeNotice({ id, actor, created_at, items }: Omit<Notice, 'changed'>): void {
  if (items.length === 0) getDb().prepare('DELETE FROM Notifications WHERE id = ?').run(id)
  else getDb().prepare('UPDATE Notifications SET title = @title, body = @body, todo_id = @todoId, actor_user_id = @actor, created_at = @created_at, delayed_tasks = @items WHERE id = @id')
    .run({ id, actor, created_at, ...noticeText(items), todoId: items[0].id, items: JSON.stringify(items) })
}

function addNotice(userId: string, actor: string | null, items: Item[], createdAt = new Date().toISOString()): void {
  const made = createNotification({ userId, type: 'request_delayed', actorUserId: actor, todoId: items[0].id, ...noticeText(items) })
  if (made) writeNotice({ id: made.id, actor, created_at: createdAt, items })
}

function settle(changes: Map<string, Change>, undone: boolean): void {
  const notices = new Map<string, Notice[]>()
  const delayed = new Map<string, { actor: string | null; items: Item[] }>()
  for (const [id, { due: was, actor, asked }] of changes) {
    const todo = findTodo(id)
    const user = todo?.created_by
    if (!todo || !user) continue
    if (!notices.has(user)) notices.set(user, unreadNotices(user))
    const notice = notices.get(user)!.find(({ items }) => items.some((item) => item.id === id))
    const from = notice?.items.find((item) => item.id === id)?.from
    const drop = (why?: Kept['why']): void => {
      if (!notice || !from) return
      notice.items = notice.items.filter((item) => item.id !== id)
      notice.changed = true
      kept.delete(id)
      if (why) kept.set(id, { actor: notice.actor, created_at: notice.created_at, from, why })
      if (kept.size > KEPT_LIMIT) kept.delete(kept.keys().next().value!)
    }
    const due = day(todo.due_date)
    if (!isAsked(todo)) {
      drop('state')
      // 完了や担当替えのあいだに頼んだ人が自分で期限を変えたら、あとで戻しても、担当が延ばしたことにはしない
      if (asked && actor === user && due !== was) kept.delete(id)
      continue
    }
    const isLater = (than: string): boolean => !due || due > than
    const back = kept.get(id)
    if (asked && !undone && due !== was) {
      kept.delete(id)
      if (actor === user) {
        drop()
        continue
      }
      if (was && isLater(was)) {
        drop()
        const own = delayed.get(user) ?? { actor, items: [] }
        own.items.push({ id, from: from ?? (back?.why === 'state' ? back.from : was) })
        delayed.set(user, own)
        continue
      }
    }
    if (notice && from && due !== was) {
      if (isLater(from)) notice.changed = true
      else drop(undone ? undefined : 'date')
    } else if (!from && back && kept.has(id) && (back.why === 'state' || undone)) {
      kept.delete(id)
      if (!isLater(back.from)) continue
      addNotice(user, back.actor, [{ id, from: back.from }], back.created_at)
      touchNotified([user])
    }
  }

  for (const [user, own] of delayed) {
    // 同じタスクの未読の知らせは増やさず、上に出し直す
    const same = getNotificationLevels(user).request_delayed !== 'off' && notices.get(user)!.find((notice) => notice.changed && notice.items.length === 0)
    if (same) Object.assign(same, own, { created_at: new Date().toISOString() })
    else addNotice(user, own.actor, own.items)
    touchNotified([user])
  }
  for (const [user, rows] of notices) {
    const changed = rows.filter((notice) => notice.changed)
    changed.forEach(writeNotice)
    if (changed.length > 0) touchNotified([user])
  }
}

/** 1回の操作の終わりに、控えた変更をまとめて知らせる。保存は済んでいるので、失敗しても止めない */
export function settleDelays(): void {
  const changes = new Map(pending)
  const undone = undoing
  pending.clear()
  undoing = false
  if (changes.size === 0) return
  try {
    getDb().transaction(settle)(changes, undone)
  } catch (error) {
    console.error('Failed to notify delays', error)
  }
}

/** タスクを消す前に、まとめの知らせから外す（最初のタスクを消すと、知らせごと消えてしまう） */
export function forgetDelay(id: string): void {
  const user = findTodo(id)?.created_by
  if (!user) return
  for (const notice of unreadNotices(user)) {
    const items = notice.items.filter((item) => item.id !== id)
    if (items.length === notice.items.length) continue
    writeNotice({ ...notice, items })
    touchNotified([user])
  }
}
