const assert = require('node:assert/strict')

module.exports = function checkTaskData(api) {
  const entries = { A: ['2026-10-01', '2026-10-01'], B: ['2026-10-02', '2026-10-02'], C: ['2026-10-02', '2026-10-06'], D: ['2026-10-07', '2026-10-08'], E: ['2026-10-09', '2026-10-09'] }
  const tasks = Object.fromEntries(Object.entries(entries).map(([title, [start_date, due_date]]) => [title, api.createTodo({ title, start_date, due_date })]))
  const edges = [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'], ['D', 'E']]
  const dependencies = edges.map(([a, b], index) => {
    const edge = api.createTodoDependency(tasks[a].id, tasks[b].id)
    api.getDb().prepare('UPDATE TodoDependencies SET created_at=? WHERE id=?').run(`2026-10-01T00:00:0${index}.000Z`, edge.id)
    return edge
  })
  const bar = (name) => { const task = api.getTodoById(tasks[name].id); return [task.start_date, task.due_date] }
  api.updateTodo(tasks.A.id, { due_date: '2026-10-06' })
  assert.deepEqual(bar('C'), ['2026-10-07', '2026-10-11'])
  assert.deepEqual(bar('D'), ['2026-10-12', '2026-10-13'], '全前工程の更新後に合流先を計算する')
  assert.deepEqual(bar('E'), ['2026-10-14', '2026-10-14'])
  const changes = () => api.getTodoChangesByRange('2000-01-01', '2099-12-31')
  const preview = (task, mode, previewStartDate, previewEndDate) => api.buildPreview(
    api.getAllTodos(), api.getAllTodoDependencies(), api.getAllSubTasks(), { targetId: task.id, mode, previewStartDate, previewEndDate }
  )
  const root = api.getTodoChangeHistory(tasks.A.id)[0]
  assert.ok(root.operation_id)
  assert.equal(root.change_reason, 'direct')
  const batch = changes().filter((entry) => entry.operation_id === root.operation_id)
  assert.equal(batch.length, 9, '起点の期限と後続4件の開始日・期限を記録する')
  for (const key of ['B', 'C', 'D', 'E']) {
    const moved = batch.filter((entry) => entry.todo_id === tasks[key].id)
    assert.deepEqual(moved.map((entry) => entry.field).sort(), ['due_date', 'start_date'], '合流先も重複しない')
    assert.ok(moved.every((entry) => entry.change_reason === 'dependency'))
    assert.equal(moved.find((entry) => entry.field === 'due_date').new_value, bar(key)[1])
  }
  api.updateTodoDependency(dependencies[3].id, 2)
  assert.deepEqual(bar('D'), ['2026-10-14', '2026-10-15'])
  assert.deepEqual(bar('E'), ['2026-10-16', '2026-10-16'])
  api.deleteTodoDependency(dependencies[3].id)
  assert.deepEqual(bar('D'), ['2026-10-08', '2026-10-09'])
  assert.deepEqual(bar('E'), ['2026-10-10', '2026-10-10'])
  const dueHistory = api.getTodoChangeHistory(tasks.D.id).filter((entry) => entry.field === 'due_date')
  assert.deepEqual(dueHistory.map((entry) => entry.new_value), ['2026-10-09', '2026-10-15', '2026-10-13', '2026-10-08', '2026-10-04'])
  assert.equal(new Set(dueHistory.map((entry) => entry.operation_id)).size, 5, '依存追加、待機日数の変更と依存解除は別操作')
  assert.ok(dueHistory.every((entry) => entry.change_reason === 'dependency'))
  const untouched = api.createTodo({ title: '無関係なタスク', start_date: '2026-11-01', due_date: '2026-11-02' })
  api.updateTodo(tasks.A.id, { due_date: '2026-10-10' })
  assert.equal(api.getTodoById(untouched.id).due_date, '2026-11-02')

  const origin = api.createTodo({ title: '変更を予告', start_date: '2026-12-01', due_date: '2026-12-04' })
  const next = api.createTodo({ title: '後続', start_date: '2026-12-05', due_date: '2026-12-06' })
  const item = api.createSubTask(origin.id, { title: '親と移動', start_date: '2026-12-02', due_date: '2026-12-04' })
  const link = api.createTodoDependency(origin.id, next.id, 1)
  const blocked = preview(origin, 'resizeEnd', '2026-12-01', '2026-12-02')
  assert.equal(blocked.tasks.size, 0, '子の期限より短くしない')
  const stale = preview(origin, 'move', '2026-12-02', '2026-12-05')
  api.updateTodoDependency(link.id, 2)
  assert.throws(() => api.updateTodo(origin.id, stale.update), /予告/, '予告後の同時編集を上書きしない')
  assert.equal(api.getTodoById(origin.id).due_date, '2026-12-04')
  const confirmed = preview(origin, 'move', '2026-12-02', '2026-12-05')
  assert.equal(confirmed.tasks.get(next.id).after.start_date, '2026-12-08')
  assert.equal(confirmed.children.get(item.id).after.due_date, '2026-12-05')
  api.getDb().exec(`CREATE TEMP TRIGGER fail_child_move BEFORE UPDATE OF due_date ON SubTasks WHEN NEW.id = '${item.id}' BEGIN SELECT RAISE(ABORT, 'move failure'); END`)
  try {
    assert.throws(() => api.updateTodo(origin.id, confirmed.update), /move failure/)
    assert.equal(api.getTodoById(origin.id).due_date, '2026-12-04')
    assert.equal(api.getTodoById(next.id).start_date, '2026-12-07')
    assert.equal(api.getTodoChangeHistory(origin.id).length, 0)
  } finally { api.getDb().exec('DROP TRIGGER fail_child_move') }
  api.updateTodo(origin.id, confirmed.update)
  for (const [id, change] of confirmed.tasks) {
    assert.equal(api.getTodoById(id).due_date, change.after.due_date)
    assert.equal(api.getTodoById(id).start_date, change.after.start_date)
  }
  assert.equal(api.getSubTasksByTodo(origin.id)[0].due_date, '2026-12-05')
  const moved = changes().filter(entry => entry.operation_id === api.getTodoChangeHistory(origin.id)[0].operation_id)
  assert.equal(moved.length, 5, '親・後続・子の履歴は同じ操作')
  api.updateTodo(origin.id, confirmed.undo)
  assert.equal(api.getTodoById(origin.id).due_date, '2026-12-04')
  assert.equal(api.getTodoById(next.id).start_date, '2026-12-07')
  assert.equal(api.getSubTasksByTodo(origin.id)[0].due_date, '2026-12-04')
  assert.throws(() => api.updateTodo(origin.id, confirmed.undo), /予告/, '古い取り消しは実行しない')

  // Vary branching, merge depth and insertion order against an independent date oracle.
  const date = (offset) => new Date(Date.UTC(2026, 9, 1 + offset)).toISOString().slice(0, 10)
  let seed = 9731
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  for (let trial = 0; trial < 12; trial++) {
    const spans = Array.from({ length: 7 }, () => Math.floor(random() * 4))
    const graph = spans.map((span, index) => api.createTodo({ title: `DAG ${trial}/${index}`, start_date: date(0), due_date: date(span) }))
    const links = []
    for (let from = 0; from < graph.length; from++) for (let to = from + 1; to < graph.length; to++) {
      if (random() < 0.4 || to === from + 1) links.push({ from, to, lag: Math.floor(random() * 3) })
    }
    // Random insertion order must not affect the final schedule.
    for (let index = links.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1)); [links[index], links[other]] = [links[other], links[index]]
    }
    for (const edge of links) api.createTodoDependency(graph[edge.from].id, graph[edge.to].id, edge.lag)
    spans[0] += 9
    api.updateTodo(graph[0].id, { due_date: date(spans[0]) })
    const ends = []
    for (let index = 0; index < graph.length; index++) {
      const predecessors = links.filter((edge) => edge.to === index)
      const start = predecessors.length ? Math.max(...predecessors.map((edge) => ends[edge.from] + edge.lag + 1)) : 0
      ends[index] = start + spans[index]
      const actual = api.getTodoById(graph[index].id)
      assert.deepEqual([actual.start_date, actual.due_date], [date(start), date(ends[index])], `DAG ${trial} task ${index}`)
    }
  }

  const shared = api.createTodo({ title: '編集前', status: 'active', priority: 3 })
  api.updateTodo(shared.id, { status: 'on_hold', priority: 1 })
  const titleOnly = api.updateTodo(shared.id, { title: 'タイトルだけ変更', expected_values: { title: '編集前' } })
  assert.equal(titleOnly.status, 'on_hold')
  assert.equal(titleOnly.priority, 1)
  api.updateTodo(shared.id, { title: '別の画面のタイトル' })
  assert.throws(() => api.updateTodo(shared.id, {
    title: '古い画面のタイトル', priority: 5, expected_values: { title: 'タイトルだけ変更', priority: 1 }
  }), /変更されています/)
  assert.equal(api.getTodoById(shared.id).title, '別の画面のタイトル')
  assert.equal(api.getTodoById(shared.id).priority, 1, '競合時はほかの変更も確定させない')
  assert.throws(() => api.updateTodo(shared.id, { title: '不正', expected_values: { unknown: 1 } }), /不正/)
  assert.throws(() => api.updateTodo('missing', { title: '存在しない' }), /見つかりません/)

  const child = api.createSubTask(shared.id, { title: '元の子', progress: 0 })
  api.updateSubTask(child.id, { progress: 30 })
  const renamed = api.updateSubTask(child.id, { title: '子の名前だけ', expected_values: { title: '元の子' } })
  assert.equal(renamed.progress, 30)
  assert.throws(() => api.updateSubTask(child.id, {
    title: '競合時の名前', progress: 100, done: true, expected_values: { title: '子の名前だけ', progress: 0, done: false }
  }), /変更されています/)
  assert.equal(api.getSubTasksByTodo(shared.id)[0].title, '子の名前だけ')
  const completed = api.updateSubTask(child.id, { done: true, expected_values: { done: false } })
  assert.equal(completed.done, 1, 'SQLiteの完了フラグとbooleanを比較できる')
  assert.throws(() => api.updateSubTask('missing', { title: '存在しない' }), /見つかりません/)

  const parent = api.createTodo({ title: '親期限更新失敗', due_date: '2026-10-01' })
  const rollbackChild = api.createSubTask(parent.id, { title: '期限を延長する子' })
  api.getDb().exec(`CREATE TEMP TRIGGER fail_parent_due BEFORE UPDATE OF due_date ON Todos WHEN NEW.id = '${parent.id}' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`)
  try {
    assert.throws(() => api.updateSubTask(rollbackChild.id, { title: '失敗する更新', due_date: '2026-10-31' }), /fixture failure/)
    assert.equal(api.getSubTasksByTodo(parent.id)[0].title, '期限を延長する子')
    assert.equal(api.getSubTasksByTodo(parent.id)[0].due_date, null, '親更新が失敗したら子の更新も取り消す')
    assert.throws(() => api.createSubTask(parent.id, { title: '失敗する追加', due_date: '2026-10-31' }), /fixture failure/)
    assert.equal(api.getSubTasksByTodo(parent.id).length, 1)
  } finally { api.getDb().exec('DROP TRIGGER fail_parent_due') }
  assert.equal(changes().some((entry) => entry.subtask_id === rollbackChild.id), false, '失敗した変更の履歴も残さない')
  api.updateSubTask(rollbackChild.id, { due_date: '2026-10-31' })
  const extension = api.getTodoChangeHistory(parent.id)[0]
  assert.equal(extension.change_reason, 'subtask')
  assert.equal(changes().find((entry) => entry.subtask_id === rollbackChild.id).operation_id, extension.operation_id)

  const toDelete = api.createTodo({ title: '削除途中の失敗', status: 'active' })
  const deletingChild = api.createSubTask(toDelete.id, { title: '残す子' })
  api.startTimer(toDelete.id)
  api.stopTimer()
  api.getDb().exec(`CREATE TEMP TRIGGER fail_parent_delete BEFORE DELETE ON Todos WHEN OLD.id = '${toDelete.id}' BEGIN SELECT RAISE(ABORT, 'fixture delete failure'); END`)
  try {
    assert.throws(() => api.deleteTodo(toDelete.id), /fixture delete failure/)
    assert.equal(api.getSubTasksByTodo(toDelete.id)[0].id, deletingChild.id)
    assert.equal(api.getWorkLogsByTodo(toDelete.id).length, 1, '親削除失敗時にログを失わない')
  } finally { api.getDb().exec('DROP TRIGGER fail_parent_delete') }
  api.deleteTodo(toDelete.id)
  assert.equal(api.getAllTodos().some((item) => item.id === toDelete.id), false)

  const timed = api.createTodo({ title: '停止の一括保存' })
  api.startTimer(timed.id)
  api.getDb().exec("CREATE TEMP TRIGGER fail_timer_delete BEFORE DELETE ON RunningState BEGIN SELECT RAISE(ABORT, 'fixture timer failure'); END")
  try {
    assert.throws(() => api.stopTimer(), /fixture timer failure/)
    assert.equal(api.getWorkLogsByTodo(timed.id).length, 0, '停止失敗時はログだけ確定しない')
    assert.equal(api.getDb().prepare('SELECT todo_id FROM RunningState').get().todo_id, timed.id)
  } finally { api.getDb().exec('DROP TRIGGER fail_timer_delete') }
  api.stopTimer()
  assert.equal(api.getWorkLogsByTodo(timed.id).length, 1, '停止の再試行でもログは1件')

  // タスク詳細の変更履歴: このタスクの変更だけを新しい順に返す。説明・メモは本文を返さない。件数と続きを指定できる
  const historyTask = api.createTodo({ title: '履歴を見るタスク', start_date: '2026-10-01', due_date: '2026-10-02' })
  const otherTask = api.createTodo({ title: 'ほかのタスク' })
  api.updateTodo(historyTask.id, { due_date: '2026-10-05' })
  api.updateTodo(otherTask.id, { title: 'ほかのタスク（変更）' })
  api.updateTodo(historyTask.id, { title: '履歴を見るタスク（改名）' })
  api.updateTodo(historyTask.id, { memo: '長い本文は返さない' })
  const history = api.getTodoChangeHistory(historyTask.id, { limit: 10 })
  assert.deepEqual(history.map((entry) => entry.field), ['memo', 'title', 'due_date'], '新しい順・このタスクの変更だけ')
  assert.deepEqual([history[2].old_value, history[2].new_value], ['2026-10-02', '2026-10-05'])
  assert.deepEqual([history[0].old_value, history[0].new_value], [null, null], 'メモの本文は返さない')
  assert.deepEqual(api.getTodoChangeHistory(historyTask.id, { limit: 1, offset: 1 }).map((entry) => entry.field), ['title'], '続きを取れる')

  // 進捗を 0% より上にしたら、未着手のタスクは進行中になる（100% で完了になるのと同じく自動で）
  const notStarted = api.createTodo({ title: '進め始めるタスク' })
  assert.equal(notStarted.status, 'not_started')
  assert.equal(api.updateTodo(notStarted.id, { progress: 0 }).status, 'not_started', '0% のままなら未着手')
  assert.equal(api.updateTodo(notStarted.id, { progress: 40 }).status, 'active', '0% より上で進行中')
  assert.equal(api.getTodoChangeHistory(notStarted.id, { limit: 5 }).some((entry) => entry.field === 'status' && entry.new_value === 'active'), true, '状態の変化も履歴に残る')
  const held = api.createTodo({ title: '保留中のタスク', status: 'on_hold' })
  assert.equal(api.updateTodo(held.id, { progress: 30 }).status, 'on_hold', '保留中は変えない')
  const explicit = api.createTodo({ title: '状態を指定するタスク' })
  assert.equal(api.updateTodo(explicit.id, { progress: 30, status: 'not_started' }).status, 'not_started', '状態を指定したらそれに従う')

  checkGanttUndo(api)
}

