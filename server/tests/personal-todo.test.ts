import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'

test('personal tasks are visible only to their owner and read-only to admins', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-personal-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  const { runMigrations } = await import('../src/db/schema')
  initDb()
  const owner = createUser({ username: 'owner', display_name: '持ち主', password_hash: 'fixture' })
  const member = createUser({ username: 'member', display_name: '別メンバー', password_hash: 'fixture' })
  const admin = createUser({ username: 'admin', display_name: '管理者', role: 'admin', password_hash: 'fixture' })
  const token = { owner: createSession(owner.id), member: createSession(member.id), admin: createSession(admin.id) }
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = (role: keyof typeof token, route: string, method = 'GET', body?: unknown): Promise<Response> => fetch(`http://127.0.0.1:${port}/api${route}`, {
    method, headers: { Cookie: `${SESSION_COOKIE}=${token[role]}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const create = async (route: string, body: unknown): Promise<{ id: string }> => {
    const response = await call('owner', route, 'POST', body)
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data
  }
  try {
    const task = await create('/todos', { title: 'task-secret', is_personal: 1, list_mode: 1 })
    const shared = await create('/todos', { title: 'shared task' })
    const sub = await create(`/todos/${task.id}/subtasks`, { title: 'sub-secret', recurrence: 'yearly', recurrence_day: 229, done: true })
    const note = await create(`/todos/${task.id}/progress-notes`, { body: 'note-secret @member' })
    await create('/timer/start', { todoId: task.id })
    const range = '?from=2000-01-01&to=2099-12-31'
    await create('/plan', { date: '2026-12-07', todoId: task.id })
    for (const route of ['/todos', '/dependencies', '/subtasks', '/subtasks/calendar', `/subtask-checks/summary${range}`,
      `/progress-notes/timeline${range}`, `/progress-notes/activity-timeline${range}`, '/progress-notes/last-activity',
      '/progress-notes/discussions', `/todo-changes${range}`, `/progress-digest${range}`, '/overview', '/team',
      '/notifications', '/plan?date=2026-12-07', '/worklogs/all', '/markdown', '/meetings', '/meetings/overview']) {
      const response = await call('member', route)
      assert.equal(response.status, 200, route)
      const contents = await response.text()
      for (const marker of ['task-secret', 'sub-secret', 'note-secret', task.id, sub.id, note.id]) assert.ok(!contents.includes(marker), route)
    }
    for (const route of ['subtasks', 'subscription', 'worklogs', 'progress-notes', 'changes']) {
      assert.equal((await call('member', `/todos/${task.id}/${route}`)).status, 404)
      assert.equal((await call('admin', `/todos/${task.id}/${route}`)).status, 200)
    }
    assert.equal((await call('member', `/subtasks/${sub.id}`, 'PUT', { done: false })).status, 404)
    assert.equal((await call('admin', `/progress-notes/${note.id}/discussion`, 'PUT', { value: true })).status, 403)
    assert.equal((await call('admin', `/todos/${task.id}`, 'PUT', { title: 'changed' })).status, 403)
    assert.equal((await call('owner', '/dependencies', 'POST', { predecessorTodoId: shared.id, successorTodoId: task.id })).status, 400)
    const recurring = await create('/todos', { title: 'recurring-secret', is_personal: 1, recurrence: 'yearly', due_date: '2026-12-07' })
    assert.equal((await call('owner', `/todos/${recurring.id}`, 'PUT', { status: 'done' })).status, 200)
    assert.equal((await (await call('owner', '/todos')).json()).filter((row: { title: string }) => row.title === 'recurring-secret').length, 2)
    assert.ok(!(await (await call('member', '/todos')).text()).includes('recurring-secret'))
    assert.ok((await (await call('owner', '/todos')).text()).includes('task-secret'))
    assert.ok(!(await (await call('admin', `/progress-digest${range}`)).text()).includes('task-secret'))
    const ownReport = await (await call('owner', `/progress-digest${range}&personalTaskScope=own&userIds=${admin.id}`)).json()
    assert.deepEqual(ownReport.users.map((user: { user_id: string }) => user.user_id), [owner.id])
    assert.ok(JSON.stringify(ownReport).includes('note-secret'))
    assert.ok(JSON.stringify(ownReport).includes('sub-secret'))
    for (const other of ['admin', 'member'] as const) {
      const result = await (await call(other, `/progress-digest${range}&personalTaskScope=own&userIds=${owner.id}`)).json()
      assert.deepEqual(result.users.map((user: { user_id: string }) => user.user_id), [other === 'admin' ? admin.id : member.id])
      assert.ok(!JSON.stringify(result).includes('task-secret'))
    }
    const teamReport = await (await call('admin', `/progress-digest${range}&personalTaskScope=team`)).json()
    assert.ok(teamReport.users.some((user: { user_id: string }) => user.user_id === owner.id))
    assert.ok(JSON.stringify(teamReport).includes('note-secret'))
    for (const memberRole of ['owner', 'member'] as const) {
      const response = await call(memberRole, `/progress-digest${range}&personalTaskScope=team`)
      assert.equal(response.status, 403)
      assert.ok(!(await response.text()).includes('task-secret'))
    }
    assert.equal((await call('owner', `/todos/${task.id}`, 'PUT', { is_personal: 0, expected_values: { is_personal: 1 } })).status, 200)
    assert.ok((await (await call('member', '/todos')).text()).includes('task-secret'))

    // 頼まれた人や、ほかの人が「自分だけ」にして、作った人の一覧から黙って消すことはできない
    const refuse = async (role: 'owner' | 'member', id: string, reason: RegExp): Promise<void> => {
      const response = await call(role, `/todos/${id}`, 'PUT', { is_personal: 1 })
      assert.equal(response.status, 400)
      assert.match((await response.json()).error, reason)
    }
    const asked = await create('/todos', { title: '頼んだ件', assignee_id: member.id })
    const unassigned = await create('/todos', { title: '担当なし' })
    await refuse('member', asked.id, /持ち主さんが作ったタスク/)
    await refuse('member', unassigned.id, /持ち主さんが作ったタスク/)
    const decided = await create('/todos', { title: '定例で決めた件' })
    getDb().prepare("INSERT INTO Meetings (id, started_at, ended_at, discarded) VALUES ('m1', '2026-12-07T00:00:00.000Z', '2026-12-07T01:00:00.000Z', 1)").run()
    getDb().prepare("INSERT INTO MeetingTodos (meeting_id, todo_id, member_id, created_at) VALUES ('m1', ?, '', '2026-12-07T00:00:00.000Z')").run(decided.id)
    await refuse('owner', decided.id, /定例で決まったタスク/)
    // 主担当にした人がサブ担当にもいたら、二重に見せない。担当を戻すとサブ担当にも戻る
    const coIds = async (): Promise<string[]> => (await (await call('owner', '/todos')).json()).find((row: { id: string }) => row.id === shared.id).co_assignees.map((row: { user_id: string }) => row.user_id)
    await call('owner', `/todos/${shared.id}`, 'PUT', { co_assignee_ids: [member.id] })
    await call('owner', `/todos/${shared.id}`, 'PUT', { assignee_id: member.id })
    assert.deepEqual(await coIds(), [])
    await call('owner', `/todos/${shared.id}`, 'PUT', { assignee_id: null })
    assert.deepEqual(await coIds(), [member.id])
    await call('owner', `/todos/${shared.id}`, 'PUT', { co_assignee_ids: [] })

    const category = await create('/categories', { name: '旧集計外', color: '#123456', isPrivate: true })
    const legacy = await create('/todos', { title: '移行候補', category_id: category.id })
    const linked = await create('/todos', { title: '共有維持', category_id: category.id })
    await create('/dependencies', { predecessorTodoId: shared.id, successorTodoId: linked.id })
    // Emulate opening a database from before the per-task migration snapshot.
    getDb().exec('ALTER TABLE Todos DROP COLUMN legacy_excluded')
    runMigrations(getDb())
    const newer = await create('/todos', { title: '移行後の共有', category_id: category.id })
    const digest = await (await call('member', `/progress-digest${range}`)).text()
    assert.ok(!digest.includes('移行候補') && !digest.includes('共有維持'))
    assert.ok(digest.includes('移行後の共有'))
    const serverRoot = path.resolve(__dirname, '..')
    const migrate = (args: string[]) => {
      const result = spawnSync(process.execPath, [path.join(serverRoot, 'node_modules/tsx/dist/cli.mjs'),
        path.join(serverRoot, 'src/import/migrate-personal-todos.ts'), ...args], { encoding: 'utf8', env: process.env })
      assert.equal(result.status, 0, result.stderr)
      return result.stdout
    }
    const preview = migrate([])
    assert.ok(preview.includes('移行予定'))
    assert.ok(!preview.includes(newer.id))
    const readOwner = getDb().prepare('SELECT personal_owner_id FROM Todos WHERE id = ?')
    assert.deepEqual(readOwner.get(legacy.id), { personal_owner_id: null })
    assert.ok(migrate(['--apply']).includes('共有のまま'))
    assert.deepEqual(readOwner.get(legacy.id), { personal_owner_id: owner.id })
    assert.deepEqual(readOwner.get(linked.id), { personal_owner_id: null })
    assert.ok(!(await (await call('member', `/progress-digest${range}`)).text()).includes('共有維持'))
    assert.ok(migrate(['--apply', '--keep-shared', linked.id]).includes('共有・集計対象に設定済み'))
    assert.ok((await (await call('member', `/progress-digest${range}`)).text()).includes('共有維持'))
    assert.ok(!migrate([]).includes(linked.id))

    // 一括の時刻変更でも他の人の予定や更新済みの予定を上書きしない。
    const date = '2026-12-09'
    const first = await create('/plan', { date, todoId: task.id, options: { scheduled_start: '10:00' } })
    const late = await create('/plan', { date, todoId: shared.id, options: { scheduled_start: '23:45' } })
    const moves = { date, changes: [{ id: first.id, from: '10:00', to: '10:15' }, { id: late.id, from: '23:30', to: '23:45' }] }
    assert.equal((await call('owner', '/plan-moves', 'POST', moves)).status, 400)
    moves.changes.pop()
    assert.equal((await call('admin', '/plan-moves', 'POST', moves)).status, 400)
    assert.equal((await call('owner', '/plan-moves', 'POST', moves)).status, 200)
    for (const [deltaMinutes, time] of [[15, '23:45'], [-15, '23:30']]) {
      const shifted = await call('owner', `/plan/${late.id}/shift`, 'POST', { deltaMinutes })
      assert.equal((await shifted.json()).scheduled_start, time)
    }
    const duplicate = await call('owner', '/categories', 'POST', { name: '旧集計外', color: '#123456' })
    assert.match((await duplicate.json()).error, /同じ名前のカテゴリ/)
    const categoryRow = (id: string) => getDb().prepare('SELECT * FROM Categories WHERE id = ?').get(id)
    // カテゴリは送られた欄だけを変える。ほかの人が先に変えた欄は上書きせず、消えたカテゴリは理由を返す
    const edited = await create('/categories', { name: '変える分類', color: '#111111' })
    const change = (data: object) => call('owner', `/categories/${edited.id}`, 'PUT', data)
    assert.equal((await change({ color: '#222222', description: '先の変更' })).status, 200)
    assert.equal((await change({ name: '変えた分類', expected_values: { name: '変える分類' } })).status, 200)
    const overtaken = await change({ color: '#333333', expected_values: { color: '#111111' } })
    assert.equal(overtaken.status, 400)
    assert.match((await overtaken.json()).error, /「色」が変更されています/)
    const { name, color, description, is_private } = categoryRow(edited.id) as Record<string, unknown>
    assert.deepEqual({ name, color, description, is_private }, { name: '変えた分類', color: '#222222', description: '先の変更', is_private: 0 })
    assert.equal((await change({ name: '旧集計外' })).status, 400)
    // 更新前に開いた画面は、すべての欄を送ってくる
    assert.equal((await change({ name: '古い画面', color: '#444444', description: '', isPrivate: false })).status, 200)
    assert.equal((await call('owner', `/categories/${edited.id}`, 'DELETE')).status, 200)
    assert.match((await (await change({ name: '消えた分類' })).json()).error, /削除されています/)
    // カテゴリを消すとタスクは未分類になる。「元に戻す」と、消したあとに選び直したもの以外へ付け直す
    const categoryOf = (id: string) => getDb().prepare('SELECT category_id FROM Todos WHERE id = ?').pluck().get(id)
    const chosen = await create('/categories', { name: '選び直した分類', color: '#654321' })
    const removedCategory = categoryRow(category.id)
    const restoreCategory = () => call('owner', `/categories/${category.id}/restore`, 'POST')
    assert.equal((await call('owner', `/categories/${category.id}`, 'DELETE')).status, 200)
    assert.deepEqual([categoryRow(category.id), categoryOf(newer.id), categoryOf(linked.id)], [undefined, null, null])
    assert.equal((await call('owner', `/todos/${linked.id}`, 'PUT', { category_id: chosen.id })).status, 200)
    // 同じ名前のカテゴリができていたら、2つにせず理由を返す
    const sameName = await create('/categories', { name: '旧集計外', color: '#123456' })
    const blocked = await restoreCategory()
    assert.deepEqual([blocked.status, (await blocked.json()).error], [400, '「旧集計外」という名前のカテゴリが新しく作られているため、元に戻せません'])
    assert.equal((await call('owner', `/categories/${sameName.id}`, 'DELETE')).status, 200)
    assert.equal((await restoreCategory()).status, 200)
    assert.deepEqual([categoryRow(category.id), categoryOf(newer.id), categoryOf(linked.id)], [removedCategory, category.id, chosen.id])
    // 二度押しても失敗にしない。控えのないものは理由を返す
    assert.equal((await restoreCategory()).status, 200)
    assert.equal((await call('owner', '/categories/missing/restore', 'POST')).status, 400)
    const { deleteUser, updateUser, getUserById } = await import('../src/db/users')
    const cleanup = await create('/todos', { title: '削除した人の個人タスク', is_personal: 1 })
    const pathToTask = `/todos/${cleanup.id}`
    for (const active of [true, false]) {
      updateUser(owner.id, { is_active: active })
      assert.equal((await call('admin', pathToTask + '/archive', 'POST')).status, 403)
      assert.equal((await call('admin', pathToTask, 'DELETE')).status, 403)
    }
    deleteUser(owner.id, admin.id, getUserById(owner.id)!.username)
    assert.equal((await call('member', pathToTask, 'DELETE')).status, 404)
    assert.equal((await call('admin', pathToTask, 'PUT', { title: '上書き' })).status, 403)
    assert.equal((await call('admin', pathToTask + '/subtasks', 'POST', { title: '子' })).status, 403)
    assert.equal((await call('admin', pathToTask + '/archive', 'POST')).status, 200)
    assert.equal((await call('admin', pathToTask + '/unarchive', 'POST')).status, 403)
    assert.equal((await call('admin', pathToTask, 'DELETE')).status, 200)
    assert.equal(readOwner.get(cleanup.id), undefined)
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((err) => err ? reject(err) : resolve()))
    getDb().close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
