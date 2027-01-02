const assert = require('node:assert/strict')

// 繰り返しのタスクの「今回は飛ばす」と、その取り消し。デスクトップ版とサーバー版の DB で同じように確かめる。
module.exports = function checkRecurrenceSkip(api) {
  const db = api.getDb()
  const day = (value) => value ? value.slice(0, 10) : null
  const find = (id) => api.getAllTodos().find((todo) => todo.id === id)
  const copiesOf = (id) => api.getAllTodos().filter((todo) => todo.recurrence_source_id === id)
  const open = (title) => api.getAllTodos().filter((todo) => todo.title === title && !['done', 'archived'].includes(todo.status))
  const expected = ({ start_date, due_date, recurrence, recurrence_rule, recurrence_skip_weekends, recurrence_skip_holidays }) =>
    ({ start_date, due_date, recurrence, recurrence_rule, recurrence_skip_weekends, recurrence_skip_holidays })
  const skip = (id) => api.skipTodoRecurrence(id, expected(find(id)))
  const make = (title, data = {}) => api.createTodo({ title, due_date: '2026-01-08', recurrence: 'weekly', ...data })
  const range = { from: '2000-01-01', to: '2099-12-31' }
  const completed = () => api.getProgressDigest(range).users.flatMap((user) => user.completed_todos.map((todo) => todo.id))

  // 次回分の日付と中身は、完了にしたときと同じ
  const cases = [
    ['毎週', { start_date: '2026-01-05', memo: 'メモ', priority: 5 }],
    ['毎日（土日をよける）', { due_date: '2026-01-09', recurrence: 'daily', recurrence_skip_weekends: 1 }],
    ['月末', { due_date: '2026-01-31', recurrence: 'monthly' }],
    ['祝日をよける', { due_date: '2026-10-05', recurrence_skip_holidays: 1 }],
    ['第2水曜', { due_date: '2026-01-14', recurrence: 'monthly', recurrence_rule: 'nth:2:3' }],
    ['最終営業日', { due_date: '2026-01-30', recurrence: 'monthly', recurrence_rule: 'last-workday' }],
    ['2週ごと', { due_date: '2026-01-07', recurrence: 'weekly', recurrence_rule: 'weeks:2:3' }],
    ['うるう日', { due_date: '2028-02-29', recurrence: 'yearly' }],
    ['開始日だけ', { due_date: undefined, start_date: '2026-01-31', recurrence: 'monthly' }]
  ]
  for (const [title, data] of cases) {
    const pair = [1, 2].map(() => make(title, { ...data, recurrence_copy_subtasks: 1 }))
    for (const todo of pair) api.createSubTask(todo.id, { title: '子', due_date: data.due_date ?? null })
    if (data.recurrence_rule) assert.equal(find(pair[0].id).recurrence_rule, data.recurrence_rule, `${title}: 決まりを保存できている`)
    let [skipped, done] = pair.map((todo) => todo.id)
    for (let round = 1; round <= 4; round += 1) {
      const result = skip(skipped)
      const nextDone = api.updateTodo(done, { status: 'done' }).recurrence_created_id
      assert.equal(copiesOf(skipped).length, 1, `${title} ${round}回目: 次回分は1つ`)
      assert.equal(result.next.id, result.created.id)
      const [a, b] = [result.next.id, nextDone].map(find)
      for (const field of ['title', 'memo', 'priority', 'status', 'progress', 'start_date', 'due_date', 'recurrence', 'recurrence_rule', 'recurrence_basis']) {
        assert.equal(a[field], b[field], `${title} ${round}回目: ${field} は完了にしたときと同じ`)
      }
      assert.deepEqual(...[a, b].map((todo) => api.getSubTasksByTodo(todo.id).map((child) => [child.title, child.due_date, child.done])))
      const gone = find(skipped)
      assert.deepEqual([gone.status, gone.completed_at, Boolean(gone.archived_at)], ['archived', null, true])
      ;[skipped, done] = [a.id, b.id]
    }
  }

  // 完了には数えない。履歴には、飛ばしたことが残る
  const counted = make('数えない')
  skip(counted.id)
  assert.ok(!completed().includes(counted.id))
  const history = () => api.getTodoChangeHistory(counted.id).map((entry) => [entry.field, entry.old_value, entry.new_value, entry.reason_text])
  assert.deepEqual(history(), [['status', 'not_started', 'archived', '今回は飛ばした']])

  // 元に戻すと、保留の日時まで前のとおりで、作った次回分は残らない
  const held = make('保留中', { recurrence_copy_subtasks: 1 })
  const child = api.createSubTask(held.id, { title: '子' })
  db.prepare("INSERT INTO WorkSteps(id,todo_id,subtask_id,title,done,rank) VALUES ('skip-step',?,?,'手順',1,1)").run(held.id, child.id)
  api.updateTodo(held.id, { status: 'on_hold', progress: 40 })
  const strip = ({ updated_at, ...todo }) => todo
  const before = strip(find(held.id))
  const all = () => api.getAllTodos().map((todo) => todo.id).sort()
  const ids = all()
  const first = skip(held.id)
  assert.deepEqual(api.undoSkipTodoRecurrence(held.id, first.created), { next_kept: false })
  assert.deepEqual(strip(find(held.id)), before)
  assert.deepEqual(all(), ids, '残骸を残さない')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM WorkSteps WHERE todo_id = ?').get(first.created.id).n, 0)
  assert.equal(api.getTodoChangeHistory(held.id)[0].reason_text, '飛ばしたのを元に戻した')
  assert.throws(() => api.undoSkipTodoRecurrence(held.id, first.created), /ほかの操作があった/, '2回は戻せない')
  // 戻してまた飛ばす・戻して完了にする。どちらも次回分は1つで、繰り返しは止まらない
  const again = skip(held.id)
  assert.equal(open('保留中').length, 1)
  api.undoSkipTodoRecurrence(held.id, again.created)
  assert.ok(api.updateTodo(held.id, { status: 'done' }).recurrence_created_id)
  assert.equal(open('保留中').length, 1)

  // 続けて飛ばしたあとに、新しいほうから順に戻すと、はじめの状態に戻る
  const chain = make('続けて飛ばす')
  const one = skip(chain.id)
  const two = skip(one.next.id)
  assert.deepEqual([one, two].map((result) => day(result.next.due_date)), ['2026-01-15', '2026-01-22'])
  assert.deepEqual(api.undoSkipTodoRecurrence(one.next.id, two.created), { next_kept: false })
  assert.deepEqual(api.undoSkipTodoRecurrence(chain.id, one.created), { next_kept: false })
  assert.deepEqual(open('続けて飛ばす').map((todo) => todo.id), [chain.id])
  // 古いほうから戻したときは、先へ進んだ次回分を消さない
  const one2 = skip(chain.id)
  const two2 = skip(one2.next.id)
  assert.deepEqual(api.undoSkipTodoRecurrence(chain.id, one2.created), { next_kept: true })
  assert.deepEqual(open('続けて飛ばす').map((todo) => todo.id).sort(), [chain.id, two2.next.id].sort())
  // 前の回をあとから完了にしても、飛ばした回の先が続いているので、もう1本できない
  assert.equal(api.updateTodo(chain.id, { status: 'done' }).recurrence_created_id, undefined)
  assert.deepEqual(open('続けて飛ばす').map((todo) => todo.id), [two2.next.id])

  // アーカイブから戻して完了にしても、次回分は増えない。戻して飛ばし直したときも同じ
  const restored = make('あとから戻す')
  const only = skip(restored.id)
  api.unarchiveTodo(restored.id)
  assert.throws(() => api.undoSkipTodoRecurrence(restored.id, only.created), /ほかの操作があった/)
  const reSkipped = skip(restored.id)
  assert.deepEqual([reSkipped.next.id, reSkipped.created], [only.next.id, null], '前の次回分へ進む')
  assert.deepEqual(api.undoSkipTodoRecurrence(restored.id, null), { next_kept: false })
  assert.equal(api.updateTodo(restored.id, { status: 'done' }).recurrence_created_id, undefined)
  assert.deepEqual(open('あとから戻す').map((todo) => todo.id), [only.next.id])
  // 次回分を終わらないまま片付けたら、これまでどおり作り直す
  api.archiveTodo(only.next.id)
  api.updateTodo(restored.id, { status: 'active' })
  assert.ok(api.updateTodo(restored.id, { status: 'done' }).recurrence_created_id)

  // 前の版が作った次回分（元の ID の記録がない）を飛ばしても、前の回を完了にし直したときに2本にならない
  const legacy = make('前の版の次回分')
  const oldNext = api.updateTodo(legacy.id, { status: 'done' }).recurrence_created_id
  db.prepare('UPDATE Todos SET recurrence_source_id = NULL, recurrence_basis = NULL WHERE id IN (?, ?)').run(legacy.id, oldNext)
  const ahead = skip(oldNext)
  api.updateTodo(legacy.id, { status: 'active' })
  api.updateTodo(legacy.id, { status: 'done' })
  assert.deepEqual(open('前の版の次回分').map((todo) => todo.id), [ahead.next.id])
  // 片付けただけなら、これまでどおり作り直す
  api.archiveTodo(ahead.next.id)
  api.updateTodo(legacy.id, { status: 'active' })
  assert.ok(api.updateTodo(legacy.id, { status: 'done' }).recurrence_created_id)

  // 手を付けた次回分は消さない。並び順や、中身が元に戻った変更は数えない
  const touches = {
    名前: (id) => api.updateTodo(id, { title: '変えた名前' }),
    期限: (id) => api.updateTodo(id, { due_date: '2026-02-01' }),
    進捗: (id) => api.updateTodo(id, { progress: 10 }),
    メモ: (id) => api.updateTodo(id, { memo: '書いた' }),
    完了: (id) => api.updateTodo(id, { status: 'done' }),
    アーカイブ: (id) => api.archiveTodo(id),
    サブタスクを足す: (id) => api.createSubTask(id, { title: '足した' }),
    サブタスクを直す: (id) => api.updateSubTask(api.getSubTasksByTodo(id)[0].id, { title: '直した' }),
    サブタスクを消す: (id) => api.deleteSubTask(api.getSubTasksByTodo(id)[0].id),
    手順: (id) => db.prepare('UPDATE WorkSteps SET done = 1 WHERE todo_id = ?').run(id),
    依存関係: (id) => api.createTodoDependency(api.createTodo({ title: '相手' }).id, id, 0),
    進捗ログ: (id) => api.writeNote(id),
    作業時間: (id) => { api.startTimer(id); api.stopTimer() },
    計測中: (id) => api.startTimer(id),
    今日の予定: (id) => api.addDailyPlanItem('2026-01-10', id),
    知らせる時刻: (id) => api.remind(id)
  }
  for (const [name, touch] of Object.entries(touches)) {
    const source = make(`手を付ける ${name}`, { recurrence_copy_subtasks: 1 })
    api.createSubTask(source.id, { title: '子' })
    db.prepare("INSERT INTO WorkSteps(id,todo_id,title,done,rank) VALUES (?,?,'手順',0,1)").run(`step-${name}`, source.id)
    const result = skip(source.id)
    touch(result.next.id)
    assert.deepEqual(api.undoSkipTodoRecurrence(source.id, result.created), { next_kept: true }, `${name}: 残す`)
    assert.ok(find(result.next.id), name)
    assert.equal(find(source.id).status, 'not_started', name)
  }
  const back = make('元に戻った変更')
  const kept = skip(back.id)
  api.updateTodo(kept.next.id, { progress: 20 })
  api.updateTodo(kept.next.id, { progress: 0, status: 'not_started' })
  api.reorderTodos([kept.next.id, back.id])
  assert.deepEqual(api.undoSkipTodoRecurrence(back.id, kept.created), { next_kept: false })
  // ほかのタスクを次回分だと言っても消さない
  const other = api.createTodo({ title: '無関係' })
  const named = skip(back.id)
  assert.deepEqual(api.undoSkipTodoRecurrence(back.id, { id: other.id, mark: named.created.mark }), { next_kept: false })
  assert.ok(find(other.id))

  // 二重に押したとき、先に完了・アーカイブされたとき、日程が変わっていたときは断る。次回分は増えない
  const refuse = (title, data, change, message) => {
    const todo = make(title, data)
    const shown = expected(find(todo.id))
    change(todo.id)
    const count = api.getAllTodos().length
    assert.throws(() => api.skipTodoRecurrence(todo.id, shown), message, title)
    assert.equal(api.getAllTodos().length, count, title)
  }
  refuse('二重', {}, skip, /もう飛ばしたかアーカイブ/)
  refuse('先に完了', {}, (id) => api.updateTodo(id, { status: 'done' }), /もう完了/)
  refuse('日程が変わった', {}, (id) => api.updateTodo(id, { due_date: '2026-01-09' }), /日程か繰り返しが変わって/)
  refuse('繰り返しをやめた', {}, (id) => api.updateTodo(id, { recurrence: null }), /日程か繰り返しが変わって/)
  refuse('土日をよけるようにした', {}, (id) => api.updateTodo(id, { recurrence_skip_weekends: 1 }), /日程か繰り返しが変わって/)
  refuse('繰り返しなし', { recurrence: null }, () => {}, /繰り返しのタスクではない/)
  refuse('日付なし', { due_date: null }, () => {}, /開始日も期限もない/)
  refuse('ToDoリスト', { list_mode: 1, due_date: null }, () => {}, /繰り返しのタスクではない/)
  assert.throws(() => api.skipTodoRecurrence(make('照合なし').id, undefined), /日程か繰り返しが変わって/)
  assert.throws(() => api.skipTodoRecurrence('missing', {}), /見つかりません/)
  assert.throws(() => api.undoSkipTodoRecurrence('missing', null), /見つかりません/)

  // 計測中に飛ばすと、そこまでの時間は今回分の作業ログに残る
  const timed = make('計測中')
  api.startTimer(timed.id)
  assert.equal(typeof skip(timed.id).stopped_timer_seconds, 'number')
  assert.equal(api.getWorkLogsByTodo(timed.id).length, 1)

  // 依存関係はアーカイブと同じ扱い（後続の日程は動かさず、先行が終わったものとして数える）
  const before2 = make('先行')
  const after = api.createTodo({ title: '後続', start_date: '2026-01-09', due_date: '2026-01-10' })
  api.createTodoDependency(before2.id, after.id, 0)
  const dates = [find(after.id).start_date, find(after.id).due_date]
  const linked = skip(before2.id)
  assert.deepEqual([find(after.id).start_date, find(after.id).due_date], dates)
  api.undoSkipTodoRecurrence(before2.id, linked.created)
  assert.deepEqual([find(after.id).start_date, find(after.id).due_date], dates)
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
}
