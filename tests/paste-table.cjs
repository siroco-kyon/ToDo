// 表の貼り付け（lib/pasteTable.ts）の読み方。React も DB も使わない
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const result = buildSync({
  entryPoints: [path.resolve(__dirname, '../src/renderer/src/lib/pasteTable.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs'
})
const sandbox = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(sandbox, sandbox.exports, require)
const { readPastedTable, readTableDate, readTableRow, withHeader } = sandbox.exports

const user = (id, display_name, is_active = 1) => ({ id, username: id, display_name, is_active })
const context = {
  today: '2026-12-28',
  users: [user('sato', '佐藤 健'), user('suzuki', '鈴木 大輔'), user('suzuki2', '鈴木 花'), user('old', '旧担当', 0)],
  categories: [{ id: 'net', name: 'ネットワーク' }, { id: 'sec', name: 'セキュリティ' }]
}
const table = (text) => readPastedTable(text, context)
const read = (text) => {
  const { rows, headerAt, roles } = table(text)
  return rows.slice(headerAt + 1).map((cells) => readTableRow(cells, roles, context))
}

// 表でないもの（1行1件の貼り付けのまま）
for (const text of ['見積書', '見積書\n設計書', '\t字下げ\n\t\t字下げした行', '見積書\t\n設計書\t\n', '長い文の1行目\n2行目に\tタブがある\n3行目\n4行目']) assert.equal(table(text), null, JSON.stringify(text))

// 見出しを読む。知らない列は取り込まない。空の行は飛ばす
const withHead = read('No.\tタスク名\t担当者\t開始日\t期限（予定）\t分類\t備考\r\n1\tL3の更新\t佐藤 健\t2027/1/8\t2027/1/15\tネットワーク\tメモ\r\n\t\t\t\t\t\t\r\n2\t棚卸し\tSUZUKI\t1/8\t1月20日\tｾｷｭﾘﾃｨ\t\r\n')
assert.deepEqual(withHead, [
  { title: 'L3の更新', assigneeId: 'sato', startDate: '2027-01-08', dueDate: '2027-01-15', categoryId: 'net', unread: {} },
  { title: '棚卸し', assigneeId: 'suzuki', startDate: '2027-01-08', dueDate: '2027-01-20', categoryId: 'sec', unread: {} }
])
assert.deepEqual(table('作業\t名前\n棚卸し\t佐藤').roles, ['title', 'assignee'])
assert.deepEqual(table('名前\t担当\t期日\n棚卸し\t佐藤\t1/8').roles, ['title', 'assignee', 'due'])
assert.deepEqual(table('年末の作業\t\n作業\t納期\n棚卸し\t1/8').headerAt, 1, '題の下の見出し')

// 見出しがなければ、中身から推し量る
assert.deepEqual(table('1\t棚卸し\t佐藤\t1/8\t1/9\tネットワーク\n2\t廃棄\t鈴木 花\t1/10\t1/12\tその他').roles, [null, 'title', 'assignee', 'start', 'due', 'category'].map((role, i) => i === 5 ? null : role), '半分しか当たらない列は決めつけない')
assert.deepEqual(table('棚卸し\t1/8\n廃棄\t来週\n点検\t1/9').roles, ['title', 'due'])
assert.deepEqual(table('製造\t棚卸し\t1.5\t46030\n製造\t廃棄\t2.0\t46031\n製造\t点検\t0.5\t46032').roles, [null, 'title', null, null], '同じ言葉の列・工数・番号を、名前や日付にしない')
assert.deepEqual(table('製造\t点検A\n製造\t点検B\n品証\t点検C').roles, [null, 'title'])
assert.deepEqual(table('佐藤\t棚卸し').roles, ['assignee', 'title'])

assert.deepEqual(readPastedTable('名前\t担当\t期限\n棚卸し\t佐藤\t1/8', { ...context, users: [] }).roles, ['title', null, 'due'], '個人用には担当がない')

// 見出しの付け外し
const plain = table('棚卸し\t1/8\n廃棄\t1/9')
assert.equal(plain.headerAt, -1)
assert.deepEqual(withHeader(plain, true, context), { ...plain, headerAt: 0 })
assert.deepEqual(withHeader(table('名前\t担当\n棚卸し\t佐藤'), false, context).headerAt, -1)

// 改行やタブの入った欄は、Excel が "…" で囲む。ふつうの引用符は残す
assert.deepEqual(table('"棚卸し\n（2回目）"\t"""至急"" 1/8"\r\n"重要"な点検\t"済"').rows, [['棚卸し （2回目）', '"至急" 1/8'], ['"重要"な点検', '"済"']])

// 担当: 表示名・ログインID・1人に決まる名字。決まらないもの・無効な人は読まない
const person = (text) => readTableRow([text], ['assignee'], context)
assert.deepEqual(['佐藤　健', 'sato', '佐藤さん', 'ＳＡＴＯ'].map((text) => person(text).assigneeId), ['sato', 'sato', 'sato', 'sato'])
for (const text of ['鈴木', '田中', '佐', '佐藤、鈴木', '旧担当']) assert.deepEqual([person(text).assigneeId, person(text).unread], [null, { assignee: text }], text)
for (const text of ['', '-', 'ー', '未定', '未割り当て']) assert.deepEqual(person(text).unread, {}, text)

// 日付
const date = (text, due) => readTableDate(text, context.today, due)
for (const text of ['2027/1/8', '2027/01/08', '2027-01-08', '2027.1.8', '27/1/8', '1/8', '1月8日', '１月８日', '2027年1月8日', '2027年1月8日(金)', '1/8（金）', '2027年1月8日金曜日', '1/8/2027', '8-Jan-27', '8-Jan', '令和9年1月8日', 'R9.1.8', '2027/1/8 0:00', '2027-01-08T09:30:00', '20270108', '46395', '1/8まで']) {
  assert.equal(date(text), '2027-01-08', text)
  assert.equal(date(text, { start: '2027-01-05' }), '2027-01-08', text)
}
for (const text of ['来週', '1月', '2027/2/30', '13/1', '1999/1/8', '8-Foo', '上旬', '1/8〜1/10', '12345678', '99999']) assert.equal(date(text), null, text)
// 年なし: 開始日は90日前から先、期限は開始日の1か月前から先（なければ今日から先）
assert.deepEqual(['12/15', '10/1', '9/1', '7/1'].map((text) => date(text)), ['2026-12-15', '2026-10-01', '2027-09-01', '2027-07-01'])
assert.deepEqual([date('12/20', { start: null }), date('12/20', { start: '2026-12-15' }), date('1/8', { start: '2026-12-15' }), date('1/11', { start: '2027-01-12' }), date('10/1', { start: '2027-01-12' })], ['2027-12-20', '2026-12-20', '2027-01-08', '2027-01-11', '2027-10-01'])
assert.deepEqual(read('名前\t開始\t期限\tカテゴリ\n棚卸し\t来週\t1/8\t総務')[0], { title: '棚卸し', assigneeId: null, startDate: '', dueDate: '2027-01-08', categoryId: '', unread: { start: '来週', category: '総務' } })

console.log('paste-table: ok')
