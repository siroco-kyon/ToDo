const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// ドラッグでの並べ替えの計算（タスク詳細・ガント・ToDoリストで共通）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/reorder.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} } }
vm.runInNewContext(bundle, sandbox)
const lib = sandbox.module.exports
const list = (value) => (value == null ? value : Array.from(value))

// 行の上半分は前、下半分は後ろ
assert.equal(lib.dropPositionOf(104, { top: 100, height: 20 }), 'before')
assert.equal(lib.dropPositionOf(110, { top: 100, height: 20 }), 'after', 'ちょうど真ん中は後ろ')
assert.equal(lib.dropPositionOf(119, { top: 100, height: 20 }), 'after')

// 好きな位置へ1回で動かせる
const ids = ['a', 'b', 'c', 'd', 'e']
assert.deepEqual(list(lib.moveIdTo(ids, 'e', 'a', 'before')), ['e', 'a', 'b', 'c', 'd'], '5番目を先頭へ')
assert.deepEqual(list(lib.moveIdTo(ids, 'a', 'e', 'after')), ['b', 'c', 'd', 'e', 'a'], '先頭を最後の後ろへ')
assert.deepEqual(list(lib.moveIdTo(ids, 'a', 'c', 'before')), ['b', 'a', 'c', 'd', 'e'], '下へ動かして相手の前')
assert.deepEqual(list(lib.moveIdTo(ids, 'a', 'c', 'after')), ['b', 'c', 'a', 'd', 'e'], '下へ動かして相手の後ろ')
assert.deepEqual(list(lib.moveIdTo(ids, 'd', 'b', 'after')), ['a', 'b', 'd', 'c', 'e'], '上へ動かして相手の後ろ')

// 並びが変わらない位置では null（線を出さない・保存しない）
assert.equal(lib.moveIdTo(ids, 'c', 'c', 'before'), null, '自分の上')
assert.equal(lib.moveIdTo(ids, 'c', 'd', 'before'), null, 'すぐ後ろの行の前 = 今の位置')
assert.equal(lib.moveIdTo(ids, 'c', 'b', 'after'), null, 'すぐ前の行の後ろ = 今の位置')
assert.equal(lib.moveIdTo(ids, 'x', 'a', 'before'), null, '知らない項目')
assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e'], '元の配列は変えない')

// ポインターの位置から落とす行を決める（すき間・最後の行より下でも置ける）
const rows = [
  { id: 'a', top: 100, height: 30 },
  { id: 'b', top: 136, height: 30 },
  { id: 'c', top: 172, height: 30 }
]
assert.deepEqual({ ...lib.dropTargetAt(90, rows) }, { id: 'a', position: 'before' }, '最初の行より上は先頭の前')
assert.deepEqual({ ...lib.dropTargetAt(125, rows) }, { id: 'a', position: 'after' })
assert.deepEqual({ ...lib.dropTargetAt(133, rows) }, { id: 'b', position: 'before' }, '行のすき間は次の行の前')
assert.deepEqual({ ...lib.dropTargetAt(190, rows) }, { id: 'c', position: 'after' })
assert.deepEqual({ ...lib.dropTargetAt(400, rows) }, { id: 'c', position: 'after' }, '最後の行より下は最後の後ろ')
assert.equal(lib.dropTargetAt(100, []), null)

// キーボード（Alt+↑↓）で1つずつ
assert.deepEqual(list(lib.moveIdBy(ids, 'c', -1)), ['a', 'c', 'b', 'd', 'e'])
assert.deepEqual(list(lib.moveIdBy(ids, 'c', 1)), ['a', 'b', 'd', 'c', 'e'])
assert.equal(lib.moveIdBy(ids, 'a', -1), null, '先頭より上へは動かない')
assert.equal(lib.moveIdBy(ids, 'e', 1), null, '最後より下へは動かない')

