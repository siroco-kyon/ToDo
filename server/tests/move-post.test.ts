import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import type { Tweet } from '../src/shared/tweets'
import type { ProgressNote, UserNotification } from '../src/db/types'

test('つぶやきと進捗ログを移しても、返信・日時・知らせがなくならず、二重に知らせない', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-move-post-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { createTodo } = await import('../src/db/todos')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  const users = { aoi: createUser({ username: 'aoi', display_name: '葵', role: 'member', password_hash: 'x' }).id,
    ken: createUser({ username: 'ken', display_name: '健', role: 'member', password_hash: 'x' }).id,
    rina: createUser({ username: 'rina', display_name: '里奈', role: 'admin', password_hash: 'x' }).id }
  type Name = keyof typeof users
  const token = Object.fromEntries(Object.entries(users).map(([name, id]) => [name, createSession(id)])) as Record<Name, string>
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = async (who: Name, route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<{ status: number; data: any }> => {
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method, headers: { Cookie: `${SESSION_COOKIE}=${token[who]}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  const ok = async <T>(...args: Parameters<typeof call>): Promise<T> => {
    const { status, data } = await call(...args)
    assert.equal(status, 200, JSON.stringify(data))
    return data as T
  }
  const refused = async (pattern: RegExp, ...args: Parameters<typeof call>): Promise<void> => {
    const { status, data } = await call(...args)
    assert.ok(status >= 400, `${args[1]} を断らなかった`)
    assert.match(data.error, pattern)
  }
  const inbox = (who: Name): Promise<UserNotification[]> => ok(who, '/notifications')
  const lines = async (who: Name): Promise<string[]> => (await inbox(who)).map((row) => `${row.title}／${row.body}`).sort()
  /** 移す前と後で、置き場所のほかに変わってはいけないもの */
  const shape = (post: Tweet | ProgressNote): unknown => {
    const face = (row: any): unknown => ({ id: row.id, user: row.user_id, body: row.body, at: row.created_at, edited: row.updated_at, reactions: row.reactions,
      replies: (row.replies ?? row.comments).map(face) })
    return [face(post), post.last_activity_at, post.last_reply_at, post.comment_count]
  }
  const ids = (who: Name, tweets: boolean): Promise<string[]> =>
    ok<Array<{ id: string }>>(who, `/${tweets ? 'tweets' : 'progress-notes/activity-timeline'}?from=2000-01-01&to=2099-12-31`).then((rows) => rows.map((row) => row.id))

  try {
    const task = createTodo({ title: 'ルーター交換', assignee_id: users.aoi }, users.aoi)
    await ok('ken', '/notification-levels', { type: 'tweet', level: 'list' })
    const tweet = await ok<Tweet>('aoi', '/tweets', { body: '@里奈 設定を「新しい」形にしました' })
    await ok('aoi', `/tweets/${tweet.id}`, { body: '@里奈 設定を「新しい」形に直しました' }, 'PUT')
    const reply = (await ok<Tweet>('ken', '/tweets', { body: 'いいですね', parentId: tweet.id })).comments[0]
    const nested = (await ok<Tweet>('aoi', '/tweets', { body: 'ありがとう', parentId: reply.id })).comments[0].replies[0]
    await ok('rina', '/tweets', { body: '見ます', parentId: nested.id })
    await ok('rina', '/tweets', { body: 'もう1つの返信', parentId: tweet.id })
    await ok('ken', `/tweets/${tweet.id}/reactions`, { emoji: '🎉' })
    await ok('aoi', `/tweets/${reply.id}/reactions`, { emoji: '👍' })
    const before = await ok<Tweet>('ken', `/tweets/${tweet.id}`)
    const first = (await inbox('rina'))[0]
    await ok('rina', `/notifications/${first.id}/read`, {})
    const told = { aoi: await inbox('aoi'), ken: await inbox('ken'), rina: await inbox('rina') }
    const toldLines = { aoi: await lines('aoi'), ken: await lines('ken'), rina: await lines('rina') }

    await refused(/ほかの人のつぶやきは移動できません/, 'rina', `/tweets/${tweet.id}/move`, { todoId: task.id })
    await refused(/返信だけを移すことはできません/, 'ken', `/tweets/${reply.id}/move`, { todoId: task.id })
    await refused(/タスクが見つかりません/, 'aoi', `/tweets/${tweet.id}/move`, { todoId: 'missing' })
    await refused(/タスクが見つかりません/, 'aoi', `/tweets/${tweet.id}/move`, {})

    const note = await ok<ProgressNote>('aoi', `/tweets/${tweet.id}/move`, { todoId: task.id })
    assert.equal(note.todo_id, task.id)
    const [seen] = (await ok<ProgressNote[]>('ken', `/todos/${task.id}/progress-notes`))
    assert.deepEqual(shape(seen), shape(before), '返信・日時・編集済みの印・リアクションはそのまま')
    assert.deepEqual([await ids('ken', true), await ids('ken', false)], [[], [tweet.id]])
    for (const table of ['Tweets', 'TweetReactions']) assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0)
    for (const who of ['aoi', 'ken', 'rina'] as const) {
      const now = await inbox(who)
      assert.deepEqual(now.map((row) => [row.id, row.read_at, row.created_at, row.type]), told[who].map((row) => [row.id, row.read_at, row.created_at, row.type]), '知らせは増えも減りもしない')
      assert.ok(now.every((row) => row.tweet_id === null && row.todo_id === task.id && row.progress_note_id === tweet.id))
    }
    assert.ok((await lines('rina')).includes('進捗でメンションされました／「ルーター交換」の進捗であなたがメンションされました'))
    assert.ok((await lines('aoi')).includes('進捗に返信がありました／「ルーター交換」の進捗に返信がありました'))
    assert.ok((await lines('aoi')).includes('進捗に🎉 のリアクションがありました／「ルーター交換」の進捗に🎉 のリアクションがありました'))
    assert.ok((await lines('ken')).includes('返信に返信がありました／「ルーター交換」の返信に返信がありました'))
    assert.ok((await lines('ken')).includes('新しいつぶやき／「ルーター交換」の進捗ログに移されました'))
    assert.equal((await inbox('aoi')).find((row) => row.progress_comment_id === reply.id)?.excerpt, 'いいですね')

    const back = await ok<Tweet>('aoi', `/progress-notes/${tweet.id}/move`, {})
    assert.deepEqual(shape(await ok<Tweet>('ken', `/tweets/${back.id}`)), shape(before), '戻すと、元どおり')
    for (const who of ['aoi', 'ken', 'rina'] as const) assert.deepEqual(await lines(who), toldLines[who])
    for (const table of ['ProgressNotes', 'ProgressNoteComments', 'ProgressNoteReactions', 'ProgressCommentReactions']) {
      assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0)
    }

    // 更新通知をオンにした人: まだ知らせのない人だけに1回。戻して移し直しても重ねない
    for (const who of ['ken', 'rina'] as const) db.prepare('INSERT INTO TodoSubscriptions (user_id, todo_id, created_at) VALUES (?, ?, ?)').run(users[who], task.id, new Date().toISOString())
    const counts = async (): Promise<number[]> => [(await inbox('ken')).length, (await inbox('rina')).length]
    const quiet = await ok<Tweet>('aoi', '/tweets', { body: '@里奈 ケーブルを替えました' })
    const base = await counts()
    await ok('ken', '/notification-levels', { type: 'tweet', level: 'off' })
    const silent = await ok<Tweet>('aoi', '/tweets', { body: '配線を直しました' })
    for (let round = 0; round < 2; round++) {
      for (const post of [quiet, silent]) await ok('aoi', `/tweets/${post.id}/move`, { todoId: task.id })
      assert.deepEqual(await counts(), [base[0] + 1, base[1] + 1], '知らせのなかった投稿の分だけ')
      assert.ok((await lines('ken')).includes('購読中のタスクに更新があります／「ルーター交換」に進捗が追加されました'))
      for (const post of [quiet, silent]) await ok('aoi', `/progress-notes/${post.id}/move`, {})
      assert.ok((await lines('ken')).includes('購読中のタスクに更新があります／「配線を直しました」はつぶやきに移されました'))
    }

    // 要相談にしたことのある進捗ログは、相談の記録を消さないように断る
    const talk = await ok<ProgressNote>('aoi', `/todos/${task.id}/progress-notes`, { body: '電源が足りません', needsDiscussion: true })
    await refused(/要相談にしたことのある/, 'aoi', `/progress-notes/${talk.id}/move`, {})
    await ok('ken', `/progress-notes/${talk.id}/discussion`, { value: false }, 'PUT')
    await refused(/要相談にしたことのある/, 'aoi', `/progress-notes/${talk.id}/move`, {})
    await refused(/ほかの人の進捗ログは移動できません/, 'ken', `/progress-notes/${talk.id}/move`, {})
    assert.deepEqual(await ids('aoi', false), [talk.id])

    // 自分だけのタスク: ほかの人の返信があるものは入れず、入れたら知らせも消す。出すときは、初めて見える人に知らせる
    const own = createTodo({ title: '自分用', is_personal: true }, users.aoi)
    assert.ok(db.prepare('SELECT 1 FROM Todos WHERE id = ? AND personal_owner_id = ?').get(own.id, users.aoi))
    await refused(/ほかの人の返信やリアクションがある/, 'aoi', `/tweets/${tweet.id}/move`, { todoId: own.id })
    await refused(/./, 'rina', `/tweets/${tweet.id}/move`, { todoId: own.id })
    await ok('aoi', `/tweets/${quiet.id}/move`, { todoId: own.id })
    assert.ok(!(await inbox('rina')).some((row) => row.progress_note_id === quiet.id || row.tweet_id === quiet.id))
    const hidden = await ok<ProgressNote>('aoi', `/todos/${own.id}/progress-notes`, { body: '@健 まだ秘密' })
    assert.ok(!(await inbox('ken')).some((row) => row.progress_note_id === hidden.id))
    await refused(/./, 'rina', `/progress-notes/${hidden.id}/move`, {})
    await ok('aoi', `/progress-notes/${hidden.id}/move`, {})
    assert.equal((await inbox('ken')).filter((row) => row.tweet_id === hidden.id && row.type === 'mention').length, 1)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
