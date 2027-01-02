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

test('消した投稿・返信を、消した本人が、返信・リアクション・相談・知らせごと元に戻せる', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-post-delete-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser, deleteUser } = await import('../src/db/users')
  const { createTodo } = await import('../src/db/todos')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  const users = { aoi: createUser({ username: 'aoi', display_name: '葵', role: 'member', password_hash: 'x' }).id,
    ken: createUser({ username: 'ken', display_name: '健', role: 'member', password_hash: 'x' }).id,
    rina: createUser({ username: 'rina', display_name: '里奈', role: 'admin', password_hash: 'x' }).id,
    yui: createUser({ username: 'yui', display_name: '結衣', role: 'member', password_hash: 'x' }).id }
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
  const remove = (who: Name, route: string): Promise<unknown> => ok(who, route, undefined, 'DELETE')
  const restore = (who: Name, id: string): Promise<{ note?: ProgressNote; tweet?: Tweet; gone?: string }> => ok(who, `/posts/${id}/restore`, {})
  const refused = async (pattern: RegExp, who: Name, id: string): Promise<void> => {
    const { status, data } = await call(who, `/posts/${id}/restore`, {})
    assert.ok(status >= 400, '断らなかった')
    assert.match(data.error, pattern)
  }
  /** 投稿に関わる全部の行（rowid も） */
  const rows = (): unknown => Object.fromEntries(['ProgressNotes', 'ProgressNoteComments', 'ProgressNoteReactions', 'ProgressCommentReactions', 'DiscussionState', 'Tweets', 'TweetReactions', 'Notifications']
    .map((table) => [table, db.prepare(`SELECT rowid AS "#", * FROM ${table} ORDER BY rowid`).all()]))
  const count = (table: string): number => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number
  const inbox = (who: Name): Promise<UserNotification[]> => ok(who, '/notifications')
  const pause = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 3) })
  const reply = async (who: Name, noteId: string, body: string, parentCommentId?: string): Promise<string> => {
    await pause()
    await ok(who, `/progress-notes/${noteId}/comments`, { body, parentCommentId })
    return db.prepare('SELECT id FROM ProgressNoteComments ORDER BY created_at DESC LIMIT 1').pluck().get() as string
  }
  const tweetReply = async (who: Name, parentId: string, body: string): Promise<string> => {
    await pause()
    await ok(who, '/tweets', { body, parentId })
    return db.prepare('SELECT id FROM Tweets ORDER BY created_at DESC LIMIT 1').pluck().get() as string
  }

  try {
    const task = createTodo({ title: 'ルーター交換', assignee_id: users.aoi }, users.aoi)
    for (const who of ['ken', 'rina'] as const) await ok(who, `/todos/${task.id}/subscription`, { subscribed: true })

    // ── 進捗ログ: 要相談（回答者あり）・入れ子の返信・複数人のリアクション・未読と既読の知らせ ──
    const note = await ok<ProgressNote>('aoi', `/todos/${task.id}/progress-notes`, { body: '@健 設定を見てください', needsDiscussion: true })
    assert.equal(note.responder, users.ken)
    await pause()
    await ok('aoi', `/progress-notes/${note.id}`, { body: '@健 設定をもう一度見てください' }, 'PUT')
    const first = await reply('ken', note.id, '見ました')
    const nested = await reply('aoi', note.id, 'ありがとう @里奈', first)
    const deep = await reply('rina', note.id, '私も見ます', nested)
    const second = await reply('rina', note.id, '別の返信')
    for (const who of ['ken', 'rina'] as const) await ok(who, `/progress-notes/${note.id}/reactions`, { emoji: '👍' })
    await ok('ken', `/progress-notes/${note.id}/reactions`, { emoji: '🎉' })
    for (const who of ['aoi', 'rina'] as const) await ok(who, `/progress-note-comments/${first}/reactions`, { emoji: '👍' })
    await ok('aoi', `/notifications/${(await inbox('aoi'))[0].id}/read`, {})
    await ok('ken', `/notifications/${(await inbox('ken')).at(-1)!.id}/read`, {})
    const before = rows()
    const seen = await ok('ken', `/todos/${task.id}/progress-notes`)
    const told = { aoi: await inbox('aoi'), ken: await inbox('ken'), rina: await inbox('rina') }
    assert.ok(told.aoi.some((row) => row.read_at) && told.aoi.some((row) => !row.read_at), '未読と既読の両方で確かめる')

    await remove('aoi', `/progress-notes/${note.id}`)
    for (const table of ['ProgressNotes', 'ProgressNoteComments', 'ProgressNoteReactions', 'ProgressCommentReactions', 'DiscussionState', 'Notifications']) assert.equal(count(table), 0, table)
    await refused(/ほかの人が消した投稿/, 'ken', note.id)
    await refused(/ほかの人が消した投稿/, 'rina', note.id)
    const restored = await restore('aoi', note.id)
    assert.deepEqual(rows(), before, '全部の行が、消す前と同じ')
    assert.deepEqual(await ok('ken', `/todos/${task.id}/progress-notes`), seen)
    assert.equal(restored.note?.id, note.id)
    for (const who of ['aoi', 'ken', 'rina'] as const) assert.deepEqual(await inbox(who), told[who], '知らせは増えも減りもせず、読んだ印もそのまま')
    assert.equal((await restore('aoi', note.id)).note?.id, note.id, '二度押しても1つのまま')
    assert.deepEqual(rows(), before)

    // 解決済みの相談も、解決の日時ごと戻る
    await ok('ken', `/progress-notes/${note.id}/comments`, { body: '解決しました', resolve: true })
    const settled = rows()
    await remove('aoi', `/progress-notes/${note.id}`)
    assert.ok((await restore('aoi', note.id)).note?.resolved_at)
    assert.deepEqual(rows(), settled)

    // ── 返信: ほかの人の返信ごと戻る。戻せるのは消した本人だけ ──
    await remove('aoi', `/progress-note-comments/${nested}`)
    assert.equal(db.prepare('SELECT 1 FROM ProgressNoteComments WHERE id = ?').get(deep), undefined)
    await refused(/ほかの人が消した投稿/, 'rina', nested)
    await restore('aoi', nested)
    assert.deepEqual(rows(), settled)

    // 返信を消す → 返信先を消す → 返信先を戻す → 返信を戻す
    await remove('rina', `/progress-note-comments/${deep}`)
    await remove('ken', `/progress-note-comments/${first}`)
    await refused(/返信先の投稿が消えているあいだは/, 'rina', deep)
    await restore('ken', first)
    await restore('rina', deep)
    assert.deepEqual(rows(), settled)
    await remove('rina', `/progress-note-comments/${second}`)
    await remove('aoi', `/progress-notes/${note.id}`)
    await refused(/返信先の投稿が消えているあいだは/, 'rina', second)
    assert.equal(count('ProgressNoteComments'), 0, '断ったときは何も戻さない')
    await restore('aoi', note.id)
    await restore('rina', second)
    assert.deepEqual(rows(), settled)

    // ── つぶやき。返信の並び（rowid の順）も同じ ──
    await ok('ken', '/notification-levels', { type: 'tweet', level: 'list' })
    const tweet = (await ok<Tweet>('aoi', '/tweets', { body: 'つぶやき @里奈' })).id
    const t1 = await tweetReply('ken', tweet, '1つ目')
    await tweetReply('aoi', t1, '1つ目への返信')
    await tweetReply('rina', tweet, '2つ目')
    for (const who of ['ken', 'rina'] as const) await ok(who, `/tweets/${tweet}/reactions`, { emoji: '🎉' })
    await ok('aoi', `/tweets/${t1}/reactions`, { emoji: '👍' })
    const tweets = rows()
    await remove('aoi', `/tweets/${tweet}`)
    assert.equal(count('Tweets') + count('TweetReactions'), 0)
    await refused(/ほかの人が消した投稿/, 'ken', tweet)
    assert.equal((await restore('aoi', tweet)).tweet?.comment_count, 3)
    assert.deepEqual(rows(), tweets)
    await remove('ken', `/tweets/${t1}`)
    assert.equal((await restore('ken', t1)).tweet?.id, tweet)
    assert.deepEqual(rows(), tweets)

    // 消しているあいだにほかの返信が付いても（rowid が使い回されても）、書いた順に戻る
    const bodies = async (): Promise<string[]> => (await ok<Tweet>('aoi', `/tweets/${tweet}`)).comments.map((row) => row.body)
    const t3 = await tweetReply('ken', tweet, '3つ目')
    const t4 = await tweetReply('rina', tweet, '4つ目')
    await remove('rina', `/tweets/${t4}`)
    await remove('ken', `/tweets/${t3}`)
    await tweetReply('aoi', tweet, '5つ目')
    await tweetReply('aoi', tweet, '6つ目')
    await ok('ken', '/tweets', { body: '別のつぶやき' })
    await restore('rina', t4)
    assert.deepEqual(await bodies(), ['1つ目', '2つ目', '4つ目', '5つ目', '6つ目'])
    await restore('ken', t3)
    assert.deepEqual(await bodies(), ['1つ目', '2つ目', '3つ目', '4つ目', '5つ目', '6つ目'])
    assert.deepEqual(db.pragma('foreign_key_check'), [])

    // 返信を消しているあいだに、元のつぶやきが進捗ログへ移されたら断り、つぶやきに戻ったら戻せる
    await remove('ken', `/tweets/${t3}`)
    await ok('aoi', `/tweets/${tweet}/move`, { todoId: task.id })
    await refused(/進捗ログとつぶやきの間で移された/, 'ken', t3)
    await ok('aoi', `/progress-notes/${tweet}/move`, {})
    await restore('ken', t3)
    assert.equal((await bodies())[2], '3つ目')

    // 戻した投稿を移したあとに、古い「元に戻す」を押しても増えない
    await remove('aoi', `/tweets/${tweet}`)
    await restore('aoi', tweet)
    await ok('aoi', `/tweets/${tweet}/move`, { todoId: task.id })
    assert.equal((await restore('aoi', tweet)).note?.id, tweet)
    assert.equal(db.prepare('SELECT 1 FROM Tweets WHERE id = ?').get(tweet), undefined)

    // ── 進捗ログから移したつぶやきは、書いた順に並んでいない。消してすぐ戻したら、消す前の並びのまま ──
    const moved = await ok<ProgressNote>('aoi', `/todos/${task.id}/progress-notes`, { body: '移す投稿' })
    const a = await reply('ken', moved.id, 'a')
    await reply('aoi', moved.id, 'a-1', a)
    const a2 = await reply('ken', moved.id, 'a-2', a)
    const b = await reply('ken', moved.id, 'b')
    await reply('ken', moved.id, 'a-3', a)
    await ok('aoi', `/progress-notes/${moved.id}/move`, {})
    type Reply = { body: string; replies: Reply[] }
    const shape = (replies: Reply[]): unknown[] => replies.map((item) => item.replies.length ? [item.body, shape(item.replies)] : item.body)
    const threadOf = async (): Promise<unknown[]> => shape((await ok<Tweet>('aoi', `/tweets/${moved.id}`)).comments)
    const shuffled = await threadOf()
    assert.deepEqual(shuffled, [['a', ['a-1', 'a-2', 'a-3']], 'b'])
    for (const gone of [[a2], [a], [a2, b], [b, a2], [moved.id]]) {
      for (const id of gone) await remove(id === moved.id ? 'aoi' : 'ken', `/tweets/${id}`)
      // 消した順と逆でも同じでも、元の並びに戻る
      for (const id of gone) await restore(id === moved.id ? 'aoi' : 'ken', id)
      assert.deepEqual(await threadOf(), shuffled)
    }
    await remove('ken', `/tweets/${a2}`)
    await tweetReply('rina', moved.id, '消しているあいだの返信')
    await restore('ken', a2)
    assert.deepEqual(await threadOf(), [...shuffled, '消しているあいだの返信'])

    // ── 消しているあいだに、投稿が別のタスクへ移された。返信は戻し、前のタスクを指す知らせは戻さない ──
    const wrong = createTodo({ title: 'まちがえたタスク', assignee_id: users.aoi }, users.aoi)
    const strayed = await ok<ProgressNote>('aoi', `/todos/${wrong.id}/progress-notes`, { body: '本文' })
    const top = await reply('ken', strayed.id, '健の返信')
    const answer = await reply('aoi', strayed.id, '@健 はい', top)
    assert.ok((await inbox('ken')).some((row) => row.progress_comment_id === answer))
    await remove('aoi', `/progress-note-comments/${answer}`)
    await ok('aoi', `/progress-notes/${strayed.id}/move`, {})
    await ok('aoi', `/tweets/${strayed.id}/move`, { todoId: task.id })
    await remove('aoi', `/todos/${wrong.id}`)
    assert.equal((await restore('aoi', answer)).note?.comments[0].replies[0].id, answer)
    assert.ok(!(await inbox('ken')).some((row) => row.progress_comment_id === answer))

    // ── 控えがない（サーバーの再起動のあとなど） ──
    assert.match((await restore('aoi', 'missing')).gone!, /再起動/)

    // ── 消しているあいだに回答者が削除されたら、相談は回答者なしで戻る ──
    const asked = await ok<ProgressNote>('aoi', `/todos/${task.id}/progress-notes`, { body: '@結衣 お願いします', needsDiscussion: true })
    await reply('yui', asked.id, '承知しました')
    await remove('aoi', `/progress-notes/${asked.id}`)
    deleteUser(users.yui, users.rina, 'yui')
    const back = (await restore('aoi', asked.id)).note!
    assert.deepEqual([back.responder, back.needs_discussion, back.comments[0].author_name], [null, 1, '結衣'])

    // ── 消しているあいだに「自分だけ」になったタスク ──
    const own = createTodo({ title: '自分の作業', assignee_id: users.aoi }, users.aoi)
    await ok('ken', `/todos/${own.id}/subscription`, { subscribed: true })
    const mine = await ok<ProgressNote>('aoi', `/todos/${own.id}/progress-notes`, { body: '自分の記録' })
    const shared = await ok<ProgressNote>('aoi', `/todos/${own.id}/progress-notes`, { body: '返信のある記録' })
    const other = await reply('ken', shared.id, 'ほかの人の返信')
    const kenTold = (await inbox('ken')).length
    await remove('ken', `/progress-note-comments/${other}`)
    await restore('ken', other)
    await remove('aoi', `/progress-notes/${mine.id}`)
    await remove('aoi', `/progress-notes/${shared.id}`)
    await ok('aoi', `/todos/${own.id}`, { is_personal: true }, 'PUT')
    await restore('aoi', mine.id)
    await refused(/「自分だけ」になり/, 'aoi', shared.id)
    assert.equal((await inbox('ken')).filter((row) => row.todo_id === own.id).length, 0, '読めなくなった人の知らせは戻さない')
    assert.ok(kenTold > 0)
    // 返信した人からは、タスクが見えなくなっている
    await ok('aoi', `/todos/${own.id}`, { is_personal: false }, 'PUT')
    await restore('aoi', shared.id)
    await remove('ken', `/progress-note-comments/${other}`)
    await ok('aoi', `/todos/${own.id}`, { is_personal: true }, 'PUT')
    assert.match((await restore('ken', other)).gone!, /タスクが見つからない/)

    // ── タスクが完全に削除されたあと ──
    await remove('aoi', `/progress-notes/${mine.id}`)
    await remove('aoi', `/todos/${own.id}`)
    assert.match((await restore('aoi', mine.id)).gone!, /タスクが見つからない/)
    assert.match((await restore('ken', other)).gone!, /タスクが見つからない/)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally {
    listener.close()
    listener.closeAllConnections()
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
