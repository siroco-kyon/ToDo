// 計画の左の一覧の組み立てと、予定の並び、残り時間の計算
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')
function load(name) {
  const code = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', name + '.ts')],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const module = { exports: {} }
  new Function('module', 'exports', code)(module, module.exports)
  return module.exports
}
const { buildPlanAgenda } = load('planAgenda')
const today = '2026-12-14'
const make = (id, data) => ({ id, title: id, status: 'active', priority: 3, assignee_id: 'me', co_assignees: [], list_mode: 0,
  start_date: null, due_date: null, updated_at: today + 'T09:00:00', ...data })
const plan = (id, data) => ({ id: 'plan-' + id, todo_id: id, scheduled_start: null, estimated_minutes: null, ...data })
const ids = (rows) => rows.map((row) => row.todo.id)
const todos = [
  make('late', { due_date: '2026-12-11' }),
  make('later-than-late', { due_date: '2026-12-13' }),
  make('blocked', { due_date: '2026-12-12' }),
  make('due', { due_date: today }),
  make('due-high', { due_date: today, priority: 5 }),
  make('soon', { due_date: '2026-12-16' }),
  make('stale', { updated_at: '2026-12-01T09:00:00' }),
  make('waits', { due_date: '2026-12-30' }),
  make('sub', { assignee_id: 'other', co_assignees: [{ user_id: 'me' }], due_date: '2026-12-15' }),
  make('other', { assignee_id: 'other', due_date: '2026-12-10' }),
  make('nobody', { assignee_id: null, due_date: '2026-12-10' }),
  make('planned', { due_date: '2026-12-10' }),
  make('friday', { due_date: '2026-12-11' }),
  make('friday-other', { assignee_id: 'other' }),
  make('friday-done', { status: 'done' }),
  make('hold', { status: 'on_hold', due_date: '2026-12-01' }),
  make('list', { list_mode: 1, priority: 5 }),
  make('prior', { assignee_id: 'other' })
]
const edges = [
  { predecessor_todo_id: 'prior', successor_todo_id: 'blocked', lag_days: 0 },
  { predecessor_todo_id: 'prior', successor_todo_id: 'waits', lag_days: 0 }
]
const input = { date: today, today, todos, userId: 'me', edges, planItems: [plan('planned')], listedIds: new Set(['list']),
  previousItems: [plan('friday'), plan('friday', { id: 'again' }), plan('friday-done'), plan('friday-other'), plan('planned'), plan('gone')] }
const agenda = buildPlanAgenda(input)
assert.deepEqual(ids(agenda.leftovers), ['friday', 'friday-other'], '前回の残りは1回ずつ。終わったものと、もう予定に入れたものは出さない')
assert.deepEqual(ids(agenda.overdue), ['late', 'blocked', 'later-than-late'], '期限の古い順。先行を待つものも期限超過に出す')
assert.equal(agenda.overdue[1].note, '先行の完了待ち')
assert.equal(agenda.overdue[1].predecessor.id, 'prior')
assert.equal(agenda.overdue[0].note, '', '見出しと同じことは添えない')
assert.deepEqual(ids(agenda.dueOnDate), ['due-high', 'due'])
assert.deepEqual(ids(agenda.candidates), ['sub', 'soon', 'stale'], '自分が担当・サブ担当のものだけを、期限の近い順に。「今日のToDo」に項目が出ている ToDoリストは重ねて出さない')
// 今日やる項目がない ToDoリストは、ほかのタスクと同じ条件で候補に出す
assert.ok(ids(buildPlanAgenda({ ...input, listedIds: new Set() }).candidates).includes('list'))
assert.deepEqual(agenda.candidates.map((row) => row.note), ['進行中', '進行中', '進行中・しばらく更新なし'])
// 計測中 → 今日足した・今日始まる → 進行中（期限順）→ ほかの候補。先行待ちと開始前には一言も付けず、上にも出さない
const states = buildPlanAgenda({ ...input, planItems: [], previousItems: [], runningTodoId: 'running', todos: [
  make('due-soon', { status: 'not_started', due_date: '2026-12-15' }),
  make('active-late', { due_date: '2027-01-20' }), make('active-soon', { due_date: '2026-12-20' }), make('active', {}),
  make('running', { due_date: '2027-02-01' }),
  make('added', { status: 'not_started', created_at: today + 'T08:00:00' }),
  make('starts', { status: 'not_started', start_date: today, due_date: '2026-12-31', created_at: '2026-12-01T08:00:00' }),
  make('idle', { status: 'not_started' }), make('future', { start_date: '2026-12-20', created_at: today + 'T08:00:00' }),
  make('waits'), make('running-list', { list_mode: 1 }),
  // 開始日を過ぎた未着手は、進行中と期限の近いもののあとに出す。先行待ちと保留は出さない
  make('late-start', { status: 'not_started', start_date: '2026-12-11', due_date: '2026-12-25', created_at: '2026-12-01T08:00:00' }),
  make('late-high', { status: 'not_started', start_date: '2026-12-10', priority: 5 }), make('late-soon', { status: 'not_started', start_date: '2026-12-10', due_date: '2026-12-16' }),
  make('late-hold', { status: 'on_hold', start_date: '2026-12-10' }), make('high', { status: 'not_started', priority: 5 })
] })
assert.deepEqual(states.candidates.map((row) => [row.todo.id, row.note]), [
  ['running', '計測中'], ['starts', '今日から'], ['added', '今日追加'],
  ['active-soon', '進行中'], ['active-late', '進行中'], ['active', '進行中'], ['due-soon', ''], ['late-soon', '開始日を過ぎた'],
  ['late-start', '開始日を過ぎた'], ['late-high', '開始日を過ぎた・優先度が高い'], ['high', '優先度が高い']
])
assert.deepEqual(ids(states.waiting).sort(), ['future', 'waits'])
assert.deepEqual(ids(agenda.waiting), ['waits'])
assert.deepEqual(ids(buildPlanAgenda({ ...input, listedIds: new Set(['list', 'waits']) }).waiting), [], 'まだ始められないものにも重ねて出さない')
const everything = [agenda.leftovers, agenda.overdue, agenda.dueOnDate, agenda.candidates, agenda.waiting].flatMap(ids)
assert.equal(new Set(everything).size, everything.length, '同じタスクは1回だけ')
assert.ok(!everything.some((id) => ['planned', 'other', 'nobody', 'hold'].includes(id)))

