import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import Database from 'better-sqlite3'
import express from 'express'
import cookieParser from 'cookie-parser'
import { WebSocket } from 'ws'
import { deleteCompanyDay, installCompanyDays, listCompanyDays, saveCompanyDay, type CompanyDay, type CompanyDayInput } from '../src/shared/company-days'

test('休業日・行事の保存と検査', () => {
  const db = new Database(':memory:')
  installCompanyDays(db)
  installCompanyDays(db)
  const audit = saveCompanyDay(db, { kind: 'event', name: ' 監査 ', start_date: '2027-01-20' })
  assert.deepEqual({ ...audit, id: '' }, { id: '', kind: 'event', name: '監査', start_date: '2027-01-20', end_date: '2027-01-20' }, '終わりがなければ1日だけ')
  const newYear = saveCompanyDay(db, { kind: 'closed', name: '年末年始休業', start_date: '2026-12-31', end_date: '2027-01-03' })
  assert.deepEqual(listCompanyDays(db).map((day) => day.name), ['年末年始休業', '監査'], '日付の順')
  assert.equal(saveCompanyDay(db, { ...audit, name: '内部監査', end_date: '2027-01-21' }).id, audit.id)
  assert.deepEqual(listCompanyDays(db)[1], { ...audit, name: '内部監査', end_date: '2027-01-21' })

  const bad = (patch: Partial<CompanyDayInput>, reason: RegExp): void =>
    assert.throws(() => saveCompanyDay(db, { kind: 'event', name: '出荷日', start_date: '2027-02-01', ...patch }), reason)
  bad({ name: '  ' }, /名前を入力/)
  bad({ name: 'あ'.repeat(41) }, /40文字以内/)
  bad({ kind: 'other' as 'event' }, /休業日か行事/)
  bad({ start_date: '2027-02-30' }, /日付が正しくありません/)
  bad({ start_date: '' }, /日付が正しくありません/)
  bad({ end_date: '2027-01-31' }, /始まりの日以降/)
  bad({ end_date: '2037-02-01' }, /1年以内/)
  bad({ id: 'missing' }, /すでに削除/)
  assert.equal(listCompanyDays(db).length, 2, '断ったものは残らない')
  deleteCompanyDay(db, newYear.id)
  assert.deepEqual(listCompanyDays(db).map((day) => day.id), [audit.id])
  db.close()
})

test('登録・変更・削除は管理者だけ、見るのは全員。変更はほかの画面へ伝え、今ある日程は動かさない', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-company-days-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { initRealtime } = await import('../src/realtime')
  const { SESSION_COOKIE } = await import('../src/config')
  const { batchTodos, createTodo, createTodoDependency, getTodoById } = await import('../src/db/todos')
  initDb()
  const adminUser = createUser({ username: 'admin', display_name: '管理者', role: 'admin', password_hash: 'fixture' })
  const admin = createSession(adminUser.id)
  const member = createSession(createUser({ username: 'member', display_name: 'メンバー', role: 'member', password_hash: 'fixture' }).id)

  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const server = http.createServer(app)
  initRealtime(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const call = async (session: string, method: string, url: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const response = await fetch(`http://127.0.0.1:${port}/api${url}`, {
      method, headers: { Cookie: `${SESSION_COOKIE}=${session}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: response.status, data: await response.json() }
  }
  const scopes: string[] = []
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `${SESSION_COOKIE}=${member}` } })
  socket.on('message', (data) => { const message = JSON.parse(String(data)); if (message.type === 'data:changed') scopes.push(message.scope) })
  await once(socket, 'open')

  try {
    const first = createTodo({ title: '先行', start_date: '2026-12-28', due_date: '2026-12-29' }, adminUser.id)
    const next = createTodo({ title: '後続', start_date: '2026-12-30', due_date: '2027-01-04' }, adminUser.id)
    createTodoDependency(first.id, next.id, 0)
    const dates = (id: string): string => { const todo = getTodoById(id)!; return `${todo.start_date} ${todo.due_date}` }
    const before = [dates(first.id), dates(next.id)]

    const closed = { kind: 'closed', name: '年末年始休業', start_date: '2026-12-30', end_date: '2027-01-05' }
    assert.equal((await call(member, 'POST', '/company-days', closed)).status, 403)
    const created = await call(admin, 'POST', '/company-days', { ...closed, id: 'chosen-by-client' })
    assert.equal(created.status, 200)
    assert.notEqual(created.data.id, 'chosen-by-client')
    assert.deepEqual((await call(member, 'GET', '/company-days')).data, [created.data] satisfies CompanyDay[])
    assert.equal((await call(member, 'PUT', `/company-days/${created.data.id}`, closed)).status, 403)
    assert.equal((await call(member, 'DELETE', `/company-days/${created.data.id}`)).status, 403)
    assert.deepEqual([dates(first.id), dates(next.id)], before, '登録しても日程は動かない')

    assert.equal((await call(admin, 'PUT', `/company-days/${created.data.id}`, { ...closed, name: '冬季休業' })).data.name, '冬季休業')
    assert.equal((await call(admin, 'PUT', `/company-days/${created.data.id}`, { ...closed, name: '' })).status, 400)

    // 「営業日で数える」一括変更は、休業日も飛ばす（12/29 の次の営業日は 1/6）
    const lone = createTodo({ title: '1営業日ずらす', start_date: '2026-12-29', due_date: '2026-12-29' }, adminUser.id)
    const shift = { ids: [lone.id], kind: 'shift' as const, days: 1, business: true }
    assert.match(batchTodos(shift, adminUser.id, () => undefined).changes[0].after, /^2027-01-06/)

    assert.equal((await call(admin, 'DELETE', `/company-days/${created.data.id}`)).status, 200)
    assert.deepEqual((await call(member, 'GET', '/company-days')).data, [])
    assert.match(batchTodos(shift, adminUser.id, () => undefined).changes[0].after, /^2026-12-30/)
    assert.deepEqual(scopes, ['calendar', 'calendar', 'calendar'], '登録・変更・削除のたびに、ほかの人の画面へ伝える')
  } finally {
    const closing = once(socket, 'close')
    socket.close()
    await closing
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    getDb().close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
