import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import Database from 'better-sqlite3'
import express from 'express'
import cookieParser from 'cookie-parser'
import { createTweet, deleteTweet, getTweet, installTweets, toggleTweetReaction, tweetTimeline, updateTweet } from '../src/shared/tweets'
import type { Tweet } from '../src/shared/tweets'

const EVER = ['2000-01-01', '2099-12-31'] as const

test('つぶやきの保存: 利用者の表がない個人用でも動く', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  installTweets(db, { users: false })
  installTweets(db, { users: false })
  const { tweet } = createTweet(db, '  ひとりごと  ', null, null)
  assert.equal(tweet.body, 'ひとりごと')
  const reply = createTweet(db, '続き', tweet.id, null)
  const nested = createTweet(db, 'さらに続き', reply.id, null).tweet
  assert.equal(nested.id, tweet.id, '返信しても、元のつぶやきを返す')
  assert.equal(nested.comments[0].replies[0].body, 'さらに続き')
  assert.equal(nested.comment_count, 2)
  assert.equal(nested.last_activity_at, nested.comments[0].replies[0].created_at)

  assert.equal(toggleTweetReaction(db, tweet.id, '👍', null).added, true)
  assert.deepEqual(getTweet(db, reply.id, null)?.reactions, [
    { emoji: '👍', count: 1, reacted_by_me: true, reactors: [{ user_id: null, display_name: '自分', color: null }] }
  ], '返信の ID でも、元のつぶやきを返す')
  assert.equal(toggleTweetReaction(db, tweet.id, '👍', null).added, false)

  const other = createTweet(db, '別の話', null, null).tweet
  assert.deepEqual(tweetTimeline(db, ...EVER, null).map((row) => row.id).sort(), [tweet.id, other.id].sort())
  assert.deepEqual(tweetTimeline(db, '2000-01-01', '2000-01-02', null), [])
  assert.throws(() => tweetTimeline(db, '2000-01-02', '2000-01-01', null), /期間が不正です/)

  for (const bad of ['', '  \n ', undefined, 'あ'.repeat(10001)]) assert.throws(() => createTweet(db, bad, null, null))
  assert.throws(() => updateTweet(db, tweet.id, ' ', null), /内容を入力してください/)
  assert.throws(() => createTweet(db, '返信', 'missing', null), /返信先のつぶやきは削除されています/)

  assert.equal(deleteTweet(db, reply.id, null)?.comment_count, 0, '返信を消すと、その返信への返信も消える')
  assert.equal(deleteTweet(db, tweet.id, null), null)
  assert.deepEqual(tweetTimeline(db, ...EVER, null).map((row) => row.id), [other.id])
  db.close()
})