function checkGanttUndo(api) {
  // ガントの「1つ戻る」は、親子・後続と待機日数をまとめて照合してから書き込む。
  const ops = {
    access() {}, create: api.createTodoDependency, lag: api.updateTodoDependency, remove: api.deleteTodoDependency,
    task: api.updateTodo, child: api.updateSubTask
  }
  const edit = (action, owner = 'actor') => api.changeGantt(api.getDb(), owner, action, ops)
  const undo = (id, owner) => edit({kind:'undo',id}, owner)
  const first = api.createTodo({title:'先行検査', start_date:'2027-01-01', due_date:'2027-01-03'})
  const next = api.createTodo({title:'後続検査', start_date:'2027-01-07', due_date:'2027-01-08'})
  const kid = api.createSubTask(first.id, { title:'子検査',start_date:'2027-01-01',due_date:'2027-01-03' })
  const move = () => api.moveGanttChild(api.getDb(), 'actor', kid.id, () => api.updateSubTask(kid.id, {
    due_date:'2027-01-06', expected_values:{due_date:'2027-01-03'}
  })).gantt_undo_id
  const createId = edit({kind:'create',from:first.id,to:next.id,lag:0})
  assert.equal(api.getTodoById(next.id).due_date,'2027-01-05')
  undo(createId)
  assert.equal(api.getTodoById(next.id).due_date,'2027-01-08')
  const link = api.createTodoDependency(first.id,next.id,0)
  const key = move()
  assert.throws(()=>undo(key,'another'), /元に戻せません/)
  api.updateTodo(next.id,{title:'名前の変更は保持'})
  undo(key)
  assert.equal(api.getTodoById(first.id).due_date,'2027-01-03')
  assert.equal(api.getTodoById(next.id).title,'名前の変更は保持')
  assert.equal(api.getTodoById(next.id).due_date,'2027-01-05')
  const secondKey = move()
  api.updateTodo(next.id,{due_date:'2027-01-20'})
  assert.throws(()=>undo(secondKey),/日程または依存関係/)
  assert.equal(api.getAllSubTasks().find(s=>s.id===kid.id).due_date,'2027-01-06')
  assert.equal(api.getTodoById(first.id).due_date,'2027-01-06')
  assert.equal(api.getTodoById(next.id).due_date,'2027-01-20')
  const lag = edit({kind:'lag',id:link.id,previous:0,lag:2})
  api.updateTodo(next.id,{due_date:'2027-02-03'})
  assert.throws(()=>undo(lag),/日程または依存関係/)
  assert.equal(api.getAllTodoDependencies().find(row=>row.id===link.id).lag_days,2)
  assert.equal(api.getTodoById(next.id).due_date,'2027-02-03')
  const remove = edit({kind:'remove',id:link.id,previous:2})
  undo(remove)
  assert.equal(api.getAllTodoDependencies().find(row=>row.successor_todo_id===next.id).lag_days,2)

  // 一括変更は、後続とサブタスクまで元の日程に戻せる
  const batch = (request) => api.batchTodos(request, null, () => {})
  const dates = () => JSON.stringify([first, next].map(({ id }) => { const row = api.getTodoById(id); return [row.start_date, row.due_date] })
    .concat(api.getAllSubTasks().filter(row => row.id === kid.id).map(row => [row.start_date, row.due_date])))
  const before = dates()
  const shift = { kind: 'shift', ids: [first.id], days: 4, business: false }
  const saved = batch({ ...shift, expected: batch(shift).signature })
  assert.notEqual(dates(), before)
  assert.equal(batch({ undo: saved.undo_id }).skipped, 0)
  assert.equal(dates(), before)
}
