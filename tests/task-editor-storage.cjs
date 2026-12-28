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
// 旧形式の完了済みテンプレートも、年や月をまたぐ親子の日数を保って開始する。
const { startTemplate } = sandbox.module.exports
const source = {
  name: '月末', todo: {
    title: 'まとめ', memo: '手順', recurrence: 'monthly', recurrence_rule: 'last-workday', recurrence_copy_subtasks: 1,
    co_assignee_ids: ['a'], status: 'done', progress: 100, start_date: '2025-12-30', due_date: '2026-01-02'
  },
  subTasks: [{ title: '連絡', start_date: '2025-12-31', due_date: '2026-01-01', progress: 80 }, { title: '記録' }]
}
const started = startTemplate(source, '2028-02-28')
assert.deepEqual({ ...started.todo }, { ...source.todo, status: 'not_started', progress: 0, start_date: '2028-02-28', due_date: '2028-03-02' })
assert.deepEqual({ ...started.subTasks[0] }, { title: '連絡', start_date: '2028-02-29', due_date: '2028-03-01', progress: 0 })
assert.equal(started.subTasks[1].start_date, null)
assert.equal(started.subTasks[1].due_date, null)
assert.equal(source.todo.progress, 100)
assert.equal(source.subTasks[0].start_date, '2025-12-31')
const oneDay = startTemplate({ name: '期限だけ', todo: { title: '提出', due_date: '2025-10-09' } }, '2027-01-01')
assert.equal(oneDay.todo.start_date, null)
assert.equal(oneDay.todo.due_date, '2027-01-01')
console.log('task-editor-storage: ok')
