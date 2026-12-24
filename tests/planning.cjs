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

// Ctrl+K の「最近開いたタスク」: 新しい順、重複なし、10件まで。壊れた値は空にする
const { parseRecentTasks, pushRecentTask, recentTasksKey } = load('recentTasks')
assert.deepEqual(Array.from(pushRecentTask(['a', 'b', 'c'], 'c')), ['c', 'a', 'b'])
assert.equal(pushRecentTask(Array.from({ length: 10 }, (_, i) => String(i)), 'new').length, 10)
assert.deepEqual(Array.from(parseRecentTasks('{')), [])
assert.deepEqual(Array.from(parseRecentTasks('["a",1,"b"]')), ['a', 'b'])
assert.notEqual(recentTasksKey('one'), recentTasksKey(null))

// 以前の既定のフォントは今の既定に読み替え、自分で選んだフォントは変えない。最初の描画で使う index.html も同じ値
const { FONT_FAMILY_DEFAULT, FONT_PRESETS, resolveFontFamily } = load('fontSettings')
assert.equal(resolveFontFamily("-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"), FONT_FAMILY_DEFAULT)
assert.equal(resolveFontFamily(null), FONT_FAMILY_DEFAULT)
for (const preset of FONT_PRESETS) assert.equal(resolveFontFamily(preset.value), preset.value)
for (const file of ['../src/renderer/index.html', '../web/index.html']) {
  assert.ok(require('node:fs').readFileSync(path.join(__dirname, file), 'utf8').includes(`--font-family: ${FONT_FAMILY_DEFAULT};`), file)
}

// 計画の繰り越しは、直前に予定のあった日から。月曜なら金曜、14日より前は見ない
const { findPreviousPlannedDay } = load('planCarryOver')
const previousDayOf = async (from, planned) => {
  const asked = []
  const found = await findPreviousPlannedDay(from, async (key) => { asked.push(key); return planned.includes(key) ? [key] : [] })
  return { day: found && found.dateKey, asked: asked.length }
}
void (async () => {
  assert.deepEqual(await previousDayOf('2026-12-21', ['2026-12-18', '2026-12-17']), { day: '2026-12-18', asked: 3 })
  assert.deepEqual(await previousDayOf('2026-12-22', ['2026-12-21', '2026-12-18']), { day: '2026-12-21', asked: 1 })
  assert.deepEqual(await previousDayOf('2027-01-08', ['2026-12-25']), { day: '2026-12-25', asked: 14 })
  assert.deepEqual(await previousDayOf('2027-01-09', ['2026-12-25']), { day: null, asked: 14 })
  console.log('Plan suggestions, meeting changes, recent tasks, font default and carry-over checks passed')
})().catch((error) => { console.error(error); process.exit(1) })
