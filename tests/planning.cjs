const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')
function load(name) {
  const code = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', name + '.ts')],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const sandbox = { module: { exports: {} }, Date }
  vm.runInNewContext(code, sandbox)
  return sandbox.module.exports
}

const { planSuggestions } = load('planSuggestions')
const date = '2026-12-12'
const make = (id, data) => ({ id, title: id, status: 'active', updated_at: date, ...data })
const prior = make('prior', { due_date: '2026-12-11' })
const due = make('due', { due_date: date, priority: 5 })
const blocked = make('blocked', { due_date: '2026-12-10' })
const later = make('future', { start_date: '2026-12-13', priority: 5 })
const tasks = [later, due, blocked, make('soon', { due_date: '2026-12-14' }), make('late', { due_date: '2026-12-11' })]
const edges = [{ predecessor_todo_id: prior.id, successor_todo_id: blocked.id, lag_days: 1 }]
const suggest = (before, asOf = date) => planSuggestions(tasks, before ? [...tasks, before] : tasks, edges, asOf, date)
const { ready, waiting } = suggest(prior)
assert.deepEqual(Array.from(ready, row => row.todo.id), ['late', 'due', 'soon'])
assert.equal(waiting.length, 2)
assert.equal(waiting[1].overdue, true)
assert.equal(waiting[1].predecessor.id, prior.id)
assert.equal(suggest(null).waiting[1].predecessor, undefined)
assert.equal(suggest({ ...prior, list_mode: 1 }).waiting[1].reason, '先行を確認')
assert.match(suggest({ ...prior, status: 'done' }).waiting[1].reason, /待機/)
assert.equal(suggest({ ...prior, status: 'done' }, '2026-12-13').waiting.length, 0)

const { meetingChanges, meetingKey } = load('meetingChanges')
const now = Date.parse('2026-12-12T15:00:00.000Z')
const at = new Date(now).toISOString()
const visible = [make('A'), make('B'), make('private', { is_personal: 1 }), make('legacy', { legacy_excluded: 1 }),
  make('done', { status: 'done', completed_at: at }), make('reopened', { completed_at: at }),
  make('list', { status: 'done', completed_at: at, list_mode: 1 })]
const change = id => ({ id, todo_id: id, created_at: at, operation_id: 'move', field: 'due_date', old_value: date, new_value: '2026-12-13' })
const snapshot = { through: now, since: { through: now - 1000, seen: [] }, todos: visible,
  discussions: visible.map(todo => ({ todo_id: todo.id, body: '相談', needs_discussion: 1, created_at: '2026-12-01' })),
  changes: [change('A'), { ...change('B'), change_reason: 'dependency' }, change('private'), change('legacy'),
    { ...change('A'), id: 'later', created_at: new Date(now + 1).toISOString(), operation_id: 'future' }] }
const result = meetingChanges(snapshot, visible)
assert.equal(result.sections[0].lines.length, 5)
assert.equal(result.sections[1].lines.length, 1)
assert.match(result.sections[1].lines[0], /連動　B/)
assert.deepEqual(Array.from(result.sections[2].lines), ['done'])
assert.doesNotMatch(JSON.stringify(result), /private|legacy/)
const next = meetingChanges({ ...snapshot, through: now + 1000, since: result.checkpoint,
  changes: [...snapshot.changes, { ...change('A'), id: 'same-time', operation_id: 'other' }] }, visible)
assert.equal(next.sections[1].lines.length, 2, '会議中と境界の同時刻の変更を拾う')
assert.equal(next.sections[2].lines.length, 0)
assert.equal(meetingChanges(snapshot, []).sections.flatMap(section => section.lines).length, 0)
assert.notEqual(meetingKey('one', ['A']), meetingKey('two', ['A']))
assert.notEqual(meetingKey('one', ['A']), meetingKey('one', ['B']))
console.log('Plan suggestions and meeting change checks passed')
