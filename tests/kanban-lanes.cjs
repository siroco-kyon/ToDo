const path = require('node:path')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// カンバンの「カテゴリごと」「タスクごと」の段の分け方を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/kanbanLanes.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const loaded = { exports: {} }
new Function('module', 'exports', bundle)(loaded, loaded.exports)
const { LANE_CELL_LIMIT, canPlace, categoryLanes, partLaneTodos, placeKey, shownItems, subTaskPeople, taskLanes } = loaded.exports

const now = new Date().toISOString()
const task = (id, data = {}) => ({ id, title: id, status: 'active', priority: 3, due_date: null, completed_at: null, sort_order: 0, category_id: null, list_mode: 0, ...data })
const sub = (id, todo_id, status = 'not_started', data = {}) => ({ id, title: id, todo_id, status, due_date: null, completed_at: status === 'done' ? now : null, sort_order: 0, ...data })
const shape = (lane) => `${lane.title}:${['not_started', 'active', 'on_hold', 'done'].map((status) => lane.cells[status].map((item) => item.id).join('+') || '-').join('/')}`

// カテゴリごと: カテゴリの並び順で、未分類は最後。消えたカテゴリのタスクも未分類に出し、どこにも出ないタスクを作らない
const categories = [{ id: 'sales', name: '営業', color: '#f00' }, { id: 'dev', name: '開発', color: '#0f0' }]
const todos = [
  task('a', { category_id: 'dev' }), task('b', { category_id: 'sales', status: 'done', completed_at: now }), task('c'),
  task('d', { category_id: 'gone', status: 'on_hold' }), task('e', { category_id: 'dev', priority: 5 }), task('f', { status: 'archived' })
]
assert.deepEqual(categoryLanes(todos, categories).map(shape), ['営業:-/-/-/b', '開発:-/e+a/-/-', '未分類:-/c/d/-'])
assert.deepEqual(categoryLanes(todos, categories, ['sales']).map((lane) => lane.title), ['営業'], '絞り込んだカテゴリの段だけ')
assert.deepEqual(categoryLanes(todos, categories, ['']).map((lane) => lane.at), [{ categoryId: null }])

// タスクごと: 期限を過ぎたタスクの段が上。サブタスクのないタスクと ToDoリストは下の1段にまとめる
const byTodo = new Map([
  ['plain', [sub('s1', 'plain'), sub('s2', 'plain', 'done'), sub('s3', 'plain', 'on_hold')]],
  ['late', [sub('s4', 'late', 'active')]], ['closed', [sub('s5', 'closed', 'done')]], ['list', [sub('i1', 'list')]]
])
const lanes = taskLanes([
  task('plain'), task('late', { due_date: '2020-01-01' }), task('closed', { status: 'done', completed_at: now }),
  task('list', { list_mode: 1 }), task('single', { status: 'not_started' }), task('old', { status: 'archived' })
], byTodo)
assert.deepEqual(lanes.open.map(shape), ['late:-/s4/-/-', 'plain:s1/-/s3/s2'])
assert.deepEqual(lanes.done.map(shape), ['closed:-/-/-/s5'])
assert.equal(shape(lanes.rest), 'サブタスクのないタスク:single/list/-/-')
assert.equal(taskLanes([], byTodo).rest, null)

