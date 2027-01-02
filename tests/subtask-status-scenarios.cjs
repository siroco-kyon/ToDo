const assert = require('node:assert/strict')

/** サブタスクの状態・完了・進捗率が食い違わないこと。サーバー版とデスクトップ版の両方で同じ内容を確かめる */
module.exports = (db) => {
  const raw = db.getDb()
  const parent = db.createTodo({ title: '親' })
  const make = (data = {}) => db.createSubTask(parent.id, { title: '子', ...data })
  const view = (sub) => [sub.status, sub.progress, sub.done]
  const now = (id) => view(db.getSubTasksByTodo(parent.id).find((sub) => sub.id === id))

  // 前からある行は、移し替えなくても進捗と完了から決まる
  assert.deepEqual(view(make()), ['not_started', 0, 0])
  assert.deepEqual(view(make({ progress: 30 })), ['active', 30, 0])
  assert.deepEqual(view(make({ progress: 100 })), ['done', 100, 1])
  assert.deepEqual(view(db.updateSubTask(make({ progress: 100 }).id, { done: false })), ['active', 99, 0], '完了の前の進捗の記録がなければ 99%')
  // 初めの状態を選んで足す
  assert.deepEqual(view(make({ status: 'on_hold' })), ['on_hold', 0, 0])
  const born = make({ status: 'done' })
  assert.deepEqual(view(born), ['done', 100, 1])
  assert.ok(born.completed_at)

  const { id } = make()
  const set = (data) => view(db.updateSubTask(id, data))
  assert.deepEqual(set({ status: 'active' }), ['active', 0, 0], '進めていなくても進行中にできる')
  assert.deepEqual(set({ progress: 40 }), ['active', 40, 0])
  assert.deepEqual(set({ status: 'on_hold' }), ['on_hold', 40, 0], '保留にしても進捗は残る')
  assert.deepEqual(set({ progress: 60 }), ['on_hold', 60, 0], '保留中は、進捗を変えても保留のまま')
  assert.deepEqual(set({ title: '改名' }), ['on_hold', 60, 0], 'ほかの項目の変更で状態を変えない')
  assert.deepEqual(set({ status: 'done' }), ['done', 100, 1])
  assert.deepEqual(set({ status: 'active' }), ['active', 60, 0], '完了から戻すと、完了の前の進捗に戻る')
  assert.deepEqual(set({ status: 'not_started' }), ['not_started', 60, 0], '未着手に戻しても進捗は消さない（タスクと同じ）')
  assert.deepEqual(set({ progress: 70 }), ['active', 70, 0], '未着手のまま進めたら進行中になる')
  assert.deepEqual(set({ status: 'on_hold' }), ['on_hold', 70, 0])
  assert.deepEqual(set({ done: true }), ['done', 100, 1], '詳細のチェック')
  assert.deepEqual(set({ done: false }), ['active', 70, 0], 'チェックを外すと、完了の前の進捗に戻り、状態は進捗から決まる')
  assert.deepEqual(set({ progress: 100 }), ['done', 100, 1], 'ガントの進捗')
  assert.deepEqual(set({ progress: 80 }), ['active', 80, 0])
  assert.deepEqual(set({ status: 'active', progress: 100 }), ['active', 99, 0], '状態を優先し、完了していないのに100%にしない')
  assert.throws(() => set({ status: 'archived' }), /状態が不正/)
  assert.throws(() => set({ status: 'done', expected_values: { status: 'on_hold' } }), /「状態」が変更されています/)
  assert.deepEqual(now(id), ['active', 99, 0], '断った変更は残さない')

  // 元に戻すときは、前に完了した日時も戻す
  const finished = db.updateSubTask(id, { status: 'done' })
  db.updateSubTask(id, { status: 'on_hold' })
  const before = '2026-12-01T00:00:00.000Z'
  assert.equal(db.updateSubTask(id, { status: 'done', restore_completed_at: before }).completed_at, before)
  assert.equal(db.updateSubTask(id, { status: 'done' }).completed_at, before, '完了のままなら日時を変えない')
  assert.notEqual(finished.completed_at, before)

  // チェックリストで進捗を自動計算しているサブタスクも、進行中と保留中は行き来できる
  const auto = make()
  raw.prepare('INSERT INTO WorkSteps (id, todo_id, subtask_id, title, done, rank) VALUES (?, ?, ?, ?, 0, 1)').run('step-auto', parent.id, auto.id, '手順')
  raw.prepare('INSERT INTO StepAuto VALUES (?)').run(auto.id)
  assert.deepEqual(view(db.updateSubTask(auto.id, { status: 'on_hold' })), ['on_hold', 0, 0])
  assert.throws(() => db.updateSubTask(auto.id, { status: 'done' }), /自動計算中/)

  // ToDoリストの項目は、済みかどうかだけ
  const list = db.createTodo({ title: 'リスト', list_mode: 1 })
  const item = db.createSubTask(list.id, { title: '項目', recurrence: 'daily' })
  assert.throws(() => db.updateSubTask(item.id, { status: 'on_hold' }), /済みかどうかだけ/)
  assert.deepEqual(view(db.updateSubTask(item.id, { done: true })), ['done', 100, 1])
  raw.prepare('UPDATE SubTasks SET completed_at = ? WHERE id = ?').run(before, item.id)
  assert.deepEqual(view(db.getSubTasksByTodo(list.id)[0]), ['not_started', 0, 0], '周期が変わると未着手に戻る')

  // 保留中のサブタスクがあるタスクを ToDoリストに変えたら、選んだ状態は残さない
  const turned = db.createTodo({ title: '変える' })
  db.createSubTask(turned.id, { title: '保留の子', status: 'on_hold' })
  db.updateTodo(turned.id, { list_mode: 1 })
  assert.deepEqual(db.getSubTasksByTodo(turned.id).map(view), [['not_started', 0, 0]])

  // 次回分に写したサブタスクは、未着手から始まる
  const repeated = db.createTodo({ title: '毎週', recurrence: 'weekly', recurrence_copy_subtasks: 1, start_date: '2026-12-21', due_date: '2026-12-22' })
  db.createSubTask(repeated.id, { title: '保留の子', status: 'on_hold' })
  const nextId = db.updateTodo(repeated.id, { status: 'done' }).recurrence_created_id
  assert.deepEqual(db.getSubTasksByTodo(nextId).map(view), [['not_started', 0, 0]])
}
