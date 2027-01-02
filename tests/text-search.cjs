const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

// 検索（一覧の検索と Ctrl+K）の決まりと、「期限」と打ったときの候補を確かめる
function load(file) {
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const loaded = { exports: {} }
  new Function('module', 'exports', bundle)(loaded, loaded.exports)
  return loaded.exports
}

{
  const lib = load('textSearch.ts')
  const todo = {
    title: 'IPアドレス台帳の見直し', category_name: 'ネットワーク', assignee_name: '佐藤 健', co_assignees: [{ display_name: '田中 美咲' }],
    description: '棚の図面と\n共有フォルダの図面をそろえる', memo: 'ｽｲｯﾁのﾎﾟｰﾄは確認済み'
  }
  const subTasks = [{ title: '申請書を出す', description: '部長に確認する', assignee_name: '伊藤 翔' }]
  const find = (query) => lib.findTodoHit(todo, subTasks, lib.searchTerms(query))
  const shown = (hit) => hit.content && `${hit.content.label}：${hit.content.parts.map((part) => part.hit ? `[${part.text}]` : part.text).join('')}`

  // 空白（全角も）で区切った語をすべて含むもの。全角・半角と大文字・小文字はそろえる
  assert.deepEqual(lib.searchTerms('　ＩＰ  台帳 '), ['ip', '台帳'])
  assert.deepEqual(find('ＩＰ　台帳'), { rank: 0, content: null }, '名前の一致')
  assert.equal(find('IP 稟議'), null, '1つでも含まない語があれば出さない')
  assert.deepEqual(find('台帳 佐藤 ﾈｯﾄﾜｰｸ'), { rank: 1, content: null }, 'カテゴリと担当は、いつも出ているので書き添えない')

  // 中身で当たったら、当たった所を元の文のまま出す
  assert.deepEqual([find('田中').rank, shown(find('田中'))], [2, 'サブ担当：[田中] 美咲'])
  assert.equal(shown(find('台帳 申請')), 'サブタスク：[申請]書を出す')
  assert.equal(shown(find('共有フォルダ')), '説明：棚の図面と [共有フォルダ]の図面をそろえる')
  assert.equal(shown(find('スイッチ ポート')), 'メモ：[ｽｲｯﾁ]の[ﾎﾟｰﾄ]は確認済み', '半角カナの濁点を含めて色を付ける')
  assert.equal(shown(find('部長')), 'サブタスク「申請書を出す」の説明：[部長]に確認する')
  assert.equal(shown(find('伊藤')), 'サブタスク「申請書を出す」の担当：[伊藤] 翔')
  assert.equal(find('健ip'), null, '別の欄にまたがっては当てない')
  const long = lib.findTodoHit({ ...todo, memo: `${'あ'.repeat(40)}鍵${'い'.repeat(200)}` }, [], ['鍵']).content.parts
  assert.deepEqual(long.map((part) => part.text.length), [15, 1, 75], '前後だけを抜き出す')

  // ひらがなで打ってもカタカナの言葉に当たる（逆も）。色は元の文の位置に付ける
  assert.deepEqual(find('ねっとわーく あどれす'), { rank: 1, content: null })
  assert.equal(shown(find('すいっち')), 'メモ：[ｽｲｯﾁ]のﾎﾟｰﾄは確認済み')
  assert.deepEqual(lib.markTerms('サーバーのヴェール', lib.searchTerms('ヴぇーる さーばー')).filter((part) => part.hit).map((part) => part.text), ['サーバー', 'ヴェール'])
  const parts = lib.markTerms('ABCabc', ['ab', 'bc'])
  assert.deepEqual(parts, [{ text: 'ABCabc', hit: true }], '重なった所は1つにする')
  assert.deepEqual(lib.markTerms('', ['a']), [{ text: '', hit: false }])
}

