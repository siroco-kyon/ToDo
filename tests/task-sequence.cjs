const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 右のパネルの「前のタスク」「次のタスク」で移る順（lib/taskSequence.ts）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/taskSequence.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} } }
vm.runInNewContext(bundle, sandbox)
const position = (order, current, gone = []) => {
  const result = sandbox.module.exports.taskPosition(order, current, (id) => !gone.includes(id))
  return result && [result.index, result.total, result.previous, result.next]
}

assert.deepEqual(position(['a', 'b', 'c'], 'b'), [2, 3, 'a', 'c'])
// 先頭と末尾
assert.deepEqual(position(['a', 'b', 'c'], 'a'), [1, 3, null, 'b'])
assert.deepEqual(position(['a', 'b', 'c'], 'c'), [3, 3, 'b', null])
// 途中で消えたタスクは飛ばす。今のタスクは、消えた直後でも前後が分かる
assert.deepEqual(position(['a', 'b', 'c', 'd'], 'b', ['c']), [2, 3, 'a', 'd'])
assert.deepEqual(position(['a', 'b', 'c'], 'b', ['b']), [2, 3, 'a', 'c'])
// 並びにないタスク・ほかにタスクがないとき
assert.equal(position(['a', 'b'], 'x'), null)
assert.equal(position(['a'], 'a'), null)
assert.equal(position(['a', 'b'], 'a', ['b']), null)

// 同じタスクが何度も並ぶ画面では、押した所にいちばん近いものだけを残し、画面の上から下へ1回ずつ進む
const around = (ids, at) => [...sandbox.module.exports.orderAround(ids, at)]
const posts = ['a', 'b', 'a', 'c', 'a', 'b', 'd']
assert.deepEqual(around(posts, 2), ['b', 'a', 'c', 'd'])
assert.deepEqual(around(posts, 0), ['a', 'b', 'c', 'd'])
assert.deepEqual(around(posts, 5), ['c', 'a', 'b', 'd'])
assert.deepEqual(around(posts, 6), ['c', 'a', 'b', 'd'])
// 前後に同じ近さで並ぶときは、後ろのもの
assert.deepEqual(around(['x', 'a', 'x'], 1), ['a', 'x'])
assert.deepEqual(around([], -1), [])

// 依存関係からたどった道筋（lib/linkTrail.ts）と、作業した時間の書き方（lib/workLog.ts）
const load = (file) => {
  const box = { module: { exports: {} } }
  vm.runInNewContext(buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)], bundle: true, write: false, format: 'cjs', platform: 'node' }).outputFiles[0].text, box)
  return box.module.exports
}
const { followLink, linkOrigin } = load('linkTrail.ts')
const toB = followLink(null, 'a', 'b')
assert.equal(linkOrigin(toB, 'b'), 'a')
const toC = followLink(toB, 'b', 'c')
assert.equal(linkOrigin(toC, 'c'), 'b')
// 戻ると、ひとつ前の道筋になる。ほかの方法で開いたタスクには出さない
const backToB = followLink(toC, 'c', 'b')
assert.equal(linkOrigin(backToB, 'b'), 'a')
assert.equal(linkOrigin(followLink(backToB, 'b', 'a'), 'a'), null)
assert.equal(linkOrigin(toC, 'x'), null)
assert.equal(linkOrigin(followLink(toC, 'x', 'y'), 'y'), 'x')
const { workDuration } = load('workLog.ts')
assert.deepEqual([0, 40, 1200, 7200, 15300].map(workDuration), ['0分', '1分未満', '20分', '2時間', '4時間15分'])

console.log('task-sequence: ok')
