import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import http from 'node:http'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import { WebSocket } from 'ws'
import type { MeetingNoteResult, MeetingOverview, MeetingRecord, MeetingSummary } from '../src/shared/meetings'

test('定例の記録: 始める・メモ・決まったこと・終える・前回の宿題', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-meeting-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { createSchema } = await import('../src/db/schema')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser, deleteUser } = await import('../src/db/users')
  const { createTodo, updateTodo, archiveTodo, deleteTodo } = await import('../src/db/todos')
  const { getMeetingOverview, startMeeting, saveMeetingNote, addMeetingTodo, finishMeeting } = await import('../src/db/meetings')
  const { dataRouter } = await import('../src/routes/data')
  const { initRealtime } = await import('../src/realtime')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  createSchema(db)
  const member = (username: string, display_name: string, role: 'admin' | 'member' = 'member') =>
    createUser({ username, display_name, role, password_hash: 'fixture' })
  const users = { aoi: member('aoi', '葵'), ken: member('ken', '健'), admin: member('admin', '管理者', 'admin') }
  type Name = keyof typeof users
  const token = Object.fromEntries(Object.entries(users).map(([name, user]) => [name, createSession(user.id)])) as Record<Name, string>
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = http.createServer(app)
  initRealtime(listener)
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = (who: Name | null, route: string, method = 'GET', body?: unknown): Promise<Response> => fetch(`http://127.0.0.1:${port}/api${route}`, {
    method, headers: { ...(who ? { Cookie: `${SESSION_COOKIE}=${token[who]}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const ok = async <T>(...args: Parameters<typeof call>): Promise<T> => {
    const response = await call(...args)
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data as T
  }
  const refused = async (message: RegExp, ...args: Parameters<typeof call>): Promise<void> => {
    const response = await call(...args)
    assert.ok(response.status === 400 || response.status === 404, String(response.status))
    assert.match(((await response.json()) as { error: string }).error, message)
  }
  const day = (offset: number, hour = 10): Date => new Date(2026, 10, 2 + offset, hour)
  // 健の画面に届く「定例が変わった」の知らせ
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `${SESSION_COOKIE}=${token.ken}` } })
  let changes = 0
  socket.on('message', (data) => {
    const event = JSON.parse(data.toString()) as { type?: string; scope?: string }
    if (event.type === 'data:changed' && event.scope === 'meeting') changes += 1
  })
  /** 前に確かめてから今までに届いた知らせの数 */
  const newChanges = async (expected: number): Promise<number> => {
    for (let wait = 0; wait < 100 && changes < expected; wait += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    const count = changes
    changes = 0
    return count
  }
  try {
    await once(socket, 'open')
    assert.equal((await call(null, '/meetings/overview')).status, 401)
    assert.deepEqual(await ok<MeetingOverview>('aoi', '/meetings/overview'), { current: null, previous: null, homework: [] })

    // 始めた定例は全員で1つ。後から始めようとした人は、同じ定例に入る
    const started = await ok<MeetingOverview>('aoi', '/meetings', 'POST')
    const id = started.current!.id
    assert.equal(started.current!.started_by_name, '葵')
    assert.equal((await ok<MeetingOverview>('ken', '/meetings', 'POST')).current!.id, id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Meetings').get<{ n: number }>()!.n, 1)
    assert.throws(() => db.prepare("INSERT INTO Meetings (id, started_at) VALUES ('second', '2026-01-01')").run(), /UNIQUE/, '進行中は1つだけ')

    assert.equal(await newChanges(2), 2)

    // メモは版を付けて保存し、先に書き換えられていたら上書きしない
    const save = (who: Name, body: string, version: number, memberId: string = users.ken.id): Promise<MeetingNoteResult> =>
      ok(who, `/meetings/${id}/note`, 'PUT', { memberId, body, version })
    const first = await save('aoi', '納期は来週決める\n', 0)
    assert.deepEqual([first.conflict, first.note.version, first.note.body, first.note.member_name, first.note.updated_by_name], [false, 1, '納期は来週決める\n', '健', '葵'])
    const clash = await save('ken', '部品は手配済み', 0)
    assert.deepEqual([clash.conflict, clash.note.body, clash.note.version], [true, '納期は来週決める\n', 1], '保存せずに、いまの内容を返す')
    assert.deepEqual([(await save('ken', '納期は来週決める\n', 0)).conflict, (await save('ken', '納期は来週決める\n部品は手配済み', 1)).note.version], [false, 2], '同じ文は衝突にしない')
    assert.equal((await save('aoi', '全員で確かめる', 0, '*')).note.member_name, null)
    assert.equal((await save('aoi', '担当を決める', 0, '')).note.version, 1)
    assert.equal(await newChanges(4), 4, 'メモが変わったときだけ、ほかの人の画面に知らせる')
    await refused(/担当者が見つかりません/, 'aoi', `/meetings/${id}/note`, 'PUT', { memberId: 'missing', body: 'x', version: 0 })
    await refused(/20,000文字以内/, 'aoi', `/meetings/${id}/note`, 'PUT', { memberId: '*', body: 'あ'.repeat(20001), version: 1 })
    await refused(/メモの内容が不正です/, 'aoi', `/meetings/${id}/note`, 'PUT', { memberId: '*', version: 1 })
    await refused(/削除されています/, 'aoi', '/meetings/missing/note', 'PUT', { memberId: '*', body: 'x', version: 0 })

    // 決まったことは、チームで見えるタスクだけを記録する
    const task = createTodo({ title: '見積書を出し直す', assignee_id: users.ken.id, due_date: '2026-11-06' }, users.aoi.id)
    const secret = createTodo({ title: 'meeting-secret', is_personal: 1 }, users.aoi.id)
    const legacy = createTodo({ title: 'legacy-secret' }, users.aoi.id)
    db.prepare('UPDATE Todos SET legacy_excluded = 1 WHERE id = ?').run(legacy.id)
    const noted = await ok<MeetingRecord>('aoi', `/meetings/${id}/todos`, 'POST', { todoId: task.id, memberId: users.ken.id })
    assert.deepEqual(noted.tasks.map((row) => [row.title, row.member_id, row.member_name, row.assignee_name, row.cancelled]), [['見積書を出し直す', users.ken.id, '健', '健', false]])
    assert.equal((await ok<MeetingRecord>('ken', `/meetings/${id}/todos`, 'POST', { todoId: task.id, memberId: users.ken.id })).tasks.length, 1, '2度送っても1件')
    await refused(/自分だけのタスクは/, 'aoi', `/meetings/${id}/todos`, 'POST', { todoId: secret.id, memberId: '' })
    await refused(/自分だけのタスクは/, 'aoi', `/meetings/${id}/todos`, 'POST', { todoId: legacy.id, memberId: '' })
    await refused(/タスクが見つかりません/, 'ken', `/meetings/${id}/todos`, 'POST', { todoId: secret.id, memberId: '' })

    // 書いたものがあれば、「残さずに終える」でも残す
    await refused(/終えてから削除してください/, 'aoi', `/meetings/${id}`, 'DELETE')
    await newChanges(2)
    const finished = await ok<MeetingOverview>('ken', `/meetings/${id}/finish`, 'POST', { keep: false })
    assert.equal(finished.current, null)
    assert.equal(finished.previous!.id, id)
    assert.ok(finished.previous!.ended_at)
    assert.deepEqual(finished.homework.map((row) => row.title), ['見積書を出し直す'])
    assert.equal((await ok<MeetingOverview>('aoi', `/meetings/${id}/finish`, 'POST', { keep: true })).previous!.ended_at, finished.previous!.ended_at, 'もう終わっていれば何もしない')
    const late = await save('aoi', '全員で確かめる\n（あとから届いた文）', 1, '*')
    assert.deepEqual([late.conflict, late.note.version], [false, 2], '終わったあとに届いた文も保存する')
    assert.deepEqual((await ok<MeetingSummary[]>('ken', '/meetings')).map((row) => [row.id, row.note_count, row.task_count]), [[id, 3, 1]])

    assert.equal(await newChanges(3), 3, '終えたときと、あとから届いたメモ')

    // 何も書かずに終えた定例は、残すかどうかを選べる。空白だけのメモ・取りやめたタスク・自分だけにしたタスクは、書いたうちに入れない
    const blank = (await ok<MeetingOverview>('aoi', '/meetings', 'POST')).current!.id
    await ok('aoi', `/meetings/${blank}/note`, 'PUT', { memberId: '*', body: ' \n\t\u3000\r\n', version: 0 })
    for (const title of ['取りやめた', '自分だけにした']) {
      const todo = createTodo({ title, assignee_id: users.aoi.id }, users.aoi.id)
      await ok('aoi', `/meetings/${blank}/todos`, 'POST', { todoId: todo.id, memberId: users.aoi.id })
      if (title === '取りやめた') archiveTodo(todo.id)
      else db.prepare('UPDATE Todos SET personal_owner_id = ? WHERE id = ?').run(users.aoi.id, todo.id)
    }
    const discarded = await ok<MeetingOverview>('aoi', `/meetings/${blank}/finish`, 'POST', { keep: false })
    assert.deepEqual([discarded.previous!.id, discarded.homework.map((row) => row.title)], [id, ['見積書を出し直す']])
    await refused(/削除されています/, 'aoi', `/meetings/${blank}`)
    await refused(/削除されています/, 'admin', `/meetings/${blank}`, 'DELETE')
    assert.deepEqual((await ok<MeetingSummary[]>('ken', '/meetings')).map((row) => row.id), [id])

    // 終えたときに書いている途中だった文が届いたら、記録に戻す。空にしただけなら戻さない
    const saveLate = (body: string, version: number): Promise<MeetingNoteResult> => ok('ken', `/meetings/${blank}/note`, 'PUT', { memberId: '*', body, version })
    await saveLate('', 1)
    await refused(/削除されています/, 'aoi', `/meetings/${blank}`)
    await saveLate('書いている途中だった文', 2)
    assert.deepEqual((await ok<MeetingSummary[]>('ken', '/meetings')).map((row) => [row.id, row.note_count, row.task_count]), [[blank, 1, 0], [id, 3, 1]])
    assert.equal((await ok<MeetingOverview>('ken', '/meetings/overview')).previous!.id, blank)
    await newChanges(8)
    await ok('aoi', `/meetings/${blank}`, 'DELETE')
    assert.equal(await newChanges(1), 1, '記録を消したとき')
    await refused(/削除されています/, 'ken', `/meetings/${blank}/note`, 'PUT', { memberId: '*', body: 'x', version: 3 })

    // 消せるのは始めた人と管理者だけ。作ったタスクは残る
    await refused(/始めた人と管理者だけ/, 'ken', `/meetings/${id}`, 'DELETE')
    assert.deepEqual(await ok<MeetingOverview>('admin', `/meetings/${id}`, 'DELETE'), { current: null, previous: null, homework: [] })
    assert.ok(db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(task.id))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM MeetingNotes').get<{ n: number }>()!.n, 0)

    // 前回の宿題: 前回の分は全部、それより前の分は前回のときに終わっていなかったものだけ
    const hold = (at: Date, titles: string[]): Record<string, string> => {
      const meeting = startMeeting(users.aoi, at).current!
      const ids = Object.fromEntries(titles.map((title, index) => {
        const todo = createTodo({ title, assignee_id: users.ken.id, due_date: `2026-12-${String(20 - index).padStart(2, '0')}` }, users.aoi.id)
        addMeetingTodo(users.aoi, meeting.id, { todoId: todo.id, memberId: users.ken.id }, at)
        return [title, todo.id]
      }))
      finishMeeting(users.aoi, meeting.id, true, new Date(at.getTime() + 60 * 60 * 1000))
      return ids
    }
    const complete = (todoId: string, at: Date): void => {
      updateTodo(todoId, { status: 'done' })
      db.prepare('UPDATE Todos SET completed_at = ? WHERE id = ?').run(at.toISOString(), todoId)
    }
    const older = hold(day(0), ['前々回・すぐ終わった', '前々回・今週終わった', '前々回・まだ', '前々回・取りやめ'])
    complete(older['前々回・すぐ終わった'], day(3))
    const last = hold(day(7), ['前回・終わった', '前回・まだ', '前回・自分だけにした', '前回・削除した'])
    complete(older['前々回・今週終わった'], day(9))
    complete(last['前回・終わった'], day(10))
    archiveTodo(last['前回・終わった'])
    archiveTodo(older['前々回・取りやめ'])
    db.prepare('UPDATE Todos SET personal_owner_id = ? WHERE id = ?').run(users.ken.id, last['前回・自分だけにした'])
    deleteTodo(last['前回・削除した'])
    const next = getMeetingOverview(day(14))
    assert.equal(next.previous!.started_at, day(7).toISOString())
    assert.deepEqual(next.homework.map((row) => row.title), ['前々回・まだ', '前回・まだ', '前々回・今週終わった', '前回・終わった'], 'まだのものを期限の近い順に先に出す')
    assert.deepEqual(next.previous!.tasks.map((row) => row.title), ['前回・終わった', '前回・まだ'], '自分だけにしたタスクは、過去の記録にも出さない')
    assert.ok(!(await (await call('admin', '/meetings/overview')).text()).includes('自分だけにした'))
    const history = await ok<MeetingSummary[]>('aoi', '/meetings')
    assert.deepEqual(history.map((row) => row.task_count), [2, 3], '新しい順。取りやめた分は数えない')
    assert.deepEqual((await ok<MeetingRecord>('aoi', `/meetings/${history[1].id}`)).tasks.filter((row) => row.cancelled).map((row) => row.title), ['前々回・取りやめ'])

    // 終え忘れた定例は、12時間たったら最後に書いた時刻で終わったことにする。何もなければ残さない
    const left = startMeeting(users.aoi, day(14)).current!
    saveMeetingNote(users.aoi, left.id, { memberId: '*', body: '年末の予定', version: 0 }, day(14, 11))
    assert.equal(getMeetingOverview(day(14, 21)).current?.id, left.id)
    const closed = getMeetingOverview(day(15))
    assert.deepEqual([closed.current, closed.previous!.id, closed.previous!.ended_at], [null, left.id, day(14, 11).toISOString()])
    const empty = startMeeting(users.aoi, day(21)).current!
    const restarted = startMeeting(users.ken, day(22)).current!
    assert.notEqual(restarted.id, empty.id)
    assert.equal(restarted.started_by_name, '健')
    assert.equal(getMeetingOverview(day(22)).previous!.id, left.id)
    assert.ok(!(await ok<MeetingSummary[]>('aoi', '/meetings')).some((row) => row.id === empty.id))

    // 退職した人の名前も、記録には残る
    saveMeetingNote(users.aoi, restarted.id, { memberId: users.ken.id, body: '引き継ぎを始める', version: 0 }, day(22))
    addMeetingTodo(users.aoi, restarted.id, { todoId: createTodo({ title: '引き継ぎ書を書く', assignee_id: users.ken.id }, users.aoi.id).id, memberId: users.ken.id }, day(22))
    deleteUser(users.ken.id, users.admin.id, 'ken')
    const kept = await ok<MeetingRecord>('aoi', `/meetings/${restarted.id}`)
    assert.deepEqual([kept.started_by_name, kept.notes[0].member_name, kept.tasks[0].member_name], ['健', '健', '健'])
  } finally {
    socket.terminate()
    listener.closeAllConnections()
    await new Promise<void>((resolve) => listener.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
