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
  const undoId = api.updateTodo(origin.id, confirmed.update).gantt_undo_id
  for (const [id, change] of confirmed.tasks) {
    assert.equal(api.getTodoById(id).due_date, change.after.due_date)
    assert.equal(api.getTodoById(id).start_date, change.after.start_date)
  }
  assert.equal(api.getSubTasksByTodo(origin.id)[0].due_date, '2026-12-05')
  const moved = changes().filter(entry => entry.operation_id === api.getTodoChangeHistory(origin.id)[0].operation_id)
  assert.equal(moved.length, 5, '親・後続・子の履歴は同じ操作')
  undoSchedule(api, undoId)
  assert.equal(api.getTodoById(origin.id).due_date, '2026-12-04')
  assert.equal(api.getTodoById(next.id).start_date, '2026-12-07')
  assert.equal(api.getSubTasksByTodo(origin.id)[0].due_date, '2026-12-04')
  assert.throws(() => undoSchedule(api, undoId), /元に戻せません/, '同じ取り消しは2度実行しない')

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
  checkScheduleUndo(api)
  checkCompletionUndo(api)
  checkFollowerChildren(api)
  checkStartOnlyEdit(api)
  checkReopen(api)
  checkArchive(api)
  checkUndatedBatch(api)
  checkSubTaskRestore(api)
  checkInputs(api)
}

const ganttOps = (api) => ({
  access() {}, create: api.createTodoDependency, lag: api.updateTodoDependency, remove: api.deleteTodoDependency,
  child: api.updateSubTask, restore: (impact) => api.restoreSchedule(impact, null)
})
// タスクの日程の控えは、保存した人のもの（個人用は 'local'、利用者を渡さない試験では空）
const undoSchedule = (api, id) => api.changeGantt(api.getDb(), api.scheduleOwner, { kind: 'undo', id }, ganttOps(api))

function checkScheduleUndo(api) {
  const span = (id) => { const row = api.getTodoById(id); return [row.start_date, row.due_date] }
  const child = (id) => { const row = api.getAllSubTasks().find((item) => item.id === id); return [row.start_date, row.due_date] }
  const resize = (task, due) => {
    const plan = api.buildPreview(api.getAllTodos(), api.getAllTodoDependencies(), api.getAllSubTasks(),
      { targetId: task.id, mode: 'resizeEnd', previewStartDate: api.getTodoById(task.id).start_date, previewEndDate: due })
    return api.updateTodo(task.id, plan.update).gantt_undo_id
  }
  const linked = (title, dates) => {
    const first = api.createTodo({ title: title + '先行', start_date: '2027-03-01', due_date: '2027-03-10' })
    const next = api.createTodo({ title: title + '後続', ...dates })
    api.createTodoDependency(first.id, next.id, 0)
    return { first, next }
  }

  // 後続に期限付きのサブタスクがあっても、先行を早めると後続は子ごと動き、期間は変わらない。元にも戻る
  const { first, next } = linked('短縮', { start_date: '2027-03-11', due_date: '2027-03-15' })
  const kid = api.createSubTask(next.id, { title: '子', due_date: '2027-03-15' })
  const early = resize(first, '2027-03-08')
  assert.deepEqual([span(next.id), child(kid.id)], [['2027-03-09', '2027-03-13'], [null, '2027-03-13']])
  undoSchedule(api, early)
  assert.deepEqual([span(first.id), span(next.id), child(kid.id)], [['2027-03-01', '2027-03-10'], ['2027-03-11', '2027-03-15'], [null, '2027-03-15']])

  // 詳細・報告のように日付だけを送ったときも、同じ控えで戻せる
  const typed = api.updateTodo(first.id, { due_date: '2027-03-08' }).gantt_undo_id
  assert.deepEqual([span(next.id), child(kid.id)], [['2027-03-09', '2027-03-13'], [null, '2027-03-13']])
  undoSchedule(api, typed)
  assert.deepEqual([span(first.id), span(next.id)], [['2027-03-01', '2027-03-10'], ['2027-03-11', '2027-03-15']])

  // 開始日だけの後続に、付け足した期限も消える
  const open = linked('期限なし', { start_date: '2027-03-11' })
  assert.deepEqual(span(open.next.id), ['2027-03-11', null])
  const moved = resize(open.first, '2027-03-12')
  assert.equal(span(open.next.id)[0], '2027-03-13')
  undoSchedule(api, moved)
  assert.deepEqual(span(open.next.id), ['2027-03-11', null])

  // 名前や進捗を変えていても戻せる。日程・依存関係を変えていたら、何も変えずに断る
  const kept = resize(first, '2027-03-08')
  api.updateTodo(next.id, { title: '名前を変えた後続', progress: 20 })
  undoSchedule(api, kept)
  assert.deepEqual(span(next.id), ['2027-03-11', '2027-03-15'])
  const stale = resize(first, '2027-03-08')
  api.updateTodo(next.id, { due_date: '2027-03-20' })
  assert.throws(() => undoSchedule(api, stale), /元に戻せません/)
  assert.deepEqual([span(first.id), span(next.id)], [['2027-03-01', '2027-03-08'], ['2027-03-09', '2027-03-20']])
  const grown = resize(first, '2027-03-07')
  api.createTodoDependency(first.id, api.createTodo({ title: 'あとからつないだ', start_date: '2027-04-01', due_date: '2027-04-02' }).id, 0)
  assert.throws(() => undoSchedule(api, grown), /元に戻せません/, '戻すと、あとからつないだ後続だけが残る')

  // 一括変更: 先行より前に終わっていた後続も、元の日付に戻る
  const ended = linked('完了済み', { start_date: '2027-03-11', due_date: '2027-03-12' })
  api.updateTodo(ended.next.id, { status: 'done' })
  api.updateTodo(ended.first.id, { due_date: '2027-03-20' })
  assert.deepEqual(span(ended.next.id), ['2027-03-11', '2027-03-12'], '完了した後続は動かない')
  const batch = (request) => api.batchTodos(request, null, () => {})
  const shift = { kind: 'shift', ids: [ended.first.id, ended.next.id], days: 1, business: false }
  const commit = () => batch({ ...shift, expected: batch(shift).signature }).undo_id
  assert.equal(batch({ undo: commit() }).skipped, 0)
  assert.deepEqual([span(ended.first.id), span(ended.next.id)], [['2027-03-01', '2027-03-20'], ['2027-03-11', '2027-03-12']])
  const partly = commit()
  api.updateTodo(ended.first.id, { due_date: '2027-03-25' })
  assert.equal(batch({ undo: partly }).skipped, 1, 'あとから変わった分だけを残す')
  assert.deepEqual([span(ended.first.id)[1], span(ended.next.id)], ['2027-03-25', ['2027-03-11', '2027-03-12']])
}

