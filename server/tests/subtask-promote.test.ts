import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import type { SubTask, Todo, UserNotification } from '../src/db/types'

process.env.TODO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'subtask-promote-'))

test('サブタスクを1つのタスクに変える操作を、両モード共通のシナリオと REST で検証する', async (t) => {
  const connection = await import('../src/db/connection')
  const todos = await import('../src/db/todos')
  const subtasks = await import('../src/db/subtasks')
  const { createCategory } = await import('../src/db/categories')
  const { startTimer, stopTimer } = await import('../src/db/timer')
  const progress = await import('../src/db/progress')
  const { setReminder } = await import('../src/shared/reminders')
  const { attachUser, createSession } = await import('../src/auth')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  connection.initDb()
  const db = connection.getDb()
  for (const [id, role] of [['u1', 'member'], ['u2', 'member'], ['boss', 'admin']]) {
    db.prepare(`INSERT INTO Users (id, username, display_name, password_hash, role, color, is_active, created_at, updated_at)
      VALUES (?, ?, ?, 'hash', ?, '#3b82f6', 1, ?, ?)`).run(id, id, id, role, new Date().toISOString(), new Date().toISOString())
  }
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const tokens = new Map(['u1', 'u2', 'boss'].map((id) => [id, createSession(id)]))
  const call = async <T>(who: string, method: string, route: string, body?: unknown): Promise<{ status: number; data: T & { error?: string } }> => {
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, {
      method, headers: { Cookie: `${SESSION_COOKIE}=${tokens.get(who)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: response.status, data: await response.json() as T & { error?: string } }
  }
  const ok = async <T>(...args: Parameters<typeof call>): Promise<T> => {
    const { status, data } = await call<T>(...args)
    assert.equal(status, 200, JSON.stringify(data))
    return data
  }
  const assigned = async (who: string, id: string): Promise<number> =>
    (await ok<UserNotification[]>(who, 'GET', '/notifications')).filter((row) => row.type === 'task_assigned' && row.todo_id === id).length

  try {
    await t.test('共通のシナリオ', () => {
      require('../../tests/subtask-promote-scenarios.cjs')({
        ...connection, ...todos, ...subtasks, ...progress, createCategory, setReminder,
        createTodo: (data: Parameters<typeof todos.createTodo>[0]) => todos.createTodo(data, 'u1'),
        updateTodo: (id: string, data: Parameters<typeof todos.updateTodo>[1]) => todos.updateTodo(id, data, 'u1'),
        createSubTask: (todoId: string, data: Parameters<typeof subtasks.createSubTask>[1]) => subtasks.createSubTask(todoId, data, 'u1'),
        updateSubTask: (id: string, data: Parameters<typeof subtasks.updateSubTask>[1]) => subtasks.updateSubTask(id, data, 'u1'),
        promoteSubTask: (id: string) => subtasks.promoteSubTask(id, 'u1'),
        undoPromoteSubTask: (id: string) => subtasks.undoPromoteSubTask(id, 'u1'),
        startTimer: (id: string) => startTimer('u1', id), stopTimer: () => stopTimer('u1')
      }, { team: true })
    })

    await t.test('担当には1回だけ知らせ、元に戻すと通知も消える', async () => {
      const parent = await ok<Todo>('u1', 'POST', '/todos', { title: '展示会の準備', assignee_id: 'u1' })
      const sub = await ok<SubTask>('u1', 'POST', `/todos/${parent.id}/subtasks`, { title: 'パネルの発注', assignee_id: 'u2' })
      const own = await ok<SubTask>('u2', 'POST', `/todos/${parent.id}/subtasks`, { title: '担当なし' })
      const created = await ok<Todo>('u1', 'POST', `/subtasks/${sub.id}/promote`)
      assert.deepEqual([created.id, created.assignee_id, created.assignee_name, created.created_by], [sub.id, 'u2', 'u2', 'u1'])
      await ok('u1', 'POST', `/subtasks/${sub.id}/promote`)
      assert.equal(await assigned('u2', sub.id), 1)
      // 担当が空なら親の主担当。作った人はサブタスクを作った人のまま
      const mine = await ok<Todo>('u1', 'POST', `/subtasks/${own.id}/promote`)
      assert.deepEqual([mine.assignee_id, mine.created_by], ['u1', 'u2'])
      assert.equal(await assigned('u1', own.id), 0, '自分でした操作は知らせない')
      assert.equal((await call('u1', 'POST', `/subtasks/${sub.id}/restore`)).status, 400)
      assert.equal((await ok<SubTask>('u2', 'POST', `/subtasks/${sub.id}/promote/undo`)).todo_id, parent.id, 'ほかの人も戻せる')
      await ok('u1', 'POST', `/subtasks/${sub.id}/promote/undo`)
      assert.equal(await assigned('u2', sub.id), 0)
      assert.deepEqual((await ok<SubTask[]>('u1', 'GET', `/todos/${parent.id}/subtasks`)).map((row) => row.id), [sub.id])
      assert.match((await call('u1', 'POST', '/subtasks/none/promote')).data.error ?? '', /サブタスクが見つかりません/)
      assert.match((await call('u1', 'POST', '/subtasks/none/promote/undo')).data.error ?? '', /控えがもうない/)
    })

    await t.test('自分だけのタスクは、ほかの人も管理者も変えられない', async () => {
      const secret = await ok<Todo>('u1', 'POST', '/todos', { title: '人に見せない', is_personal: true })
      const sub = await ok<SubTask>('u1', 'POST', `/todos/${secret.id}/subtasks`, { title: '面談' })
      const refused = async (route: string): Promise<void> => {
        assert.equal((await call('u2', 'POST', `/subtasks/${sub.id}/${route}`)).status, 404)
        assert.equal((await call('boss', 'POST', `/subtasks/${sub.id}/${route}`)).status, 403)
      }
      await refused('promote')
      await refused('promote/undo')
      await ok('u1', 'POST', `/subtasks/${sub.id}/promote`)
      await refused('promote')
      await refused('promote/undo')
      assert.ok(!(await ok<Todo[]>('u2', 'GET', '/todos')).some((row) => row.id === sub.id))
      await ok('u1', 'POST', `/subtasks/${sub.id}/promote/undo`)

      // 変えたあとで親だけが「自分だけ」になったら、ほかの人は戻せない
      const shared = await ok<Todo>('u1', 'POST', '/todos', { title: '共有' })
      const child = await ok<SubTask>('u1', 'POST', `/todos/${shared.id}/subtasks`, { title: '子' })
      await ok('u1', 'POST', `/subtasks/${child.id}/promote`)
      await ok('u1', 'PUT', `/todos/${shared.id}`, { is_personal: true })
      assert.equal((await call('u2', 'POST', `/subtasks/${child.id}/promote/undo`)).status, 404)
      assert.equal((await call('boss', 'POST', `/subtasks/${child.id}/promote/undo`)).status, 403)
      await ok('u1', 'POST', `/subtasks/${child.id}/promote/undo`)
    })
  } finally {
    listener.close()
    db.close()
    fs.rmSync(process.env.TODO_DATA_DIR!, { recursive: true, force: true })
  }
})
