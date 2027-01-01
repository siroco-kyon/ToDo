import type { PublicUser } from '../types'
import { matchMentions } from './progressActivity'
import { splitLinks, type TextPart } from './links'

export interface MentionRange {
  start: number
  end: number
  user?: PublicUser
  inLink: boolean
}

export interface MentionQuery {
  start: number
  end: number
  query: string
  correcting?: boolean
}

// 未確定のときだけ名前の区切りを推定する。選び直しても「さんは金額を…」は本文に残す。
function unknownName(text: string): string {
  const word = /^[^\s@＠、。,，!?！？:：;；()（）「」『』・]+/u.exec(text)?.[0] ?? ''
  return word.replace(/[.]+$/u, '').replace(/^(.+?)(?:さん|さま|様|くん|君|ちゃん|氏|殿).*$/u, '$1')
    .replace(/^([\p{Script=Han}々ァ-ヶーA-Za-z0-9_.+-]+)(?:から|へ|に|が|は|の|と|も|や).*$/u, '$1')
}

/** start/end は textarea の選択位置と同じ単位。入力候補用に「@」だけの範囲も返す。 */
export function mentionRanges(body: string, users: PublicUser[], parts?: TextPart[]): MentionRange[] {
  if (!users.length || !/[@＠]/.test(body)) return []
  let offset = 0
  const links = (parts ?? splitLinks(body)).flatMap(part => {
    const start = offset
    offset += part.text.length
    return part.url || part.path ? [{ start, end: offset }] : []
  })
  const found: MentionRange[] = []
  let link = 0
  for (const hit of matchMentions(body, users)) {
    const { start, userId } = hit
    // URL・パス内は候補や誤字の案内を出さない。通知対象になる名前だけは表示する。
    while (link < links.length && links[link].end <= start) link++
    const nextLink = links[link]?.start ?? body.length
    const inLink = hit.end > nextLink
    if (inLink && !userId) continue
    const end = userId ? hit.end : start + 1 + unknownName(body.slice(start + 1, nextLink)).length
    found.push({ start, end, inLink, user: userId ? users.find(user => user.id === userId) : undefined })
  }
  return found
}

// 入力中の語だけを切り出す。「@」の前後の判定は上の mentionRanges と共用する。
export function mentionQuery(value: string, caret: number): MentionQuery | null {
  const match = /[@＠]([^\s@＠]*)$/u.exec(value.slice(0, caret))
  return match ? { start: caret - match[1].length - 1, end: caret, query: match[1] } : null
}

/** 自分も含めた全員で、差し込んだ結果が本当に選んだ人を指すか確かめる。 */
export function insertMention(body: string, range: MentionQuery, user: PublicUser, users: PublicUser[]): { value: string; caret: number } {
  const before = body.slice(0, range.start)
  const name = user.display_name.trim()
  const pointsToUser = (text: string): boolean => matchMentions(text, users)[0]?.userId === user.id
  // 敬称や句読点はそのまま。区切りがないと別の名前になるときは空白を挟む。
  const at = range.correcting ? body[range.start] : '@'
  const proposed = at + name
  const token = pointsToUser(proposed) ? proposed : at + user.username
  // 名前の途中を消して選び直すと、後ろに名前の続きが残っている（「@佐｜ 健 よろしく」）。同じ人の続きなら一緒に置き換える
  const rest = body.slice(range.end)
  const tail = [name, user.username].flatMap((full) => Array.from(full, (_, index) => full.slice(index + 1)))
    .filter((part) => part && rest.toLowerCase().startsWith(part.toLowerCase()) && pointsToUser(token + rest.slice(part.length)))
    .sort((a, b) => b.length - a.length)[0] ?? ''
  const after = rest.slice(tail.length)
  const space = /^\s/.test(after) || (after && pointsToUser(token + after)) ? '' : ' '
  const inserted = token + space
  return { value: before + inserted + after, caret: before.length + inserted.length }
}