test('つぶやきは進捗タブだけに出て、知らせるのは返信・名前・リアクションだけ', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-tweets-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { runMigrations } = await import('../src/db/schema')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  // 前の版の DB（通知に tweet_id がない）を開いたときと同じ形にしてから始める
  const before = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'Notifications'").get() as { sql: string }).sql
    .replace(/\s+tweet_id TEXT,/, '').replace(/,\s+FOREIGN KEY \(tweet_id\)[^\n]+/, '')
  assert.ok(!before.includes('tweet_id'))
  db.exec(`DROP TABLE Notifications; ${before}`)
  runMigrations(db)
  runMigrations(db)

  const person = (username: string, display_name: string, role: 'admin' | 'member' = 'member'): string =>
    createSession(createUser({ username, display_name, role, password_hash: 'fixture' }).id)
  const token = { aoi: person('aoi', '葵'), ken: person('ken', '健'), rina: person('rina', '里奈'), admin: person('admin', '管理者', 'admin') }
  type Name = keyof typeof token
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = (who: Name | null, route: string, method = 'GET', body?: unknown): Promise<Response> => fetch(`http://127.0.0.1:${port}/api${route}`, {
    method, headers: { ...(who ? { Cookie: `${SESSION_COOKIE}=${token[who]}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const ok = async <T = Tweet>(...args: Parameters<typeof call>): Promise<T> => {
    const response = await call(...args)
    const data = await response.json()
    assert.equal(response.status, 200, JSON.stringify(data))
    return data as T
  }
  const inbox = async (who: Name): Promise<Array<{ type: string; title: string; body: string; tweet_id: string | null }>> => ok(who, '/notifications')
  try {
    const range = `?from=${EVER[0]}&to=${EVER[1]}`
    const tweet = await ok('aoi', '/tweets', 'POST', { body: '昼休みの散歩が気持ちいい tweet-secret' })
    assert.equal(tweet.author_name, '葵')
    assert.deepEqual((await ok<Tweet[]>('ken', `/tweets${range}`)).map((row) => row.id), [tweet.id])
    for (const who of ['ken', 'rina', 'admin'] as const) assert.deepEqual(await inbox(who), [], '投稿しただけでは誰にも知らせない')

    for (const who of ['aoi', 'ken', 'admin'] as const) {
      for (const route of [`/progress-notes/timeline${range}`, `/progress-notes/activity-timeline${range}`, '/progress-notes/last-activity',
        '/progress-notes/discussions', `/todo-changes${range}`, `/progress-digest${range}`, '/overview', '/team', '/markdown', '/worklogs/all']) {
        const response = await call(who, route)
        assert.equal(response.status, 200, route)
        assert.ok(!(await response.text()).includes('tweet-secret'), `報告・集計には入れない: ${route}`)
      }
    }

    const reply = (await ok('ken', '/tweets', 'POST', { body: 'いいですね', parentId: tweet.id })).comments[0]
    assert.deepEqual((await inbox('aoi')).map((row) => [row.type, row.title, row.body, row.tweet_id]),
      [['progress_reply', 'つぶやきに返信がありました', '「昼休みの散歩が気持ちいい tweet-secret」に返信がありました', reply.id]])
    await ok('rina', '/tweets', 'POST', { body: '@葵 @健 わたしも歩きます', parentId: reply.id })
    assert.deepEqual((await inbox('ken')).map((row) => row.title), ['返信に返信がありました'], '返信先と名前が重なっても1人1件')
    assert.deepEqual((await inbox('aoi')).map((row) => row.title), ['つぶやきに返信がありました', 'つぶやきに返信がありました'])
    const called = await ok('aoi', '/tweets', 'POST', { body: `@里奈 ${'長い話'.repeat(20)}` })
    const [mention] = await inbox('rina')
    assert.equal(mention.type, 'mention')
    assert.equal(mention.tweet_id, called.id)
    assert.ok(mention.body.length < 60, '長い本文は冒頭だけを出す')

    await ok('ken', '/notification-levels', 'POST', { type: 'tweet', level: 'list' })
    await ok('ken', '/notification-preferences', 'POST', { type: 'mention', enabled: false })
    const levels = await ok<Record<string, string>>('ken', '/notification-levels')
    assert.deepEqual([levels.tweet, levels.mention, levels.task_due], ['list', 'off', 'popup'])
    const switches = await ok<Record<string, boolean>>('ken', '/notification-preferences')
    assert.deepEqual([switches.tweet, switches.mention, switches.task_due], [true, false, true], '更新前から開いたままの画面には、オンとオフで返す')
    const news = await ok('rina', '/tweets', 'POST', { body: '新しい観葉植物' })
    await ok('aoi', '/tweets', 'POST', { body: '見に行きます', parentId: news.id })
    assert.deepEqual((await inbox('ken')).filter((row) => row.type === 'tweet').map((row) => [row.title, row.body]), [['新しいつぶやき', '「新しい観葉植物」']], '選んだ人にだけ、返信を除いて知らせる')
    assert.ok(!(await inbox('admin')).some((row) => row.type === 'tweet'))
    await ok('rina', `/tweets/${news.id}`, 'DELETE')

    for (const who of ['ken', 'admin'] as const) {
      assert.equal((await call(who, `/tweets/${tweet.id}`, 'PUT', { body: '書き換え' })).status, 400)
      assert.equal((await call(who, `/tweets/${tweet.id}`, 'DELETE')).status, 400)
    }
    assert.equal((await ok('aoi', `/tweets/${tweet.id}`, 'PUT', { body: '散歩が気持ちよかった' })).body, '散歩が気持ちよかった')
    assert.equal((await call('aoi', '/tweets', 'POST', { body: '  ' })).status, 400)
    assert.equal((await call(null, `/tweets${range}`)).status, 401)

    await ok('ken', `/tweets/${tweet.id}/reactions`, 'POST', { emoji: '👍' })
    assert.deepEqual((await inbox('aoi')).filter((row) => row.type === 'progress_reaction').map((row) => row.title), ['つぶやきにいいねがありました'])
    assert.deepEqual((await ok('ken', `/tweets/${tweet.id}/reactions`, 'POST', { emoji: '👍' })).reactions, [])
    await ok('ken', `/tweets/${tweet.id}/reactions`, 'POST', { emoji: '👍' })

    assert.equal(await ok('aoi', `/tweets/${tweet.id}`, 'DELETE'), null)
    assert.equal(await ok('ken', `/tweets/${reply.id}`), null, '返信も一緒に消える')
    assert.deepEqual([...(await inbox('aoi')), ...(await inbox('ken'))], [], '消したつぶやきの通知は残さない')
    assert.deepEqual((await inbox('rina')).map((row) => row.type), ['mention'])
  } finally {
    listener.closeAllConnections()
    await new Promise<void>((resolve) => listener.close(() => resolve()))
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
