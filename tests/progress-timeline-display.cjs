const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.progress-sort-test-'))
try {
  const sourcePath = path.join(root, 'src/renderer/src/components/ProgressTimeline.tsx')
  const output = path.join(dir, 'timeline.cjs')
  buildSync({
    stdin: {
      contents: fs.readFileSync(sourcePath, 'utf8') + `
        export { sortNotes, isUnseen, noteHasUnseen, ProgressText }
        export { countUnseenActivity } from "../lib/progressActivity"
        export { mentionRanges, insertMention } from "../lib/mentionText"
      `,
      resolveDir: path.dirname(sourcePath), loader: 'tsx', sourcefile: sourcePath
    },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', packages: 'external'
  })
  const { sortNotes, isUnseen, noteHasUnseen, countUnseenActivity } = require(output)
  const { ProgressText, mentionRanges, insertMention } = require(output)
  const members = ['佐藤', '田中', '佐藤', '高橋 美咲', '無効'].map((display_name, i) => ({
    id: String(i), username: 'user' + i, display_name, is_active: Number(i !== 4)
  }))
  const body = '＠佐藤さんは金額を、@田仲さんは納期を確認。@user2@高橋 美咲へ。@無効'
  const ranges = mentionRanges(body, members)
  assert.deepEqual(ranges.map(r => [body.slice(r.start, r.end), r.user?.id]), [
    ['＠佐藤', '0'], ['@田仲', undefined], ['@user2', '2'], ['@高橋 美咲', '3'], ['@無効', undefined]
  ])
  const fixed = insertMention(body, { ...ranges[1], correcting: true }, members[1], members)
  assert.equal(fixed.value, body.replace('田仲', '田中'), '選んだ名前だけを直す')
  assert.equal(fixed.value.slice(fixed.caret, fixed.caret + 2), 'さん')
  assert.equal(insertMention('@ 確認', { start: 0, end: 1 }, members[2], members).value, '@user2 確認', '同名の人はIDで指定し、空白を重ねない')
  // 名前の途中を消して選び直す。残っている続きも置き換え、別の言葉は消さない
  const retype = (text, query, member) => insertMention(text, { start: 0, end: 1 + query.length, query }, members[member], members).value
  assert.equal(retype('@高 美咲 確認', '高', 3), '@高橋 美咲 確認')
  assert.equal(retype('@高橋 美さんへ', '高橋', 3), '@高橋 美咲 美さんへ', '似ているだけの続きは残す')
  assert.equal(retype('@us1 確認', 'us', 1), '@田中 確認', 'IDの続きも残さない')
  assert.equal(retype('@田中央区の件', '田', 1), '@田中 中央区の件', '名前の一部と同じ字で始まる言葉は残す')
  const links = 'foo@user1 https://example.com/@user2 C:\\資料\\@user0 https://example.org/@unknown'
  assert.deepEqual(mentionRanges(links, members).map(r => [r.user?.id, r.inLink]), [['2', true], ['0', true]],
    'リンク内でも通知対象の名前は表示し、メールアドレスや不明なIDには反応しない')
  const render = (text, users) => require('react-dom/server').renderToStaticMarkup(
    require('react').createElement(ProgressText, { item: { body: text, user_id: '1' }, users, userId: '0' }))
  const html = render(body + ' ' + links, members)
  assert.match(html, /data-mention="mine" title="佐藤（@user0）">＠佐藤<\/mark>さん/)
  assert.match(html, /data-mention="recipient" title="佐藤（@user2）">@user2<\/mark>/)
  assert.equal((html.match(/<mark /g) || []).length, 5, '投稿後は有効な宛先だけを強調する')
  assert.match(html, /href="https:\/\/example\.com\/@user2"[^>]*>https:\/\/example\.com\/<mark [^>]*>@user2<\/mark><\/a>/)
  assert.match(html, /role="button"[^>]*>C:\\資料\\<mark data-mention="mine"[^>]*>@user0<\/mark><\/span>/, '共有フォルダのコピー操作を残す')
  assert.equal(html.replace(/<[^>]+>/g, ''), body + ' ' + links, 'リンクを含む原文を保つ')
  assert.equal(render(body, []), body, '個人用では原文を表示する')
  const seen = { since: '2026-10-01T00:00:00.000Z', items: new Map() }
  const other = { id: 'p1', todo_id: 'task1', user_id: 'peer', created_at: '2026-10-02T10:00:00.000Z' }
  const reply = { ...other, id: 'reply' }
  const thread = { ...other, comments: [reply, { ...other, id: 'self', user_id: 'me' }] }
  const filtered = { ...other, id: 'p2', todo_id: 'task2' }
  const count = (hidden = []) => countUnseenActivity([thread, filtered], 'me', seen, new Set(hidden))
  assert.equal(count(), 3)
  seen.items.set(other.id, other.created_at)
  assert.equal(isUnseen(other, 'me', seen), false)
  assert.equal(noteHasUnseen(thread, 'me', seen), true, '見えていない返信は未読のまま')
  assert.equal(count(['task2']), 1)
  seen.items.set(reply.id, reply.created_at)
  assert.equal(count(), 1, '同じ時刻でも、絞り込んでいた投稿を既読にしない')
  assert.equal(noteHasUnseen(thread, 'me', seen), false)
  const rows = [
    { id: 'new', created_at: '2026-10-05T03:00:00.000Z', last_activity_at: '2026-10-05T03:00:00.000Z' },
    { id: 'old', created_at: '2026-10-01T03:00:00.000Z', last_activity_at: '2026-10-06T03:00:00.000Z' }
  ].map((note) => ({ ...note, todo_title: '同じタスク', category_name: '同じカテゴリ', author_name: '同じ投稿者' }))
  for (const mode of ['newest', 'todo', 'category', 'author']) {
    assert.deepEqual(sortNotes(rows, mode).map((note) => note.id), ['old', 'new'])
  }
  assert.deepEqual(sortNotes(rows, 'oldest').map((note) => note.id), ['new', 'old'])
  assert.deepEqual(rows.map((note) => note.id), ['new', 'old'], '元の配列を変更しない')
  const deletedReply = { ...rows[1], last_activity_at: rows[1].created_at }
  assert.deepEqual(sortNotes([rows[0], deletedReply], 'newest').map((note) => note.id), ['new', 'old'])
  const held = new Map([['old', rows[1].created_at]])
  for (const mode of ['newest', 'todo', 'category', 'author']) {
    assert.deepEqual(sortNotes(rows, mode, held).map((note) => note.id), ['new', 'old'], '自分の返信では投稿を移さない')
  }
  assert.deepEqual(sortNotes(rows, 'newest').map((note) => note.id), ['old', 'new'], '更新後は直近の動きで並べる')
  const ties = [{ ...rows[0], id: 'b' }, { ...rows[0], id: 'a' }]
  assert.deepEqual(sortNotes(ties, 'newest').map((note) => note.id), ['a', 'b'])
  const groups = [{ ...rows[0], todo_title: 'A' }, { ...rows[1], todo_title: 'B' }]
  assert.deepEqual(sortNotes(groups, 'todo').map((note) => note.id), ['new', 'old'])
  // つぶやき（タスクなし）は、時間の順では進捗ログと混ぜ、タスク別・カテゴリ別では最後にまとめる
  const tweet = { ...rows[0], id: 'tweet', todo_id: null, todo_title: null, category_name: null, last_activity_at: '2026-10-07T03:00:00.000Z' }
  const order = (mode) => sortNotes([tweet, ...rows], mode).map((note) => note.id)
  assert.deepEqual(order('newest'), ['tweet', 'old', 'new'])
  for (const mode of ['todo', 'category']) assert.deepEqual(order(mode), ['old', 'new', 'tweet'])
  console.log('Progress timeline display order checks passed')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
