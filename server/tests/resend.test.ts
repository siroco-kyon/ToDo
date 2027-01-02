import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import type { ProgressNote, SubTask, Todo, UserNotification } from '../src/db/types'
import type { Step } from '../src/shared/steps'
import type { Tweet } from '../src/shared/tweets'

test('応答が途切れて送り直しても2件にならず、外したリアクション・直した@の知らせは残らない', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-resend-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { runMigrations } = await import('../src/db/schema')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  runMigrations(db)
  const ids = {} as Record<Name, string>
  const tokens = {} as Record<Name, string>
  type Name = 'aoi' | 'ken' | 'rina'
  for (const [username, display_name] of [['aoi', '葵'], ['ken', '健'], ['rina', '里奈']] as Array<[Name, string]>) {
    ids[username] = createUser({ username, display_name, role: username === 'aoi' ? 'admin' : 'member', password_hash: 'fixture' }).id
    tokens[username] = createSession(ids[username])
  }
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = (who: Name, route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Response> => fetch(`http://127.0.0.1:${port}/api${route}`, {
    method, headers: { Cookie: `${SESSION_COOKIE}=${tokens[who]}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
  })
  const ok = async <T>(...args: Parameters<typeof call>): Promise<T> => {
    const response = await call(...args)
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data as T
  }
  const unread = async (who: Name): Promise<UserNotification[]> => (await ok<UserNotification[]>(who, '/notifications')).filter((row) => !row.read_at)
  const readAll = async (): Promise<void> => { for (const who of ['aoi', 'ken', 'rina'] as const) await ok(who, '/notifications/read-all', {}) }
  const titles = async (who: Name): Promise<string[]> => (await unread(who)).map((row) => row.title)
  const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  const id = (letter: string): string => letter.repeat(32)
  try {
    // タスク: 作ったあとに誰かが変えていても、今の1件を返す。担当には1回だけ知らせる
    const input = { title: '見積もり', assignee_id: ids.ken, co_assignee_ids: [ids.rina], requestId: id('a') }
    const todo = await ok<Todo>('aoi', '/todos', input)
    await ok('ken', `/todos/${todo.id}`, { title: '見積もり（改）' }, 'PUT')
    const again = await ok<Todo>('aoi', '/todos', input)
    assert.deepEqual([again.id, again.title, again.co_assignees?.length], [todo.id, '見積もり（改）', 1])
    assert.equal(count('Todos'), 1)
    assert.deepEqual([await titles('ken'), await titles('rina')], [['担当タスクが追加されました'], ['担当タスクが追加されました']])
    assert.equal((await call('rina', '/todos', input)).status, 400, 'ほかの人の1件を、送り直しの結果として返さない')
    const mine = await ok<Todo>('ken', '/todos', { title: 'ないしょ', is_personal: 1, requestId: id('b') })
    const refused = await call('rina', '/todos', { title: 'x', requestId: id('b') })
    assert.equal(refused.status, 400)
    assert.ok(!(await refused.text()).includes('ないしょ'))
    assert.equal((await ok<Todo>('ken', '/todos', { title: 'ないしょ', is_personal: 1, requestId: id('b') })).id, mine.id)
    assert.equal((await call('aoi', '/todos', { title: 'x', requestId: 'bad' })).status, 400)
    await ok('aoi', '/todos', { title: '前の版の画面から' })

    const child = { title: '下調べ', requestId: id('c') }
    const first = await ok<SubTask>('aoi', `/todos/${todo.id}/subtasks`, child)
    assert.equal((await ok<SubTask>('aoi', `/todos/${todo.id}/subtasks`, child)).id, first.id)
    assert.equal((await call('ken', `/todos/${todo.id}/subtasks`, child)).status, 400)
    assert.equal(count('SubTasks'), 1)

    // 返信・つぶやき
    const note = await ok<ProgressNote>('aoi', `/todos/${todo.id}/progress-notes`, { body: '進めています' })
    await readAll()
    for (let i = 0; i < 2; i++) {
      const replied = await ok<ProgressNote>('ken', `/progress-notes/${note.id}/comments`, { body: '@里奈 了解', requestId: id('d') })
      assert.equal(replied.comments.length, 1)
    }
    assert.deepEqual([await titles('aoi'), await titles('rina')], [['進捗に返信がありました'], ['進捗でメンションされました']])
    assert.equal((await call('rina', `/progress-notes/${note.id}/comments`, { body: '@里奈 了解', requestId: id('d') })).status, 400)
    await ok('aoi', `/progress-notes/${note.id}/discussion`, { value: true }, 'PUT')
    for (let i = 0; i < 2; i++) await ok('ken', `/progress-notes/${note.id}/comments`, { body: '解決', resolve: true, requestId: id('e') })
    assert.equal(count('ProgressNoteComments'), 2)
    await readAll()
    const tweet = await ok<Tweet>('aoi', '/tweets', { body: '@健 昼休み', requestId: id('f') })
    assert.equal((await ok<Tweet>('aoi', '/tweets', { body: '@健 昼休み', requestId: id('f') })).id, tweet.id)
    for (let i = 0; i < 2; i++) await ok('ken', '/tweets', { body: 'いいね', parentId: tweet.id, requestId: id('1') })
    assert.equal((await call('rina', '/tweets', { body: '@健 昼休み', requestId: id('f') })).status, 400)
    assert.equal(count('Tweets'), 2)
    assert.deepEqual([await titles('ken'), await titles('aoi')], [['つぶやきでメンションされました'], ['つぶやきに返信がありました']])

    // リアクション: 外したら、まだ読んでいない知らせも消す。ほかの絵文字の分は残す
    await readAll()
    const comment = (await ok<ProgressNote[]>('aoi', `/todos/${todo.id}/progress-notes`))[0].comments[0].id
    for (const [route, who, owner] of [[`/progress-notes/${note.id}`, 'ken', 'aoi'], [`/progress-note-comments/${comment}`, 'aoi', 'ken'], [`/tweets/${tweet.id}`, 'ken', 'aoi']] as Array<[string, Name, Name]>) {
      await ok(who, `${route}/reactions`, { emoji: '🎉' })
      for (let i = 0; i < 5; i++) await ok(who, `${route}/reactions`, { emoji: '👍' })
      assert.equal((await unread(owner)).length, 2, route)
      await ok(who, `${route}/reactions`, { emoji: '👍' })
      assert.match((await titles(owner)).join(), /^[^,]*🎉[^,]*$/, route)
      await readAll()
    }

    // 「@名前」を直したら、間違えた人の、まだ読んでいない知らせを消す
    const wrong = await ok<ProgressNote>('aoi', `/todos/${todo.id}/progress-notes`, { body: '@健 見てください' })
    await ok('aoi', `/progress-notes/${wrong.id}`, { body: '@里奈 見てください' }, 'PUT')
    assert.deepEqual([await titles('ken'), await titles('rina')], [[], ['進捗でメンションされました']])
    await readAll()
    const wrongTweet = await ok<Tweet>('aoi', '/tweets', { body: '@健 どうぞ' })
    await ok('aoi', `/tweets/${wrongTweet.id}`, { body: '@里奈 どうぞ' }, 'PUT')
    assert.deepEqual([await titles('ken'), await titles('rina')], [[], ['つぶやきでメンションされました']])
    await readAll()
    // 返信先の人は、名前を消しても、返信の知らせは要る
    await ok('aoi', '/notification-levels', { type: 'progress_reply', level: 'list' })
    const named = await ok<ProgressNote>('rina', `/progress-notes/${note.id}/comments`, { body: '@葵 @健 了解' })
    assert.deepEqual([await titles('aoi'), await titles('ken')], [['進捗でメンションされました'], ['進捗でメンションされました']])
    await ok('rina', `/progress-note-comments/${named.comments.at(-1)!.id}`, { body: '了解' }, 'PUT')
    assert.deepEqual([await titles('aoi'), await titles('ken')], [['進捗に返信がありました'], []])
    await readAll()
    // 名前をあとから足して、また消したときは、初めの知らせに重ねない（読んだあとでも）
    const plain = await ok<ProgressNote>('rina', `/progress-notes/${note.id}/comments`, { body: 'もう1件' })
    const plainId = plain.comments.at(-1)!.id
    await readAll()
    for (const body of ['@葵 もう1件', 'もう1件']) await ok('rina', `/progress-note-comments/${plainId}`, { body }, 'PUT')
    assert.deepEqual(await titles('aoi'), [])
    // 新しいつぶやきの知らせも、もう届いている人には重ねない
    await ok('rina', '/notification-levels', { type: 'tweet', level: 'list' })
    const news = await ok<Tweet>('aoi', '/tweets', { body: 'お知らせ' })
    for (const body of ['@里奈 お知らせ', 'お知らせ']) await ok('aoi', `/tweets/${news.id}`, { body }, 'PUT')
    assert.deepEqual(await titles('rina'), ['新しいつぶやき'])
    await ok('rina', '/notification-levels', { type: 'tweet', level: 'off' })
    await readAll()
    // 届いたあとで直した投稿を、送り直しの結果として返さない（いま送った文がどこにも残らない）
    await ok('ken', `/progress-note-comments/${id('d')}`, { body: '直した返信' }, 'PUT')
    assert.equal((await call('ken', `/progress-notes/${note.id}/comments`, { body: '@里奈 了解', requestId: id('d') })).status, 400)
    await ok('aoi', `/tweets/${tweet.id}`, { body: '直したつぶやき' }, 'PUT')
    assert.equal((await call('aoi', '/tweets', { body: '@健 昼休み', requestId: id('f') })).status, 400)
    await readAll()
    // チェック項目: 送り直しは、ほかの人の変更をはさんでも今の中身を返す。番号を送らない画面からは、そのまま足せる
    const addSteps = { todo: todo.id, sub: null, expected: '[]', action: { kind: 'add', titles: ['発注', '検収'] }, requestId: id('4') }
    const added = await ok<Step[]>('aoi', '/steps', addSteps)
    const { requestId: _sent, ...old } = addSteps
    await ok('ken', '/steps', { ...old, expected: JSON.stringify(added) })
    assert.equal((await ok<Step[]>('aoi', '/steps', addSteps)).length, 4)
    assert.equal((await call('aoi', '/steps', { ...addSteps, action: { kind: 'add', titles: ['別の項目'] } })).status, 400)
    assert.equal(count('WorkSteps'), 4)
    // 2件目だけが直されていても、そろったことにしない（入力を消さずに残す）
    const now = await ok<Step[]>('ken', '/steps', undefined, 'GET').then((rows) => rows.filter((row) => row.todo_id === todo.id))
    await ok('ken', '/steps', { todo: todo.id, sub: null, expected: JSON.stringify(now), action: { kind: 'rename', id: added[1].id, title: '検収（直した）' } })
    assert.equal((await call('aoi', '/steps', addSteps)).status, 400)
    // 届いたあとで種類を移した投稿を送り直しても、同じ番号で2か所に作らない
    const sent = { body: '移す前の報告', requestId: id('2') }
    const landed = await ok<ProgressNote>('aoi', `/todos/${todo.id}/progress-notes`, sent)
    await ok('aoi', `/progress-notes/${landed.id}/move`, {})
    const [notes, tweets] = [count('ProgressNotes'), count('Tweets')]
    assert.equal((await call('aoi', `/todos/${todo.id}/progress-notes`, sent)).status, 400)
    await ok('aoi', '/tweets', { body: '移すつぶやき', requestId: id('3') })
    await ok('aoi', `/tweets/${id('3')}/move`, { todoId: todo.id })
    assert.equal((await call('aoi', '/tweets', { body: '移すつぶやき', requestId: id('3') })).status, 400)
    assert.deepEqual([count('ProgressNotes'), count('Tweets')], [notes + 1, tweets])
    await readAll()
    // 要相談の回答者のままの人には、知らせを残す。直した相手に替わったら消す
    const asked = await ok<ProgressNote>('aoi', `/todos/${todo.id}/progress-notes`, { body: '@健 相談です', needsDiscussion: true })
    await ok('aoi', `/progress-notes/${asked.id}`, { body: '相談です' }, 'PUT')
    assert.deepEqual(await titles('ken'), ['進捗でメンションされました'])
    await ok('aoi', `/progress-notes/${asked.id}`, { body: '@健 相談です' }, 'PUT')
    assert.deepEqual(await titles('ken'), ['進捗でメンションされました'], '残してある知らせに重ねない')
    await ok('aoi', `/progress-notes/${asked.id}`, { body: '@里奈 相談です' }, 'PUT')
    assert.deepEqual([await titles('ken'), await titles('rina')], [[], ['進捗でメンションされました']])
  } finally {
    listener.closeAllConnections()
    await new Promise<void>((resolve) => listener.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
