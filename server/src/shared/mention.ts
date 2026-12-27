// 画面の候補と自分宛ての判定、サーバーの通知で同じ規則を使う。「＠」も受け付ける。
// 「@」の前は行頭か、メールアドレスの一部にならない文字（「〜しました。@佐藤」のような日本語の書き方も拾う）。
// 名前の後ろは区切り・敬称・助詞（「@佐藤 」「@佐藤さん」「@佐藤へ」）。「@佐藤健」は「佐藤」へのメンションにしない。

export const MENTION_BEFORE = '(?:^|[^A-Za-z0-9Ａ-Ｚａ-ｚ０-９_.+\\-])'
const MENTION_AFTER = '(?=$|[\\s.,!?、。！？:：;；()（）「」『』・]|[@＠]|から|さん|さま|様|くん|君|ちゃん|氏|殿|へ|に|が|は|の|と|も|や)'

type Member = { id: string; username: string; display_name: string; is_active: number }
const before = new RegExp(`${MENTION_BEFORE}$`, 'u')
const after = new RegExp(`^${MENTION_AFTER}`, 'u')

// 同じ長さならログインIDを優先し、同名の表示名は一覧の順番によらず1人に決める。
export function matchMentions(body: string, users: readonly Member[]): Array<{ start: number; userId?: string }> {
  if (!/[@＠]/.test(body)) return []
  const names = users.filter(user => user.is_active).flatMap(user =>
    [user.username, user.display_name].map((name, priority) => ({ name: name.trim(), priority, id: user.id }))
  ).filter(entry => entry.name).sort((a, b) =>
    b.name.length - a.name.length || a.priority - b.priority || a.id.localeCompare(b.id))
  const result: Array<{ start: number; userId?: string }> = []
  let lastEnd = -1
  for (const match of body.matchAll(/[@＠]/gu)) {
    const start = match.index!
    if (start < lastEnd || (start !== lastEnd && !before.test(body.slice(Math.max(0, start - 1), start)))) continue
    const hit = names.find(({ name }) => {
      const end = start + 1 + name.length
      return body.slice(start + 1, end).toLowerCase() === name.toLowerCase() && after.test(body.slice(end, end + 4))
    })
    result.push({ start, userId: hit?.id })
    if (hit) lastEnd = start + 1 + hit.name.length
  }
  return result
}

export function mentionedIds(body: string, users: readonly Member[]): Set<string> {
  return new Set(matchMentions(body, users).flatMap(({ userId }) => userId ? [userId] : []))
}

export function containsMention(body: string, name: string): boolean {
  return mentionedIds(body, [{ id: 'one', username: '', display_name: name, is_active: 1 }]).size > 0
}
