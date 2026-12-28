// 検索の決まり（一覧の検索と Ctrl+K で共通。React 非依存）。
// 全角・半角と大文字・小文字をそろえ、空白で区切った語をすべて含むものを当たりとする
import type { SubTask, Todo } from '../types'

export const normalizeText = (value: string): string => value.normalize('NFKC').toLowerCase()

export const searchTerms = (query: string): string[] => normalizeText(query).split(/\s+/).filter(Boolean)

/** normalized は normalizeText を通した文字列 */
export const hasTerms = (normalized: string, terms: readonly string[]): boolean => terms.every((term) => normalized.includes(term))

type SearchTodo = Pick<Todo, 'title' | 'description' | 'memo' | 'category_name' | 'assignee_name'> & { co_assignees?: Array<{ display_name: string }> }
type SearchSubTask = Pick<SubTask, 'title' | 'description' | 'assignee_name'>

/** 名前・カテゴリ・担当のほかに探す所。当たった所を見せるときの名前を付け、見せたい順に並べる */
function contentFields(todo: SearchTodo, subTasks: readonly SearchSubTask[]): Array<{ label: string; text: string }> {
  return [
    ...(todo.co_assignees ?? []).map((person) => ({ label: 'サブ担当', text: person.display_name })),
    ...subTasks.map((subTask) => ({ label: 'サブタスク', text: subTask.title })),
    { label: '説明', text: todo.description ?? '' },
    { label: 'メモ', text: todo.memo ?? '' },
    ...subTasks.flatMap((subTask) => [
      { label: `サブタスク「${subTask.title}」の説明`, text: subTask.description ?? '' },
      { label: `サブタスク「${subTask.title}」の担当`, text: subTask.assignee_name ?? '' }
    ])
  ]
}

const nameFields = (todo: SearchTodo): string[] => [todo.title, todo.category_name ?? '', todo.assignee_name ?? '']

/** 検索の対象をまとめた、そろえ済みの文字列。語が2つの欄にまたがって当たらないよう、改行で区切る */
export function todoSearchText(todo: SearchTodo, subTasks: readonly SearchSubTask[] = []): string {
  return normalizeText([...nameFields(todo), ...contentFields(todo, subTasks).map((field) => field.text)].join('\n'))
}

export interface TextPart {
  text: string
  hit: boolean
}

/** 当たった所を分ける。半角カナの濁点のようにそろえると文字数が変わるものも、元の文の位置で返す */
export function markTerms(text: string, terms: readonly string[]): TextPart[] {
  let normalized = ''
  /** normalized の各文字が、元の文のどのまとまり（始まり・終わり）から来たか */
  const from: number[] = []
  const to: number[] = []
  for (const match of text.matchAll(/[\s\S][\p{M}\u3099\u309A\uFF9E\uFF9F]*/gu)) {
    const piece = normalizeText(match[0])
    for (let i = 0; i < piece.length; i += 1) {
      from.push(match.index!)
      to.push(match.index! + match[0].length)
    }
    normalized += piece
  }
  const hits: Array<[number, number]> = []
  for (const term of terms) {
    if (!term) continue
    for (let at = normalized.indexOf(term); at >= 0; at = normalized.indexOf(term, at + term.length)) hits.push([from[at], to[at + term.length - 1]])
  }
  hits.sort((a, b) => a[0] - b[0])
  const parts: TextPart[] = []
  let end = 0
  for (const [start, stop] of hits) {
    if (stop <= end) continue
    const begin = Math.max(start, end)
    if (begin > end) parts.push({ text: text.slice(end, begin), hit: false })
    const last = parts[parts.length - 1]
    if (last?.hit) last.text += text.slice(begin, stop)
    else parts.push({ text: text.slice(begin, stop), hit: true })
    end = stop
  }
  if (end < text.length || parts.length === 0) parts.push({ text: text.slice(end), hit: false })
  return parts
}

const BEFORE_HIT = 14
const EXCERPT_LENGTH = 90

/** 最初に当たった所の前後だけを抜き出す（改行は空白にする） */
function excerpt(text: string, terms: readonly string[]): TextPart[] {
  const parts = markTerms(text.replace(/\s+/g, ' ').trim(), terms)
  if (parts[0]?.hit === false && parts.length > 1 && parts[0].text.length > BEFORE_HIT + 1) {
    parts[0] = { text: `…${Array.from(parts[0].text).slice(-BEFORE_HIT).join('')}`, hit: false }
  }
  let room = EXCERPT_LENGTH
  const shown: TextPart[] = []
  for (const part of parts) {
    const letters = Array.from(part.text)
    if (letters.length > room) {
      shown.push({ text: `${letters.slice(0, room).join('')}…`, hit: part.hit })
      break
    }
    shown.push(part)
    room -= letters.length
    if (room <= 0) break
  }
  return shown
}

export interface TodoHit {
  /** 並べる順。0 = 語がすべて名前にある、1 = 名前・カテゴリ・担当にある、2 = 中身で当たった */
  rank: 0 | 1 | 2
  /** 名前・カテゴリ・担当にない語が当たった所 */
  content: { label: string; parts: TextPart[] } | null
}

/** 当たっていなければ null */
export function findTodoHit(todo: SearchTodo, subTasks: readonly SearchSubTask[], terms: readonly string[]): TodoHit | null {
  if (!hasTerms(todoSearchText(todo, subTasks), terms)) return null
  if (hasTerms(normalizeText(todo.title), terms)) return { rank: 0, content: null }
  const names = normalizeText(nameFields(todo).join('\n'))
  const rest = terms.filter((term) => !names.includes(term))
  if (rest.length === 0) return { rank: 1, content: null }
  // 残りの語をいちばん多く含む欄を見せる（同じなら並びの先の欄）
  let best: { label: string; text: string } | null = null
  let count = 0
  for (const field of contentFields(todo, subTasks)) {
    const text = normalizeText(field.text)
    const found = rest.filter((term) => text.includes(term)).length
    if (found > count) { best = field; count = found }
  }
  return { rank: 2, content: best && { label: best.label, parts: excerpt(best.text, rest) } }
}
