// Ctrl+K の「記録」に並べるもの（React 非依存）。投稿はサーバーが探し、アーカイブしたタスクは手元の一覧から探す
import { MEETING_ALL } from '../../../../server/src/shared/meetings'
import type { RecordHit, RecordSearchResult } from '../../../../server/src/shared/record-search'
import type { SubTask, Todo } from '../types'
import { formatShortDate, isoToDateKey } from './dueDate'
import { excerpt, findTodoHit, markTerms, type TextPart } from './textSearch'

/** 押したときに移る先 */
export type RecordTarget =
  | { kind: 'post'; date: string; todoId: string | null; noteId: string | null; commentId: string | null; tweetId: string | null }
  | { kind: 'meeting'; meetingId: string; memberId: string }
  | { kind: 'task'; todoId: string }

export interface RecordItem {
  key: string
  at: string
  /** 当たった文の前後 */
  parts: TextPart[]
  /** 種類・書いた人・日付・どこの記録か */
  detail: string
  target: RecordTarget
}

/** はじめに見せる件数と、「ほか N件」を押したあとの件数 */
export const FIRST_RECORDS = 8
export const MORE_RECORDS = 50

const KIND_LABEL = { note: '進捗ログ', reply: '返信', tweet: 'つぶやき' }
const join = (parts: Array<string | null | undefined>): string => parts.filter(Boolean).join('・')
const day = (iso: string): string => formatShortDate(isoToDateKey(iso))

function postItem(hit: RecordHit, terms: readonly string[], team: boolean): RecordItem {
  const author = hit.author_name ?? (team ? '不明' : null)
  const base = { at: hit.at, parts: excerpt(hit.body, terms) }
  if (hit.kind === 'meeting') {
    const memberId = hit.member_id ?? ''
    return {
      ...base, key: `record:meeting:${hit.id}:${memberId}`, target: { kind: 'meeting', meetingId: hit.id, memberId },
      detail: join([`定例（${memberId === MEETING_ALL ? '全体' : memberId === '' ? '未割り当て' : hit.member_name ?? '削除したユーザー'}のメモ）`, author, day(hit.at)])
    }
  }
  return {
    ...base, key: `record:${hit.kind}:${hit.id}`, detail: join([KIND_LABEL[hit.kind], author, day(hit.at), hit.todo_title]),
    target: {
      kind: 'post', date: isoToDateKey(hit.at), todoId: hit.todo_id, noteId: hit.kind === 'note' ? hit.id : hit.note_id,
      commentId: hit.kind === 'reply' ? hit.id : null, tweetId: hit.kind === 'tweet' ? hit.id : null
    }
  }
}

/** アーカイブしたタスク。探す所は、ふつうのタスクと同じ。ほかの人の「自分だけ」のタスクは、管理者にも出さない */
function archivedItems(todos: readonly Todo[], subTasksByTodo: ReadonlyMap<string, SubTask[]>, terms: readonly string[], userId: string | null): RecordItem[] {
  return todos.flatMap((todo) => {
    if (todo.status !== 'archived' || (todo.personal_owner_id && todo.personal_owner_id !== userId)) return []
    const hit = findTodoHit(todo, subTasksByTodo.get(todo.id) ?? [], terms)
    if (!hit) return []
    const at = todo.archived_at ?? todo.updated_at
    return [{
      key: `record:task:${todo.id}`, at, target: { kind: 'task' as const, todoId: todo.id },
      parts: hit.content ? [{ text: `${hit.content.label}：`, hit: false }, ...hit.content.parts] : markTerms(todo.title, terms),
      detail: join(['アーカイブしたタスク', todo.assignee_name, day(at), hit.content ? todo.title : todo.category_name])
    }]
  })
}

/** 新しい順に limit 件まで。total は当たった数 */
export function recordItems(result: RecordSearchResult, { todos, subTasksByTodo, terms, userId, limit }: {
  todos: readonly Todo[]
  subTasksByTodo: ReadonlyMap<string, SubTask[]>
  terms: readonly string[]
  /** 見ている人。個人用では null */
  userId: string | null
  limit: number
}): { items: RecordItem[]; total: number } {
  const archived = archivedItems(todos, subTasksByTodo, terms, userId)
  const items = [...result.hits.map((hit) => postItem(hit, terms, userId !== null)), ...archived]
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
  return { items, total: result.total + archived.length }
}
