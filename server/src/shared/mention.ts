// 画面の候補と自分宛ての判定、サーバーの通知で同じ規則を使う。「＠」も受け付ける。
// 「@」の前は行頭か、メールアドレスの一部にならない文字（「〜しました。@佐藤」のような日本語の書き方も拾う）。
// 名前の後ろは区切り・敬称・助詞（「@佐藤 」「@佐藤さん」「@佐藤へ」）。「@佐藤健」は「佐藤」へのメンションにしない。

export const MENTION_BEFORE = '(?:^|[^A-Za-z0-9Ａ-Ｚａ-ｚ０-９_.+\\-])'
const MENTION_AFTER = '(?=$|[\\s.,!?、。！？:：;；()（）「」『』・]|[@＠]|から|さん|さま|様|くん|君|ちゃん|氏|殿|へ|に|が|は|の|と|も|や)'

type Member = { id: string; username: string; display_name: string; is_active: number }
type MentionMatch = { start: number; end: number; userId?: string }
const before = new RegExp(`${MENTION_BEFORE}$`, 'u')
const after = new RegExp(`^${MENTION_AFTER}`, 'u')

// 同じ長さならログインIDを優先し、同名の表示名は一覧の順番によらず1人に決める。
export function matchMentions(body: string, users: readonly Member[]): MentionMatch[] {
  if (!/[@＠]/.test(body)) return []
  const names = users.filter(user => user.is_active).flatMap(user =>
    [user.username, user.display_name].map((name, priority) => ({ name: name.trim(), priority, id: user.id }))
  ).filter(entry => entry.name).sort((a, b) =>
    b.name.length - a.name.length || a.priority - b.priority || a.id.localeCompare(b.id))
  const result: MentionMatch[] = []
  let lastEnd = -1
  for (const match of body.matchAll(/[@＠]/gu)) {
    const start = match.index!
    if (start < lastEnd || (start !== lastEnd && !before.test(body.slice(Math.max(0, start - 1), start)))) continue
    const hit = names.find(({ name }) => {
      const end = start + 1 + name.length
      return body.slice(start + 1, end).toLowerCase() === name.toLowerCase() && after.test(body.slice(end, end + 4))
    })
    // end は「@名前」の直後。画面の色付けでも、敬称・助詞を含めず同じ範囲を使う。
    const end = start + 1 + (hit?.name.length ?? 0)
    result.push({ start, end, userId: hit?.id })
    if (hit) lastEnd = end
  }
  return result
}

export function mentionedIds(body: string, users: readonly Member[]): Set<string> {
  return new Set(matchMentions(body, users).flatMap(({ userId }) => userId ? [userId] : []))
}

export function containsMention(body: string, name: string): boolean {
  return mentionedIds(body, [{ id: 'one', username: '', display_name: name, is_active: 1 }]).size > 0
}
