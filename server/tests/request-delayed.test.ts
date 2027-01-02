import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'

test('頼んだタスクの期限が延びたことを、頼んだ人に知らせる', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-delayed-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { runMigrations } = await import('../src/db/schema')
  const { listNotifications, markNotificationRead, setNotificationLevel } = await import('../src/db/notifications')
  const { createUser, getUserById, toPublicUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { scheduleImpact, scheduleSignature } = await import('../src/shared/schedule-impact')
  initDb()
  const db = getDb()
  // 前の版の表から始める
  db.exec('ALTER TABLE Notifications DROP COLUMN delayed_tasks')
  runMigrations(db)
  runMigrations(db)
  const person = (username: string, display_name: string): string => createUser({ username, display_name, role: 'member', password_hash: 'fixture' }).id
  const sato = person('sato', '佐藤') // 頼んだ人
  const suzuki = person('suzuki', '鈴木') // 担当
  const tanaka = person('tanaka', '田中') // ほかの人
  let actor = suzuki
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { req.user = toPublicUser(getUserById(actor)!); next() })
  app.use('/api', dataRouter)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const request = async (as: string, method: string, route: string, body?: unknown): Promise<{ status: number; result: any }> => {
    actor = as
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, result: await response.json() }
  }
  const send = async (as: string, method: string, route: string, body?: unknown): Promise<any> => {
    const { status, result } = await request(as, method, route, body)
    assert.equal(status, 200, JSON.stringify(result))
    return result
  }
  const year = new Date().getFullYear()
  const on = (date: string): string => `${year}-${date}`
  const dueOf = (id: string): string | null => db.prepare('SELECT due_date FROM Todos WHERE id = ?').pluck().get(id) as string | null
  /** 佐藤が鈴木に頼んだ、1/5 が期限のタスク */
  const ask = async (title: string, extra: object = {}): Promise<string> =>
    (await send(sato, 'POST', '/todos', { title, assignee_id: suzuki, start_date: on('01-04'), due_date: on('01-05'), ...extra })).id
  const edit = (as: string, id: string, data: object) => send(as, 'PUT', `/todos/${id}`, data)
  const due = (as: string, id: string, date: string | null) => edit(as, id, { due_date: date && on(date) })
  const undo = (as: string, id: string) => send(as, 'POST', '/gantt/change', { kind: 'undo', id })
  const rows = (user = sato) => listNotifications(user).filter((row) => row.type === 'request_delayed')
  const inbox = (user = sato) => rows(user).map((row) => row.body)
  const clear = (): void => { db.exec('DELETE FROM Notifications') }
  const single = (title: string, from: string, to: string): string => `「${title}」の期限が${from}から${to}に延びました`
  const drag = async (as: string, id: string, start: string, end: string): Promise<any> => {
    const find = (key: string) => db.prepare('SELECT * FROM Todos WHERE id = ?').get(key) as any
    const edges = db.prepare('SELECT * FROM TodoDependencies ORDER BY created_at ASC').all() as any[]
    const children = (key: string) => db.prepare('SELECT * FROM SubTasks WHERE todo_id = ?').all(key) as any[]
    const dates = { start_date: on(start), due_date: on(end) }
    const impact = scheduleImpact(id, edges, find, (key) => children(key).map((row) => row.due_date).filter(Boolean).sort().pop() ?? null, children, { ...dates, move: true })
    return edit(as, id, { ...dates, gantt_schedule: { move: true, expected: scheduleSignature(impact) } })
  }
  const batch = async (as: string, ids: string[], days: number): Promise<any> => {
    const change = { kind: 'shift', ids, days, business: false }
    const { signature } = await send(as, 'POST', '/batch-todos', change)
    return send(as, 'POST', '/batch-todos', { ...change, expected: signature })
  }
  try {
    // 延びたら1件。続けて延びたら、その1件を書き直して上に出す。戻ったら消す
    const a = await ask('図面')
    await due(suzuki, a, '01-12')
    assert.deepEqual(inbox(), [single('図面', '1/5', '1/12')])
    const [first] = rows()
    assert.deepEqual([first.title, first.todo_id, first.actor_name, first.popup, 'delayed_tasks' in first], ['頼んだタスクの期限が延びました', a, '鈴木', false, false])
    assert.deepEqual([inbox(suzuki), inbox(tanaka)], [[], []])
    db.prepare("UPDATE Notifications SET created_at = '2020-01-01T00:00:00.000Z'").run()
    await due(tanaka, a, '01-15')
    assert.deepEqual(rows().map((row) => [row.id, row.body, row.actor_name]), [[first.id, single('図面', '1/5', '1/15'), '田中']])
    assert.ok(rows()[0].created_at > first.created_at)
    const bumped = rows()[0].created_at
    await due(suzuki, a, '01-10')
    assert.deepEqual(rows().map((row) => [row.body, row.created_at]), [[single('図面', '1/5', '1/10'), bumped]], '前倒しは、文だけを今の期限に直す')
    await edit(suzuki, a, { memo: '確認中' })
    assert.deepEqual(inbox(), [single('図面', '1/5', '1/10')])
    await due(suzuki, a, '01-05')
    assert.deepEqual(inbox(), [], '元の期限に戻ったら消す')
    await due(suzuki, a, '01-04')
    assert.deepEqual(inbox(), [], '前倒しは出さない')

    // 読んだあとに延びたら、読んだときの期限から新しく出す
    await due(suzuki, a, '01-06')
    markNotificationRead(sato, rows()[0].id)
    await due(suzuki, a, '01-08')
    assert.deepEqual(rows().map((row) => [row.body, row.read_at === null]), [[single('図面', '1/6', '1/8'), true], [single('図面', '1/4', '1/6'), false]])

    // 期限をなくした・付け直した・年をまたいだ
    clear()
    const b = await ask('見積もり')
    await due(suzuki, b, null)
    assert.deepEqual(rows().map((row) => [row.title, row.body]), [['頼んだタスクの期限がなくなりました', '「見積もり」の期限（1/5）がなくなりました']])
    await due(suzuki, b, '01-20')
    assert.deepEqual(inbox(), [single('見積もり', '1/5', '1/20')])
    clear()
    await due(suzuki, b, null)
    clear()
    await due(suzuki, b, '01-25')
    assert.deepEqual(inbox(), [], '期限なしからは出さない')
    await edit(suzuki, b, { due_date: `${year + 1}-01-25` })
    assert.deepEqual(inbox(), [single('見積もり', '1/25', `${year + 1}/1/25`)])

    // 頼んだ人が自分で変えたら、出さず、残っていた分も消す
    clear()
    const c = await ask('手配')
    await due(sato, c, '01-09')
    assert.deepEqual(inbox(), [])
    await due(suzuki, c, '01-12')
    await due(sato, c, '01-15')
    assert.deepEqual(inbox(), [])

    // 開始を動かして期限も後ろになったとき、ガントの表・バー、その「元に戻す」
    const d = await ask('組み立て')
    const before = await ask('下準備', { assignee_id: sato, start_date: on('01-01'), due_date: on('01-02') })
    await send(suzuki, 'POST', '/dependencies', { predecessorTodoId: before, successorTodoId: d })
    clear()
    let saved = await drag(suzuki, d, '01-08', '01-09')
    assert.equal(dueOf(d), on('01-04'), '先行に合わせて戻されたら、期限は延びていない')
    assert.deepEqual(inbox(), [])
    const e = await ask('塗装')
    saved = await drag(suzuki, e, '01-08', '01-09')
    assert.deepEqual(inbox(), [single('塗装', '1/5', '1/9')])
    await undo(suzuki, saved.gantt_undo_id)
    assert.deepEqual([dueOf(e), inbox()], [on('01-05'), []])
    saved = await drag(suzuki, e, '01-01', '01-02')
    await undo(suzuki, saved.gantt_undo_id)
    assert.deepEqual([dueOf(e), inbox()], [on('01-05'), []], '前倒しを元に戻しただけなら出さない')
    await edit(suzuki, e, { start_date: on('01-10'), due_date: on('01-11') })
    saved = await due(suzuki, e, '01-05')
    assert.deepEqual(inbox(), [])
    await undo(suzuki, saved.gantt_undo_id)
    assert.deepEqual(inbox(), [single('塗装', '1/5', '1/11')], '戻したことを「元に戻す」で取り消したら、知らせも戻る')
    // 状態と一緒に戻す
    clear()
    const done = await edit(suzuki, e, { due_date: on('01-20'), status: 'on_hold' })
    assert.equal(inbox().length, 1)
    const held = rows()
    const undoing = { status: 'not_started', undo_schedule: done.gantt_undo_id }
    assert.equal((await request(suzuki, 'PUT', `/todos/${e}`, { ...undoing, expected_values: { status: 'active' } })).status, 400)
    assert.deepEqual([dueOf(e), rows()], [on('01-20'), held], '断られて日程も巻き戻ったら、知らせもそのまま')
    await edit(suzuki, e, undoing)
    assert.deepEqual([dueOf(e), inbox()], [on('01-11'), []])

    // 後続が連動しても、起点の1件だけ。後続に未読の知らせがあれば、文だけを直す
    const f = await ask('試作')
    const chain = [f]
    for (let index = 0; index < 12; index++) {
      const next = await ask(`後続${index}`)
      await send(suzuki, 'POST', '/dependencies', { predecessorTodoId: chain.at(-1), successorTodoId: next })
      chain.push(next)
    }
    assert.deepEqual(inbox(), [], '依存関係を足して動いた分は出さない')
    const followerDue = dueOf(chain[1])!
    saved = await due(suzuki, f, '01-15')
    assert.notEqual(dueOf(chain[12]), followerDue)
    assert.deepEqual(inbox(), [single('試作', '1/5', '1/15')])
    await undo(suzuki, saved.gantt_undo_id)
    assert.deepEqual(inbox(), [])
    // 期限だけを後ろへ延ばした後続は、待機日数の変更でも文が今の期限になる
    await edit(suzuki, chain[12], { due_date: on('03-01') })
    const written = inbox()[0]
    const edge = (await send(suzuki, 'GET', '/dependencies')).find((row: any) => row.successor_todo_id === chain[12])
    const lag = await send(suzuki, 'POST', '/gantt/change', { kind: 'lag', id: edge.id, previous: 0, lag: 3 })
    assert.deepEqual([rows().length, rows()[0].body], [1, written.replace('3/1', '3/4')])
    await undo(suzuki, lag)
    assert.deepEqual(inbox(), [written])
    await send(suzuki, 'PUT', `/dependencies/${edge.id}`, { lagDays: 2 })
    assert.deepEqual(inbox(), [written.replace('3/1', '3/3')])
    await send(suzuki, 'DELETE', `/dependencies/${edge.id}`)
    assert.equal(inbox().length, 1)
    // 完了の取り消しで、先行に合わせて動いたとき
    clear()
    await edit(suzuki, chain[3], { status: 'done' })
    await due(suzuki, chain[2], '02-20')
    clear()
    const frozen = dueOf(chain[3])!
    await edit(suzuki, chain[3], { status: 'active' })
    assert.ok(dueOf(chain[3])! > frozen)
    assert.deepEqual(inbox(), [])

    // サブタスクの期限で、親の期限が延びたとき
    const g = await ask('検査')
    const child = await send(suzuki, 'POST', `/todos/${g}/subtasks`, { title: '寸法', due_date: on('01-08') })
    assert.deepEqual(inbox(), [single('検査', '1/5', '1/8')])
    await send(suzuki, 'PUT', `/subtasks/${child.id}`, { due_date: on('01-10') })
    assert.deepEqual(inbox(), [single('検査', '1/5', '1/10')])
    const moved = await send(suzuki, 'PUT', `/subtasks/${child.id}`, { due_date: on('01-14'), gantt_move: true })
    assert.deepEqual(inbox(), [single('検査', '1/5', '1/14')])
    await undo(suzuki, moved.gantt_undo_id)
    assert.deepEqual(inbox(), [single('検査', '1/5', '1/10')])
    await send(suzuki, 'DELETE', `/subtasks/${child.id}`)
    await due(suzuki, g, '01-05')
    assert.deepEqual(inbox(), [])
    await send(suzuki, 'POST', `/subtasks/${child.id}/restore`)
    assert.deepEqual(inbox(), [single('検査', '1/5', '1/10')])
    clear()
    // 断られた保存では、親の期限も知らせも残らない
    const refused = await request(suzuki, 'PUT', `/todos/${g}`, { due_date: on('01-30'), expected_values: { due_date: on('01-01') } })
    assert.equal(refused.status, 400)
    await send(suzuki, 'GET', '/todos')
    assert.deepEqual([dueOf(g), inbox()], [on('01-10'), []])

    // 一括の日程移動は、1人1件にまとめる。頼んだ人が違えば、それぞれに
    const many = [await ask('製造A'), await ask('製造B'), await ask('製造C')]
    const other = (await send(tanaka, 'POST', '/todos', { title: '梱包', assignee_id: suzuki, due_date: on('01-05') })).id
    const follower = await ask('出荷')
    await send(suzuki, 'POST', '/dependencies', { predecessorTodoId: many[0], successorTodoId: follower })
    clear()
    let result = await batch(suzuki, [...many, other], 7)
    assert.match(inbox()[0], /^「製造[ABC]」ほか2件の期限が延びました$/, '連動した後続は数えない')
    assert.equal(inbox().length, 1)
    assert.ok(rows()[0].body.startsWith(`「${rows()[0].todo_title}」`), '押すと、書いてある最初のタスクを開く')
    assert.deepEqual(inbox(tanaka), [single('梱包', '1/5', '1/12')])
    await send(suzuki, 'POST', '/batch-todos', { undo: result.undo_id })
    assert.deepEqual([inbox(), inbox(tanaka)], [[], []])
    // まとめの1件が戻った・さらに延びた・完了した
    result = await batch(suzuki, many, 7)
    const lead = rows()[0].todo_id!
    const [second, third] = many.filter((id) => id !== lead)
    const title = (id: string) => db.prepare('SELECT title FROM Todos WHERE id = ?').pluck().get(id) as string
    await due(suzuki, lead, '01-05')
    assert.deepEqual(rows().map((row) => [row.todo_id, row.body]), [[second, `「${title(second)}」ほか1件の期限が延びました`]])
    await due(suzuki, third, '01-20')
    assert.deepEqual(new Set(inbox()), new Set([single(title(second), '1/5', '1/12'), single(title(third), '1/5', '1/20')]), 'さらに延びた分は、別の1件にする')
    result = await batch(suzuki, [second, third], 1)
    assert.equal(inbox().length, 1, 'まとめて延びたら、また1件にまとめる')
    assert.match(inbox()[0], /ほか1件の期限が延びました$/)
    await send(suzuki, 'POST', '/batch-todos', { undo: result.undo_id })
    assert.equal(inbox().length, 1)
    await edit(suzuki, second, { status: 'done' })
    assert.deepEqual(inbox(), [single(title(third), '1/5', '1/20')], '完了したタスクは外す（「終わりました」を出す）')
    await edit(suzuki, second, { status: 'active' })
    assert.deepEqual(new Set(inbox()), new Set([single(title(second), '1/5', '1/12'), single(title(third), '1/5', '1/20')]), '完了を取り消したら戻す')
    await send(suzuki, 'POST', `/todos/${second}/archive`)
    await send(sato, 'POST', `/todos/${second}/unarchive`, {})
    assert.equal(inbox().length, 2)
    await edit(suzuki, third, { assignee_id: sato })
    assert.deepEqual(inbox(), [single(title(second), '1/5', '1/12')], '担当が頼んだ本人になったら消す')
    await edit(suzuki, third, { assignee_id: suzuki })
    assert.equal(inbox().length, 2)
    // 完了・担当替えのあいだに頼んだ人が自分で期限を変えたら、戻しても、担当が延ばしたことにしない
    clear()
    const taken = await ask('引き取り')
    await due(suzuki, taken, '01-12')
    await edit(sato, taken, { assignee_id: sato })
    await due(sato, taken, '01-20')
    await edit(sato, taken, { assignee_id: suzuki })
    assert.deepEqual(inbox(), [])
    const closed = await ask('完了中の変更')
    await due(suzuki, closed, '01-12')
    await edit(suzuki, closed, { status: 'done' })
    clear()
    await due(sato, closed, '01-25')
    await edit(sato, closed, { status: 'active' })
    assert.deepEqual(inbox(), [])
    // まとめに入っているタスクを消しても、残りは知らせる
    clear()
    await batch(suzuki, many, 2)
    await send(suzuki, 'DELETE', `/todos/${rows()[0].todo_id}`)
    assert.match(inbox()[0], /ほか1件の期限が延びました$/)
    await send(suzuki, 'DELETE', `/todos/${rows()[0].todo_id}`)
    assert.match(inbox()[0], /^「製造[ABC]」の期限が/)
    await send(suzuki, 'DELETE', `/todos/${rows()[0].todo_id}`)
    assert.deepEqual(inbox(), [])

    // 自分だけにしたら消す（作った本人の担当にしてから）
    const own = (await send(suzuki, 'POST', '/todos', { title: '調べもの', assignee_id: tanaka, due_date: on('01-05') })).id
    await due(tanaka, own, '01-06')
    assert.equal(inbox(suzuki).length, 1)
    await edit(suzuki, own, { assignee_id: suzuki })
    await edit(suzuki, own, { is_personal: true })
    await due(suzuki, own, '01-07')
    assert.deepEqual(inbox(suzuki), [])

    // 対象にしないもの
    for (const extra of [{ assignee_id: sato }, { assignee_id: null }, { list_mode: 1 }, { status: 'done' }]) await due(tanaka, await ask('対象外', extra), '01-12')
    const weekly = await ask('週報', { recurrence: 'weekly' })
    const next = (await edit(suzuki, weekly, { status: 'done' })).recurrence_created_id
    await due(suzuki, next, '02-20')
    assert.deepEqual(inbox(), [])

    // 受け取らない人には作らない。残っていた分も、古い期限のままにしない
    const h = await ask('清掃')
    await due(suzuki, h, '01-06')
    setNotificationLevel(sato, 'request_delayed', 'off')
    await due(suzuki, h, '01-07')
    assert.deepEqual(inbox(), [])
    setNotificationLevel(sato, 'request_delayed', 'popup')
    await due(suzuki, h, '01-08')
    assert.deepEqual(rows().map((row) => [row.body, row.popup]), [[single('清掃', '1/7', '1/8'), true]])

    // 知らせを作れなくても、保存は終わる
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON Notifications BEGIN SELECT RAISE(ABORT, 'x'); END")
    const silent = console.error
    console.error = () => {}
    const k = await ask('片付け')
    await due(suzuki, k, '01-09')
    console.error = silent
    db.exec('DROP TRIGGER fail')
    assert.equal(dueOf(k), on('01-09'))
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
