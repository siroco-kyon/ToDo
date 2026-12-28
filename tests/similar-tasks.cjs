// タスク追加で先に見せる、似た名前のタスク（lib/similarTasks.ts）。React も DB も使わない
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const result = buildSync({
  entryPoints: [path.resolve(__dirname, '../src/renderer/src/lib/similarTasks.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs'
})
const sandbox = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(sandbox, sandbox.exports, require)
const { findSimilarTasks } = sandbox.exports

const task = (title, extra = {}) => ({ id: title, title, status: 'not_started', updated_at: '2026-12-01', recurrence_source_id: null, ...extra })
const found = (title, ...titles) => findSimilarTasks(title, titles.map((item) => typeof item === 'string' ? task(item) : item)).map((todo) => todo.id)

// 言い回し・全角半角・記号の違いを越えて当たる
for (const [title, other] of [
  ['見積書を作る', 'A社の見積書を作成する'],
  ['L3スイッチの見積もり', 'L3スイッチの更新見積もり'],
  ['ＺＡＢＢＩＸ 監視項目の見直し', 'Zabbixの監視項目を見直す'],
  ['共有フォルダ権限の棚卸し', '共有フォルダの権限棚卸し'],
  ['バックアップ確認', '年末のバックアップ確認'],
  ['検査装置3号機', '検査装置3号機の通信設定を切り替える'],
  ['UPSの電池を交換する', 'UPSの電池交換']
]) assert.deepEqual(found(title, other), [other], title)

// よくある言葉や送りがなだけが同じものは出さない
for (const [title, other] of [
  ['設計書を作成する', '仕様書を作成する'],
  ['資料を作る', '見積書を作る'],
  ['旧サーバーの廃棄手続き', '踏み台サーバーのログ保管手順'],
  ['ログの確認をお願いする', '予算の確認をお願いする'],
  ['検査データの転送確認', '年末のバックアップ確認'],
  ['お客様との定例の準備', '定例']
]) assert.deepEqual(found(title, other), [], title)

// 3文字以下は、同じ名前か、その名前で始まるものだけ
assert.deepEqual(found('見積', '見積書を作る', '年度の見積', '見積'), ['見積', '見積書を作る'])
assert.deepEqual(found('UPS', 'UPSの電池交換', '予備UPSの発注'), ['UPSの電池交換'])
for (const empty of ['', '  ', '。', '・・・']) assert.deepEqual(found(empty, '見積書を作る', '。'), [])

// 似ている順に3件まで。同じなら新しく直したものから
assert.deepEqual(found('月次報告', '月次報告（製造1課）', task('月次報告（製造2課）', { updated_at: '2026-12-20' }), '月次報告', '月次報告のまとめ'), ['月次報告', '月次報告のまとめ', '月次報告（製造2課）'])

// 終えたものと、繰り返しの前回・次回分は出さない（一度も繰り返していない回は出す）
assert.deepEqual(found('週報を書く', task('週報を書く', { status: 'done' }), task('週報を書く。', { status: 'archived' })), [])
assert.deepEqual(found('週報を書く', task('週報を書く', { id: 'a' }), task('週報を書く', { id: 'b', recurrence_source_id: 'a' }), task('週報を書く', { id: 'c' })), ['c'])

console.log('similar-tasks: ok')
