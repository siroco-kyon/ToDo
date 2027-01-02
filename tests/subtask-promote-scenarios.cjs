const assert = require('node:assert/strict')

/** サブタスクを1つのタスクに変え、元に戻せること。サーバー版とデスクトップ版の両方で同じ内容を確かめる */
module.exports = (db, { team }) => {
  const raw = db.getDb()
  const all = (sql, ...args) => raw.prepare(sql).all(...args)
  /** DB の中身すべて（並びは見ない。親の更新日時などが動いていないかも比べる） */
  const dump = () => Object.fromEntries(all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .map(({ name }) => [name, all(`SELECT * FROM ${name}`).map((row) => JSON.stringify(row)).sort()]))
  const today = new Date().toLocaleDateString('sv-SE')
  const day = (offset) => { const date = new Date(); date.setDate(date.getDate() + offset); return date.toLocaleDateString('sv-SE') }
  const undoFails = (id, pattern) => {
    const before = dump()
    assert.throws(() => db.undoPromoteSubTask(id), pattern)
    assert.deepEqual(dump(), before, '断ったときは何も変えない')
  }

  const category = db.createCategory('設備', '#3b82f6')
  const parent = db.createTodo({ title: '検査ライン更新', category_id: category.id, priority: 5, start_date: day(-5), due_date: day(20), ...(team && { assignee_id: 'u1' }) })
  const first = db.createSubTask(parent.id, { title: '前' })
  const sub = db.createSubTask(parent.id, { title: '治具の見積もり', description: '3社から取る', start_date: day(-2), due_date: day(3) })
  const last = db.createSubTask(parent.id, { title: '後' })
  const step = (id, title, done, rank, subTaskId = sub.id) => raw.prepare('INSERT INTO WorkSteps (id, todo_id, subtask_id, title, done, rank, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, parent.id, subTaskId, title, done, rank, done ? '2026-12-20T00:00:00.000Z' : null)
  step('p1', '親の項目', 0, 0, null)
  db.updateSubTask(sub.id, { progress: 40 })
  db.updateSubTask(sub.id, { due_date: day(6) })
  db.updateSubTask(sub.id, { status: 'on_hold' })
  step('s1', '図面を送る', 1, 1)
  step('s2', '回答を待つ', 0, 2)
  raw.prepare('INSERT INTO StepPins VALUES (?, ?, ?)').run('s2', team ? 'u1' : 'local', today)
  raw.prepare('INSERT INTO StepAuto VALUES (?)').run(sub.id)
  // 履歴は、日をまたいだものも同じ時刻のまま移る
  raw.prepare("UPDATE SubTaskChangeLogs SET created_at = '2026-12-10T03:00:00.000Z', operation_id = NULL WHERE subtask_id = ? AND field = 'progress'").run(sub.id)
  raw.prepare("UPDATE SubTasks SET created_at = '2026-12-09T03:00:00.000Z' WHERE id = ?").run(sub.id)
  const changes = () => db.getTodoChangesByRange('2026-12-01', '2099-12-31')
  const digest = () => team ? db.getProgressDigest('2026-12-09', '2026-12-10', ['u1']).users[0] : db.getProgressDigest({ from: '2026-12-09', to: '2026-12-10' }).users[0]
  const original = dump()
  const changesBefore = changes()
  const addedBefore = digest()

  // ─── 変える ───
  const todo = db.promoteSubTask(sub.id)
  const row = all('SELECT * FROM Todos WHERE id = ?', sub.id)[0]
  assert.equal(todo.id, sub.id)
  assert.deepEqual(
    [row.title, row.description, row.category_id, row.priority, row.status, row.progress, row.start_date, row.due_date, row.created_at, row.completed_at, row.recurrence_basis, row.list_mode],
    ['治具の見積もり', '3社から取る', category.id, 5, 'on_hold', 40, day(-2), day(6), '2026-12-09T03:00:00.000Z', null, '{}', 0])
  assert.ok(row.on_hold_since)
  assert.equal(row.sort_order, Math.min(...db.getAllTodos().map((item) => item.sort_order)), '新しいタスクと同じく先頭')
  if (team) assert.deepEqual([row.assignee_id, row.created_by], ['u1', 'u1'], '担当が空なら親の主担当')
  assert.deepEqual(db.getSubTasksByTodo(parent.id).map((item) => item.id), [first.id, last.id])
  assert.deepEqual(all('SELECT id, todo_id, subtask_id, title, done, rank, checked_at FROM WorkSteps ORDER BY id'), [
    { id: 'p1', todo_id: parent.id, subtask_id: null, title: '親の項目', done: 0, rank: 0, checked_at: null },
    { id: 's1', todo_id: sub.id, subtask_id: null, title: '図面を送る', done: 1, rank: 1, checked_at: '2026-12-20T00:00:00.000Z' },
    { id: 's2', todo_id: sub.id, subtask_id: null, title: '回答を待つ', done: 0, rank: 2, checked_at: null }
  ])
  assert.equal(all("SELECT today FROM StepPins WHERE item = 's2'")[0].today, today)
  assert.deepEqual(dump().Todos.filter((text) => !text.includes(`"id":"${sub.id}"`)), original.Todos, '親は変えない')
  // 履歴は同じ件数・同じ時刻で、付き先だけが変わる
  const moved = (list) => list.map(({ todo_id, subtask_id, ...rest }) => ({ ...rest, of: subtask_id ?? todo_id }))
  assert.deepEqual(moved(changes()), moved(changesBefore))
  assert.ok(changes().every((change) => change.subtask_id === null))
  const history = db.getTodoChangeHistory(sub.id)
  assert.deepEqual(history.map((entry) => entry.field), ['parent_task', 'due_date', 'progress'])
  assert.deepEqual([history[0].old_value, history[0].new_value], ['検査ライン更新', null])
  // 過去の期間の集計でも、追加は1件のまま（サブタスクからタスクへ移る）
  const addedAfter = digest()
  assert.deepEqual([addedBefore.added_todos.length, addedBefore.added_subtasks.length, addedAfter.added_todos.length, addedAfter.added_subtasks.length], [0, 1, 1, 0])

  // 同じ要求がもう一度届いても、2つにならない。古い「元に戻す」（削除の取り消し）でも増えない
  const promoted = dump()
  assert.equal(db.promoteSubTask(sub.id).id, sub.id)
  assert.throws(() => db.restoreSubTask(sub.id), /1つのタスクになっています/)
  assert.deepEqual(dump(), promoted)

  // ─── 元に戻す ───
  // 一覧の並べ替えは、変更に数えない（親の並びだけ、比べるために戻す）
  const parentOrder = all('SELECT sort_order FROM Todos WHERE id = ?', parent.id)[0].sort_order
  db.reorderTodos([parent.id, sub.id])
  raw.prepare('UPDATE Todos SET sort_order = ? WHERE id = ?').run(parentOrder, parent.id)
  const back = db.undoPromoteSubTask(sub.id)
  assert.deepEqual([back.id, back.todo_id, back.status, back.progress], [sub.id, parent.id, 'on_hold', 40])
  assert.deepEqual(dump(), original, 'サブタスク・位置・履歴・チェック項目・自動計算・印がすべて元のまま')
  assert.equal(db.undoPromoteSubTask(sub.id).id, sub.id, '二度押し')
  assert.deepEqual(dump(), original)

  // ─── 状態と進捗 ───
  const shape = (data, patch) => {
    const { id } = db.createSubTask(parent.id, { title: '状態', ...data })
    if (patch) db.updateSubTask(id, patch)
    const { status, progress, completed_at } = db.promoteSubTask(id)
    return { id, view: [status, progress, Boolean(completed_at)] }
  }
  assert.deepEqual(shape({}).view, ['not_started', 0, false])
  assert.deepEqual(shape({ progress: 30 }).view, ['active', 30, false])
  assert.deepEqual(shape({ status: 'active' }).view, ['active', 0, false])
  const done = shape({ progress: 30 }, { done: true })
  assert.deepEqual(done.view, ['done', 100, true])
  assert.deepEqual(shape({ progress: 100 }, { done: false }).view, ['active', 99, false])
  // 前の版が書いた、食い違った値
  const odd = db.createSubTask(parent.id, { title: '古い行' })
  raw.prepare('UPDATE SubTasks SET done = 1, progress = 60 WHERE id = ?').run(odd.id)
  assert.deepEqual([db.promoteSubTask(odd.id)].map((item) => [item.status, item.progress, Boolean(item.completed_at)]), [['done', 100, true]])
  db.undoPromoteSubTask(odd.id)
  assert.equal(all('SELECT progress FROM SubTasks WHERE id = ?', odd.id)[0].progress, 60)
  assert.equal(db.undoPromoteSubTask(done.id).done, 1)

  // ─── 戻せないとき ───
  const changed = /あとから変更された/
  const touched = (touch) => {
    const { id } = db.createSubTask(parent.id, { title: '触る' })
    raw.prepare('INSERT INTO WorkSteps (id, todo_id, subtask_id, title, done, rank) VALUES (?, ?, ?, ?, 0, 9)').run(`t-${id}`, parent.id, id, '項目')
    db.promoteSubTask(id)
    touch(id)
    undoFails(id, changed)
    return id
  }
  touched((id) => db.updateTodo(id, { title: '変えた名前' }))
  touched((id) => db.updateTodo(id, { due_date: day(9) }))
  touched((id) => db.updateTodo(id, { status: 'active' }))
  touched((id) => db.archiveTodo(id))
  touched((id) => db.deleteTodo(id))
  // 変えてから元の値に戻しても、履歴が増えているので戻さない
  touched((id) => { db.updateTodo(id, { progress: 50 }); db.updateTodo(id, { progress: 0, status: 'not_started' }) })
  touched((id) => db.createSubTask(id, { title: '子' }))
  touched((id) => raw.prepare('UPDATE WorkSteps SET done = 1 WHERE id = ?').run(`t-${id}`))
  touched((id) => raw.prepare('DELETE FROM WorkSteps WHERE id = ?').run(`t-${id}`))
  touched((id) => db.createTodoDependency(id, parent.id, 0))
  touched((id) => db.startTimer(id))
  db.stopTimer()
  const stamp = new Date().toISOString()
  const add = (table, values) => touched((id) => {
    const entries = Object.entries({ todo_id: id, ...values(id) })
    raw.prepare(`INSERT INTO ${table} (${entries.map(([name]) => name).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`).run(...entries.map(([, value]) => value))
  })
  const who = team ? { user_id: 'u1' } : {}
  add('ProgressNotes', (id) => ({ id: `n-${id}`, body: '進めた', created_at: stamp, updated_at: stamp }))
  add('WorkLogs', (id) => ({ id: `w-${id}`, ...who, start_time: stamp, end_time: stamp, duration_seconds: 60, created_at: stamp }))
  add('DailyPlanItems', (id) => ({ id: `d-${id}`, ...who, plan_date: today, created_at: stamp, updated_at: stamp }))
  touched((id) => db.setReminder(raw, id, team ? 'u1' : null, new Date(Date.now() + 3600_000).toISOString()))
  if (team) {
    add('TodoCoAssignees', () => ({ user_id: 'u2', created_at: stamp }))
    add('TodoSubscriptions', () => ({ user_id: 'u2', created_at: stamp }))
    raw.prepare('INSERT INTO Meetings (id, started_at) VALUES (?, ?)').run('m1', stamp)
    add('MeetingTodos', () => ({ meeting_id: 'm1', member_id: 'u1', created_at: stamp }))
  }

  // 元のタスクが消えた・アーカイブされた・種類が変わった
  const orphan = (change, pattern) => {
    const home = db.createTodo({ title: '元のタスク' })
    const { id } = db.createSubTask(home.id, { title: '残る' })
    db.promoteSubTask(id)
    change(home.id)
    undoFails(id, pattern)
  }
  orphan((id) => db.deleteTodo(id), /元のタスクがもうない/)
  orphan((id) => db.archiveTodo(id), /アーカイブされたか/)
  orphan((id) => db.updateTodo(id, { list_mode: 1 }), /ToDoリストに変わった/)
  undoFails(parent.id, /控えがもうない/)

  // ─── 変えられないもの ───
  const list = db.createTodo({ title: '毎日の点検', list_mode: 1 })
  const item = db.createSubTask(list.id, { title: '温度' })
  assert.throws(() => db.promoteSubTask(item.id), /ToDoリストの項目/)
  const shelved = db.createTodo({ title: '片付けた' })
  const inside = db.createSubTask(shelved.id, { title: '中' })
  db.archiveTodo(shelved.id)
  assert.throws(() => db.promoteSubTask(inside.id), /アーカイブしたタスク/)
  assert.throws(() => db.promoteSubTask('missing'), /サブタスクが見つかりません/)

  // 「自分だけ」の親からは、自分だけのタスクになる。親の名前は履歴に残さない
  const secret = db.createTodo({ title: '人に見せない', is_personal: true })
  const hidden = db.promoteSubTask(db.createSubTask(secret.id, { title: '面談の準備' }).id)
  assert.equal(Boolean(hidden.is_personal), true)
  if (team) assert.deepEqual([hidden.personal_owner_id, hidden.assignee_id], ['u1', 'u1'])
  assert.equal(db.getTodoChangeHistory(hidden.id)[0].old_value, '自分だけのタスク')
  assert.equal(db.undoPromoteSubTask(hidden.id).todo_id, secret.id)

  // 続けて2つ変え、逆の順でなくても元の並びに戻る
  const [a, b, c] = ['a', 'b', 'c'].map((title) => db.createSubTask(secret.id, { title }).id)
  const order = () => db.getSubTasksByTodo(secret.id).map((entry) => entry.id)
  const sorted = order()
  db.promoteSubTask(a)
  db.promoteSubTask(b)
  db.undoPromoteSubTask(a)
  db.undoPromoteSubTask(b)
  assert.deepEqual(order(), sorted)
  assert.ok(sorted.includes(c))
  assert.deepEqual(raw.pragma('foreign_key_check'), [])
}
