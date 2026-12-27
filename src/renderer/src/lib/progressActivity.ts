import { containsMention } from '../../../../server/src/shared/mention'
import type { ProgressNoteComment, PublicUser } from '../types'
import type { TimelineItem } from './timelineItems'

import { serverNow } from './serverClock'

// 従来の最終閲覧時刻は初期値だけに使う。絞り込みや画面外で見なかった投稿を一括で既読にしない。
const SEEN_EVENT = 'progress-timeline-seen-changed'
const seenKey = (userId: string): string => 'progressTimeline.lastSeenAt:' + userId
const itemsKey = (userId: string): string => 'progressTimeline.seenItems:' + userId
interface SeenActivity {
  since: string
  items: Map<string, string>
}

/** 初回より前の投稿と、上部の件数が対象にしていない30日より前の投稿は新着にしない。 */
export function readProgressSeen(userId: string): SeenActivity {
  const now = new Date(serverNow())
  const earliest = new Date(now)
  earliest.setDate(earliest.getDate() - 29)
  earliest.setHours(0, 0, 0, 0)
  let since = now.toISOString()
  const items = new Map<string, string>()
  try {
    const start = localStorage.getItem(seenKey(userId))
    if (start && Number.isFinite(Date.parse(start))) since = start < earliest.toISOString() ? earliest.toISOString() : start
    else localStorage.setItem(seenKey(userId), since)
    const saved = JSON.parse(localStorage.getItem(itemsKey(userId)) ?? '{}')
    for (const [id, time] of Object.entries(saved)) if (typeof time === 'string' && time > since) items.set(id, time)
  } catch { /* 保存できなくても進捗は読める */ }
  return { since, items }
}

export function markProgressSeen(userId: string, visible: Array<{ id: string; created_at: string }>): void {
  const { since, items } = readProgressSeen(userId)
  const before = items.size
  for (const item of visible) if (item.created_at > since) items.set(item.id, item.created_at)
  if (items.size === before) return
  try { localStorage.setItem(itemsKey(userId), JSON.stringify(Object.fromEntries(items))) } catch { return }
  window.dispatchEvent(new CustomEvent(SEEN_EVENT))
}

export function subscribeProgressSeenAt(callback: () => void): () => void {
  const changed = (event: StorageEvent): void => {
    if (event.key?.startsWith('progressTimeline.seenItems:')) callback()
  }
  window.addEventListener(SEEN_EVENT, callback)
  window.addEventListener('storage', changed)
  return () => {
    window.removeEventListener(SEEN_EVENT, callback)
    window.removeEventListener('storage', changed)
  }
}

export function flattenComments(comments: ProgressNoteComment[] = []): ProgressNoteComment[] {
  return comments.flatMap((comment) => [comment, ...flattenComments(comment.replies ?? [])])
}

/** ほかの人が書いた、まだ画面に出ていないものか */
export function isUnseen(item: { id: string; user_id: string | null; created_at: string }, userId: string, seenAt: SeenActivity | null): boolean {
  if (!seenAt) return false
  return item.user_id !== userId && item.created_at > seenAt.since && !seenAt.items.has(item.id)
}

export function noteHasUnseen(note: TimelineItem, userId: string, seenAt: SeenActivity | null): boolean {
  return isUnseen(note, userId, seenAt) || flattenComments(note.comments).some((comment) => isUnseen(comment, userId, seenAt))
}

/** 新着の件数（投稿と返信をそれぞれ1件と数える） */
export function countUnseenActivity(notes: TimelineItem[], userId: string, seenAt: SeenActivity | null, hiddenTodoIds: Set<string>): number {
  let count = 0
  for (const note of notes) {
    if (note.todo_id !== null && hiddenTodoIds.has(note.todo_id)) continue
    if (isUnseen(note, userId, seenAt)) count += 1
    count += flattenComments(note.comments).filter((comment) => isUnseen(comment, userId, seenAt)).length
  }
  return count
}

export { MENTION_BEFORE } from '../../../../server/src/shared/mention'

/** 本文で名前を呼ばれているか（サーバーのメンション通知と同じ条件） */
export function mentionsUser(body: string, user: Pick<PublicUser, 'display_name' | 'username'>): boolean {
  return containsMention(body, user.display_name) || containsMention(body, user.username)
}

/**
 * 自分宛ての動きがある投稿か。
 * 自分の投稿にほかの人が返信した・自分の返信にほかの人が返信した・本文や返信で自分がメンションされた、のどれか。
 */
export function isAddressedToUser(note: TimelineItem, user: PublicUser): boolean {
  if (note.user_id !== user.id && mentionsUser(note.body, user)) return true
  const walk = (comments: ProgressNoteComment[], parentAuthorId: string | null): boolean => comments.some((comment) => {
    const fromOther = comment.user_id !== user.id
    if (fromOther && (parentAuthorId === user.id || mentionsUser(comment.body, user))) return true
    return walk(comment.replies ?? [], comment.user_id)
  })
  return walk(note.comments ?? [], note.user_id)
}
