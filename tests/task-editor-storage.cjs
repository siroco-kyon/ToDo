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
const {
  saveTodoTemplate: save, readTodoTemplates: read, renameTodoTemplate: rename, deleteTodoTemplate: remove, restoreTodoTemplate: restore, templateContents: contents
} = sandbox.module.exports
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
const partial = JSON.stringify([null, template, { name: '不完全' }, { ...updated, subTasks: [null] }, { ...updated, steps: [1] }, { ...updated, subTasks: [{ title: '子', steps: '手順' }] }])
for (const raw of ['{', '{}', partial]) {
  storage.set(key, raw)
  assert.equal(read('a').length, raw === partial ? 1 : 0)
  assert.throws(() => save('a', updated), /保存を中止/)
  assert.throws(() => rename('a', '週次', '別名'), /保存を中止/)
  assert.throws(() => remove('a', '週次'), /保存を中止/)
  assert.equal(storage.get(key), raw)
}

// 名前の変更・削除・削除の取り消し。同じ名前は作らず、別の画面で消えていたら知らせる
storage.delete(key)
for (const name of ['月次', '週次', '年次']) save('a', { name, todo: { title: name } })
const names = () => Array.from(read('a'), (entry) => entry.name)
rename('a', '週次', '隔週')
assert.deepEqual(names(), ['月次', '隔週', '年次'])
assert.throws(() => rename('a', '隔週', '年次'), /「年次」という名前のテンプレートがあります/)
assert.throws(() => rename('a', '週次', '毎週'), /別の画面で/)
const removed = remove('a', '隔週')
assert.deepEqual(names(), ['月次', '年次'])
assert.throws(() => remove('a', '隔週'), /別の画面で/)
restore('a', removed)
assert.deepEqual(names(), ['月次', '隔週', '年次'], '元の位置に戻る')
assert.throws(() => restore('a', removed), /元に戻せません/)
const withSteps = { name: '', todo: { title: '' }, steps: ['a', 'b'], subTasks: [{ title: '子', steps: ['c'] }, { title: '子2' }] }
assert.equal(contents(withSteps), 'サブタスク2件・チェック項目3件')
assert.equal(contents({ ...withSteps, todo: { title: '', list_mode: 1 } }), '項目2件・チェック項目1件', 'ToDoリストの直下の手順は作らない')
assert.equal(contents({ name: '', todo: { title: '' } }), '')
// 旧形式の完了済みテンプレートも、年や月をまたぐ親子の日数を保って開始する。
const { startTemplate } = sandbox.module.exports
const source = {
  name: '月末', todo: {
    title: 'まとめ', memo: '手順', recurrence: 'monthly', recurrence_rule: 'last-workday', recurrence_copy_subtasks: 1,
    co_assignee_ids: ['a'], status: 'done', progress: 100, start_date: '2025-12-30', due_date: '2026-01-02'
  },
  steps: ['表紙'],
  subTasks: [{ title: '連絡', assignee_id: 'b', start_date: '2025-12-31', due_date: '2026-01-01', progress: 80, steps: ['宛先'] }, { title: '記録' }]
}
const started = startTemplate(source, '2028-02-28')
assert.deepEqual({ ...started.todo }, { ...source.todo, status: 'not_started', progress: 0, start_date: '2028-02-28', due_date: '2028-03-02' })
assert.deepEqual([...started.steps], ['表紙'])
assert.deepEqual({ ...started.subTasks[0], steps: [...started.subTasks[0].steps] }, { title: '連絡', assignee_id: 'b', start_date: '2028-02-29', due_date: '2028-03-01', progress: 0, steps: ['宛先'] })
assert.equal(started.subTasks[1].start_date, null)
assert.equal(started.subTasks[1].due_date, null)
assert.equal(source.todo.progress, 100)
assert.equal(source.subTasks[0].start_date, '2025-12-31')
const oneDay = startTemplate({ name: '期限だけ', todo: { title: '提出', due_date: '2025-10-09' } }, '2027-01-01')
assert.equal(oneDay.todo.start_date, null)
assert.equal(oneDay.todo.due_date, '2027-01-01')
console.log('task-editor-storage: ok')