function checkCompletionUndo(api) {
  // 完了を取り消して次回分を片付けたあと、もう一度完了にしたら次回分を作る（繰り返しが止まらない）
  const weekly = api.createTodo({ title: '取り消す繰り返し', start_date: '2027-05-03', due_date: '2027-05-04', recurrence: 'weekly' })
  const copies = () => api.getAllTodos().filter((todo) => todo.recurrence_source_id === weekly.id && todo.status !== 'archived')
  const created = api.updateTodo(weekly.id, { progress: 100 }).recurrence_created_id
  assert.equal(copies()[0].id, created)
  api.updateTodo(weekly.id, { progress: 40, status: 'active' })
  assert.equal(api.updateTodo(weekly.id, { status: 'done' }).recurrence_created_id, undefined, '次回分が残っているあいだは増やさない')
  api.updateTodo(weekly.id, { status: 'active' })
  api.archiveTodo(created)
  assert.ok(api.updateTodo(weekly.id, { status: 'done' }).recurrence_created_id)
  assert.equal(copies().length, 1)

  // 前に完了したタスクを動かして戻したとき、完了した日も戻る。次回分は作らない
  api.getDb().prepare('UPDATE Todos SET completed_at = ? WHERE id = ?').run('2026-10-05T01:02:03.000Z', weekly.id)
  api.archiveTodo(copies()[0].id)
  api.updateTodo(weekly.id, { status: 'on_hold' })
  const back = api.updateTodo(weekly.id, { status: 'done', restore_completed_at: '2026-10-05T01:02:03.000Z' })
  assert.equal(back.completed_at, '2026-10-05T01:02:03.000Z')
  assert.equal(back.recurrence_created_id, undefined)
  api.updateTodo(weekly.id, { status: 'active' })
  assert.notEqual(api.updateTodo(weekly.id, { status: 'done', restore_completed_at: '2999-01-01T00:00:00.000Z' }).completed_at, '2999-01-01T00:00:00.000Z')

  // 計測中に完了・保留にしたら、書きかけの停止メモを記録に残す
  if (!api.startTimer) return
  for (const [patch, expected] of [[{ progress: 100 }, '図面を直した'], [{ status: 'on_hold' }, '図面を直した']]) {
    const task = api.createTodo({ title: '停止メモ' })
    api.startTimer(task.id)
    api.updateTodo(task.id, { ...patch, stop_note: ' 図面を直した ' }, api.timerUser ?? null)
    const log = api.getDb().prepare('SELECT note FROM WorkLogs WHERE todo_id = ?').get(task.id)
    assert.equal(log.note, expected)
  }
}

