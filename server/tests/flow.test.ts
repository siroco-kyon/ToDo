import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import { WebSocket } from 'ws'

test('checklists, dependency-aware batches, response assignments and access boundaries', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-personal-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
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
  const call = (role: keyof typeof token, route: string, method = 'GET', body?: unknown): Promise<Response> =>
    fetch(`http://127.0.0.1:${port}/api${route}`, {
      method,
      headers: { Cookie: `${SESSION_COOKIE}=${token[role]}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  const create = async (route: string, body: unknown): Promise<{ id: string }> => {
    const response = await call('owner', route, 'POST', body)
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data
  }
  try {
    const post = async (route: string, body: unknown, method = 'POST') => {
      const response = await call('owner', route, method, body)
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result
    }
    const a = await create('/todos', { title: '設計', start_date: '2026-12-14', due_date: '2026-12-15' })
    const b = await create('/todos', { title: '製造', start_date: '2026-12-16', due_date: '2026-12-17' })
    const child = await create('/todos/' + b.id + '/subtasks', {
      title: '組立',
      start_date: '2026-12-16',
      due_date: '2026-12-17'
    })
    // 日付として読めない値は、黙って「なし」にせず断る
    for (const invalid of ['202701-08-26', '0026-12-30', '2027-02-30', '2100-01-01', '2027-01-081', '2027-01-08x']) {
      for (const [route, method, body] of [
        ['/todos', 'POST', { title: '読めない日付', due_date: invalid }],
        ['/todos/' + b.id, 'PUT', { start_date: invalid }],
        ['/todos/' + b.id + '/subtasks', 'POST', { title: '読めない日付', start_date: invalid }],
        ['/subtasks/' + child.id, 'PUT', { due_date: invalid }]
      ] as const) {
        const refused = await call('owner', route, method, body)
        assert.equal(refused.status, 400)
        assert.match((await refused.json()).error, /日付が正しくありません/)
      }
    }
    assert.deepEqual(
      getDb().prepare('SELECT title, start_date, due_date FROM Todos UNION ALL SELECT title, start_date, due_date FROM SubTasks').all(),
      [
        { title: '設計', start_date: '2026-12-14', due_date: '2026-12-15' },
        { title: '製造', start_date: '2026-12-16', due_date: '2026-12-17' },
        { title: '組立', start_date: '2026-12-16', due_date: '2026-12-17' }
      ]
    )
    const privateTask = await create('/todos', { title: '秘密', is_personal: 1 })
    const secret = { todo: privateTask.id, sub: null, expected: '[]', action: { kind: 'add', titles: ['非公開の項目'] } }
    await post('/steps', secret)
    assert.equal((await call('admin', '/steps', 'POST', secret)).status, 403)
    assert.equal((await call('member', '/steps', 'POST', secret)).status, 404)
    assert.deepEqual(await (await call('member', '/steps')).json(), [])
    assert.equal((await call('owner', '/steps', 'POST', { ...secret, todo: a.id, sub: child.id })).status, 400)
    const getRows = async () => await (await call('owner', '/steps?todo=' + b.id)).json()
    const edit = async (action: unknown, sub: string | null = child.id) =>
      post('/steps', { todo: b.id, sub, expected: JSON.stringify(await getRows()), action })
    const rows = await edit({ kind: 'add', titles: ['組む', '検査'] })
    assert.equal(rows.length, 2)
    await edit({ kind: 'pin', id: rows[0].id, date: '2026-12-16' })
    assert.equal((await (await call('member', '/steps?todo=' + b.id)).json())[0].today, null)
    assert.equal(
      (await call('owner', '/steps', 'POST', { todo: b.id, sub: child.id, expected: '[]', action: { kind: 'finish' } }))
        .status,
      400
    )
    await edit({ kind: 'auto', enabled: true })
    await edit({ kind: 'check', id: rows[0].id, done: true })
    const readChild = () => getDb().prepare('SELECT progress FROM SubTasks WHERE id=?').pluck().get(child.id)
    assert.equal(readChild(), 50)
    assert.equal((await call('owner', '/subtasks/' + child.id, 'PUT', { progress: 99 })).status, 400)
    await edit({ kind: 'order', id: rows[1].id, to: rows[0].id })
    assert.equal((await getRows())[0].id, rows[1].id)
    await edit({ kind: 'rename', id: rows[1].id, title: '検査する' })
    await edit({ kind: 'move', id: rows[1].id, target: null })
    assert.equal(readChild(), 100)
    await edit({ kind: 'promote', id: rows[1].id }, null)
    const id = getDb().prepare("SELECT id FROM SubTasks WHERE title='検査する'").pluck().get() as string
    await edit({ kind: 'demote', title: '検査する' }, id)
    const open = await getRows()
    assert.equal(open.length, 2)
    // チェック項目は状態を持てないので、保留中・進行中のサブタスクは黙って変換しない
    const held = await create('/todos/' + b.id + '/subtasks', { title: '返事待ち', status: 'on_hold' })
    const refusedDemote = await call('owner', '/steps', 'POST', { todo: b.id, sub: held.id, expected: JSON.stringify(open), action: { kind: 'demote', title: '返事待ち' } })
    assert.match((await refusedDemote.json()).error, /状態.*変換できません/)
    // 削除と「元に戻す」は、同じ権限で見る。控えがなければ null
    await call('owner', '/subtasks/' + held.id, 'DELETE')
    assert.equal((await (await call('member', `/subtasks/${held.id}/restore`, 'POST')).json()).id, held.id)
    await call('owner', '/subtasks/' + held.id, 'DELETE')
    assert.equal(await (await call('owner', '/subtasks/missing/restore', 'POST')).json(), null)
    const secretChild = await create('/todos/' + privateTask.id + '/subtasks', { title: '非公開の子' })
    await call('owner', '/subtasks/' + secretChild.id, 'DELETE')
    for (const [who, status] of [['member', 404], ['admin', 403], ['owner', 200]] as const) assert.equal((await call(who, `/subtasks/${secretChild.id}/restore`, 'POST')).status, status)
    assert.equal((await call('owner', '/todos/' + b.id, 'PUT', { list_mode: 1 })).status, 400)
    await post('/todos/' + b.id, { status: 'done', stepDecision: { expected: JSON.stringify(open), finish: true } }, 'PUT')
    assert.ok((await getRows()).every((row: { done: number }) => row.done))
    const list = await create('/todos', { title: '日課', status: 'active', list_mode: 1 })
    const item = await create('/todos/' + list.id + '/subtasks', { title: '点検', recurrence: 'daily' })
    const listEdit = { todo: list.id, sub: item.id, expected: '[]' }
    const added = await post('/steps', { ...listEdit, action: { kind: 'add', titles: ['準備', '確認'] } })
    const checked = await post('/steps', { ...listEdit, expected: JSON.stringify(added),
      action: { kind: 'check', id: added[0].id, done: true } })
    assert.deepEqual(checked.map((s: { done: number }) => s.done), [1, 0])
    await post('/todos/' + list.id, { title: '日課を編集', list_mode: 1 }, 'PUT')
    for (const action of [{ kind: 'auto', enabled: true }, { kind: 'promote', id: added[0].id },
      { kind: 'move', id: added[0].id, target: null }, { kind: 'move', id: added[0].id, target: child.id }]) {
      assert.equal((await call('owner', '/steps', 'POST', { ...listEdit, expected: JSON.stringify(checked), action })).status, 400)
    }
    await post('/subtasks/' + item.id, { done: true, stepDecision: { expected: JSON.stringify(checked), finish: true } }, 'PUT')
    const listRows = () => getDb().prepare('SELECT done FROM WorkSteps WHERE todo_id=? ORDER BY rank').pluck().all(list.id)
    assert.deepEqual(listRows(), [1, 1])
    const { resetRecurringSubTasks } = await import('../src/db/subtasks')
    resetRecurringSubTasks(new Date(Date.now() + 36 * 3600000))
    assert.deepEqual(listRows(), [0, 0])
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM SubTaskChecks WHERE subtask_id=?').pluck().get(item.id), 1)
    await create('/dependencies', { predecessorTodoId: a.id, successorTodoId: b.id })
    const batch = { kind: 'shift', ids: [b.id, a.id], days: 2, business: false }
    const preview = await post('/batch-todos', batch)
    assert.equal(preview.changes.length, 3)
    const due = () => getDb().prepare('SELECT due_date FROM SubTasks WHERE id=?').pluck().get(child.id)
    assert.equal(due(), '2026-12-17')
    await post('/batch-todos', { ...batch, expected: preview.signature, reason: '納期調整' })
    assert.equal(due(), '2026-12-19')
    assert.equal((await call('owner', '/batch-todos', 'POST', { ...batch, expected: preview.signature })).status, 400)
    assert.equal((await call('member', '/batch-todos', 'POST', { ...batch, ids: [a.id, privateTask.id] })).status, 404)
    assert.equal(
      getDb().prepare("SELECT COUNT(DISTINCT operation_id) FROM TodoChangeLogs WHERE reason_text='納期調整'").pluck().get(),
      1
    )
    const assign = { kind: 'assign', ids: batch.ids, value: member.id }
    const assigned = await post('/batch-todos', { ...assign, expected: (await post('/batch-todos', assign)).signature })
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM Todos WHERE assignee_id=?').pluck().get(member.id), 2)
    // 戻したら、読まれていない「担当に追加されました」も消える
    const assignNotices = () => getDb().prepare("SELECT COUNT(*) FROM Notifications WHERE type='task_assigned' AND user_id=? AND todo_id IN (?,?)").pluck().get(member.id, a.id, b.id)
    const noticed = Number(assignNotices())
    assert.ok(noticed > 0)
    await post('/batch-todos', { undo: assigned.undo_id })
    assert.equal(Number(assignNotices()), 0)
    await post('/batch-todos', { ...assign, expected: (await post('/batch-todos', assign)).signature })
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM Todos WHERE assignee_id=?').pluck().get(member.id), 2)
    // 一括変更は元に戻せる。あとから変わった分は残して、件数を返す
    const dates = () => getDb().prepare('SELECT title, start_date, due_date FROM Todos WHERE id IN (?,?) UNION ALL SELECT title, start_date, due_date FROM SubTasks WHERE id=?').all(a.id, b.id, child.id)
    const commit = async (request: object) => post('/batch-todos', { ...request, expected: (await post('/batch-todos', request)).signature })
    const undo = (id: string, who: 'owner' | 'member' = 'owner') => call(who, '/batch-todos', 'POST', { undo: id })
    const original = dates()
    const shifted = await commit(batch)
    assert.notDeepEqual(dates(), original)
    assert.equal((await undo(shifted.undo_id, 'member')).status, 400, '戻せるのは操作した本人だけ')
    const undone = await (await undo(shifted.undo_id)).json()
    assert.equal(undone.skipped, 0)
    assert.equal(undone.changes.length, 2)
    assert.deepEqual(dates(), original)
    assert.equal((await undo(shifted.undo_id)).status, 400, '2回は戻せない')
    const again = await commit(batch)
    await post('/subtasks/' + child.id, { due_date: '2026-12-20' }, 'PUT')
    const partly = await (await undo(again.undo_id)).json()
    assert.equal(partly.skipped, 2, '残したサブタスクと、それに合わせて元の期限にならない親')
    assert.equal(due(), '2026-12-20', 'あとから変えたサブタスクは戻さない')
    assert.ok(getDb().prepare('SELECT due_date FROM Todos WHERE id=?').pluck().get(b.id) as string >= '2026-12-20', '親の期限は、残したサブタスクより前へ戻さない')
    await post('/subtasks/' + child.id, { due_date: '2026-12-19' }, 'PUT')
    const unassign = await commit({ ...assign, value: null })
    await post('/todos/' + a.id, { assignee_id: member.id }, 'PUT')
    assert.equal((await (await undo(unassign.undo_id)).json()).skipped, 1)
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM Todos WHERE assignee_id=?').pluck().get(member.id), 2)
    // 子を消しても項目は親と一緒に残り、親の削除で消える。
    assert.equal((await call('owner', '/subtasks/' + child.id, 'DELETE')).status, 200)
    assert.equal((await getRows()).filter((s: { subtask_id: string | null }) => s.subtask_id === null).length, 2)
    const current = await post('/batch-todos', batch)
    const before = getDb().prepare('SELECT id,due_date FROM Todos ORDER BY id').all()
    getDb().exec(
      "CREATE TRIGGER batch_fail BEFORE UPDATE ON Todos WHEN OLD.title='製造' BEGIN SELECT RAISE(ABORT,'fail'); END"
    )
    assert.equal((await call('owner', '/batch-todos', 'POST', { ...batch, expected: current.signature })).status, 400)
    assert.deepEqual(getDb().prepare('SELECT id,due_date FROM Todos ORDER BY id').all(), before)
    getDb().exec('DROP TRIGGER batch_fail')
    const note = await create('/todos/' + a.id + '/progress-notes', { body: '確認依頼' })
    const path = '/progress-notes/' + note.id
    assert.equal((await post(path + '/responder', { responder: member.id }, 'PUT')).responder, member.id)
    const answer = async () => call('member', path + '/comments', 'POST', { body: '確認しました', resolve: true })
    const result = await (await answer()).json()
    assert.equal(result.needs_discussion, 0)
    assert.ok(result.resolved_at)
    assert.equal((await answer()).status, 400)
    assert.equal((await post(path + '/discussion', { value: true }, 'PUT')).resolved_at, null)
    assert.equal(getDb().prepare('SELECT COUNT(*) FROM ProgressNoteComments').pluck().get(), 1)

    // 「要相談」で @ した相手が1人だけなら、その人が回答者になる。知らせはメンションの1件だけ
    const ask = (body: string, needsDiscussion = true) => create('/todos/' + a.id + '/progress-notes', { body, needsDiscussion })
    const notices = (noteId: string) => getDb().prepare('SELECT title FROM Notifications WHERE progress_note_id=? AND user_id=?').pluck().all(noteId, member.id)
    const asked = await ask('@member どちらにしますか')
    assert.equal(asked.responder, member.id)
    assert.deepEqual(notices(asked.id), ['進捗でメンションされました'])
    assert.equal((await ask('@member @owner 確認です')).responder, member.id, '自分への @ は数えない')
    assert.equal((await ask('誰か見てください')).responder, null)
    assert.equal((await post('/progress-notes/' + asked.id + '/responder', { responder: null }, 'PUT')).responder, null, '「指定なし」に戻せる')
    const later = await ask('@member 進めました', false)
    assert.equal(later.responder, null, '要相談でなければ決めない')
    assert.equal((await post('/progress-notes/' + later.id + '/discussion', { value: true }, 'PUT')).responder, member.id)
    assert.deepEqual(notices(later.id).sort(), ['回答を依頼されました', '進捗でメンションされました'])
    // 「指定なし」にしたあとは、誤字を直しても、相談済みを取り消しても、勝手に戻さない。@ を足したときだけ決める
    const rewrite = (id: string, body: string) => post('/progress-notes/' + id, { body }, 'PUT')
    assert.equal((await rewrite(asked.id, '@member どちらにしますか？')).responder, null)
    for (const value of [false, true]) await post('/progress-notes/' + asked.id + '/discussion', { value }, 'PUT')
    assert.equal((await rewrite(asked.id, '@member どちらにしますか')).responder, null)
    assert.equal(notices(asked.id).length, 1)
    const plain = await ask('どちらにしますか')
    assert.equal((await rewrite(plain.id, '@member どちらにしますか')).responder, member.id)
    // @ の相手を間違えて直したら、回答者も替わる。手で選んだ回答者と、@ を増やしただけのときは変えない
    const other = createUser({ username: 'other', display_name: 'other', password_hash: 'x' })
    const mistaken = await ask('@member どちらにしますか')
    assert.equal((await rewrite(mistaken.id, '@member @other どちらにしますか')).responder, member.id)
    assert.equal((await rewrite(mistaken.id, '@other どちらにしますか')).responder, member.id, '2人から減らしたときは、どちらに頼むかを決め直さない')
    const corrected = await ask('@member これでいいですか')
    assert.equal((await rewrite(corrected.id, '@other これでいいですか')).responder, other.id)
    await post('/progress-notes/' + corrected.id + '/responder', { responder: member.id }, 'PUT')
    assert.equal((await rewrite(corrected.id, '@owner これでいいですか')).responder, member.id)

    // 回答者を替えたら、前の人のまだ読んでいない依頼は消す
    const requests = (user: string) => getDb().prepare("SELECT COUNT(*) FROM Notifications WHERE progress_note_id=? AND user_id=? AND title='回答を依頼されました'").pluck().get(corrected.id, user)
    assert.deepEqual([requests(member.id), requests(other.id)], [1, 0])
    await post('/progress-notes/' + corrected.id + '/responder', { responder: other.id }, 'PUT')
    assert.deepEqual([requests(member.id), requests(other.id)], [0, 1])
    await post('/progress-notes/' + corrected.id + '/responder', { responder: null }, 'PUT')
    assert.deepEqual([requests(member.id), requests(other.id)], [0, 0])

    // だれが計測したかを返す。SQLite の英語のエラーは、日本語にして返す
    getDb().prepare("INSERT INTO WorkLogs (id, todo_id, user_id, start_time, end_time, duration_seconds, created_at) VALUES ('named', ?, ?, '2026-12-01T00:00:00.000Z', '2026-12-01T01:00:00.000Z', 3600, '2026-12-01T01:00:00.000Z')").run(a.id, member.id)
    const logs = await (await call('owner', '/todos/' + a.id + '/worklogs', 'GET')).json() as Array<{ id: string; user_name: string }>
    assert.equal(logs.find((log) => log.id === 'named')?.user_name, getDb().prepare('SELECT display_name FROM Users WHERE id=?').pluck().get(member.id))
    const refused = await call('owner', '/todos', 'POST', { title: '消えたカテゴリ', category_id: 'gone' })
    assert.equal(refused.status, 400)
    assert.match((await refused.json()).error, /^選んだカテゴリやメンバーなどが見つかりません/)
    // 先に消された投稿・サブタスク・予定への操作は、タスクではなく、なくなったものの名前で断る
    const errorOf = async (response: Response) => (await response.json()).error as string
    const answered = await create('/progress-notes/' + plain.id + '/comments', { body: '確認します' })
    assert.equal((await call('owner', '/progress-note-comments/' + answered.comments[0].id, 'DELETE')).status, 200)
    assert.equal(await errorOf(await call('member', '/progress-notes/' + plain.id + '/comments', 'POST', { body: '返信', parentCommentId: answered.comments[0].id })), '返信先の投稿は削除されています')
    assert.equal((await call('owner', '/progress-notes/' + plain.id, 'DELETE')).status, 200)
    for (const [route, name] of [['/progress-notes/' + plain.id + '/comments', '進捗ログ'], ['/progress-note-comments/gone', '返信'], ['/subtasks/gone', 'サブタスク'], ['/plan/gone', '予定'], ['/todos/gone', 'タスク']]) {
      const gone = await call('member', route, route.endsWith('comments') ? 'POST' : 'PUT', { body: '返信' })
      assert.equal(gone.status, 404, route)
      assert.match(await errorOf(gone), new RegExp(`^${name}が見つかりません`), route)
    }

    // 日程と状態の「元に戻す」は1つの保存で行う。状態を断るときは日程も動かさない
    const front = await create('/todos', { title: '先行', start_date: '2026-12-01', due_date: '2026-12-05' })
    const back = await create('/todos', { title: '済んだ後続', start_date: '2026-12-06', due_date: '2026-12-07' })
    await create('/dependencies', { predecessorTodoId: front.id, successorTodoId: back.id, lagDays: 0 })
    await post('/todos/' + back.id, { status: 'done' }, 'PUT')
    await post('/todos/' + front.id, { due_date: '2026-12-10' }, 'PUT')
    const row = (id: string) => getDb().prepare('SELECT status, start_date, due_date, completed_at FROM Todos WHERE id=?').get(id) as { status: string; start_date: string; due_date: string; completed_at: string | null }
    const finished = row(back.id)
    const reopened = await (await call('owner', '/todos/' + back.id, 'PUT', { status: 'not_started' })).json()
    assert.deepEqual([reopened.schedule_moved_count, reopened.start_date], [1, '2026-12-11'])
    const undoing = { status: 'done', restore_completed_at: finished.completed_at, expected_values: { status: 'not_started' }, undo_schedule: reopened.gantt_undo_id }
    await post('/todos/' + back.id, { status: 'on_hold' }, 'PUT')
    assert.equal((await call('owner', '/todos/' + back.id, 'PUT', undoing)).status, 400)
    assert.deepEqual([row(back.id).status, row(back.id).start_date], ['on_hold', '2026-12-11'])
    // 断られたあとも控えは残り、相手が状態を戻せば同じ「元に戻す」をやり直せる
    await post('/todos/' + back.id, { status: 'not_started' }, 'PUT')
    await post('/todos/' + back.id, undoing, 'PUT')
    assert.deepEqual(row(back.id), finished)

    // アーカイブで止めた計測の時間を返す。一括で担当を替えたら、外れた人のまだ読んでいない知らせは消す
    await call('owner', '/timer/start', 'POST', { todoId: front.id })
    assert.equal(typeof (await (await call('owner', '/todos/' + front.id + '/archive', 'POST', {})).json()).stopped_timer_seconds, 'number')
    const moved = await create('/todos', { title: '一括で替える', assignee_id: member.id })
    const told = (user: string) => getDb().prepare("SELECT COUNT(*) FROM Notifications WHERE todo_id=? AND user_id=? AND type='task_assigned'").pluck().get(moved.id, user)
    const assignAll = async (assignee: string) => {
      const request = { kind: 'assign', ids: [moved.id], value: assignee }
      const preview = await (await call('owner', '/batch-todos', 'POST', request)).json()
      return (await call('owner', '/batch-todos', 'POST', { ...request, expected: preview.signature })).json()
    }
    const swapped = await assignAll(other.id)
    assert.deepEqual([told(member.id), told(other.id)], [0, 1])
    await post('/batch-todos', { undo: swapped.undo_id })
    assert.deepEqual([told(member.id), told(other.id)], [1, 0])

    // ほかの人の画面への合図。子の日程や次回分のサブタスクも変わる保存では subtask も送る
    const { initRealtime } = await import('../src/realtime')
    initRealtime(listener)
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `${SESSION_COOKIE}=${token.member}` } })
    let signals: string[] = []
    socket.on('message', (data) => {
      const message = JSON.parse(String(data))
      if (message.type === 'data:changed') signals.push(message.scope)
      if (message.type === 'notification:changed') signals.push(`unread ${message.unreadCount}`)
    })
    await once(socket, 'open')
    const signalsOf = async (save: () => Promise<unknown>): Promise<string[]> => {
      signals = []
      await save()
      await new Promise((resolve) => setTimeout(resolve, 50))
      return signals
    }
    const weekly = await create('/todos', { title: '週報', due_date: '2026-12-28', recurrence: 'weekly', recurrence_copy_subtasks: 1 })
    const follower = await create('/todos', { title: '後続', start_date: '2026-12-29', due_date: '2026-12-30' })
    const followerChild = await create('/todos/' + follower.id + '/subtasks', { title: '後続の子', due_date: '2026-12-30' })
    assert.deepEqual(await signalsOf(() => create('/dependencies', { predecessorTodoId: weekly.id, successorTodoId: follower.id, lagDays: 1 })), ['todo', 'subtask'])
    assert.equal(getDb().prepare('SELECT due_date FROM SubTasks WHERE id=?').pluck().get(followerChild.id), '2026-12-31')
    assert.deepEqual(await signalsOf(() => post('/todos/' + weekly.id, { memo: '下書き' }, 'PUT')), ['todo'])
    assert.deepEqual(await signalsOf(() => post('/todos/' + weekly.id, { due_date: '2026-12-29' }, 'PUT')), ['todo', 'subtask'])
    assert.deepEqual(await signalsOf(() => post('/todos/' + weekly.id, { status: 'done' }, 'PUT')), ['todo', 'subtask'])
    // タスクを削除すると通知も消えるので、受け取っていた人に未読の件数を送り直す
    getDb().prepare('UPDATE Notifications SET read_at = created_at WHERE user_id = ?').run(member.id)
    const doomed = await create('/todos', { title: '消すタスク', assignee_id: member.id })
    assert.deepEqual(await signalsOf(() => call('owner', '/todos/' + doomed.id, 'DELETE')), ['todo', 'unread 0'])
    // 「自分だけ」に変えて見えなくなったタスクの知らせも、相手の未読から引く
    const hidden = await create('/todos', { title: '自分だけにする', assignee_id: member.id })
    await post('/todos/' + hidden.id, { assignee_id: owner.id }, 'PUT')
    await post('/todos/' + hidden.id + '/progress-notes', { body: '@別メンバー 確認してください' })
    assert.deepEqual((await signalsOf(() => call('owner', '/todos/' + hidden.id, 'PUT', { is_personal: 1 }))).filter((signal) => signal.startsWith('unread')), ['unread 0'])
    // 共有に戻すと子も見えるようになる。ToDoリストの再開と復元では、前の周期のチェックが戻る
    assert.deepEqual(await signalsOf(() => call('owner', '/todos/' + hidden.id, 'PUT', { is_personal: 0 })), ['todo', 'subtask'])
    assert.deepEqual(await signalsOf(() => call('owner', '/todos/' + list.id, 'PUT', { status: 'done' })), ['todo', 'subtask'])
    await call('owner', `/todos/${list.id}/archive`, 'POST')
    assert.deepEqual(await signalsOf(() => call('owner', `/todos/${list.id}/unarchive`, 'POST')), ['todo', 'subtask'])
    const closing = once(socket, 'close')
    socket.close()
    await closing
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((err) => (err ? reject(err) : resolve())))
    getDb().close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
