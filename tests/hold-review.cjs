const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')

const code = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/holdReview.ts')],
  platform: 'node', bundle: true, write: false, format: 'cjs'
}).outputFiles[0].text
const saved = new Map()
const localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: key => saved.delete(key)
}
const window = Object.assign(new EventTarget(), { localStorage })
const sandbox = { module: { exports: {} }, window, Event }
vm.runInNewContext(code, sandbox)
const { holdReviewDate, setHoldReviewDate, dueHoldReviews, HOLD_REVIEW_PREFIX } = sandbox.module.exports

const task = Object.freeze({
  id: 'one', title: '回答待ち', due_date: '2026-12-17', status: 'on_hold', on_hold_since: '2026-12-10T05:30:00.000Z'
})
const today = '2026-12-12'
const tomorrow = '2026-12-13'
let updates = 0
window.addEventListener(HOLD_REVIEW_PREFIX, () => { updates++ })
assert.equal(setHoldReviewDate(task, 'a', today), true)
assert.equal(updates, 1, '同じ窓のガントと詳細にも変更を知らせる')
assert.equal(holdReviewDate(task, 'a'), today)
assert.equal(holdReviewDate(task, 'b'), null)
assert.equal(holdReviewDate(task, null), null)
assert.equal(setHoldReviewDate(task, undefined, today), false)
assert.equal(setHoldReviewDate(task, null, tomorrow), true)
assert.equal(holdReviewDate(task, null), tomorrow, '個人用でも設定できる')
assert.equal(holdReviewDate(task, 'a'), today)
assert.ok(!JSON.stringify([...saved]).includes(task.title), 'タスク名は保存しない')

const waiting = { ...task, id: 'two', on_hold_since: null }
assert.equal(setHoldReviewDate(waiting, 'a', '2026-12-11'), true)
const tasks = [task, waiting]
const ids = (todos, date = today, now = today) => Array.from(dueHoldReviews(todos, 'a', date, now), row => row.todo.id)
assert.deepEqual(ids(tasks), ['two', 'one'], '過去と当日を古い順で1件ずつ表示')
assert.deepEqual(ids(tasks, tomorrow), [], '別の日の計画には出さない')
assert.deepEqual(ids([task]), ['one'], '絞り込みの範囲を守る')
assert.deepEqual(ids([{ ...task, personal_owner_id: 'b' }]), [], '他の人の個人タスクは対象外')
assert.equal(setHoldReviewDate({ ...task, personal_owner_id: 'b' }, 'a', tomorrow), false)
assert.deepEqual(ids([{ ...task, personal_owner_id: 'a' }]), ['one'])
assert.deepEqual(ids([{ ...task, title: '変更' }]), ['one'])
for (const status of ['active', 'not_started', 'done', 'archived']) {
  assert.deepEqual(ids([{ ...task, status }]), [])
}
assert.deepEqual(ids(tasks.map(todo => ({ ...todo, on_hold_since: '2026-12-12T01:00:00.000Z' }))), [], '再保留で復活しない')
assert.equal(setHoldReviewDate(task, 'a', tomorrow), true)
assert.deepEqual(ids(tasks), ['two'])
assert.deepEqual(ids(tasks, tomorrow, tomorrow), ['two', 'one'])
assert.equal(setHoldReviewDate(task, 'a', null), true)
assert.deepEqual(ids(tasks, tomorrow, tomorrow), ['two'])
assert.equal(holdReviewDate(task, null), tomorrow)
assert.equal(setHoldReviewDate(waiting, 'a', '2026-02-29'), false)
assert.equal(setHoldReviewDate(waiting, 'a', '2028-02-29'), true)
for (const key of saved.keys()) saved.set(key, '{')
assert.deepEqual(ids(tasks), [])
Object.defineProperty(window, 'localStorage', { get() { throw Error('保存先を利用できません') } })
assert.equal(setHoldReviewDate(task, 'a', today), false)
assert.deepEqual(ids(tasks), [])
console.log('Hold review checks passed')