// 担当で絞ったとき: タスクの担当では外れても、選んだ人のサブタスクがあれば、その分だけの段を同じ並びに混ぜる
assert.deepEqual(subTaskPeople(null), [])
assert.deepEqual(subTaskPeople(['', 'requested:me', 'me']), ['me'], '未割り当て・自分が頼んだは、サブタスクには当てない')
const theirs = new Map([
  ['mine', [sub('m1', 'mine', 'active', { assignee_id: 'other' }), sub('m2', 'mine')]],
  ['team', [sub('t1', 'team', 'active', { assignee_id: 'me' }), sub('t2', 'team', 'done', { assignee_id: 'other' }), sub('t3', 'team', 'done', { assignee_id: 'me' }), sub('t4', 'team', 'not_started', { assignee_id: null })]],
  ['ended', [sub('e1', 'ended', 'done', { assignee_id: 'me' })]],
  ['others', [sub('o1', 'others', 'active', { assignee_id: 'other' }), sub('o2', 'others', 'active', { assignee_id: null })]],
  ['list', [sub('l1', 'list', 'not_started', { assignee_id: 'me' })]], ['old', [sub('a1', 'old', 'active', { assignee_id: 'me' })]]
])
const outside = [task('team', { priority: 5 }), task('ended', { status: 'done', completed_at: now }), task('others'), task('list', { list_mode: 1 }), task('old', { status: 'archived' }), task('none')]
const partIds = (people, keepIds = []) => partLaneTodos(outside, theirs, people, keepIds).map((todo) => todo.id)
assert.deepEqual(partIds(['me']), ['team', 'ended'], 'ToDoリスト・アーカイブ・選んだ人のサブタスクのないタスクは出さない')
assert.deepEqual(partIds(['me'], [null, 'o2']), ['team', 'ended', 'others'], '触っているカードのある段は消さない')
assert.deepEqual(partIds([], ['o2']), [], '人を選んでいなければ出さない')
assert.deepEqual(partLaneTodos(outside, theirs, ['me'], [], [null, 'others', 'none']).map((todo) => todo.id), ['team', 'ended', 'others'], '見出しから開いた段・追加欄を開いた段は残す')
const partLanes = (people, { keepIds = [], showAll = [] } = {}) => taskLanes([task('mine')], theirs, { todos: partLaneTodos(outside, theirs, people, keepIds), people, keepIds, showAll: new Set(showAll) })
const narrowed = partLanes(['me'])
assert.deepEqual(narrowed.open.map(shape), ['team:-/t1/-/t3', 'mine:m2/m1/-/-'], '段の並びは分けず、担当のタスクは全部のサブタスクを出す')
assert.deepEqual(narrowed.done.map(shape), ['ended:-/-/-/e1'])
assert.equal(narrowed.rest, null)
assert.deepEqual([narrowed.open[0].count, narrowed.open[0].progress, narrowed.open[0].part], [2, { done: 2, total: 4 }, { own: 2, all: false }], '進み具合は全部で数える')
assert.deepEqual([narrowed.open[1].part, narrowed.open[1].at], [undefined, { todoId: 'mine' }])
assert.deepEqual(narrowed.open[0].at, { todoId: 'team', assigneeId: 'me' }, '1人に絞っていれば、その人の分として足す')
assert.equal(partLanes(['me', 'other']).open.find((lane) => lane.key === 't:team').at.assigneeId, null)
assert.equal(shape(partLanes(['me'], { keepIds: ['t4'] }).open[0]), 'team:t4/t1/-/t3')
const whole = partLanes(['me'], { showAll: ['team'] }).open[0]
assert.deepEqual([shape(whole), whole.part], ['team:t4/t1/-/t2+t3', { own: 2, all: true }])

// サブタスクは自分のタスクの段の中だけ。タスクは、タスクの段には置けない
const subItem = { kind: 'sub', id: 's1', sub: sub('s1', 'plain'), todo: task('plain') }
const todoItem = { kind: 'todo', id: 'a', todo: task('a') }
assert.deepEqual([canPlace(subItem, { todoId: 'plain' }), canPlace(subItem, { todoId: 'late' }), canPlace(subItem, {})], [true, false, false])
assert.deepEqual([canPlace(todoItem, { todoId: 'plain' }), canPlace(todoItem, { categoryId: null }), canPlace(todoItem, {})], [false, true, true])
assert.equal(new Set([placeKey({ status: 'active' }), placeKey({ status: 'active', categoryId: null }), placeKey({ status: 'active', categoryId: 'x' }), placeKey({ status: 'active', todoId: 'x' })]).size, 4)

// 多いマスは初めの分だけ出す。移した直後のカードは必ず出し、あと1件だけのときは隠さない
const many = (count) => Array.from({ length: count }, (_, index) => ({ kind: 'todo', id: `t${index}`, todo: task(`t${index}`) }))
assert.equal(shownItems(many(LANE_CELL_LIMIT + 1), false, []).hidden, 0)
assert.deepEqual([shownItems(many(20), false, []).shown.length, shownItems(many(20), false, []).hidden], [LANE_CELL_LIMIT, 20 - LANE_CELL_LIMIT])
assert.equal(shownItems(many(20), false, ['t19']).shown.at(-1).id, 't19')
assert.equal(shownItems(many(20), true, []).shown.length, 20)
const oldDone = [{ kind: 'todo', id: 'x', todo: task('x', { status: 'done', completed_at: '2020-01-01T00:00:00Z' }) }]
assert.equal(shownItems(oldDone, false, []).hidden, 1, '前に完了したタスクは畳む')
assert.equal(shownItems([{ kind: 'sub', id: 's', sub: sub('s', 'plain', 'done', { completed_at: '2020-01-01T00:00:00Z' }), todo: task('plain') }], false, []).hidden, 0, 'サブタスクは日数で隠さない')
console.log('Kanban lane checks passed')
