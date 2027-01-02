import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import express from 'express'

test('繰り返しの「今回は飛ばす」を、両モード共通のシナリオとチームの操作で確かめる', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recurrence-skip-'))
  process.env.TODO_DATA_DIR = dir
  const { initDb, getDb } = await import('../src/db/connection')
  const todos = await import('../src/db/todos')
  const subtasks = await import('../src/db/subtasks')
  const progress = await import('../src/db/progress')
  const timer = await import('../src/db/timer')
  const worklogs = await import('../src/db/worklogs')
  const plan = await import('../src/db/plan')
  const meetings = await import('../src/db/meetings')
  const { setReminder } = await import('../src/shared/reminders')
  const { listNotifications } = await import('../src/db/notifications')
  const { createUser, getUserById, toPublicUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  initDb()
  const db = getDb()
  const person = (username: string, role: 'member' | 'admin' = 'member'): string => createUser({ username, display_name: username, role, password_hash: 'fixture' }).id
  const sato = person('sato')
  const suzuki = person('suzuki')
  const tanaka = person('tanaka')
  const admin = person('admin', 'admin')
  let actor = sato
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { req.user = toPublicUser(getUserById(actor)!); next() })
  app.use('/api', dataRouter)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const request = async (as: string, route: string, body: unknown = {}, method = 'POST'): Promise<{ status: number; body: any }> => {
    actor = as
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  const expectedOf = (id: string) => {
    const { start_date, due_date, recurrence, recurrence_rule } = todos.getTodoById(id)
    return { start_date, due_date, recurrence, recurrence_rule }
  }
  const skip = (as: string, id: string) => request(as, `/todos/${id}/skip`, { expected: expectedOf(id) })
  const undo = (as: string, id: string, created: unknown) => request(as, `/todos/${id}/skip/undo`, { created })
  const copies = (id: string) => todos.getAllTodos().filter((todo) => todo.recurrence_source_id === id)
  const inbox = (user: string) => listNotifications(user).map((row) => row.type)
  try {
    require('../../tests/recurrence-skip-scenarios.cjs')({
      ...todos, ...subtasks, ...progress, ...worklogs, getDb,
      getProgressDigest: ({ from, to }: { from: string; to: string }) => progress.getProgressDigest(from, to),
      createTodo: (data: Parameters<typeof todos.createTodo>[0]) => todos.createTodo({ assignee_id: sato, ...data }, sato),
      updateTodo: (id: string, data: Parameters<typeof todos.updateTodo>[1]) => todos.updateTodo(id, data, sato),
      archiveTodo: (id: string) => todos.archiveTodo(id, sato),
      unarchiveTodo: (id: string) => todos.unarchiveTodo(id, sato),
      skipTodoRecurrence: (id: string, expected: Parameters<typeof todos.skipTodoRecurrence>[1]) => todos.skipTodoRecurrence(id, expected, sato),
      undoSkipTodoRecurrence: (id: string, created: Parameters<typeof todos.undoSkipTodoRecurrence>[1]) => todos.undoSkipTodoRecurrence(id, created, sato),
      createSubTask: (todoId: string, data: Parameters<typeof subtasks.createSubTask>[1]) => subtasks.createSubTask(todoId, data, sato),
      updateSubTask: (id: string, data: Parameters<typeof subtasks.updateSubTask>[1]) => subtasks.updateSubTask(id, data, sato),
      startTimer: (id: string) => timer.startTimer(sato, id),
      stopTimer: () => timer.stopTimer(sato),
      addDailyPlanItem: (date: string, id: string) => plan.addDailyPlanItem(sato, date, id),
      writeNote: (id: string) => progress.createProgressNote(id, sato, '書いた'),
      remind: (id: string) => setReminder(db, id, sato, new Date(Date.now() + 3600000).toISOString())
    })
    db.exec('DELETE FROM Notifications; DELETE FROM RunningState')

    const soon = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
    const make = (title: string, data: object = {}, creator = tanaka) => todos.createTodo({ title, assignee_id: sato, due_date: soon, recurrence: 'weekly', ...data }, creator).id

    // 終わった知らせは誰にも出さない。アーカイブと同じく、後続は待たなくなる
    const source = make('週次の点検', { co_assignee_ids: [suzuki] })
    const after = todos.createTodo({ title: '後続', assignee_id: suzuki }, tanaka).id
    todos.createTodoDependency(source, after, 0, tanaka)
    const skipped = await skip(sato, source)
    assert.equal(skipped.status, 200, JSON.stringify(skipped.body))
    const next = todos.getTodoById(skipped.body.next.id)
    assert.deepEqual([next.assignee_id, next.co_assignees?.map((user) => user.user_id), next.created_by], [sato, [suzuki], tanaka])
    for (const user of [sato, suzuki, tanaka]) assert.ok(!inbox(user).some((type) => type === 'task_ready' || type === 'request_done'))
    // 期限の知らせが自動で出ても、次回分に手を付けたとは数えない
    db.prepare("INSERT INTO Notifications (id, user_id, type, todo_id, title, body, created_at) VALUES ('auto', ?, 'task_due', ?, '', '', ?)").run(sato, next.id, new Date().toISOString())
    assert.deepEqual((await undo(suzuki, source, skipped.body.created)).body, { next_kept: false })
    assert.equal(copies(source).length, 0)
    assert.equal(db.prepare("SELECT 1 FROM Notifications WHERE id = 'auto'").get(), undefined)
    const [undone, done] = todos.getTodoById(source) && progress.getTodoChangeHistory(source)
    assert.deepEqual([undone.user_name, undone.reason_text, done.user_name, done.reason_text], ['suzuki', '飛ばしたのを元に戻した', 'sato', '今回は飛ばした'])

    // 2人が同時に押す・押すのと完了が重なる。どちらが先でも、次回分は1つ
    const raced = make('同時')
    const shown = expectedOf(raced)
    const results = await Promise.all([sato, suzuki, tanaka].map((user) => request(user, `/todos/${raced}/skip`, { expected: shown })))
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 400, 400])
    assert.equal(copies(raced).length, 1)
    const mixed = make('完了と重なる')
    const both = await Promise.all([request(sato, `/todos/${mixed}/skip`, { expected: expectedOf(mixed) }),
      request(suzuki, `/todos/${mixed}`, { status: 'done', expected_values: { status: 'not_started' } }, 'PUT')])
    assert.equal(both.filter((result) => result.status === 200).length, 1)
    assert.equal(copies(mixed).length, 1)

    // ほかの人の計測は、アーカイブと同じく続き、止めたときに今回分の記録になる。次の回には移らない
    const timed = make('計測中')
    timer.startTimer(suzuki, timed)
    assert.equal((await skip(sato, timed)).body.stopped_timer_seconds, undefined)
    assert.equal(timer.stopTimer(suzuki).todo_id, timed)

    // 「自分だけ」は、ほかの人も管理者も飛ばせない。本人の次の回も「自分だけ」のまま
    const secret = make('自分だけ', { is_personal: 1 }, sato)
    assert.deepEqual([(await skip(suzuki, secret)).status, (await skip(admin, secret)).status], [404, 403])
    assert.deepEqual([(await undo(suzuki, secret, null)).status, (await undo(admin, secret, null)).status], [404, 403])
    const mine = await skip(sato, secret)
    assert.equal(todos.getTodoById(mine.body.next.id).personal_owner_id, sato)

    // 進捗レポートの完了に入らず、状態の変更としてだけ出る。定例では「終わった」にならない
    const meeting = meetings.startMeeting({ id: sato, role: 'member' }).current!
    const decided = make('定例で決まった')
    db.prepare('INSERT INTO MeetingTodos (meeting_id, todo_id, member_id, created_at) VALUES (?, ?, ?, ?)').run(meeting.id, decided, sato, new Date().toISOString())
    await skip(sato, decided)
    const task = meetings.getMeeting(meeting.id).tasks.find((row) => row.todo_id === decided)!
    assert.deepEqual([task.cancelled, task.completed_at], [true, null])
    const digest = progress.getProgressDigest('2000-01-01', '2099-12-31')
    assert.ok(!digest.users.some((user) => user.completed_todos.some((todo) => [source, decided, raced].includes(todo.id))))
    assert.deepEqual(digest.users.flatMap((user) => user.task_changes).filter((change) => change.todo_id === decided).map((change) => [change.field, change.new_value]), [['status', 'archived']])
  } finally {
    server.close()
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
