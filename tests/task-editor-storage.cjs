const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')

const storage = new Map()
const sandbox = {
  module: { exports: {} },
  window: { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, data) => storage.set(key, data) } }
}
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/taskEditorStorage.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
vm.runInNewContext(bundle, sandbox)
const { saveTodoTemplate: save, readTodoTemplates: read } = sandbox.module.exports
const template = { name: '週次', todo: { title: '定例会' }, subTasks: [{ title: '資料を用意' }] }
const updated = { name: '週次', todo: { title: '新しい定例会' } }
const key = 'todo-templates:a'

assert.equal(save('a', template), null)
assert.equal(read('a')[0].subTasks[0].title, '資料を用意')
assert.equal(read('b').length, 0)
assert.equal(read(null).length, 0)
assert.equal(save(null, updated), null)
assert.equal(read('a')[0].todo.title, '定例会')

// 同名を確認した後に別の画面が更新したら、古い確認では上書きしない。
const first = save('a', updated)
assert.equal(first, JSON.stringify(template))
assert.equal(read('a')[0].todo.title, '定例会')
const other = { name: '週次', todo: { title: '別の画面の変更' } }
assert.equal(save('a', other, first), null)
const second = save('a', updated, first)
assert.equal(second, JSON.stringify(other))
assert.equal(read('a')[0].todo.title, '別の画面の変更')
assert.equal(save('a', updated, second), null)
assert.equal(read('a').length, 1)
assert.equal(read('a')[0].todo.title, '新しい定例会')

// 読めないデータを空の一覧とみなして上書きしない。
const partial = JSON.stringify([null, template, { name: '不完全' }, { ...updated, subTasks: [null] }])
for (const raw of ['{', '{}', partial]) {
  storage.set(key, raw)
  assert.equal(read('a').length, raw === partial ? 1 : 0)
  assert.throws(() => save('a', updated), /保存を中止/)
  assert.equal(storage.get(key), raw)
}
console.log('task-editor-storage: ok')