function checkGanttUndo(api) {
  // ガントの「1つ戻る」は、親子・後続と待機日数をまとめて照合してから書き込む。
  const edit = (action, owner = 'actor') => api.changeGantt(api.getDb(), owner, action, ganttOps(api))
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
  // 足す→待機を増やす→外す、を新しい順に全部戻せる
  const [from, to] = ['戻す先行', '戻す後続'].map((title, index) => api.createTodo({ title, start_date: `2027-05-0${index * 3 + 1}`, due_date: `2027-05-0${index * 3 + 3}` }))
  const edgeOf = () => api.getAllTodoDependencies().find(row => row.successor_todo_id === to.id)
  const spans = [spanOf(api, to.id)]
  const added = edit({ kind: 'create', from: from.id, to: to.id, lag: 0 }); spans.push(spanOf(api, to.id))
  const waited = edit({ kind: 'lag', id: edgeOf().id, previous: 0, lag: 2 }); spans.push(spanOf(api, to.id))
  const removed = edit({ kind: 'remove', id: edgeOf().id, previous: 2 })
  for (const [key, expected] of [[removed, spans[2]], [waited, spans[1]], [added, spans[0]]]) { undo(key); assert.deepEqual(spanOf(api, to.id), expected) }
  assert.equal(edgeOf(), undefined)
  // 依存関係を変えたあとに先行が動いていたら、控えの日程は先行と食い違うので戻さない
  const [near, far, held] = [['2027-06-01', '2027-06-02'], ['2027-06-01', '2027-06-10'], ['2027-06-11', '2027-06-12']]
    .map(([start_date, due_date], index) => api.createTodo({ title: '動く先行' + index, start_date, due_date }))
  const stays = (key, predecessor, due_date) => {
    api.updateTodo(predecessor, { due_date })
    const now = spanOf(api, held.id)
    assert.throws(() => undo(key), /日程または依存関係/)
    assert.deepEqual(spanOf(api, held.id), now)
  }
  api.createTodoDependency(near.id, held.id, 0)
  stays(edit({ kind: 'create', from: far.id, to: held.id, lag: 0 }), near.id, '2027-06-05')
  const farEdge = () => api.getAllTodoDependencies().find(row => row.predecessor_todo_id === far.id)
  stays(edit({ kind: 'lag', id: farEdge().id, previous: 0, lag: 5 }), near.id, '2027-06-08')
  stays(edit({ kind: 'remove', id: farEdge().id, previous: 5 }), far.id, '2027-06-20')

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

const spanOf = (api, id) => { const row = api.getTodoById(id); return [row.start_date, row.due_date] }
const childSpan = (api, id) => { const row = api.getAllSubTasks().find((item) => item.id === id); return [row.start_date, row.due_date] }
/** バーを動かす。画面の予告と保存した結果が、後続・サブタスクまで同じことも確かめる */
function dragBar(api, id, mode, start, due) {
  const plan = api.buildPreview(api.getAllTodos(), api.getAllTodoDependencies(), api.getAllSubTasks(), { targetId: id, mode, previewStartDate: start, previewEndDate: due })
  const undo = api.updateTodo(id, plan.update).gantt_undo_id
  for (const [taskId, row] of plan.tasks) assert.deepEqual(spanOf(api, taskId), [row.after.start_date, row.after.due_date], '予告と同じ日程')
  for (const [childId, row] of plan.children) assert.deepEqual(childSpan(api, childId), [row.after.start_date, row.after.due_date], '予告と同じ子の日程')
  return undo
}

function checkFollowerChildren(api) {
  // 先行に押されて動いた後続は、子も同じ日数だけ動く。直接変えたタスクの子は、日程ごと動かしたときだけ動く
  const first = api.createTodo({ title: '押す先行', start_date: '2027-12-20', due_date: '2027-12-27' })
  const next = api.createTodo({ title: '押される後続', start_date: '2027-12-28', due_date: '2028-01-05' })
  const own = api.createSubTask(first.id, { title: '先行の子', start_date: '2027-12-20', due_date: '2027-12-21' })
  const kids = [['2027-12-28', '2027-12-29'], ['2028-01-03', '2028-01-05']].map(([start_date, due_date], index) => api.createSubTask(next.id, { title: '後続の子' + index, start_date, due_date }))
  const link = api.createTodoDependency(first.id, next.id, 0)
  const all = () => [spanOf(api, first.id), spanOf(api, next.id), childSpan(api, own.id), ...kids.map((kid) => childSpan(api, kid.id))]
  const before = all()
  const later = dragBar(api, first.id, 'resizeEnd', '2027-12-20', '2027-12-30')
  assert.deepEqual(all(), [['2027-12-20', '2027-12-30'], ['2027-12-31', '2028-01-08'], ['2027-12-20', '2027-12-21'], ['2027-12-31', '2028-01-01'], ['2028-01-06', '2028-01-08']])
  undoSchedule(api, later)
  assert.deepEqual(all(), before)
  // 詳細などで期限だけを直したとき。早めて、手で元に戻しても期間が延びない
  api.updateTodo(first.id, { due_date: '2027-12-24' })
  assert.deepEqual(all(), [['2027-12-20', '2027-12-24'], ['2027-12-25', '2028-01-02'], ['2027-12-20', '2027-12-21'], ['2027-12-25', '2027-12-26'], ['2027-12-31', '2028-01-02']])
  api.updateTodo(first.id, { due_date: '2027-12-27' })
  assert.deepEqual(all(), before)
  // 待機日数・依存関係の解除・サブタスクの移動でも同じで、元に戻せる
  const edit = (action) => api.changeGantt(api.getDb(), 'actor', action, ganttOps(api))
  const lag = edit({ kind: 'lag', id: link.id, previous: 0, lag: 3 })
  assert.deepEqual(all().slice(1), [['2027-12-31', '2028-01-08'], ['2027-12-20', '2027-12-21'], ['2027-12-31', '2028-01-01'], ['2028-01-06', '2028-01-08']])
  edit({ kind: 'undo', id: lag })
  assert.deepEqual(all(), before)
  const pushed = api.moveGanttChild(api.getDb(), 'actor', own.id, () => api.updateSubTask(own.id, { due_date: '2027-12-29' })).gantt_undo_id
  assert.deepEqual(all()[4], ['2028-01-05', '2028-01-07'], '親の期限が延びた分だけ、後続の子も動く')
  edit({ kind: 'undo', id: pushed })
  assert.deepEqual(all(), before)
  // 開始日だけの後続の子も動く
  const open = api.createTodo({ title: '期限のない後続', start_date: '2027-12-28' })
  const openKid = api.createSubTask(open.id, { title: '開始だけの子', start_date: '2027-12-29' })
  api.createTodoDependency(first.id, open.id, 0)
  undoSchedule(api, dragBar(api, first.id, 'resizeEnd', '2027-12-20', '2027-12-26'))
  assert.deepEqual([spanOf(api, open.id), childSpan(api, openKid.id)], [['2027-12-28', null], ['2027-12-29', null]])
  dragBar(api, first.id, 'resizeEnd', '2027-12-20', '2027-12-30')
  assert.deepEqual([spanOf(api, open.id)[0], childSpan(api, openKid.id)[0]], ['2027-12-31', '2028-01-01'])
}

function checkStartOnlyEdit(api) {
  // 先行のあるタスクの開始だけを変えると、開始は先行に合わせて戻る。期限は動かさない
  const make = () => {
    const first = api.createTodo({ title: '左端の先行', start_date: '2028-01-01', due_date: '2028-01-02' })
    const next = api.createTodo({ title: '左端の後続', start_date: '2028-01-03', due_date: '2028-01-12' })
    api.createTodoDependency(first.id, next.id, 0)
    return next.id
  }
  const typed = make()
  api.updateTodo(typed, { start_date: '2028-01-05' })
  assert.deepEqual(spanOf(api, typed), ['2028-01-03', '2028-01-12'])
  const plan = api.buildPreview(api.getAllTodos(), api.getAllTodoDependencies(), api.getAllSubTasks(), { targetId: typed, mode: 'resizeStart', previewStartDate: '2028-01-05', previewEndDate: '2028-01-12' })
  assert.equal(plan.tasks.size, 0, '画面の予告も「動かない」')
  // 左端を前へ動かしたときも同じ。期限と後続を、動かした日数だけ先へ延ばさない
  const dragged = make()
  const follower = api.createTodo({ title: '左端のさらに後続', start_date: '2028-01-13', due_date: '2028-01-14' })
  api.createTodoDependency(dragged, follower.id, 0)
  dragBar(api, dragged, 'resizeStart', '2028-01-01', '2028-01-12')
  api.updateTodo(dragged, { start_date: '2028-01-01' })
  assert.deepEqual([spanOf(api, dragged), spanOf(api, follower.id)], [['2028-01-03', '2028-01-12'], ['2028-01-13', '2028-01-14']])
  // アーカイブしているあいだに先行が期限より後まで延びていたら、元の長さのまま後ろへずらす
  const late = api.createTodo({ title: '延びた先行', start_date: '2028-01-01', due_date: '2028-01-02' })
  const stored = api.createTodo({ title: 'しまっていた後続', start_date: '2028-01-03', due_date: '2028-01-12' })
  api.createTodoDependency(late.id, stored.id, 0)
  api.archiveTodo(stored.id)
  api.updateTodo(late.id, { due_date: '2028-01-20' })
  api.unarchiveTodo(stored.id)
  assert.deepEqual(spanOf(api, stored.id), ['2028-01-03', '2028-01-12'])
  api.updateTodo(stored.id, { start_date: '2028-01-05' })
  assert.deepEqual(spanOf(api, stored.id), ['2028-01-21', '2028-01-30'])
  // 両方の欄を変えたときは、変えた長さのまま先行に合わせる
  const both = make()
  api.updateTodo(both, { start_date: '2028-01-05', due_date: '2028-01-10' })
  assert.deepEqual(spanOf(api, both), ['2028-01-03', '2028-01-08'])
  // 入れた期限が子の期限より前でも、長さは入れた日付で測る。早めたのに、期限と後続を後ろへずらさない
  const early = make()
  api.createSubTask(early, { title: '遅い子', start_date: '2028-01-08', due_date: '2028-01-11' })
  const after = api.createTodo({ title: '早めた先の後続', start_date: '2028-01-13', due_date: '2028-01-14' })
  api.createTodoDependency(early, after.id, 0)
  api.updateTodo(early, { start_date: '2027-12-31', due_date: '2028-01-09' })
  assert.deepEqual([spanOf(api, early), spanOf(api, after.id)], [['2028-01-03', '2028-01-12'], ['2028-01-13', '2028-01-14']])
  api.updateTodo(early, { start_date: '2027-12-31', due_date: '2028-01-02' })
  assert.deepEqual([spanOf(api, early), spanOf(api, after.id)], [['2028-01-03', '2028-01-11'], ['2028-01-12', '2028-01-13']], '子の期限より前にはしない')

  // 開始日か期限だけの後続は、バーごと動かして先行に戻されても、もう片方を書き込まない
  for (const [dates, moved] of [[{ start_date: '2028-01-03' }, ['2028-01-05', null]], [{ due_date: '2028-01-03' }, [null, '2028-01-05']]]) {
    const before = api.createTodo({ title: '片方だけの先行', start_date: '2028-01-01', due_date: '2028-01-02' })
    const only = api.createTodo({ title: '片方だけの後続', ...dates })
    api.createTodoDependency(before.id, only.id, 0)
    const expected = spanOf(api, only.id)
    dragBar(api, only.id, 'move', ...moved)
    assert.deepEqual(spanOf(api, only.id), expected)
  }

  // 子の期限が開始より前でも、親の期限を外したときに開始より前の期限を入れない
  const parent = api.createTodo({ title: '期限を外す親', start_date: '2028-01-01', due_date: '2028-01-20' })
  api.createSubTask(parent.id, { title: '早い子', due_date: '2028-01-05' })
  api.updateTodo(parent.id, { start_date: '2028-01-10' })
  assert.deepEqual(spanOf(api, api.updateTodo(parent.id, { due_date: null }).id), ['2028-01-10', '2028-01-10'])
  const undue = api.createTodo({ title: '期限のない親', start_date: '2028-01-10' })
  assert.equal(api.createSubTask(undue.id, { title: '早い子', due_date: '2028-01-05' }).parent_due_date_extended_to, '2028-01-10')
  assert.deepEqual(spanOf(api, undue.id), ['2028-01-10', '2028-01-10'])
}

function checkReopen(api) {
  // s2 → s3（完了）→ s4。s2 を延ばしたあとに s3 の完了を取り消すと、s3 と s4 が動く。戻すと日程も状態も元のまま
  const [s2, s3, s4] = [['2028-02-01', '2028-02-03'], ['2028-02-04', '2028-02-06'], ['2028-02-07', '2028-02-09']]
    .map(([start_date, due_date], index) => api.createTodo({ title: 's' + (index + 2), start_date, due_date, status: 'active' }).id)
  api.createTodoDependency(s2, s3, 0)
  api.createTodoDependency(s3, s4, 0)
  const kid = api.createSubTask(s4, { title: 's4の子', start_date: '2028-02-07', due_date: '2028-02-08' }).id
  const s3Kid = api.createSubTask(s3, { title: 's3の子', due_date: '2028-02-05' }).id
  api.updateTodo(s3, { status: 'done' })
  api.getDb().prepare('UPDATE Todos SET completed_at = ? WHERE id = ?').run('2026-10-05T01:02:03.000Z', s3)
  assert.equal(api.updateTodo(s2, { due_date: '2028-02-08' }).schedule_moved_count, undefined, '日付を送った保存には件数を付けない')
  const state = () => [s3, s4].map((id) => { const row = api.getTodoById(id); return [row.start_date, row.due_date, row.status, row.completed_at] })
    .concat([childSpan(api, kid), childSpan(api, s3Kid)])
  const before = state()
  assert.deepEqual(before[0].slice(0, 2), ['2028-02-04', '2028-02-06'])
  const reopened = api.updateTodo(s3, { status: 'active' })
  assert.equal(reopened.schedule_moved_count, 2)
  assert.deepEqual([spanOf(api, s3), spanOf(api, s4), childSpan(api, kid), childSpan(api, s3Kid)],
    [['2028-02-09', '2028-02-11'], ['2028-02-12', '2028-02-14'], ['2028-02-12', '2028-02-13'], [null, '2028-02-10']])
  undoSchedule(api, reopened.gantt_undo_id)
  api.updateTodo(s3, { status: 'done', restore_completed_at: '2026-10-05T01:02:03.000Z' })
  assert.deepEqual(state(), before)

  // 日程と関係のない保存では、日程を動かさない（復元したままのタスクが、メモ1字で飛ばない）
  api.archiveTodo(s3)
  api.unarchiveTodo(s3, ...(api.timerUser ? [null] : []), 'active')
  const still = spanOf(api, s3)
  for (const patch of [{ memo: '1' }, { progress: 30 }, { priority: 1 }, { status: 'on_hold' }, { title: '改名' }]) {
    const saved = api.updateTodo(s3, patch)
    assert.deepEqual([spanOf(api, s3), saved.gantt_undo_id, saved.schedule_moved_count], [still, undefined, undefined], JSON.stringify(patch))
  }
  // 動かなかったタスクの完了と取り消しで、つながる別のタスクを動かさない
  api.updateTodo(s2, { status: 'done' })
  api.updateTodo(s2, { status: 'active' })
  assert.deepEqual(spanOf(api, s3), still)

  // 保留 → 再開 → 元に戻すで、保留した日時も戻る（再確認日はこの日時と照合している）
  const since = '2026-11-01T00:00:00.000Z'
  api.getDb().prepare('UPDATE Todos SET on_hold_since = ? WHERE id = ?').run(since, s3)
  api.updateTodo(s3, { status: 'active' })
  assert.equal(api.updateTodo(s3, { status: 'on_hold', restore_on_hold_since: since }).on_hold_since, since)
  api.updateTodo(s3, { status: 'active' })
  assert.notEqual(api.updateTodo(s3, { status: 'on_hold', restore_on_hold_since: '2999-01-01T00:00:00.000Z' }).on_hold_since, '2999-01-01T00:00:00.000Z')
}

function checkArchive(api) {
  // 状態を渡さずに復元したら、アーカイブする前の状態に戻る。完了・保留の日時も残る
  const at = '2026-10-05T01:02:03.000Z'
  const status = (id) => { const row = api.getTodoById(id); return [row.status, row.completed_at, row.on_hold_since] }
  for (const [before, archive] of [['not_started', 'button'], ['active', 'button'], ['on_hold', 'button'], ['done', 'button'], ['done', 'update'], ['on_hold', 'update']]) {
    const id = api.createTodo({ title: '復元 ' + before, status: before }).id
    if (before === 'done') api.getDb().prepare('UPDATE Todos SET completed_at = ? WHERE id = ?').run(at, id)
    if (before === 'on_hold') api.getDb().prepare('UPDATE Todos SET on_hold_since = ? WHERE id = ?').run(at, id)
    const original = status(id)
    if (archive === 'button') api.archiveTodo(id)
    else api.updateTodo(id, { status: 'archived' })
    api.unarchiveTodo(id)
    assert.deepEqual(status(id), original)
  }
  // 変更履歴がなければ、残っている日時と進捗から決める
  for (const [columns, expected] of [["completed_at = '" + at + "'", 'done'], ["on_hold_since = '" + at + "'", 'on_hold'], ['progress = 20', 'active'], ['progress = 0', 'not_started']]) {
    const id = api.createTodo({ title: '履歴なし ' + expected }).id
    api.getDb().prepare(`UPDATE Todos SET status = 'archived', archived_at = ?, ${columns} WHERE id = ?`).run(at, id)
    api.unarchiveTodo(id)
    assert.equal(status(id)[0], expected)
  }

  // 計測中のタスクをアーカイブしたら、計測を止めて作業ログに残す
  if (!api.startTimer) return
  const timed = api.createTodo({ title: '計測中にアーカイブ', status: 'active' }).id
  api.startTimer(timed)
  assert.equal(typeof api.archiveTodo(timed, api.timerUser).stopped_timer_seconds, 'number')
  assert.equal(api.getDb().prepare('SELECT COUNT(*) AS n FROM RunningState WHERE todo_id = ?').get(timed).n, 0)
  assert.equal(api.getWorkLogsByTodo(timed).length, 1)
  assert.equal(api.archiveTodo(api.createTodo({ title: '計測していない' }).id, api.timerUser).stopped_timer_seconds, undefined)
}

function checkUndatedBatch(api) {
  // 日付のないタスクが混ざっていても、残りを動かす。外した件数を返す
  const batch = (request) => api.batchTodos(request, null, () => {})
  const dated = api.createTodo({ title: '日付あり', start_date: '2028-03-01', due_date: '2028-03-02' }).id
  const undated = api.createTodo({ title: '日付なし' }).id
  const shift = { kind: 'shift', ids: [undated, dated], days: 2, business: false }
  const preview = batch(shift)
  assert.deepEqual([preview.undated, preview.changes.map((row) => row.id)], [1, [dated]])
  const saved = batch({ ...shift, expected: preview.signature })
  assert.equal(saved.undated, 1)
  assert.deepEqual([spanOf(api, dated), spanOf(api, undated)], [['2028-03-03', '2028-03-04'], [null, null]])
  assert.equal(batch({ undo: saved.undo_id }).skipped, 0)
  assert.deepEqual(spanOf(api, dated), ['2028-03-01', '2028-03-02'])
  assert.throws(() => batch({ ...shift, ids: [undated] }), /日付のない「日付なし」/)
}

function checkSubTaskRestore(api) {
  // 削除を「元に戻す」と、同じ行が記録ごと元の位置に戻る
  const db = api.getDb()
  const parent = api.createTodo({ title: '戻す親', due_date: '2028-04-10' })
  const [a, b, c] = ['A', 'B', 'C'].map((title) => api.createSubTask(parent.id, { title, due_date: '2028-04-05' }))
  api.updateSubTask(b.id, { progress: 40 })
  api.updateSubTask(b.id, { status: 'done' })
  db.prepare("UPDATE SubTasks SET completed_at = '2026-10-05T01:02:03.000Z', created_at = '2026-10-01T00:00:00.000Z' WHERE id = ?").run(b.id)
  db.prepare('INSERT INTO WorkSteps (id, todo_id, subtask_id, title, done, rank) VALUES (?, ?, ?, ?, 1, 1)').run('restore-step', parent.id, b.id, '手順')
  db.prepare('INSERT INTO StepAuto VALUES (?)').run(b.id)
  const rows = () => api.getSubTasksByTodo(parent.id)
  const logs = () => db.prepare('SELECT * FROM SubTaskChangeLogs WHERE subtask_id = ? ORDER BY rowid').all(b.id)
  const original = [rows(), logs()]
  for (const order of [[a, b], [b, a], [c, b, a]]) {
    for (const [removing, restoring] of [[order, order], [order, [...order].reverse()]]) {
      for (const { id } of removing) api.deleteSubTask(id)
      assert.equal(rows().length, 3 - order.length)
      for (const { id } of restoring) assert.equal(api.restoreSubTask(id).id, id)
      assert.deepEqual([rows(), logs()], original, '続けて消して、どの順に戻しても同じになる')
    }
  }
  assert.equal(api.restoreSubTask(b.id).id, b.id, '二度押しても増えない')
  assert.equal(rows().length, 3)
  assert.equal(db.prepare('SELECT subtask_id FROM WorkSteps WHERE id = ?').get('restore-step').subtask_id, b.id, 'チェック項目も戻る')
  assert.ok(db.prepare('SELECT 1 FROM StepAuto WHERE sub = ?').get(b.id))
  assert.equal(api.restoreSubTask('missing'), null, '控えがなければ、画面が作り直す')

  // 消しているあいだに並べ替えても、後ろにあった行の前に戻る。親の期限が早くなっていたら延ばす
  api.deleteSubTask(b.id)
  api.reorderSubTasks(parent.id, [c.id, a.id])
  api.updateTodo(parent.id, { due_date: null })
  db.prepare("UPDATE SubTasks SET due_date = NULL WHERE todo_id = ?").run(parent.id)
  api.updateTodo(parent.id, { due_date: '2028-04-01' })
  assert.equal(api.restoreSubTask(b.id).parent_due_date_extended_to, '2028-04-05')
  assert.deepEqual(rows().map((row) => row.title), ['B', 'C', 'A'])

  // ToDoリストに変わっていたら、リストの項目が持てない状態は戻さない
  const held = api.createTodo({ title: '種類を変える親' })
  const waiting = api.createSubTask(held.id, { title: '保留の子', status: 'on_hold' })
  api.deleteSubTask(waiting.id)
  api.updateTodo(held.id, { list_mode: 1 })
  assert.equal(api.restoreSubTask(waiting.id).status, 'not_started')
  // 控えがないときに作り直しても、前に完了した日時は残せる
  assert.equal(api.createSubTask(parent.id, { title: '作り直し', status: 'done', restore_completed_at: '2026-10-05T01:02:03.000Z' }).completed_at, '2026-10-05T01:02:03.000Z')
}

function checkInputs(api) {
  const task = api.createTodo({ title: '値の検査' })
  const now = () => { const row = api.getTodoById(task.id); return [row.title, row.status, row.progress] }
  // 知らない状態は画面が描けなくなる。空の名前は一覧で押せなくなる
  for (const patch of [{ status: 'foo' }, { status: null }, { title: '  ' }, { title: null }, { progress: NaN }, { progress: 'abc' }, { progress: null }]) {
    assert.throws(() => api.updateTodo(task.id, patch), /状態が不正|タスク名を入力|進捗率が不正/, JSON.stringify(patch))
  }
  assert.throws(() => api.createTodo({ title: '' }), /タスク名を入力/)
  assert.throws(() => api.createTodo({ title: 'x', status: 'foo' }), /状態が不正/)
  assert.deepEqual(now(), ['値の検査', 'not_started', 0])
  assert.equal(api.updateTodo(task.id, { progress: -5 }).progress, 0)
  assert.equal(api.updateTodo(task.id, { progress: 33.7 }).progress, 34)
  assert.equal(api.updateTodo(task.id, { progress: 150, status: 'active' }).progress, 100)
  assert.equal(api.createTodo({ title: '省略と同じ', status: null, progress: null }).status, 'not_started')

  // アーカイブの日時は、状態の変更で出入りしたときもそろえる
  const at = () => { const row = api.getTodoById(task.id); return [row.status, Boolean(row.archived_at)] }
  api.updateTodo(task.id, { status: 'archived' })
  assert.deepEqual(at(), ['archived', true])
  api.updateTodo(task.id, { progress: 100 })
  assert.deepEqual(at(), ['archived', true], '進捗だけでアーカイブから出さない')
  api.updateTodo(task.id, { status: 'active' })
  assert.deepEqual(at(), ['active', false])

  // アーカイブのあとに、ほかの画面で戻して進めたものを、遅れた「元に戻す」で上書きしない
  api.archiveTodo(task.id)
  api.unarchiveTodo(task.id)
  api.updateTodo(task.id, { status: 'done' })
  assert.throws(() => api.unarchiveTodo(task.id), /もうアーカイブから戻されています/)
  assert.equal(api.getTodoById(task.id).status, 'done')
  assert.throws(() => api.unarchiveTodo('missing'), /見つかりません/)

  // 完了で作った繰り返しのタスクも、次回分を作る
  const born = api.createTodo({ title: '済みで作る', status: 'done', start_date: '2028-05-01', due_date: '2028-05-02', recurrence: 'weekly' })
  assert.deepEqual(spanOf(api, born.recurrence_created_id), ['2028-05-08', '2028-05-09'])
  assert.equal(api.getTodoById(born.recurrence_created_id).status, 'not_started')
  assert.equal(api.createTodo({ title: '済みのリスト', status: 'done', list_mode: 1, recurrence: 'weekly' }).recurrence_created_id, undefined)
}
