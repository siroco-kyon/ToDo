const assert = require('node:assert/strict')

// 作業時間の月別の集計を、両データ層で同じシナリオで確かめる。team はサーバー版だけ（u1 が見ている本人）
module.exports = function checkWorkLogMonths(api, { team }) {
  const db = api.getDb()
  const category = api.createCategory('開発', '#3b82f6')
  const first = api.createTodo({ title: '実装', category_id: category.id })
  const plain = api.createTodo({ title: '雑務' })
  let count = 0
  const add = (todoId, start, seconds, user = 'u1') => {
    const row = { id: `log-${++count}`, todo_id: todoId, start_time: start.toISOString(), end_time: new Date(start.getTime() + seconds * 1000).toISOString(), duration_seconds: seconds, at: start.toISOString(), user }
    db.prepare(`INSERT INTO WorkLogs (id, todo_id, ${team ? 'user_id, ' : ''}start_time, end_time, duration_seconds, created_at)
      VALUES (@id, @todo_id, ${team ? '@user, ' : ''}@start_time, @end_time, @duration_seconds, @at)`).run(team ? row : (({ user: _, ...rest }) => rest)(row))
  }
  const sums = (from, to, user) => api.months(from, to, user).rows.map((row) => [row.month, row.title, row.category_name, row.duration_seconds]).sort()

  // 大晦日の23時台に始めて年をまたいだ記録は12月、元日の0時ちょうどは1月
  add(first.id, new Date(2030, 11, 31, 23, 50), 1200)
  add(first.id, new Date(2030, 11, 1, 0, 0), 90)
  add(first.id, new Date(2031, 0, 1, 0, 0), 300)
  add(plain.id, new Date(2031, 0, 31, 23, 59, 59), 45)
  // 期間の外（前の月の最後の瞬間と、次の月の最初）
  add(first.id, new Date(2030, 10, 30, 23, 59, 59), 7777)
  add(plain.id, new Date(2031, 1, 1, 0, 0), 8888)
  const expected = [['2030-12', '実装', '開発', 1290], ['2031-01', '実装', '開発', 300], ['2031-01', '雑務', null, 45]]
  assert.deepEqual(sums('2030-12', '2031-01'), expected)
  assert.deepEqual(sums('2031-01', '2031-01'), expected.slice(1))

  // これより前に記録があるかは、タスクごとに分かる
  assert.deepEqual(api.months('2030-12', '2031-01').earlier, [first.id])
  assert.deepEqual(api.months('2030-11', '2031-01').earlier, [])

  // ほかの人の記録は、管理者（u2）が見ても本人の分だけ
  if (team) {
    add(first.id, new Date(2030, 11, 10, 9), 5000, 'u2')
    add(plain.id, new Date(2029, 1, 10, 9), 60, 'u2')
    assert.deepEqual(sums('2030-12', '2031-01'), expected)
    assert.deepEqual(api.months('2030-11', '2031-01').earlier, [])
    assert.deepEqual(sums('2030-12', '2031-01', 'u2'), [['2030-12', '実装', '開発', 5000]])
    assert.deepEqual(sums('2030-12', '2031-01', 'nobody'), [])
  }

  // 今のカテゴリで数える。アーカイブしたタスクも入る
  api.updateTodo(plain.id, { category_id: category.id })
  api.updateTodo(first.id, { status: 'archived' })
  assert.deepEqual(sums('2031-01', '2031-01'), [['2031-01', '実装', '開発', 300], ['2031-01', '雑務', '開発', 45]])

  // 形のおかしい月・逆の範囲・長すぎる期間は断る。2年ちょうどまで
  for (const bad of ['2031-13', '2031-00', '2031-1', '1999-12', '2100-01', '', null, '2031-01-01', "2031-01' OR 1"]) {
    assert.throws(() => api.months(bad, '2031-01'), /月の指定が正しくありません/)
    assert.throws(() => api.months('2031-01', bad), /月の指定が正しくありません/)
  }
  assert.throws(() => api.months('2031-02', '2031-01'), /逆/)
  assert.throws(() => api.months('2029-01', '2031-01'), /24か月まで/)
  assert.equal(api.months('2029-02', '2031-01').rows.length, 4)
  assert.deepEqual(api.months('2099-12', '2099-12'), { rows: [], earlier: api.months('2099-12', '2099-12').earlier })

  // 日数で見る今までの集計と、同じ期間なら合計が同じ
  const RealDate = Date
  const now = new RealDate(2031, 0, 31, 23, 59, 59, 999).getTime()
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  try {
    db.prepare('DELETE FROM WorkLogs WHERE start_time >= ?').run(new RealDate(2031, 1, 1).toISOString())
    const total = (rows) => rows.reduce((sum, row) => sum + row.duration_seconds, 0)
    assert.equal(total(api.summary(31)), 345)
    assert.equal(total(api.months('2031-01', '2031-01').rows), total(api.summary(31)))
  } finally {
    global.Date = RealDate
  }
}
