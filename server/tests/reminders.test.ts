import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'

test('「あとで知らせる」は、決めた時刻に本人だけへ1回だけ知らせる', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-reminder-'))
  process.env.TODO_DATA_DIR = dataDir
  const { getReminder, setReminder } = await import('../src/shared/reminders')
  const connection = await import('../src/db/connection')
  const { listNotifications, runReminders, setNotificationLevel } = await import('../src/db/notifications')
  const { createUser, getUserById, toPublicUser } = await import('../src/db/users')
  const todos = await import('../src/db/todos')
  const { dataRouter } = await import('../src/routes/data')
  connection.initDb()
  const db = connection.getDb()
  const person = (username: string): string => createUser({ username, display_name: username, role: 'member', password_hash: 'fixture' }).id
  const me = person('me')
  const other = person('other')
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { req.user = toPublicUser(getUserById(me)!); next() })
  app.use('/api', dataRouter)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const call = async (id: string, remindAt?: string | null): Promise<{ status: number; body: any }> => {
    const response = await fetch(`http://127.0.0.1:${port}/api/todos/${id}/reminder`, remindAt === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remindAt })
    })
    return { status: response.status, body: await response.json() }
  }
  const at = (minutes: number): Date => new Date(Date.now() + minutes * 60_000)
  const received = (user: string) => listNotifications(user).filter((row) => row.type === 'reminder').map((row) => [row.todo_id, row.body, row.popup, row.actor_name])
  try {
    const task = todos.createTodo({ title: '見積もりを送る', assignee_id: other }, other).id
    assert.deepEqual((await call(task)).body, { remindAt: null })
    for (const value of ['あした', at(-1).toISOString(), 5]) assert.equal((await call(task, value as string)).status, 400)
    assert.equal((await call(task, at(30).toISOString())).status, 200)
    const moved = at(60).toISOString()
    assert.deepEqual((await call(task, moved)).body, { remindAt: moved }, '決め直すと置き換わる')
    assert.deepEqual((await call(task)).body, { remindAt: moved })
    assert.equal(getReminder(db, task, other), null, 'ほかの人には見せない')
    assert.deepEqual(runReminders(at(59)), [])
    assert.deepEqual(runReminders(at(61)), [me])
    assert.deepEqual(runReminders(at(61)), [], '1回だけ')
    assert.deepEqual([received(me), received(other)], [[[task, '「見積もりを送る」', true, null]], []])
    assert.deepEqual((await call(task)).body, { remindAt: null })

    // 取り消し・完了・アーカイブ・人の「自分だけ」になったタスク・無効な利用者の分は、出さずに片付ける
    db.exec('DELETE FROM Notifications')
    const done = todos.createTodo({ title: '終えた' }, me).id
    const reopened = todos.createTodo({ title: '戻した' }, me).id
    const archived = todos.createTodo({ title: '片付けた' }, me).id
    const secret = todos.createTodo({ title: '人の秘密', assignee_id: other }, other).id
    const own = todos.createTodo({ title: '自分だけ', is_personal: true }, me).id
    for (const id of [done, reopened, archived, secret, own]) setReminder(db, id, me, at(10).toISOString())
    setReminder(db, task, me, at(10).toISOString())
    await call(task, null)
    todos.updateTodo(done, { status: 'done' }, me)
    todos.updateTodo(reopened, { status: 'done' }, me)
    todos.updateTodo(reopened, { status: 'active' }, me)
    todos.archiveTodo(archived, me)
    todos.updateTodo(secret, { is_personal: true }, other)
    setReminder(db, done, other, at(10).toISOString())
    assert.deepEqual(runReminders(at(24 * 60)), [me], '止まっていた間の分も、起きたときに出す')
    assert.deepEqual(received(me).map((row) => row[0]).sort(), [reopened, own].sort())
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM TodoReminders').get() as { n: number }).n, 0)

    setNotificationLevel(me, 'reminder', 'off')
    db.exec('DELETE FROM Notifications')
    setReminder(db, task, me, at(10).toISOString())
    runReminders(at(11))
    assert.deepEqual(received(me), [])
    setReminder(db, task, me, at(10).toISOString())
    todos.deleteTodo(task)
    assert.equal(getReminder(db, task, me), null)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