// 絞り込み中の並べ替え: 見えている分の新しい並びを、全体の中で見えている分が占めていた位置に入れ直す
const all = ['h1', 'v1', 'h2', 'v2', 'v3', 'h3']
assert.deepEqual(list(lib.mergeSubsetOrder(all, ['v3', 'v1', 'v2'])), ['h1', 'v3', 'h2', 'v1', 'v2', 'h3'], '隠れている項目（h）の位置は動かない')
assert.deepEqual(list(lib.mergeSubsetOrder(all, ['v1', 'v2', 'v3'])), all, '並びが同じなら全体も同じ')
assert.deepEqual(list(lib.mergeSubsetOrder(all, ['v2', 'gone', 'v1', 'v3'])), ['h1', 'v2', 'h2', 'v1', 'v3', 'h3'], '全体にない ID は無視する')
assert.deepEqual(list(lib.mergeSubsetOrder(all, [])), all)
assert.equal(new Set(lib.mergeSubsetOrder(all, ['v3', 'v2', 'v1'])).size, all.length, '重複も欠けもない')

const loadLib = (name, api) => {
  const code = buildSync({ entryPoints: [path.join(__dirname, `../src/renderer/src/lib/${name}.ts`)], bundle: true, write: false, format: 'cjs', platform: 'node' }).outputFiles[0].text
  const scope = { module: { exports: {} }, window: { api } }
  vm.runInNewContext(code, scope)
  return scope.module.exports
}

/** 削除の「元に戻す」。控えがあれば同じ行を戻し、なければ（前の版のサーバー・再起動のあと）作り直して元の位置に置く */
async function checkRestore() {
  const items = ['A', 'B', 'C'].map((id, sort_order) => ({ id, todo_id: 't', title: id, sort_order, status: 'not_started', progress: 0, done: 0, completed_at: null }))
  Object.assign(items[0], { status: 'done', progress: 100, done: 1, completed_at: '2026-10-05T01:02:03.000Z' })
  for (const [first, second] of [[0, 1], [1, 0]]) {
    let rows = [items[2]]
    let keeps = false
    const creates = []
    const { prepareSubTaskRestore } = loadLib('restoreSubTask', {
      subtaskRestore: async (id) => keeps ? items.find((item) => item.id === id) : null,
      subtaskCreate: async (_todo, data) => { creates.push(data); const row = { ...data, id: 'new-' + data.title, done: data.status === 'done' ? 1 : 0 }; rows = [...rows, row]; return row },
      subtaskGetByTodo: async () => rows,
      subtaskReorder: async (_todo, ids) => { rows = ids.map((id) => rows.find((row) => row.id === id)) }
    })
    // 続けて2つ消してから、どちらの順に戻しても元の並びになる
    const [a, b] = [prepareSubTaskRestore(items, items[0], false), prepareSubTaskRestore(items.slice(1), items[1], false)]
    await Promise.all([[a, b][first](), [a, b][second](), a()])
    assert.deepEqual(rows.map((row) => row.title), ['A', 'B', 'C'])
    assert.equal(creates.length, 2, '二度押しても1つだけ作る')
    assert.equal(creates.find((data) => data.title === 'A').restore_completed_at, '2026-10-05T01:02:03.000Z', '今日の完了として数え直さない')
    keeps = true
    assert.equal((await prepareSubTaskRestore(items, items[1], false)()).subTask.id, 'B')
    assert.equal(creates.length, 2, '控えがあれば作り直さない')
  }
}

/** チェックリストの「自分のテンプレート」は、別の窓で足した分を消さない */
async function checkTemplates() {
  let saved = JSON.stringify([{ name: '前から', titles: ['1'] }])
  const { changeStepTemplates, readStepTemplates } = loadLib('stepTemplates', { settingsGet: async () => saved, settingsSet: async (_key, value) => { saved = value } })
  const old = await readStepTemplates()
  await changeStepTemplates({ add: { name: '窓1', titles: ['a'] } })
  await changeStepTemplates({ add: { name: '窓2', titles: ['b'] } })
  await changeStepTemplates({ remove: old[0] })
  assert.deepEqual(JSON.parse(saved).map((item) => item.name), ['窓1', '窓2'])
  await assert.rejects(changeStepTemplates({ add: { name: '窓1', titles: ['c'] } }), /もうあります/)
}

checkRestore().then(checkTemplates).then(() => console.log('subtask-reorder: ok'), (error) => { console.error(error); process.exitCode = 1 })
