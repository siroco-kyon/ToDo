import type Database from 'better-sqlite3'
import { hasTerms, normalizeText, searchTerms } from './text-match'

// 過去の記録（進捗ログ・返信・つぶやき・定例のメモ）を文で探す。Ctrl+K の「記録」に使う。
// サーバー版と個人用デスクトップ版で共通。viewer は見ている人の ID で、個人用では null（Users・定例の表がない）。

export interface RecordHit {
  kind: 'note' | 'reply' | 'tweet' | 'meeting'
  /** 投稿の ID。定例のメモは定例の ID */
  id: string
  body: string
  /** 投稿した日時。定例のメモは定例を始めた日時 */
  at: string
  /** 書いた人。定例のメモは最後に書いた人 */
  author_name: string | null
  todo_id: string | null
  todo_title: string | null
  /** 返信が付いている進捗ログ */
  note_id: string | null
  /** 定例のメモのページ（担当者の ID。'' は未割り当て、'*' は全体）とその名前 */
  member_id: string | null
  member_name: string | null
}

export interface RecordSearchResult {
  /** 新しい順 */
  hits: RecordHit[]
  /** 当たった数（hits に入れなかった分も含む） */
  total: number
}

/** 1文字では当たりすぎるので、この文字数から探す */
export const MIN_RECORD_QUERY = 2
const MAX_HITS = 100

export function searchRecords(
  db: Database.Database,
  { query, limit, hidePersonal = false }: { query: string; limit: number; hidePersonal?: boolean },
  viewer: string | null
): RecordSearchResult {
  const terms = searchTerms(query)
  if (terms.join('').length < MIN_RECORD_QUERY) return { hits: [], total: 0 }
  const team = viewer !== null
  // ほかの人の「自分だけ」のタスクの記録は、管理者にも出さない
  const scope = [
    team ? '(t.personal_owner_id IS NULL OR t.personal_owner_id = @viewer)' : '1',
    hidePersonal ? `t.legacy_excluded = 0 AND ${team ? 't.personal_owner_id IS NULL' : 't.is_personal = 0'}` : '1'
  ].join(' AND ')
  const author = team ? 'u.display_name' : 'NULL'
  const users = (column: string): string => team ? `LEFT JOIN Users u ON u.id = ${column}` : ''
  const sources = [
    `SELECT 'note' AS kind, n.id, n.body, n.created_at AS at, ${author} AS author_name, t.id AS todo_id, t.title AS todo_title,
        NULL AS note_id, NULL AS member_id, NULL AS member_name
      FROM ProgressNotes n JOIN Todos t ON t.id = n.todo_id ${users('n.user_id')} WHERE ${scope}`,
    `SELECT 'reply', c.id, c.body, c.created_at, ${author}, t.id, t.title, n.id, NULL, NULL
      FROM ProgressNoteComments c JOIN ProgressNotes n ON n.id = c.note_id JOIN Todos t ON t.id = n.todo_id ${users('c.user_id')} WHERE ${scope}`,
    `SELECT 'tweet', w.id, w.body, w.created_at, ${author}, NULL, NULL, NULL, NULL, NULL FROM Tweets w ${users('w.user_id')}`,
    // 「過去の定例」で読めるもの（終わっていて、記録に残したもの）だけ
    ...(team ? [`SELECT 'meeting', m.id, n.body, m.started_at, ${author}, NULL, NULL, NULL, n.member_id, member.display_name
      FROM MeetingNotes n JOIN Meetings m ON m.id = n.meeting_id LEFT JOIN Users member ON member.id = n.member_id ${users('n.updated_by')}
      WHERE m.ended_at IS NOT NULL AND m.discarded = 0`] : [])
  ]
  const found: RecordHit[] = []
  for (const row of db.prepare(sources.join(' UNION ALL ')).iterate(team ? { viewer } : {}) as IterableIterator<RecordHit>) {
    const body = normalizeText(row.body)
    // 「台帳 佐藤」のように、書いた人やタスク名でも絞れる。ただし、どれか1語は文にあるものだけ
    if (!terms.some((term) => body.includes(term))) continue
    if (hasTerms(body, terms) || hasTerms(`${body}\n${normalizeText([row.author_name, row.todo_title, row.member_name].filter(Boolean).join('\n'))}`, terms)) found.push(row)
  }
  found.sort((a, b) => b.at.localeCompare(a.at))
  return { hits: found.slice(0, Math.min(MAX_HITS, Math.max(1, Math.floor(limit) || 1))), total: found.length }
}
