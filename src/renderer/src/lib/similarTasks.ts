// タスク追加で名前を打ったときに、似た名前の未完了タスクを探す（React に依存しない）
import type { Todo } from '../types'
import { normalizeText } from './textSearch'

const MAX_SIMILAR = 3
const SHORT_NAME = 3
const SIMILAR = 0.55
/** 名前の一部がそっくり入っているとみなす割合と、そのときに要る重さ（「定例」だけの名前が何にでも当たらないように） */
const CONTAINED = 0.85
const CONTAINED_WEIGHT = 3
/** 言い回しを除いた言葉のうち、同じでなければならない割合 */
const WORDS_SHARED = 1 / 3

/** どの仕事の名前にも付く言葉。これだけが同じでも、似ているとは見なさない */
const COMMON = new Set(['作成', '確認', '対応', '修正', '更新', '実施', '準備', '検討', '依頼', '提出', '調整', '追加', '変更', '設定'])

const nameOf = (value: string): string => normalizeText(value).replace(/[\s\p{P}\p{S}]+/gu, '')

/** 2文字ずつの組と重さ。ひらがなを含む組（を作・する）とよくある言葉は軽くする */
function pairs(name: string): Map<string, { count: number; weight: number }> {
  const letters = Array.from(name)
  const found = new Map<string, { count: number; weight: number }>()
  for (let i = 0; i < letters.length - 1; i += 1) {
    const pair = letters[i] + letters[i + 1]
    const known = found.get(pair)
    if (known) known.count += 1
    else found.set(pair, { count: 1, weight: /\p{Script=Hiragana}/u.test(pair) || COMMON.has(pair) ? 0.3 : 1 })
  }
  return found
}

const totalOf = (entries: ReturnType<typeof pairs>): number => [...entries.values()].reduce((sum, entry) => sum + entry.count * entry.weight, 0)

const wordsOf = (entries: ReturnType<typeof pairs>): number => [...entries.values()].reduce((sum, entry) => sum + (entry.weight === 1 ? entry.count : 0), 0)

/** 0〜1。1 は同じ名前 */
export function nameSimilarity(a: string, b: string): number {
  const left = nameOf(a)
  const right = nameOf(b)
  if (!left || !right) return 0
  if (left === right) return 1
  if (Array.from(left).length <= SHORT_NAME) return right.startsWith(left) ? 0.9 : 0
  const leftPairs = pairs(left)
  const rightPairs = pairs(right)
  let shared = 0
  let sameWords = 0
  for (const [pair, { count, weight }] of leftPairs) {
    const same = Math.min(count, rightPairs.get(pair)?.count ?? 0) * weight
    shared += same
    if (weight === 1) sameWords += same
  }
  // 「〜の確認をお願いする」のような言い回しだけが同じものは、長く重なっていても別の仕事
  if (sameWords < WORDS_SHARED * Math.min(wordsOf(leftPairs), wordsOf(rightPairs))) return 0
  const leftTotal = totalOf(leftPairs)
  const rightTotal = totalOf(rightPairs)
  const smaller = Math.min(leftTotal, rightTotal)
  const score = 2 * shared / (leftTotal + rightTotal)
  return Math.min(0.99, smaller >= CONTAINED_WEIGHT && shared / smaller >= CONTAINED ? Math.max(score, SIMILAR) : score)
}

type Candidate = Pick<Todo, 'id' | 'title' | 'status' | 'updated_at' | 'recurrence_source_id'>

/** 似ている順に3件まで。繰り返しで作られた次回分と、その元の回は出さない。todos には、見てよいタスクだけを渡す */
export function findSimilarTasks<T extends Candidate>(title: string, todos: readonly T[]): T[] {
  if (!nameOf(title)) return []
  const repeated = new Set(todos.flatMap((todo) => todo.recurrence_source_id ? [todo.id, todo.recurrence_source_id] : []))
  return todos
    .filter((todo) => todo.status !== 'done' && todo.status !== 'archived' && !repeated.has(todo.id))
    .map((todo) => ({ todo, score: nameSimilarity(title, todo.title) }))
    .filter(({ score }) => score >= SIMILAR)
    .sort((a, b) => b.score - a.score || b.todo.updated_at.localeCompare(a.todo.updated_at))
    .slice(0, MAX_SIMILAR)
    .map(({ todo }) => todo)
}
