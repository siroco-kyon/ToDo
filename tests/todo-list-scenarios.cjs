const assert = require('node:assert/strict')

// ToDoリスト（期限なしで続くタスク）と、周期で未チェックに戻る項目を、デスクトップ版とサーバー版で同じように検証する。
module.exports = function checkTodoList(api) {
  const db = api.getDb()
  const doneOf = (id) => db.prepare('SELECT done FROM SubTasks WHERE id = ?').get(id).done
  const countChecks = (id) => db.prepare('SELECT COUNT(*) AS n FROM SubTaskChecks WHERE subtask_id = ?').get(id).n
  const setCompleted = (id, date) => db.prepare('UPDATE SubTasks SET done = 1, progress = 100, completed_at = ? WHERE id = ?').run(date.toISOString(), id)
  const local = (y, m, d, h = 9) => new Date(y, m - 1, d, h)

  // クイック追加の選択後にリストが変わっても意図しない場所へ書き込まない。
  const inbox = api.createTodo({ title: '追記先', status: 'active', list_mode: 1 })
  const append = (personal) => api.createSubTask(inbox.id, { title: '確認する', expected_list_personal: personal })
  assert.equal(append(false).todo_id, inbox.id)
  assert.throws(() => append(true), /公開範囲/)
  api.updateTodo(inbox.id, { status: 'on_hold' })
  assert.throws(() => append(false), /選び直し/)
  api.updateTodo(inbox.id, { status: 'done' })
  assert.throws(() => append(false), /選び直し/)
  api.updateTodo(inbox.id, { status: 'active', list_mode: 0 })
  assert.throws(() => append(false), /選び直し/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM SubTasks WHERE todo_id = ?').get(inbox.id).n, 1)

  // 繰り返し（次回分の作成）は持たない。期限は持てる（なしでもよい）
  const list = api.createTodo({
    title: '日々のToDo', status: 'active', start_date: '2026-10-01', due_date: '2026-10-20', recurrence: 'daily', list_mode: 1
  })
  assert.equal(list.list_mode, 1)
  assert.equal(list.due_date, '2026-10-20', '期限ありのToDoリスト')
  assert.equal(list.recurrence, null)
  assert.equal(api.createTodo({ title: '期限なしのリスト', status: 'active', list_mode: 1 }).due_date, null)
  assert.equal(api.updateTodo(list.id, { due_date: '2026-11-01' }).due_date, '2026-11-01', 'あとから期限を変えられる')
  assert.equal(api.updateTodo(list.id, { recurrence: 'weekly' }).recurrence, null, '繰り返し（次回分の作成）は入れない')

  // 項目の期限に合わせて親の期限を延ばさない（リストの期限はリストそのものの期限）
  const oneOff = api.createSubTask(list.id, { title: '見積もりに返信', due_date: '2026-12-01' })
  assert.equal(oneOff.parent_due_date_extended_to ?? null, null)
  assert.equal(api.getTodoById(list.id).due_date, '2026-11-01')
  assert.equal(api.updateTodo(list.id, { due_date: null }).due_date, null, '期限なしに戻せる')

  // 依存関係の再計算で、期限のないリストに期限を入れない（開始日だけずらす）。期限のあるリストは期間を保ってずらす
  const before = api.createTodo({ title: '先行タスク', status: 'active', start_date: '2026-10-01', due_date: '2026-10-05' })
  const noDueList = api.createTodo({ title: '後続の期限なしリスト', status: 'active', start_date: '2026-10-02', list_mode: 1 })
  const dueList = api.createTodo({ title: '後続の期限ありリスト', status: 'active', start_date: '2026-10-02', due_date: '2026-10-04', list_mode: 1 })
  api.createTodoDependency(before.id, noDueList.id, 0)
  api.createTodoDependency(before.id, dueList.id, 0)
  api.updateTodo(before.id, { due_date: '2026-10-09' })
  const shiftedNoDue = api.getTodoById(noDueList.id)
  assert.deepEqual([shiftedNoDue.start_date?.slice(0, 10), shiftedNoDue.due_date], ['2026-10-10', null])
  const shiftedDue = api.getTodoById(dueList.id)
  assert.deepEqual([shiftedDue.start_date?.slice(0, 10), shiftedDue.due_date?.slice(0, 10)], ['2026-10-10', '2026-10-12'])

  const daily = api.createSubTask(list.id, { title: 'メール確認', recurrence: 'daily' })
  const workdays = api.createSubTask(list.id, { title: '日報', recurrence: 'daily', recurrence_workdays: 1 })
  const weekly = api.createSubTask(list.id, { title: '週次バックアップの確認', recurrence: 'weekly' })
  const monthly = api.createSubTask(list.id, { title: '月次請求', recurrence: 'monthly' })
  assert.equal(daily.recurrence, 'daily')
  assert.equal(workdays.recurrence_workdays, 1)
  assert.equal(api.createSubTask(list.id, { title: '不正な値', recurrence: 'hourly' }).recurrence, null, '知らない周期は繰り返さない項目にする')

  // チェックするといまの周期の記録が残り、同じ周期のうちに外すと消える
  assert.equal(api.updateSubTask(daily.id, { done: true }).done, 1)
  assert.equal(countChecks(daily.id), 1)
  api.updateSubTask(daily.id, { done: false })
  assert.equal(countChecks(daily.id), 0)
  const progressLogs = db.prepare("SELECT COUNT(*) AS n FROM SubTaskChangeLogs WHERE subtask_id = ? AND field = 'progress'").get(daily.id).n
  assert.equal(progressLogs, 0, '繰り返しの項目のチェックは進捗の変化として残さない')

  // 周期の切り替わり。2026-10-09 は金曜、10-10 は土曜、10-12 は月曜（スポーツの日）、10-13 は火曜
  api.updateSubTask(weekly.id, { done: true })
  for (const item of [daily, workdays, weekly, monthly]) setCompleted(item.id, local(2026, 10, 9))
  setCompleted(oneOff.id, local(2026, 10, 1))
  assert.equal(api.resetRecurringSubTasks(local(2026, 10, 9, 18)), 0, '同じ日のうちは戻さない')
  api.resetRecurringSubTasks(local(2026, 10, 10))
  assert.equal(doneOf(daily.id), 0, '毎日は翌日に未チェックに戻る')
  assert.equal(doneOf(workdays.id), 1, '平日だけの項目は土曜には戻らない')
  assert.equal(doneOf(weekly.id), 1, '毎週は週の途中では戻らない')
  api.resetRecurringSubTasks(local(2026, 10, 12))
  assert.equal(doneOf(workdays.id), 1, '祝日の月曜も前の平日の分が続く')
  assert.equal(doneOf(weekly.id), 0, '毎週は月曜に戻る')
  assert.equal(doneOf(monthly.id), 1)
  api.resetRecurringSubTasks(local(2026, 10, 13))
  assert.equal(doneOf(workdays.id), 0, '次の平日に戻る')
  api.resetRecurringSubTasks(local(2026, 11, 1))
  assert.equal(doneOf(monthly.id), 0, '毎月は1日に戻る')
  assert.equal(doneOf(oneOff.id), 1, '繰り返さない項目は戻さない')
  assert.equal(countChecks(weekly.id), 1, '未チェックに戻してもチェックの記録は残す')

  // ふつうのタスクを ToDoリストにすると、繰り返しが外れ、完了しても次回分を作らない。期限は送った値になる
  const task = api.createTodo({ title: '延長し続けていたタスク', status: 'active', start_date: '2026-09-01', due_date: '2026-10-31', recurrence: 'weekly' })
  api.createSubTask(task.id, { title: '既存の項目', due_date: '2026-11-15' })
  assert.equal(api.getTodoById(task.id).due_date, '2026-11-15', 'ふつうのタスクは項目の期限に合わせて延びる')
  const converted = api.updateTodo(task.id, { list_mode: 1, due_date: null, expected_values: { list_mode: 0 } })
  assert.equal(converted.list_mode, 1)
  assert.equal(converted.due_date, null, '期限なしを選んで ToDoリストにした')
  assert.equal(converted.recurrence, null)
  const keepDue = api.createTodo({ title: '期限を残してリストにする', status: 'active', due_date: '2026-11-30' })
  assert.equal(api.updateTodo(keepDue.id, { list_mode: 1 }).due_date, '2026-11-30', '期限を送らなければ、そのまま残す')
  const countBefore = api.getAllTodos().length
  api.updateTodo(task.id, { status: 'done' })
  assert.equal(api.getAllTodos().length, countBefore, 'ToDoリストを終えても次回分は作らない')

  // ふつうのタスクに戻すと期限を入れられる
  const back = api.updateTodo(task.id, { list_mode: 0, due_date: '2026-12-01' })
  assert.equal(back.list_mode, 0)
  assert.equal(back.due_date, '2026-12-01')

  // 終えた ToDoリストの項目は未チェックに戻さない
  const ended = api.createTodo({ title: '終えたリスト', status: 'active', list_mode: 1 })
  const endedItem = api.createSubTask(ended.id, { title: '毎日の項目', recurrence: 'daily' })
  api.updateTodo(ended.id, { status: 'done' })
  setCompleted(endedItem.id, local(2026, 10, 9))
  api.resetRecurringSubTasks(local(2026, 10, 13))
  assert.equal(doneOf(endedItem.id), 1, '終えたリストの項目はそのまま')

  // ふつうのタスクに戻すと、項目の繰り返しを外す（見えないまま未チェックに戻り続けないように）
  api.updateTodo(ended.id, { status: 'active', list_mode: 0 })
  assert.equal(db.prepare('SELECT recurrence FROM SubTasks WHERE id = ?').get(endedItem.id).recurrence, null)
  api.resetRecurringSubTasks(local(2026, 10, 20))
  assert.equal(doneOf(endedItem.id), 1)
  // ふつうのタスクの項目には繰り返しを付けない
  assert.equal(api.createSubTask(ended.id, { title: '繰り返しを付けようとした項目', recurrence: 'daily' }).recurrence, null)
  assert.equal(api.updateSubTask(endedItem.id, { recurrence: 'weekly' }).recurrence, null)
  // 期間中の実施状況（報告タブ）。期間に重なる周期の数と、そのうちチェックした数
  const key = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const today = key(new Date())
  const yesterday = key(new Date(Date.now() - 86400000))
  const routine = api.createTodo({ title: '実施状況の確認', status: 'active', list_mode: 1 })
  const everyDay = api.createSubTask(routine.id, { title: '毎日の確認', recurrence: 'daily' })
  api.updateSubTask(everyDay.id, { done: true })
  const summaryOf = (id, from, to) => {
    const row = api.getSubTaskCheckSummaries(from, to).find((item) => item.subtask_id === id)
    return row && { periods: row.periods, checked: row.checked, checked_in_range: row.checked_in_range }
  }
  assert.deepEqual(summaryOf(everyDay.id, today, today), { periods: 1, checked: 1, checked_in_range: 1 })
  assert.deepEqual(summaryOf(everyDay.id, yesterday, yesterday), { periods: 0, checked: 0, checked_in_range: 0 }, '項目を作る前の周期は数えない')
  // 今日を含む周期（報告タブでは途中の回として、実施の回数に入れない）
  const currentKeyOf = (id, from, to) => api.getSubTaskCheckSummaries(from, to).find((item) => item.subtask_id === id).current_key
  assert.equal(currentKeyOf(everyDay.id, today, today), today)
  assert.equal(currentKeyOf(everyDay.id, yesterday, yesterday), null, '期間に重ならなければ null')
  // 毎月の周期は、今日より前の期間を選んでも、今月の分が続いていれば返す
  const everyMonth = api.createSubTask(routine.id, { title: '毎月の確認', recurrence: 'monthly' })
  db.prepare("UPDATE SubTasks SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(everyMonth.id)
  const monthStart = `${today.slice(0, 8)}01`
  assert.equal(currentKeyOf(everyMonth.id, monthStart, monthStart), monthStart)
  assert.equal(currentKeyOf(everyMonth.id, '2026-02-01', '2026-02-10'), null, '終わった月だけの期間なら null')

  // 期間の開始より前に始まった週も、期間に重なっていれば数える（2026-09-28 と 10-05 の週）
  const everyWeek = api.createSubTask(routine.id, { title: '毎週の確認', recurrence: 'weekly' })
  db.prepare("UPDATE SubTasks SET created_at = '2026-09-01T00:00:00.000Z' WHERE id = ?").run(everyWeek.id)
  const insertCheck = db.prepare('INSERT INTO SubTaskChecks (id, subtask_id, todo_id, period_key, user_id, checked_at) VALUES (?, ?, ?, ?, NULL, ?)')
  insertCheck.run('check-1', everyWeek.id, routine.id, '2026-09-28', local(2026, 9, 29).toISOString())
  assert.deepEqual(summaryOf(everyWeek.id, '2026-10-01', '2026-10-11'), { periods: 2, checked: 1, checked_in_range: 0 })
  insertCheck.run('check-2', everyWeek.id, routine.id, '2026-10-05', local(2026, 10, 7).toISOString())
  assert.deepEqual(summaryOf(everyWeek.id, '2026-10-01', '2026-10-11'), { periods: 2, checked: 2, checked_in_range: 1 })

  // ふつうのタスクの項目は対象外
  assert.equal(api.getSubTaskCheckSummaries('2026-10-01', today).some((item) => item.todo_id === task.id), false)

  // 戻る曜日・日付の指定。毎週水曜（3）、毎月31日（ない月は末日）
  const dayList = api.createTodo({ title: '曜日と日付の指定', status: 'active', list_mode: 1 })
  const wednesday = api.createSubTask(dayList.id, { title: '毎週水曜の項目', recurrence: 'weekly', recurrence_day: 3 })
  const monthEnd = api.createSubTask(dayList.id, { title: '月末の項目', recurrence: 'monthly', recurrence_day: 31 })
  assert.equal(wednesday.recurrence_day, 3)
  assert.equal(api.createSubTask(dayList.id, { title: '範囲外の曜日', recurrence: 'weekly', recurrence_day: 9 }).recurrence_day, null, '範囲外は既定にする')
  assert.equal(api.createSubTask(dayList.id, { title: '毎日に曜日', recurrence: 'daily', recurrence_day: 3 }).recurrence_day, null, '毎日には曜日を付けない')
  // 2026-10-13 は火曜、10-14 は水曜
  setCompleted(wednesday.id, local(2026, 10, 13))
  api.resetRecurringSubTasks(local(2026, 10, 13, 20))
  assert.equal(doneOf(wednesday.id), 1, '火曜のうちは戻さない')
  api.resetRecurringSubTasks(local(2026, 10, 14))
  assert.equal(doneOf(wednesday.id), 0, '水曜に戻る')
  setCompleted(wednesday.id, local(2026, 10, 14))
  api.resetRecurringSubTasks(local(2026, 10, 20))
  assert.equal(doneOf(wednesday.id), 1, '次の火曜までは戻さない')
  api.resetRecurringSubTasks(local(2026, 10, 21))
  assert.equal(doneOf(wednesday.id), 0, '次の水曜に戻る')
  // 31日の指定は、30日までの月は末日に戻る
  setCompleted(monthEnd.id, local(2026, 10, 31))
  api.resetRecurringSubTasks(local(2026, 11, 29))
  assert.equal(doneOf(monthEnd.id), 1)
  api.resetRecurringSubTasks(local(2026, 11, 30))
  assert.equal(doneOf(monthEnd.id), 0, '11月は30日に戻る')
  // 実施状況も水曜始まりの週で数える（10/1〜10/13 に重なるのは 9/30 と 10/7 の週）
  const wednesdayReport = api.createSubTask(dayList.id, { title: '水曜始まりの集計', recurrence: 'weekly', recurrence_day: 3 })
  db.prepare("UPDATE SubTasks SET created_at = '2026-09-01T00:00:00.000Z' WHERE id = ?").run(wednesdayReport.id)
  insertCheck.run('check-wed', wednesdayReport.id, dayList.id, '2026-10-07', local(2026, 10, 8).toISOString())
  assert.deepEqual(summaryOf(wednesdayReport.id, '2026-10-01', '2026-10-13'), { periods: 2, checked: 1, checked_in_range: 1 })
  const wednesdayKeys = api.getSubTaskCheckSummaries('2026-10-01', '2026-10-13').find((row) => row.subtask_id === wednesdayReport.id)
  assert.deepEqual([...wednesdayKeys.period_keys], ['2026-09-30', '2026-10-07'], '報告タブの日ごとのマス用に周期の始まりを返す')
  assert.deepEqual([...wednesdayKeys.checked_keys], ['2026-10-07'])
  // 周期だけ変えたら、戻る曜日・日付は既定に戻す
  assert.equal(api.updateSubTask(wednesday.id, { recurrence: 'monthly' }).recurrence_day, null)
  assert.equal(api.updateSubTask(wednesday.id, { recurrence_day: 25 }).recurrence_day, 25)
  assert.equal(api.updateSubTask(wednesday.id, { title: '名前だけ変える' }).recurrence_day, 25, 'ほかの変更では変えない')

  // 周期を変えたら、これまでのチェックを新しい周期に付け直す（月曜→水曜で、月曜のチェックが取りこぼしにならない）
  const moved = api.createSubTask(dayList.id, { title: '月曜から水曜へ', recurrence: 'weekly' })
  db.prepare("UPDATE SubTasks SET created_at = '2026-09-01T00:00:00.000Z' WHERE id = ?").run(moved.id)
  insertCheck.run('check-mon-1', moved.id, dayList.id, '2026-09-28', local(2026, 9, 28, 9).toISOString())
  insertCheck.run('check-mon-2', moved.id, dayList.id, '2026-10-05', local(2026, 10, 5, 9).toISOString())
  const keysOf = (id, from, to) => {
    const row = api.getSubTaskCheckSummaries(from, to).find((item) => item.subtask_id === id)
    return { periods: [...row.period_keys], checked: [...row.checked_keys] }
  }
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-11'), { periods: ['2026-09-28', '2026-10-05'], checked: ['2026-09-28', '2026-10-05'] })
  api.updateSubTask(moved.id, { recurrence_day: 3 })
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-11'), { periods: ['2026-09-23', '2026-09-30', '2026-10-07'], checked: ['2026-09-23', '2026-09-30'] },
    'チェックした日を含む水曜始まりの週に付け直す')
  api.updateSubTask(moved.id, { recurrence: 'daily' })
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-05').checked, ['2026-09-28', '2026-10-05'], '毎日に変えるとチェックした日に戻る')
  // 同じ周期に重なったチェックは1回と数える（毎日→毎週）。記録は残し、毎日に戻したら元の数に戻る
  insertCheck.run('check-tue', moved.id, dayList.id, '2026-10-06', local(2026, 10, 6, 9).toISOString())
  api.updateSubTask(moved.id, { recurrence: 'weekly' })
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-11').checked, ['2026-09-28', '2026-10-05'])
  api.updateSubTask(moved.id, { recurrence: 'daily' })
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-11').checked, ['2026-09-28', '2026-10-05', '2026-10-06'], '選び間違えて戻しても、チェックの記録を失わない')
  // 毎日のチェックが同じ週に2件あっても、毎週にしてからチェックを外すと、その週は未実施になる
  const thisWeek = api.createSubTask(dayList.id, { title: '今週の確認', recurrence: 'weekly', recurrence_day: new Date().getDay() })
  insertCheck.run('check-this-1', thisWeek.id, dayList.id, '2000-01-01', new Date().toISOString())
  api.updateSubTask(thisWeek.id, { done: true })
  api.updateSubTask(thisWeek.id, { done: false })
  assert.equal(countChecks(thisWeek.id), 0)

  // 決まりを変える前の記録が同じ周期の番号を使っていても、今日のチェックを数える
  insertCheck.run('check-old-key', thisWeek.id, dayList.id, today, local(2026, 10, 6, 9).toISOString())
  api.updateSubTask(thisWeek.id, { done: true })
  assert.deepEqual(keysOf(thisWeek.id, today, today).checked, [today])

  // 済みの項目を繰り返しにしたら、画面と同じく今の回は済みと数える
  const wasOnce = api.createSubTask(dayList.id, { title: '済みから毎日へ' })
  api.updateSubTask(wasOnce.id, { done: true })
  api.updateSubTask(wasOnce.id, { recurrence: 'daily' })
  assert.deepEqual(keysOf(wasOnce.id, today, today).checked, [today])
  const longAgo = api.createSubTask(dayList.id, { title: '前に済んだもの' })
  setCompleted(longAgo.id, local(2026, 10, 1))
  api.updateSubTask(longAgo.id, { recurrence: 'daily' })
  assert.equal(countChecks(longAgo.id), 0, '前の回の済みは、今の回の記録にしない')

  // チェックを外した項目は 0%。ふつうのタスクに戻しても、途中まで進んだようには見せない
  const unchecked = api.createTodo({ title: '外した項目', status: 'active', list_mode: 1 })
  const items = [{ recurrence: 'daily' }, {}].map((data) => api.createSubTask(unchecked.id, { title: '項目', ...data, progress: 100 }))
  for (const item of items) assert.equal(api.updateSubTask(item.id, { done: false }).progress, 0)
  // 前の版が 99% にした行も直す
  db.prepare('UPDATE SubTasks SET progress = 99 WHERE id = ?').run(items[0].id)
  api.updateTodo(unchecked.id, { list_mode: 0 })
  assert.deepEqual(api.getSubTasksByTodo(unchecked.id).map((item) => [item.status, item.progress]), [['not_started', 0], ['not_started', 0]])

  // 期限より後の項目があるリストをタスクに変えたら、その場で期限をそろえる（あとで名前を直したときに動かないように）
  const late = api.createTodo({ title: '期限より後の項目', list_mode: 1, start_date: '2028-01-04', due_date: '2028-01-08' })
  const lateItem = api.createSubTask(late.id, { title: '項目', due_date: '2028-01-15' })
  const turned = api.updateTodo(late.id, { list_mode: 0 })
  assert.deepEqual([turned.due_date, Boolean(turned.gantt_undo_id), turned.schedule_moved_count], ['2028-01-15', true, undefined])
  api.updateSubTask(lateItem.id, { title: '名前だけ変更' })
  assert.equal(api.getTodoById(late.id).due_date, '2028-01-15')
  assert.equal(api.updateTodo(api.createTodo({ title: '期限なし', list_mode: 1 }).id, { list_mode: 0 }).due_date, null)

  // 消した繰り返しの項目を元に戻すと、実施の記録も戻る
  const recorded = keysOf(moved.id, '2026-09-28', '2026-10-11')
  const order = api.getSubTasksByTodo(dayList.id).map((item) => item.id)
  api.deleteSubTask(moved.id)
  api.restoreSubTask(moved.id)
  assert.deepEqual(keysOf(moved.id, '2026-09-28', '2026-10-11'), recorded)
  assert.deepEqual(api.getSubTasksByTodo(dayList.id).map((item) => item.id), order)

  // 毎年。月日は「月×100＋日」（10月18日 → 1018）。未設定は1月1日、2/29 は平年なら 2/28 に戻る
  const yearlyList = api.createTodo({ title: '毎年の項目', status: 'active', list_mode: 1 })
  const renewal = api.createSubTask(yearlyList.id, { title: '保険の更新', recurrence: 'yearly', recurrence_day: 1018 })
  assert.equal(renewal.recurrence, 'yearly')
  assert.equal(renewal.recurrence_day, 1018)
  assert.equal(api.createSubTask(yearlyList.id, { title: '範囲外の月日', recurrence: 'yearly', recurrence_day: 1340 }).recurrence_day, null, '範囲外は既定にする')
  setCompleted(renewal.id, local(2026, 10, 18))
  api.resetRecurringSubTasks(local(2027, 10, 17, 20))
  assert.equal(doneOf(renewal.id), 1, '次の年の前日までは戻さない')
  api.resetRecurringSubTasks(local(2027, 10, 18))
  assert.equal(doneOf(renewal.id), 0, '次の年の同じ月日に戻る')
  const leap = api.createSubTask(yearlyList.id, { title: 'うるう日', recurrence: 'yearly', recurrence_day: 229 })
  setCompleted(leap.id, local(2028, 2, 29))
  api.resetRecurringSubTasks(local(2029, 2, 27))
  assert.equal(doneOf(leap.id), 1)
  api.resetRecurringSubTasks(local(2029, 2, 28))
  assert.equal(doneOf(leap.id), 0, '平年は 2/28 に戻る')
  const yearlyReport = api.createSubTask(yearlyList.id, { title: '毎年の集計', recurrence: 'yearly', recurrence_day: 401 })
  db.prepare("UPDATE SubTasks SET created_at = '2024-01-01T00:00:00.000Z' WHERE id = ?").run(yearlyReport.id)
  insertCheck.run('check-year', yearlyReport.id, yearlyList.id, '2025-04-01', local(2025, 4, 3).toISOString())
  assert.deepEqual(keysOf(yearlyReport.id, '2025-01-01', '2026-06-30'), { periods: ['2024-04-01', '2025-04-01', '2026-04-01'], checked: ['2025-04-01'] },
    '毎年は4/1始まりの年で数える')

  // リストの項目を完了していなくても、手順は周期ごとに戻す。単発の手順は維持する。
  const stepList = api.createTodo({ title: '点検', status: 'active', list_mode: 1 })
  const dailyItem = api.createSubTask(stepList.id, { title: '始業', recurrence: 'daily', recurrence_workdays: 1 })
  const onceItem = api.createSubTask(stepList.id, { title: '初期設定' })
  const stepInsert = db.prepare('INSERT INTO WorkSteps(id,todo_id,subtask_id,title,rank,done,checked_at) VALUES(?,?,?,?,0,1,?)')
  for (const item of [dailyItem, onceItem]) {
    stepInsert.run(item.id, stepList.id, item.id, '確認', local(2026, 10, 9).toISOString())
  }
  const stepDone = item => db.prepare('SELECT done FROM WorkSteps WHERE subtask_id=?').pluck().get(item.id)
  api.resetRecurringSubTasks(local(2026, 10, 12))
  assert.equal(stepDone(dailyItem), 1, '祝日は前営業日のチェックを保つ')
  api.resetRecurringSubTasks(local(2026, 10, 13))
  assert.equal(stepDone(dailyItem), 0)
  assert.equal(stepDone(onceItem), 1)
  assert.equal(countChecks(dailyItem.id), 0, '手順のチェックだけでは親の完了記録を作らない')
}