// 同じ期限の中は優先度の高い順
assert.deepEqual(ids(buildPlanAgenda({ ...input, previousItems: [], planItems: [], todos: [
  make('low', { due_date: '2026-12-11', priority: 1 }), make('high', { due_date: '2026-12-11', priority: 5 }), make('older', { due_date: '2026-12-10' })
] }).overdue), ['older', 'high', 'low'])

// 個人用は担当で絞らない。利用者が分かるまでは、前回の残りのほかは出さない
assert.ok(ids(buildPlanAgenda({ ...input, userId: null }).overdue).includes('nobody'))
assert.deepEqual(ids(buildPlanAgenda({ ...input, userId: undefined }).overdue), [])
// 依存関係が読めないあいだは、期限のものだけを出す
const unknown = buildPlanAgenda({ ...input, edges: null })
assert.deepEqual([ids(unknown.candidates), ids(unknown.waiting)], [[], []])
assert.deepEqual(ids(unknown.overdue), ['late', 'blocked', 'later-than-late'])
// 別の日を開いたとき: 期限はその日を基準に、ToDoリストは候補にも出す
const tomorrow = buildPlanAgenda({ ...input, date: '2026-12-15', previousItems: [], listedIds: new Set() })
assert.deepEqual(ids(tomorrow.dueOnDate), ['sub'])
assert.ok(ids(tomorrow.overdue).includes('due') && ids(tomorrow.candidates).includes('list'))

// 続けて2つ操作したあと、どちらの「元に戻す」から押しても、時刻なしの予定は元の並びに戻る
const { rememberOrder, restoreOrder, sortByTime } = load('planOrder')
function planDay(names) {
  let items = names.map((id, index) => ({ id, scheduled_start: null, lane: 0, sort_order: index }))
  let known = []
  const order = () => sortByTime(items).map((item) => item.id)
  const reorder = (ids) => { items = items.map((item) => ({ ...item, sort_order: ids.indexOf(item.id) })) }
  const change = (id, data) => { items = items.map((item) => item.id === id ? { ...item, ...data } : item) }
  const remember = () => { known = rememberOrder(known, items) }
  const append = (id, start = null) => { items = [...items, { id, scheduled_start: start, lane: 0, sort_order: Math.max(-1, ...items.map((item) => item.sort_order)) + 1 }] }
  const putBack = (id) => reorder(restoreOrder(items, known, id))
  return {
    order,
    add: (id) => { append(id); return () => { items = items.filter((item) => item.id !== id) } },
    // 外して戻した予定は、新しい id になる
    remove: (id) => {
      const start = items.find((item) => item.id === id).scheduled_start
      remember()
      items = items.filter((item) => item.id !== id)
      return () => { append(id + "'", start); known = known.map((other) => other === id ? id + "'" : other); putBack(id + "'") }
    },
    place: (id, start) => {
      remember()
      change(id, { scheduled_start: start })
      reorder(order())
      return () => { change(id, { scheduled_start: null }); putBack(id) }
    }
  }
}
const five = ['A', 'B', 'C', 'D', 'E']
for (const [name, first, second] of [
  ['2件を外す', (day) => day.remove('B'), (day) => day.remove('C')],
  ['離れた2件を外す', (day) => day.remove('E'), (day) => day.remove('A')],
  ['2件に時刻を決める', (day) => day.place('C', '09:00'), (day) => day.place('B', '10:00')],
  ['外してから時刻を決める', (day) => day.remove('A'), (day) => day.place('B', '10:00')],
  ['時刻を決めてから外す', (day) => day.place('D', '10:00'), (day) => day.remove('E')],
  ['外してから入れる', (day) => day.remove('B'), (day) => day.add('F')]
]) {
  for (const reversed of [false, true]) {
    const day = planDay(five)
    const undos = [first(day), second(day)]
    for (const undo of reversed ? undos.reverse() : undos) undo()
    assert.deepEqual(day.order().map((id) => id.replace("'", '')), five, `${name}（${reversed ? '後の操作' : '先の操作'}から戻す）`)
  }
}
// 覚えたあとで増えた予定は動かさない。時刻のある予定は時刻の順
assert.deepEqual(restoreOrder([
  { id: 'later', scheduled_start: '13:00', lane: 0, sort_order: 0 }, { id: 'early', scheduled_start: '09:00', lane: 0, sort_order: 5 },
  { id: 'new', scheduled_start: null, lane: 0, sort_order: 1 }, { id: 'A', scheduled_start: null, lane: 0, sort_order: 2 }, { id: 'B', scheduled_start: null, lane: 0, sort_order: 3 }
], ['B', 'A'], 'B'), ['early', 'later', 'B', 'new', 'A'])

