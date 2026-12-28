import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'

test('通知の文は今の投稿から読み、消された投稿・見られない投稿の文は出さない', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-notification-excerpt-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const sato = createUser({ username: 'sato', display_name: '佐藤', password_hash: 'x' })
  const tanaka = createUser({ username: 'tanaka', display_name: '田中', password_hash: 'x' })
  const admin = createUser({ username: 'kanri', display_name: '管理', role: 'admin', password_hash: 'x' })
  const token = { sato: createSession(sato.id), tanaka: createSession(tanaka.id), admin: createSession(admin.id) }
  const app = express()
  app.use(express.json(), cookieParser(), attachUser)
  app.use('/api', dataRouter)
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as { port: number }).port
  const call = async (as: keyof typeof token, method: string, route: string, body?: unknown): Promise<any> => {
    const response = await fetch(`http://127.0.0.1:${port}/api${route}`, {
      method, headers: { Cookie: `${SESSION_COOKIE}=${token[as]}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
    })
    const data = await response.json()
    assert.equal(response.status, 200, `${method} ${route}: ${JSON.stringify(data)}`)
    return data
  }
  const list = (as: keyof typeof token = 'sato') => call(as, 'GET', '/notifications') as Promise<Array<{ id: string; type: string; title: string; body: string; excerpt: string | null }>>
  const newest = async (as: keyof typeof token = 'sato') => (await list(as))[0]
  try {
    const task = await call('sato', 'POST', '/todos', { title: '配線の見直し', assignee_id: tanaka.id })
    assert.equal((await newest('tanaka')).excerpt, null, '担当の通知には文がない')

    // メンション: 改行は空白にし、長い文は冒頭だけ。直したら直したあとの文、消したら通知ごと消える
    const note = await call('tanaka', 'POST', `/todos/${task.id}/progress-notes`, { body: '@佐藤 図面は\nどれが新しいですか' })
    assert.equal((await newest()).excerpt, '@佐藤 図面は どれが新しいですか')
    await call('tanaka', 'PUT', `/progress-notes/${note.id}`, { body: '@佐藤 すみません、解決しました' })
    assert.equal((await newest()).excerpt, '@佐藤 すみません、解決しました')
    assert.equal(JSON.stringify(await list()).includes('どれが新しい'), false, '直す前の文は残さない')
    await call('tanaka', 'PUT', `/progress-notes/${note.id}`, { body: `@佐藤 ${'長'.repeat(500)}` })
    assert.equal(Array.from((await newest()).excerpt!).length, 161)
    await call('tanaka', 'DELETE', `/progress-notes/${note.id}`)
    assert.deepEqual(await list(), [], '消した投稿の通知は残らない')

    // 返信: 元の投稿ではなく、書かれた返信の文
    const mine = await call('sato', 'POST', `/todos/${task.id}/progress-notes`, { body: '午前に終わりました' })
    const replied = await call('tanaka', 'POST', `/progress-notes/${mine.id}/comments`, { body: '助かりました' })
    const reply = await newest()
    assert.deepEqual([reply.type, reply.excerpt], ['progress_reply', '助かりました'])
    const read = await call('sato', 'POST', `/notifications/${reply.id}/read`)
    assert.equal(read.excerpt, '助かりました', '1件ずつ既読にしたときも同じ形で返す')
    await call('tanaka', 'POST', `/progress-notes/${mine.id}/reactions`, { emoji: '👍' })
    assert.equal((await newest()).excerpt, null, 'リアクションには文を付けない')
    await call('tanaka', 'DELETE', `/progress-note-comments/${replied.comments[0].id}`)
    assert.equal(JSON.stringify(await list()).includes('助かりました'), false)

    // ほかの人の「自分だけ」のタスク: 通知が残っていても、文はだれにも出さない（管理者にも）
    const secret = await call('tanaka', 'POST', `/todos/${task.id}/progress-notes`, { body: '@佐藤 @管理 まだ秘密の話' })
    assert.equal((await newest()).excerpt, '@佐藤 @管理 まだ秘密の話')
    getDb().prepare('UPDATE Todos SET personal_owner_id = ? WHERE id = ?').run(tanaka.id, task.id)
    for (const viewer of ['sato', 'admin'] as const) {
      const shown = await list(viewer)
      assert.ok(shown.some((item) => item.type === 'mention'), '通知の行は残っている')
      assert.equal(JSON.stringify(shown).includes('秘密'), false, `${viewer} に文を出さない`)
    }
    getDb().prepare('UPDATE Todos SET personal_owner_id = NULL WHERE id = ?').run(task.id)
    // 通知のタスクと投稿のタスクが食い違うときも、文を取らない
    const other = await call('sato', 'POST', '/todos', { title: '別のタスク' })
    getDb().prepare('UPDATE Notifications SET todo_id = ? WHERE progress_note_id = ?').run(other.id, secret.id)
    assert.equal(JSON.stringify(await list()).includes('秘密'), false)

    // つぶやき: 本文の「」の中も、今の文に合わせる
    const tweet = await call('tanaka', 'POST', '/tweets', { body: '@佐藤 会議室の「鍵」を借りました' })
    await call('tanaka', 'PUT', `/tweets/${tweet.id}`, { body: '@佐藤 会議室は空いています' })
    const mention = await newest()
    assert.deepEqual([mention.body, mention.excerpt], ['「@佐藤 会議室は空いています」であなたがメンションされました', '@佐藤 会議室は空いています'])
    const own = await call('sato', 'POST', '/tweets', { body: '複合機が止まっています' })
    await call('tanaka', 'POST', '/tweets', { body: '直しました', parentId: own.id })
    const answer = await newest()
    assert.deepEqual([answer.body, answer.excerpt], ['「複合機が止まっています」に返信がありました', '直しました'])
    await call('tanaka', 'DELETE', `/tweets/${tweet.id}`)
    assert.equal(JSON.stringify(await list()).includes('会議室'), false)
  } finally {
    listener.close()
    getDb().close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
