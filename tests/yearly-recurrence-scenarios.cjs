const assert = require('node:assert/strict')

// タスクの繰り返し「毎年」を、デスクトップ版とサーバー版の DB で同じように確かめる。
// 次回分は完了した日ではなく前回の開始日・期限から1年ずらす（毎日・毎週・毎月と同じ）。
module.exports = function checkYearlyRecurrence(api) {
  const db = api.getDb()
  const dateOf = (value) => value ? value.slice(0, 10) : null
  /** 完了にして、作られた次回分を返す */
  const completeAndNext = (todo, data = { status: 'done' }) => {
    const before = new Set(api.getAllTodos().map((item) => item.id))
    const result = api.updateTodo(todo.id, data)
    const created = api.getAllTodos().filter((item) => !before.has(item.id))
    assert.equal(created.length, 1, `「${todo.title}」の次回分が1件できる`)
    assert.equal(result.recurrence_created_id, created[0].id)
    assert.equal(created[0].recurrence_source_id, todo.id)
    return created[0]
  }

  // 通常の日付: 開始日・期限とも同じ月日の翌年
  const anniversary = api.createTodo({
    title: '創立記念日の準備', status: 'active', priority: 4, start_date: '2026-10-11', due_date: '2026-10-18', recurrence: 'yearly'
  })
  assert.equal(anniversary.recurrence, 'yearly', '毎年を保存できる')
  const nextAnniversary = completeAndNext(anniversary)
  assert.equal(nextAnniversary.title, '創立記念日の準備')
  assert.equal(nextAnniversary.recurrence, 'yearly', '次回分も毎年')
  assert.equal(nextAnniversary.status, 'not_started')
  assert.equal(nextAnniversary.priority, 4, '優先度を引き継ぐ')
  assert.deepEqual([dateOf(nextAnniversary.start_date), dateOf(nextAnniversary.due_date)], ['2027-10-11', '2027-10-18'])
  assert.equal(api.getTodoById(anniversary.id).status, 'done', '元のタスクは完了のまま')

  // 2/29: 次の年（平年）は 2/28。次回分をさらに完了しても続く
  const leap = api.createTodo({ title: 'うるう日の点検', status: 'active', start_date: '2028-02-20', due_date: '2028-02-29', recurrence: 'yearly' })
  const nextLeap = completeAndNext(leap)
  assert.deepEqual([dateOf(nextLeap.start_date), dateOf(nextLeap.due_date)], ['2029-02-20', '2029-02-28'], '2/29 は平年なら 2/28')
  const nextNextLeap = completeAndNext(nextLeap)
  assert.equal(dateOf(nextNextLeap.due_date), '2030-02-28')

  // 12/31: 年をまたいで翌年の 12/31
  const yearEnd = api.createTodo({ title: '年末の棚卸し', status: 'active', start_date: '2026-12-01', due_date: '2026-12-31', recurrence: 'yearly' })
  const nextYearEnd = completeAndNext(yearEnd)
  assert.deepEqual([dateOf(nextYearEnd.start_date), dateOf(nextYearEnd.due_date)], ['2027-12-01', '2027-12-31'])

  // 完了を取り消してもう一度完了にしても、次回分を重ねて作らない
  const reopened = api.createTodo({ title: '取り消して完了し直す', status: 'active', due_date: '2026-11-03', recurrence: 'yearly' })
  completeAndNext(reopened)
  api.updateTodo(reopened.id, { status: 'active' })
  const countBeforeRedo = api.getAllTodos().length
  api.updateTodo(reopened.id, { status: 'done' })
  assert.equal(api.getAllTodos().length, countBeforeRedo, '同じ次回分があれば作らない')
  assert.equal(api.getAllTodos().filter((item) => item.title === '取り消して完了し直す' && item.status !== 'done').length, 1)

  // 日付のないタスクは、日付なしの次回分を作る（ほかの繰り返しと同じ）
  const undated = api.createTodo({ title: '日付なしの毎年', status: 'active', recurrence: 'yearly' })
  const nextUndated = completeAndNext(undated)
  assert.deepEqual([nextUndated.start_date, nextUndated.due_date, nextUndated.recurrence], [null, null, 'yearly'])
  // 次回分を完了すれば、その次の回を作る（前の回が残っていても重複とは見なさない）
  completeAndNext(nextUndated)
  // 取り消して完了し直したときは重ねない
  api.updateTodo(undated.id, { status: 'active' })
  const countBeforeUndatedRedo = api.getAllTodos().length
  api.updateTodo(undated.id, { status: 'done' })
  assert.equal(api.getAllTodos().length, countBeforeUndatedRedo)

  // サブタスクも引き継ぐ設定なら、サブタスクの日付も1年ずらす
  const withSubTasks = api.createTodo({
    title: '健康診断の手配', status: 'active', start_date: '2026-09-01', due_date: '2026-10-31', recurrence: 'yearly', recurrence_copy_subtasks: 1
  })
  api.createSubTask(withSubTasks.id, { title: '病院を予約', start_date: '2026-09-01', due_date: '2026-09-15' })
  api.createSubTask(withSubTasks.id, { title: '案内を送る', due_date: '2026-10-01' })
  const childId = api.getSubTasksByTodo(withSubTasks.id)[1].id
  const addStep = db.prepare('INSERT INTO WorkSteps(id,todo_id,subtask_id,title,done,rank,checked_at) VALUES (?,?,?,?,1,?,?)')
  addStep.run('parent-check', withSubTasks.id, null, '親の確認', 1, '2026-10-10')
  addStep.run('child-check', withSubTasks.id, childId, '子の確認', 2, '2026-10-10')
  const nextWithSubTasks = completeAndNext(withSubTasks)
  const copied = api.getSubTasksByTodo(nextWithSubTasks.id)
  const checks = db.prepare('SELECT subtask_id,title,done,rank,checked_at FROM WorkSteps WHERE todo_id=? ORDER BY rank').raw()
  assert.deepEqual(checks.all(nextWithSubTasks.id), [[null,'親の確認',0,1,null],[copied[1].id,'子の確認',0,2,null]])
  assert.deepEqual(checks.all(withSubTasks.id).map(row => row[2]), [1,1])
  assert.deepEqual(copied.map((item) => [item.title, dateOf(item.start_date), dateOf(item.due_date), item.done]), [
    ['病院を予約', '2027-09-01', '2027-09-15', 0],
    ['案内を送る', null, '2027-10-01', 0]
  ])

  // 土日・祝日をスキップする設定も、ほかの繰り返しと同じように効く
  // 2026-10-17（土）の次の年は 2027-10-17（日）→ 月曜の 10/18
  const weekend = api.createTodo({ title: '土日をよける毎年', status: 'active', due_date: '2026-10-17', recurrence: 'yearly', recurrence_skip_weekends: 1 })
  assert.equal(dateOf(completeAndNext(weekend).due_date), '2027-10-18')
  // 2027-01-01（金・元日）→ 祝日をよけると 1/2（土）、土日もよけると 1/4（月）
  const holiday = api.createTodo({ title: '祝日をよける毎年', status: 'active', due_date: '2026-01-01', recurrence: 'yearly', recurrence_skip_holidays: 1 })
  assert.equal(dateOf(completeAndNext(holiday).due_date), '2027-01-02')
  const both = api.createTodo({ title: '両方よける毎年', status: 'active', due_date: '2026-01-01', recurrence: 'yearly', recurrence_skip_holidays: 1, recurrence_skip_weekends: 1 })
  assert.equal(dateOf(completeAndNext(both).due_date), '2027-01-04')

  // 進捗を100%にして完了したときも次回分を作る
  const byProgress = api.createTodo({ title: '進捗で完了する毎年', status: 'active', due_date: '2026-06-30', recurrence: 'yearly' })
  assert.equal(dateOf(completeAndNext(byProgress, { progress: 100 }).due_date), '2027-06-30')

  // 既存のタスクを毎年に変える（繰り返しなし → 毎年、毎月 → 毎年）
  const plain = api.createTodo({ title: '繰り返しなしだったタスク', status: 'not_started', start_date: '2026-03-01', due_date: '2026-03-31' })
  assert.equal(plain.recurrence, null)
  assert.equal(api.updateTodo(plain.id, { recurrence: 'yearly' }).recurrence, 'yearly')
  const nextPlain = completeAndNext(plain)
  assert.deepEqual([dateOf(nextPlain.start_date), dateOf(nextPlain.due_date), nextPlain.recurrence], ['2027-03-01', '2027-03-31', 'yearly'])
  const monthly = api.createTodo({ title: '毎月だったタスク', status: 'active', due_date: '2026-01-31', recurrence: 'monthly' })
  api.updateTodo(monthly.id, { recurrence: 'yearly' })
  assert.equal(dateOf(completeAndNext(monthly).due_date), '2027-01-31', '毎月から変えると翌年の同じ日')
  // 毎年 → なしに戻すと、完了しても次回分を作らない
  const stop = api.createTodo({ title: '毎年をやめるタスク', status: 'active', due_date: '2026-05-01', recurrence: 'yearly' })
  assert.equal(api.updateTodo(stop.id, { recurrence: null }).recurrence, null)
  const countBeforeStop = api.getAllTodos().length
  api.updateTodo(stop.id, { status: 'done' })
  assert.equal(api.getAllTodos().length, countBeforeStop, '繰り返しをやめたら次回分は作らない')

  // これまでの繰り返しの動きは変わらない（毎月は末日に丸める）
  const legacyMonthly = api.createTodo({ title: '月末の締め', status: 'active', due_date: '2026-01-31', recurrence: 'monthly' })
  assert.equal(dateOf(completeAndNext(legacyMonthly).due_date), '2026-02-28')
  const legacyWeekly = api.createTodo({ title: '週次の会議', status: 'active', due_date: '2026-12-28', recurrence: 'weekly' })
  assert.equal(dateOf(completeAndNext(legacyWeekly).due_date), '2027-01-04')

  // ToDoリストは繰り返し（次回分の作成）を持たない。毎年でも同じ
  const list = api.createTodo({ title: '毎年のリスト', status: 'active', list_mode: 1, recurrence: 'yearly' })
  assert.equal(list.recurrence, null)
  assert.equal(api.updateTodo(list.id, { recurrence: 'yearly' }).recurrence, null)

  const first = api.createTodo({ title: '月末の親子', due_date: '2026-01-31', recurrence: 'monthly', recurrence_copy_subtasks: 1 })
  api.createSubTask(first.id, { title: '月末の子', due_date: '2026-01-31' })
  const march = completeAndNext(completeAndNext(first))
  assert.equal(march.due_date, '2026-03-31')
  assert.equal(api.getSubTasksByTodo(march.id)[0].due_date, '2026-03-31')
  assert.equal(completeAndNext(completeAndNext(nextNextLeap)).due_date, '2032-02-29')
  const weekly = { due_date: '2026-10-05', recurrence: 'weekly', recurrence_skip_holidays: 1 }
  const monday = completeAndNext(api.createTodo({ title: '祝日の週', ...weekly }))
  assert.equal(monday.due_date, '2026-10-13')
  assert.equal(completeAndNext(monday).due_date, '2026-10-19')
  const reset = completeAndNext(api.createTodo({ title: '日付の手直し', ...weekly }))
  api.updateTodo(reset.id, { due_date: '2026-10-14' })
  assert.equal(completeAndNext(reset).due_date, '2026-10-21')
  const friday = api.createTodo({ title: '毎日', due_date: '2026-10-09', recurrence: 'daily', recurrence_skip_weekends: 1 })
  assert.equal(completeAndNext(completeAndNext(friday)).due_date, '2026-10-13')
  const pair = [1, 2].map(() => api.createTodo({ title: '同名の別系列', ...weekly }))
  const copies = pair.map(task => completeAndNext(task))
  api.updateTodo(copies[0].id, { title: '変更した次回分', due_date: '2026-11-01' })
  api.updateTodo(pair[0].id, { status: 'active' })
  assert.equal(api.updateTodo(pair[0].id, { status: 'done' }).recurrence_created_id, undefined)
  const legacy = api.createTodo({ title: '以前の版', ...weekly })
  const old = completeAndNext(legacy)
  db.prepare('UPDATE Todos SET recurrence_source_id = NULL, recurrence_basis = NULL WHERE id = ?').run(old.id)
  api.updateTodo(legacy.id, { status: 'active' })
  assert.equal(api.updateTodo(legacy.id, { status: 'done' }).recurrence_created_id, undefined)
  db.prepare("INSERT INTO Categories(id, name, created_at) VALUES ('other-category','別分類',?)").run(new Date().toISOString())
  api.updateTodo(old.id, { category_id: 'other-category' })
  api.updateTodo(legacy.id, { status: 'active' })
  completeAndNext(legacy)

  const prior = api.createTodo({ title: '先行', due_date: '2026-12-01' })
  for (const status of ['done', 'archived', 'active']) {
    const later = api.createTodo({ title: '後続' + status, due_date: '2026-12-02' })
    api.createTodoDependency(prior.id, later.id)
    if (status === 'archived') api.archiveTodo(later.id)
    else api.updateTodo(later.id, { status })
  }
  api.updateTodo(prior.id, { due_date: '2026-12-17' })
  const after = title => api.getAllTodos().find(t => t.title === '後続' + title).due_date
  assert.equal(after('done'), '2026-12-02')
  assert.equal(after('archived'), '2026-12-02')
  assert.equal(after('active'), '2026-12-18')

  // 入力チェック: 知らない値は保存しない（作成・更新とも）。更新に失敗したときは元の値のまま
  assert.throws(() => api.createTodo({ title: '不正な繰り返し', recurrence: 'biweekly' }), /繰り返しの指定が正しくありません/)
  assert.equal(api.getAllTodos().some((item) => item.title === '不正な繰り返し'), false)
  const guarded = api.createTodo({ title: '値を守るタスク', status: 'active', recurrence: 'yearly' })
  assert.throws(() => api.updateTodo(guarded.id, { recurrence: 'hourly' }), /繰り返しの指定が正しくありません/)
  assert.equal(api.getTodoById(guarded.id).recurrence, 'yearly')
  assert.equal(api.updateTodo(guarded.id, { recurrence: '' }).recurrence, null, '空は「なし」')

  // DB の制約: アプリを通さずに書いても、知らない値は入らない。既にある正しい値は読める
  assert.throws(() => db.prepare("UPDATE Todos SET recurrence = 'hourly' WHERE id = ?").run(guarded.id), /繰り返しの指定が正しくありません/)
  assert.throws(() => db.prepare(`INSERT INTO Todos (id, title, sort_order, recurrence, created_at, updated_at)
    VALUES ('bad-recurrence', 'x', 0, 'fortnightly', '2026-10-18', '2026-10-18')`).run(), /繰り返しの指定が正しくありません/)
  db.prepare("UPDATE Todos SET recurrence = 'yearly' WHERE id = ?").run(guarded.id)
  db.prepare('UPDATE Todos SET recurrence = NULL WHERE id = ?').run(guarded.id)
  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'todos_recurrence_%' ORDER BY name").all().map((row) => row.name)
  assert.deepEqual(triggers, ['todos_recurrence_insert_check', 'todos_recurrence_update_check'])
  // 繰り返し以外の列を書き換えるときは確かめない（古いデータに思わぬ値があっても、ほかの編集は止めない）
  db.exec('DROP TRIGGER todos_recurrence_update_check')
  db.prepare("UPDATE Todos SET recurrence = 'quarterly' WHERE id = ?").run(guarded.id)
  api.installTodoRecurrenceConstraint(db)
  assert.equal(api.updateTodo(guarded.id, { title: '値を守るタスク（改名）' }).title, '値を守るタスク（改名）')
  const countBeforeUnknown = api.getAllTodos().length
  api.updateTodo(guarded.id, { status: 'done' })
  assert.equal(api.getAllTodos().length, countBeforeUnknown, '知らない値の繰り返しは次回分を作らない')

  // ─── 細かい決まり（N週ごと・第○曜日・最終営業日） ───
  const datesOf = (item) => [dateOf(item.start_date), dateOf(item.due_date)]
  const ruled = (title, recurrence, recurrence_rule, start_date, due_date, extra = {}) =>
    api.createTodo({ title, status: 'active', recurrence, recurrence_rule, start_date, due_date, ...extra })
  const second = ruled('月例の更新', 'monthly', 'nth:2:3', '2027-01-11', '2027-01-13', { recurrence_copy_subtasks: 1 })
  assert.deepEqual([second.recurrence, second.recurrence_rule], ['monthly', 'nth:2:3'])
  api.createSubTask(second.id, { title: '事前の連絡', start_date: '2027-01-06', due_date: '2027-01-08' })
  const secondFeb = completeAndNext(second)
  assert.deepEqual([secondFeb.recurrence, secondFeb.recurrence_rule], ['monthly', 'nth:2:3'], '次回分も同じ決まり')
  assert.deepEqual(datesOf(secondFeb), ['2027-02-08', '2027-02-10'], '期限と開始日の間隔を保つ')
  assert.deepEqual(datesOf(api.getSubTasksByTodo(secondFeb.id)[0]), ['2027-02-03', '2027-02-05'], 'サブタスクも同じ日数だけ動く')
  api.updateTodo(second.id, { status: 'active' })
  assert.equal(api.updateTodo(second.id, { status: 'done' }).recurrence_created_id, undefined, '取り消して完了し直しても重ねない')
  assert.deepEqual(datesOf(completeAndNext(secondFeb)), ['2027-03-08', '2027-03-10'])
  assert.deepEqual(datesOf(completeAndNext(completeAndNext(ruled('隔週の点検', 'weekly', 'weeks:2:3', null, '2026-12-16')))), [null, '2027-01-13'])
  const closing = completeAndNext(ruled('月末の締め（営業日）', 'monthly', 'last-workday', '2028-03-29', '2028-03-31'))
  assert.deepEqual(datesOf(closing), ['2028-04-26', '2028-04-28'], '土日と祝日をよけた月の最後の日')
  api.updateTodo(closing.id, { due_date: '2028-04-27' })
  assert.equal(dateOf(completeAndNext(closing).due_date), '2028-05-31', '早めた回のあとも、同じ月の分を作り直さない')
  // 手で作った初回も同じ。決まりに当たらない日から直したときは、その月の分を作る
  const early = ruled('初回を早めた締め', 'monthly', 'last-workday', '2027-01-26', '2027-01-29')
  api.updateTodo(early.id, { due_date: '2027-01-28' })
  api.updateTodo(early.id, { due_date: '2027-01-27' })
  assert.deepEqual(datesOf(completeAndNext(early)), ['2027-02-25', '2027-02-26'])
  const offDay = ruled('決まりの前の日から', 'monthly', 'last-workday', null, '2027-01-27')
  api.updateTodo(offDay.id, { due_date: '2027-01-28' })
  assert.equal(dateOf(completeAndNext(offDay).due_date), '2027-01-29')
  // 始める月を選び直しただけのとき（変えたあとも決まりに当たる日）と、動かしてから元に戻したときは、その日付から数える
  const earlier = ruled('始める月を直した第2水曜', 'monthly', 'nth:2:3', null, '2027-03-10')
  api.updateTodo(earlier.id, { due_date: '2027-02-10' })
  assert.equal(dateOf(completeAndNext(earlier).due_date), '2027-03-10')
  const shifted = ruled('動かして戻した第2水曜', 'monthly', 'nth:2:3', null, '2027-02-05')
  const shift = { ids: [shifted.id], kind: 'shift', days: 5, business: false }
  const moved = api.batchTodos({ ...shift, expected: api.batchTodos(shift, 'u1', () => {}).signature }, 'u1', () => {})
  assert.equal(dateOf(api.getTodoById(shifted.id).due_date), '2027-02-10')
  api.batchTodos({ undo: moved.undo_id }, 'u1', () => {})
  assert.equal(dateOf(completeAndNext(api.getTodoById(shifted.id)).due_date), '2027-02-10')
  const undatedRule = completeAndNext(ruled('日付なしの第2水曜', 'monthly', 'nth:2:3', null, null))
  assert.deepEqual([...datesOf(undatedRule), undatedRule.recurrence_rule], [null, null, 'nth:2:3'])
  // 今までの繰り返しには決まりが付かない
  assert.equal(api.createTodo({ title: '決まりのない毎月', recurrence: 'monthly' }).recurrence_rule, null)
  // 変更: 決まりだけ・種類だけ・両方。種類が変わって合わなくなった決まりは外す
  const edited = api.createTodo({ title: '決まりを変える', due_date: '2027-01-13', recurrence: 'monthly' })
  assert.equal(api.updateTodo(edited.id, { recurrence_rule: 'nth:last:5', expected_values: { recurrence_rule: null } }).recurrence_rule, 'nth:last:5')
  assert.throws(() => api.updateTodo(edited.id, { recurrence_rule: 'last-workday', expected_values: { recurrence_rule: 'nth:2:3' } }), /繰り返し.*変更されています/)
  assert.equal(api.updateTodo(edited.id, { recurrence: 'monthly', title: '決まりを変える2' }).recurrence_rule, 'nth:last:5')
  assert.throws(() => api.updateTodo(edited.id, { recurrence_rule: 'weeks:2:3' }), /細かい指定が正しくありません/)
  assert.deepEqual(api.getTodoById(edited.id).recurrence_rule, 'nth:last:5')
  const biweekly = api.updateTodo(edited.id, { recurrence: 'weekly', recurrence_rule: 'weeks:2:3' })
  assert.deepEqual([biweekly.recurrence, biweekly.recurrence_rule], ['weekly', 'weeks:2:3'])
  assert.equal(api.updateTodo(edited.id, { recurrence: 'monthly' }).recurrence_rule, null, '決まりを知らない画面で種類だけ変えたとき')
  api.updateTodo(edited.id, { recurrence_rule: 'nth:2:3' })
  assert.deepEqual([api.updateTodo(edited.id, { list_mode: 1 })].map((item) => [item.recurrence, item.recurrence_rule]), [[null, null]], 'ToDoリストにすると決まりも外す')
  assert.equal(api.updateTodo(edited.id, { recurrence_rule: 'nth:2:3' }).recurrence_rule, null)
  // 変更履歴には表記で残す
  const logged = db.prepare("SELECT new_value FROM TodoChangeLogs WHERE todo_id = ? AND field = 'recurrence' ORDER BY rowid").all(edited.id).map((row) => row.new_value)
  assert.deepEqual(logged, ['毎月 最終金曜', '2週ごと 水曜', 'monthly', '毎月 第2水曜', null])
  // 古い版が種類だけ書き換えた行・読めない決まりは、ふつうの毎週・毎月として続ける
  const stale = ruled('古い版で変えた行', 'monthly', 'nth:2:3', null, '2027-01-13')
  db.prepare("UPDATE Todos SET recurrence = 'weekly' WHERE id = ?").run(stale.id)
  const staleNext = completeAndNext(stale)
  assert.deepEqual([dateOf(staleNext.due_date), staleNext.recurrence_rule], ['2027-01-20', null])
  const unknownRule = ruled('新しい版の決まり', 'monthly', 'nth:2:3', null, '2027-01-13')
  db.prepare("UPDATE Todos SET recurrence_rule = 'quarter-end' WHERE id = ?").run(unknownRule.id)
  assert.equal(dateOf(completeAndNext(unknownRule).due_date), '2027-02-13')
}