const { DEFAULT_WORK_HOURS, parseWorkHours, workMinutesLeft, planLoad } = load('workHours')
const at = (clock) => new Date(`2026-12-14T${clock}:00`)
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, today, at('07:30')), 480, '始まる前は1日分')
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, today, at('10:00')), 420)
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, today, at('12:30')), 300, '昼休みの残りは除く')
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, today, at('17:15')), 45)
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, today, at('18:00')), null, '終わりを過ぎたら出さない')
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, '2026-12-15', at('17:00')), 480)
assert.equal(workMinutesLeft(DEFAULT_WORK_HOURS, '2026-12-11', at('10:00')), null)
assert.equal(workMinutesLeft({ from: '08:30', to: '17:30', breakFrom: '12:00', breakTo: '12:00' }, '2026-12-15', at('10:00')), 540, '昼休みなし')
const morning = { from: '09:00', to: '12:30', breakFrom: '12:00', breakTo: '13:00' }
assert.equal(workMinutesLeft(morning, '2026-12-15', at('10:00')), 180, '昼休みが勤務の終わりをまたぐときは、重なる分だけ除く')
assert.equal(workMinutesLeft(morning, today, at('12:10')), 0, '昼休みのまま勤務が終わる')
assert.deepEqual(planLoad([{ done: false, minutes: 60 }, { done: true, minutes: 90 }, { done: false, minutes: null }]), { minutes: 60, unestimated: 1 })
for (const raw of [null, '', '{', '{"from":"18:00","to":"09:00","breakFrom":"12:00","breakTo":"13:00"}', '{"from":"9:00","to":"18:00"}']) {
  assert.deepEqual(parseWorkHours(raw), DEFAULT_WORK_HOURS)
}
assert.equal(parseWorkHours('{"from":"08:30","to":"17:30","breakFrom":"12:00","breakTo":"12:45","x":1}').breakTo, '12:45')

// 見積もりの横の「実際」。同じタスクの計測は足し、計測中の分も入れる。日をまたいだ計測は、始めた日にだけ数える
const { actualSeconds, actualByItem } = load('planActual')
const logs = [{ todo_id: 'a', duration_seconds: 600 }, { todo_id: 'b', duration_seconds: 0 }, { todo_id: 'a', duration_seconds: 300 }]
const started = new Date(`${today}T10:00:00`)
const running = { todoId: 'a', startTime: started.toISOString() }
const actual = (work, date) => [...actualSeconds(logs, work, date, started.getTime() + 120_500)]
assert.deepEqual(actual(null, today), [['a', 900]], '計測していないタスクは入れない')
assert.deepEqual(actual(running, today), [['a', 1020]])
assert.deepEqual(actual({ ...running, todoId: 'c' }, today), [['a', 900], ['c', 120]])
assert.deepEqual(actual(running, '2026-12-15'), [['a', 900]])
assert.deepEqual([...actualByItem([{ id: '1', todo_id: 'a' }, { id: '2', todo_id: 'b' }, { id: '3', todo_id: 'a' }], new Map([['a', 900], ['z', 60]]))], [['1', 900]], '2回予定に入れたタスクは、先の行にだけ出す')

console.log('Plan agenda checks passed.')
