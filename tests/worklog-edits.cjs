const assert = require('node:assert/strict')

// 保留の試験と同じ隔離DBを使う。時刻は固定し、日付と「今日」の境界も両モードでそろえる。
module.exports = function checkWorkLogs(api) {
  const RealDate = Date
  const now = new RealDate(2031, 5, 12, 16, 30, 25, 432).getTime()
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  try {
    const db = api.getDb()
    const time = (h, m, s = 0, ms = 0) => new Date(2031, 5, 12, h, m, s, ms).toISOString()
    const first = api.createTodo({ title: '修正対象', status: 'active' })
    const other = api.createTodo({ title: '隣の作業', status: 'active' })
    const log = () => api.getWorkLogsByTodo(first.id).find((row) => !row.user_id || row.user_id === 'u1')
    const startAt = (id, iso) => {
      api.startTimer(id)
      db.prepare('UPDATE RunningState SET start_time=? WHERE todo_id=?').run(iso, id)
    }
    startAt(first.id, time(16, 5, 25, 432))
    api.startOther?.(first.id)
    const done = api.complete(first.id, { progress: 100 })
    assert.equal(done.stopped_timer_seconds, 1500)
    assert.equal(api.getRunningState(), undefined)
    api.verifyOther?.(first.id)
    api.updateTodo(first.id, { status: 'active', progress: 20 })
    assert.equal(api.getRunningState(), undefined)
    assert.equal(log().duration_seconds, 1500)
    const totals = (minutes) => {
      assert.equal(Math.round(api.summary().reduce((sum, row) => sum + row.duration_seconds, 0) / 60), minutes)
      assert.equal(api.overview().summary.todayMinutes, minutes)
      assert.equal(api.digest('2031-06-12').users[0].work_minutes, minutes)
      if (api.member) assert.equal(api.member().today_minutes, minutes)
    }
    totals(25)
    const before = log()
    const edit = (start, end, expected = log()) => api.change({ kind: 'edit', expected, start, end })
    const remove = (expected = log()) => api.change({ kind: 'delete', expected })
    const undo = ({ token }) => api.change({ kind: 'undo', token })
    assert.throws(() => edit(time(16, 30), time(16, 29)), /開始より後/)
    assert.throws(() => edit(time(16, 5), time(16, 31)), /今より先/)
    assert.throws(() => edit(time(10, 4, 15), time(12, 0)), /分単位/)
    assert.throws(() => api.change({ kind: 'add', expected: before }), /選び直し/)
    const corrected = edit(time(16, 5), time(16, 15))
    assert.equal(log().start_time, before.start_time)
    assert.equal(log().duration_seconds, 574)
    totals(10)
    assert.throws(() => remove(before), /別の画面/)
    assert.throws(() => edit(time(16, 0), time(16, 30), before), /別の画面/)
    api.verifyAccess?.(log(), corrected.token)
    undo(corrected)
    totals(25)
    assert.throws(() => remove(before), /別の画面/)
    const overnight = edit(time(-1, 50), time(0, 15))
    assert.equal(log().duration_seconds, 1500)
    assert.equal(api.digest('2031-06-11').users[0].work_minutes, 25)
    totals(0)
    const removed = remove()
    assert.equal(log(), undefined)
    assert.throws(() => undo(overnight), /あとの変更を先に/)
    undo(removed)
    assert.equal(log().id, before.id)
    assert.throws(() => undo(removed), /戻せません/)
    // 続けて直した分は、新しいほうから順に戻せる
    undo(overnight)
    totals(25)
    const original = log()
    const once = edit(time(13, 0), time(13, 30))
    const twice = edit(time(13, 0), time(13, 45))
    const thrice = edit(time(13, 0), time(14, 0))
    assert.throws(() => undo(once), /あとの変更を先に/)
    undo(thrice)
    assert.throws(() => undo(once), /あとの変更を先に/)
    undo(twice)
    assert.equal(log().end_time, time(13, 30))
    undo(once)
    assert.deepEqual([log().start_time, log().end_time], [original.start_time, original.end_time])
    // 別の画面が変えたときは、これまでどおり断る
    const lost = edit(time(13, 0), time(13, 30))
    const alsoLost = edit(time(13, 0), time(13, 45))
    db.prepare("UPDATE WorkLogs SET edit_version = 'elsewhere' WHERE id = ?").run(before.id)
    for (const change of [alsoLost, lost]) assert.throws(() => undo(change), /別の画面/)
    edit(time(13, 0), time(14, 0))
    startAt(other.id, time(15, 0, 21))
    assert.throws(() => edit(time(13, 0), time(15, 2)), /隣の作業.*計測中/)
    const near = edit(time(13, 0), time(15, 1))
    assert.equal(log().end_time, time(15, 0, 21))
    undo(near)
    assert.equal(api.complete(first.id, { status: 'done' }).stopped_timer_seconds, undefined)
    assert.equal(api.getRunningState().todo_id, other.id)
    const adjacent = api.complete(other.id, { status: 'done' })
    assert.equal(adjacent.stopped_timer_seconds, 5404)
    assert.throws(() => edit(time(13, 0), time(15, 2)), /隣の作業.*記録/)
    edit(time(13, 0), time(15, 1))
    assert.equal(log().end_time, time(15, 0, 21))
    const deleted = remove()
    const neighbor = api.getWorkLogsByTodo(other.id)[0]
    api.change({ kind: 'edit', expected: neighbor, start: time(14, 45), end: time(16, 30) })
    assert.throws(() => undo(deleted), /隣の作業/)
    assert.equal(log(), undefined)

    // 記録を別のタスクへ移す。時刻はそのままで、合計は変わらず、元に戻せる
    const mine = (id) => api.getWorkLogsByTodo(id).filter((row) => !row.user_id || row.user_id === 'u1')
    const source = mine(other.id)[0]
    const move = (todoId, expected = mine(other.id)[0]) => api.change({ kind: 'edit', expected, start: time(14, 45), end: time(16, 30), todoId })
    const minutes = Math.round(api.summary().reduce((sum, row) => sum + row.duration_seconds, 0) / 60)
    assert.throws(() => move('missing'), /移す先のタスク/)
    const archived = api.createTodo({ title: 'しまったタスク' })
    api.updateTodo(archived.id, { status: 'archived' })
    assert.throws(() => move(archived.id), /移す先のタスク/)
    const movedLog = move(first.id)
    assert.equal(mine(other.id).length, 0)
    assert.deepEqual([log().id, log().start_time, log().duration_seconds], [source.id, source.start_time, source.duration_seconds])
    totals(minutes)
    assert.throws(() => move(first.id, source), /別の画面/)
    undo(movedLog)
    assert.equal(log(), undefined)
    assert.equal(mine(other.id)[0].id, source.id)
    // 前から時刻が重なっている記録も、タスクだけなら移せて、戻せる
    db.prepare(`INSERT INTO WorkLogs (id, todo_id, ${source.user_id ? 'user_id, ' : ''}start_time, end_time, duration_seconds, created_at)
      VALUES ('overlap', ?, ${source.user_id ? "'u1', " : ''}?, ?, 600, ?)`).run(first.id, time(15, 0), time(15, 10), time(15, 10))
    undo(move(first.id))
    assert.throws(() => api.change({ kind: 'edit', expected: mine(other.id)[0], start: time(14, 50), end: time(16, 30) }), /重なります/)

    // 編集の「状態」でアーカイブしたときも、アーカイブのボタンと同じく計測を止めて記録する
    const stored = api.createTodo({ title: '編集でしまう', status: 'active' })
    startAt(stored.id, time(16, 30, 0))
    assert.equal(api.complete(stored.id, { status: 'archived' }).stopped_timer_seconds, 25)
    assert.equal(api.getRunningState(), undefined)
    // アーカイブしたタスクを計測しているときも、止めた記録と同じく合計に入れる
    const counted = () => [api.overview().summary.todayMinutes, api.overview().summary.weekMinutes, api.member?.().today_minutes]
    const [today, week, member] = counted()
    startAt(stored.id, time(16, 0))
    assert.deepEqual(counted(), [today + 30, week + 30, member && member + 30])
    // 日をまたいだ計測は始めた日に数える。今日の合計が、止めたとたんに減らない
    db.prepare('UPDATE RunningState SET start_time=?').run(time(-1, 30))
    assert.deepEqual(counted(), [today, week + 1020, member])
    api.stopTimer()
    assert.deepEqual(counted(), [today, week + 1020, member])
    // 進捗レポートの「追加したタスク」でも、完了してからアーカイブしたかが分かる
    const added = (id) => api.digest('2031-06-12').users[0].added_todos.find((row) => row.id === id)
    assert.equal(added(stored.id).completed_at, null)
    api.updateTodo(stored.id, { status: 'done' })
    api.archiveTodo(stored.id)
    assert.ok(added(stored.id).completed_at)
    console.log('作業ログの修正・削除・取り消し、集計、完了・アーカイブ時の停止を確認')
  } finally {
    global.Date = RealDate
  }
}
