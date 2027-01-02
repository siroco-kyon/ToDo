import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'

test('終わったことを、後続の担当と頼んだ人に知らせる', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-task-notify-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { runMigrations } = await import('../src/db/schema')
  const { listNotifications, markNotificationRead, setNotificationLevel } = await import('../src/db/notifications')
  const { createUser, getUserById, toPublicUser } = await import('../src/db/users')
  const todos = await import('../src/db/todos')
  const { dataRouter } = await import('../src/routes/data')
  initDb()
  const db = getDb()
  // 前の版の表（もとのタスクの列がない）から始める
  db.exec('ALTER TABLE Notifications DROP COLUMN cause_todo_id')
  runMigrations(db)
  runMigrations(db)
  const person = (username: string, display_name: string): string => createUser({ username, display_name, role: 'member', password_hash: 'fixture' }).id
  const sato = person('sato', '佐藤')
  const suzuki = person('suzuki', '鈴木')
  const tanaka = person('tanaka', '田中')
  let actor = suzuki
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { req.user = toPublicUser(getUserById(actor)!); next() })
  app.use('/api', dataRouter)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const send = async (as: string, method: string, route: string, body: unknown = {}): Promise<any> => {
    actor = as
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    return result
  }
  const status = (as: string, id: string, value: string) => send(as, 'PUT', `/todos/${id}`, { status: value })
  const task = (title: string, assignee: string | null, extra: object = {}, creator = tanaka) =>
    todos.createTodo({ title, status: 'not_started', assignee_id: assignee, ...extra }, creator).id
  const link = (from: string, to: string, lag = 0) => todos.createTodoDependency(from, to, lag, tanaka)
  const inbox = (user: string) => listNotifications(user).filter((row) => row.type === 'task_ready' || row.type === 'request_done').map((row) => [row.type, row.todo_id, row.body])
  const clear = () => { db.exec('DELETE FROM Notifications') }
  const later = (days: number): string => { const date = new Date(); date.setDate(date.getDate() + days); return `${date.getMonth() + 1}/${date.getDate()}` }
  try {
    // 先行が2つ。両方が終わったときに1回だけ、後続の主担当へ
    const a = task('設計', suzuki, {}, suzuki)
    const old = task('調査', suzuki, {}, suzuki)
    const b = task('製造', sato)
    link(a, b)
    link(old, b)
    let saved = await status(suzuki, a, 'done')
    assert.equal(saved.next_ready, undefined)
    assert.deepEqual(inbox(sato), [], '先行が残っているうちは出さない')
    await send(suzuki, 'POST', `/todos/${old}/archive`)
    assert.deepEqual(inbox(sato), [['task_ready', b, '「調査」がアーカイブされました。「製造」を始められます']], 'アーカイブした先行は終わったものと数える')
    await send(suzuki, 'POST', `/todos/${old}/unarchive`, { status: 'active' })
    assert.deepEqual(inbox(sato), [], '戻したら、まだ読んでいない知らせは消す')
    await status(suzuki, old, 'done')
    await status(suzuki, a, 'active')
    assert.deepEqual(inbox(sato), [], 'もとになった先行と違う先行を戻したときも消す')
    saved = await send(suzuki, 'PUT', `/todos/${a}`, { progress: 100 })
    assert.equal(saved.status, 'done')
    assert.deepEqual(inbox(sato), [['task_ready', b, '「設計」が終わりました。「製造」を始められます']], '進捗100%で終わったときも')
    markNotificationRead(sato, listNotifications(sato).find((row) => row.type === 'task_ready')!.id)
    await status(suzuki, a, 'active')
    assert.equal(inbox(sato).length, 1, '読んだ知らせは残す')

    // 完了・保留中・アーカイブ済みの後続には出さない。待機日数は、終わった日の翌日から数える
    clear()
    const first = task('塗装', suzuki, { due_date: '2020-01-10' }, suzuki)
    for (const value of ['done', 'on_hold', 'archived']) {
      const next = task(value, sato)
      link(first, next)
      if (value === 'archived') todos.archiveTodo(next, sato)
      else todos.updateTodo(next, { status: value as 'done' | 'on_hold' }, sato)
    }
    clear()
    const dry = task('組み立て', sato)
    link(first, dry, 2)
    const mine = task('片付け', suzuki)
    link(first, mine)
    saved = await status(suzuki, first, 'done')
    assert.deepEqual(inbox(sato), [['task_ready', dry, `「塗装」が終わりました。「組み立て」は${later(3)}から始められます`]])
    assert.deepEqual(inbox(suzuki), [], '自分で終えたら自分には出さない')
    assert.deepEqual(saved.next_ready, { title: '片付け', from: null, count: 1 }, '代わりに、完了の知らせに添える')

    // 頼んだタスク。後続の担当でもある人には1件だけ
    clear()
    const asked = task('見積もり', suzuki, {}, sato)
    await status(suzuki, asked, 'done')
    assert.deepEqual(inbox(sato), [['request_done', asked, '「見積もり」が終わりました']])
    assert.equal(listNotifications(sato).find((row) => row.type === 'request_done')?.actor_name, '鈴木')
    await status(suzuki, asked, 'active')
    assert.deepEqual(inbox(sato), [])
    const order = task('発注', sato)
    const check = task('検収', sato)
    link(asked, order)
    link(asked, check)
    await status(suzuki, asked, 'done')
    assert.equal(inbox(sato).length, 1)
    assert.match(String(inbox(sato)[0][2]), /^「見積もり」が終わりました。「(発注|検収)」ほか1件を始められます$/)
    await status(suzuki, asked, 'active')
    setNotificationLevel(sato, 'task_ready', 'off')
    await status(suzuki, asked, 'done')
    assert.deepEqual(inbox(sato).map((row) => row[0]), ['request_done'], '受け取らない種類の代わりに、もう一方を出す')
    setNotificationLevel(sato, 'task_ready', 'list')

    // 自分が終えたもの・自分の担当・ToDoリスト・自動で作られた回・自分だけのタスクには出さない
    clear()
    await status(sato, task('自分で終える', suzuki, {}, sato), 'done')
    await status(suzuki, task('自分の担当', sato, {}, sato), 'done')
    await status(suzuki, task('担当なし', null, {}, sato), 'done')
    await status(suzuki, task('リスト', suzuki, { list_mode: 1 }, sato), 'done')
    await status(sato, task('ひとり', sato, { is_personal: true }, sato), 'done')
    assert.deepEqual([inbox(sato), inbox(suzuki)], [[], []])
    const weekly = task('週報', suzuki, { recurrence: 'weekly', due_date: '2026-12-01' }, sato)
    const next = (await status(suzuki, weekly, 'done')).recurrence_created_id
    assert.deepEqual(inbox(sato).map((row) => row[1]), [weekly])
    await status(suzuki, next, 'done')
    assert.deepEqual(inbox(sato).map((row) => row[1]), [weekly], '自動で作られた回には出さない')

    // 担当の選び間違い: 外れた人の未読は消し、すぐ戻った人には知らせ直さない（読んでいなかった知らせは、届いた時刻のまま戻る）
    clear()
    const assigned = (user: string) => listNotifications(user).filter((row) => row.type === 'task_assigned')
      .map((row) => [row.id, row.created_at, row.read_at !== null])
    const assign = (as: string, id: string, user: string | null) => send(as, 'PUT', `/todos/${id}`, { assignee_id: user })
    const job = (await send(tanaka, 'POST', '/todos', { title: '図面', assignee_id: sato })).id
    const unread = assigned(sato)
    assert.equal(unread.length, 1)
    await assign(tanaka, job, suzuki)
    assert.deepEqual([assigned(sato).length, assigned(suzuki).length], [0, 1])
    await assign(tanaka, job, sato)
    assert.deepEqual([assigned(sato), assigned(suzuki)], [unread, []], 'まだ読んでいなかった人の知らせは、なくさない')
    markNotificationRead(sato, String(unread[0][0]))
    await assign(tanaka, job, suzuki)
    assert.equal(assigned(sato).length, 1, '読んだ知らせは残す')
    await assign(tanaka, job, sato)
    assert.equal(assigned(sato).length, 1, '読んでいた人には、もう一度知らせない')
    await assign(tanaka, job, null)
    await assign(suzuki, job, sato)
    assert.equal(assigned(sato).length, 2, 'ほかの人が担当に戻したときは知らせる')
    await assign(suzuki, job, suzuki)
    const before = assigned(sato)
    await assign(sato, job, sato)
    await send(suzuki, 'POST', `/todos/${job}/archive`)
    await send(suzuki, 'POST', `/todos/${job}/unarchive`, { status: 'not_started' })
    assert.deepEqual(assigned(sato), before, '自分で担当に戻ったあとは、前の知らせを戻さない')

    // 作った本人が片付けたら（まとめて追加の「元に戻す」）、本人が出した未読を消す。戻せば知らせも戻る
    clear()
    const bulk = (await send(tanaka, 'POST', '/todos', { title: '貼り付け', assignee_id: sato })).id
    const sent = assigned(sato)
    await send(suzuki, 'POST', `/todos/${bulk}/archive`)
    assert.deepEqual(assigned(sato), sent, 'ほかの人が片付けたときは残す')
    await send(suzuki, 'POST', `/todos/${bulk}/unarchive`, { status: 'not_started' })
    assert.deepEqual(assigned(sato), sent)
    await send(tanaka, 'POST', `/todos/${bulk}/archive`)
    assert.deepEqual(assigned(sato), [])
    await send(suzuki, 'POST', `/todos/${bulk}/unarchive`, { status: 'not_started' })
    assert.deepEqual(assigned(sato), sent)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