{
  const { dueChoices } = load('paletteDue.ts')
  const year = new Date().getFullYear()
  const today = `${year}-10-28`
  const task = { start_date: null, due_date: `${year}-11-04` }
  const dates = (query, todo = task) => dueChoices(query, todo, today).map((choice) => `${choice.date.slice(5)}${choice.blocked ? '×' : ''}`)
  assert.deepEqual(dates('期限'), ['10-28', '10-29'], '今の期限と同じ候補（1週間後）は出さない')
  assert.deepEqual(dates('期限', { start_date: null, due_date: null }), ['10-28', '10-29', '11-04'])
  assert.deepEqual(dates('期限 明日'), ['10-29'])
  assert.deepEqual(dates('期限１１／９'), ['11-09'], '続けて打っても、全角でも読む')
  assert.deepEqual(dates('期限を11月9日'), ['11-09'])
  assert.equal(dueChoices('期限 1/8', task, today)[0].date, `${year + 1}-01-08`, '年を省いた日付は今日以降')
  assert.deepEqual(dates('1/8'), [], '期限の話でなければ出さない')
  assert.deepEqual(dates('期限 あれ'), [])
  // 開始日より前にはしない。日付を指して打ったときは、できない理由を出す
  const later = { start_date: `${year}-10-30`, due_date: null }
  assert.deepEqual(dates('期限', later), ['11-04'])
  assert.deepEqual(dates('期限 明日', later), ['10-29×'])
  assert.match(dueChoices('期限 明日', later, today)[0].blocked, /開始日（10\/30）より前/)
}

// Ctrl+K の「記録」。サーバーが見つけた投稿と、手元のアーカイブしたタスクを新しい順に並べる
{
  const { recordItems } = load('recordSearch.ts')
  const { searchTerms } = load('textSearch.ts')
  const hit = (data) => ({ id: data.kind, body: '台帳を直した', author_name: '佐藤 健', todo_id: null, todo_title: null, note_id: null, member_id: null, member_name: null, ...data })
  const result = { total: 9, hits: [
    hit({ kind: 'reply', at: '2025-12-20T03:00:00.000Z', todo_id: 't1', todo_title: '棚卸し', note_id: 'n1' }),
    hit({ kind: 'tweet', at: '2025-12-10T03:00:00.000Z', author_name: null }),
    hit({ kind: 'meeting', at: '2025-12-05T03:00:00.000Z', id: 'm1', member_id: '*' })
  ] }
  const archived = (id, data) => ({ id, title: '台帳の移行', description: '', memo: '', category_name: 'ネットワーク', assignee_name: '伊藤 翔', status: 'archived', archived_at: '2025-12-15T03:00:00.000Z', updated_at: '', personal_owner_id: null, ...data })
  const todos = [archived('a1'), archived('a2', { title: '別の仕事', memo: '台帳は棚の上', archived_at: '2025-12-01T03:00:00.000Z' }),
    archived('a3', { personal_owner_id: 'other' }), archived('a4', { status: 'done' }), archived('a5', { title: '関係ない' })]
  const list = (limit) => recordItems(result, { todos, subTasksByTodo: new Map(), terms: searchTerms('台帳'), userId: 'me', limit })
  assert.deepEqual(list(8).items.map((item) => item.detail), [
    '返信・佐藤 健・2025/12/20・棚卸し', 'アーカイブしたタスク・伊藤 翔・2025/12/15・ネットワーク', 'つぶやき・不明・2025/12/10', '定例（全体のメモ）・佐藤 健・2025/12/5', 'アーカイブしたタスク・伊藤 翔・2025/12/1・別の仕事'
  ], 'ほかの人の「自分だけ」と、アーカイブしていないタスクは出さない')
  assert.deepEqual(list(2).items.map((item) => item.key), ['record:reply:reply', 'record:task:a1'])
  assert.equal(list(2).total, 11)
  assert.deepEqual(list(8).items[0].target, { kind: 'post', date: '2025-12-20', todoId: 't1', noteId: 'n1', commentId: 'reply', tweetId: null })
  assert.deepEqual(list(8).items[3].target, { kind: 'meeting', meetingId: 'm1', memberId: '*' })
  assert.equal(list(8).items[4].parts.map((part) => part.hit ? `[${part.text}]` : part.text).join(''), 'メモ：[台帳]は棚の上')
}
console.log('text-search tests passed')
