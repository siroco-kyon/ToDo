const path = require('node:path')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 進捗タブで、進捗ログを書くタスクの並びと候補を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/progressTargets.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const loaded = { exports: {} }
new Function('module', 'exports', bundle)(loaded, loaded.exports)
const { progressTargetOptions, progressTargets } = loaded.exports

const task = (id, data = {}) => ({ id, title: id, status: 'in_progress', assignee_id: null, co_assignees: [], ...data })
const ids = (todos) => todos.map((todo) => todo.id)
const shown = (targets) => targets.map(({ todo, reason }) => `${reason}:${todo.id}`)

const todos = [
  task('終わった', { status: 'done', assignee_id: 'me' }),
  task('ほかの人', { assignee_id: 'peer' }),
  task('主担当', { assignee_id: 'me' }),
  task('しまった', { status: 'archived', assignee_id: 'me' }),
  task('副担当', { assignee_id: 'peer', co_assignees: [{ user_id: 'me' }] })
]
assert.deepEqual(ids(progressTargetOptions(todos, 'me')), ['主担当', '副担当', 'ほかの人', '終わった'])
assert.deepEqual(ids(progressTargetOptions(todos, null)), ['ほかの人', '主担当', '副担当', '終わった'], '個人用は完了だけを後ろにする')
assert.equal(todos[0].id, '終わった', '元の並びは変えない')
const closed = (id, completed_at, assignee_id = 'me') => task(id, { status: 'done', completed_at, assignee_id })
assert.deepEqual(ids(progressTargetOptions([
  closed('記録なし', null), closed('先週', '2026-12-25T03:00:00.000Z'), task('残り', { assignee_id: 'peer' }), closed('さっき', '2027-01-01T05:00:00.000Z', 'peer'), closed('昨日', '2026-12-31T05:00:00.000Z')
], 'me')), ['残り', 'さっき', '昨日', '先週', '記録なし'], '完了したタスクは、担当によらず完了の新しい順')

const options = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => task(id)).concat(task('完了', { status: 'done' }))
const targets = (runningTodoId, planIds, recentIds, addedIds = []) => shown(progressTargets({ options, runningTodoId, planIds, recentIds, addedIds }))
assert.deepEqual(targets(null, [], []), [])
assert.deepEqual(targets('b', ['a', 'b', 'a'], ['b', 'a', 'c']), ['計測中:b', '今日の予定:a', '最近:c'], '同じタスクは1回だけ')
assert.deepEqual(targets('完了', ['完了', '見えないタスク'], ['完了', 'a']), ['最近:a'], '完了したタスクと、選べないタスクは出さない')
assert.deepEqual(targets('a', ['b', 'c', 'd', 'e'], ['f', 'g']), ['計測中:a', '今日の予定:b', '今日の予定:c', '最近:f', '最近:g'], '予定が多くても最近のタスクを残す')
assert.deepEqual(targets(null, ['a', 'b', 'c', 'd', 'e', 'f'], []), ['a', 'b', 'c', 'd', 'e'].map((id) => `今日の予定:${id}`), '5つまで')
assert.deepEqual(targets(null, ['a'], ['b', 'c', 'd', 'e', 'f']), ['今日の予定:a', '最近:b', '最近:c', '最近:d', '最近:e'])
// 開いてから投稿したタスクは、空いている所にだけ足す。出ている候補は、減りも動きもしない
assert.deepEqual(targets(null, ['a', 'b'], ['c'], ['d', 'c', 'a']), ['今日の予定:a', '今日の予定:b', '最近:c', '最近:d'])
assert.deepEqual(targets(null, ['a', 'b', 'c', 'd', 'e'], [], ['f']), targets(null, ['a', 'b', 'c', 'd', 'e'], []), '予定の候補を押し出さない')
assert.deepEqual(targets(null, ['a', 'b', 'c', 'd'], ['e'], ['f']), targets(null, ['a', 'b', 'c', 'd'], ['e']), '最近の候補の場所を変えない')

console.log('progress target checks passed')
