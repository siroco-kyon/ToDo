import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import express from 'express'

test('通知は種類ごとに、なし・一覧・ポップアップを選べる', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-levels-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { runMigrations } = await import('../src/db/schema')
  const { createNotification, getNotificationLevels, listNotifications, setNotificationLevel } = await import('../src/db/notifications')
  const { createUser } = await import('../src/db/users')
  initDb()
  const db = getDb()
  try {
    const person = (username: string): string => createUser({ username, display_name: username, role: 'member', password_hash: 'fixture' }).id
    const aoi = person('aoi')
    const ken = person('ken')
    // 前の版の表（popup の列がない）に、切っていた種類と入れ直した種類がある形から始める
    db.exec('DROP TABLE NotificationPreferences; CREATE TABLE NotificationPreferences (user_id TEXT NOT NULL, type TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (user_id, type))')
    const old = db.prepare('INSERT INTO NotificationPreferences VALUES (?, ?, ?)')
    old.run(aoi, 'mention', 0)
    old.run(aoi, 'progress_reaction', 1)
    runMigrations(db)
    runMigrations(db)

    const initial = { task_assigned: 'popup', mention: 'popup', progress_reply: 'popup', progress_reaction: 'list', task_due: 'popup', report_reminder: 'popup', tweet: 'off', task_ready: 'list', request_done: 'list', request_delayed: 'list', reminder: 'popup' }
    assert.deepEqual(getNotificationLevels(ken), initial)
    assert.deepEqual(getNotificationLevels(aoi), { ...initial, mention: 'off', progress_reaction: 'popup' }, '前の版で決めたことは変えない')

    const send = (type: Parameters<typeof createNotification>[0]['type']) => createNotification({ userId: aoi, actorUserId: ken, type, title: '題', body: '本文' })
    assert.equal(send('mention'), null)
    assert.equal(send('tweet'), null)
    assert.equal(send('progress_reply')?.popup, true)
    setNotificationLevel(aoi, 'progress_reply', 'list')
    assert.deepEqual(listNotifications(aoi).map((row) => [row.type, row.popup]), [['progress_reply', false]], '一覧には残し、ポップアップだけ止める')
    setNotificationLevel(aoi, 'tweet', 'popup')
    assert.equal(send('tweet')?.popup, true)
    setNotificationLevel(aoi, 'tweet', 'off')
    assert.equal(send('tweet'), null)
    assert.throws(() => setNotificationLevel(aoi, 'unknown', 'list'), /通知種別が不正です/)
    assert.throws(() => setNotificationLevel(aoi, 'mention', 'loud'), /受け取り方が不正です/)

    // 理由が2つ以上ある人にも1件だけ。ポップアップで受け取る種類を先に選ぶ
    const { dataRouter } = await import('../src/routes/data')
    const { getUserById, toPublicUser } = await import('../src/db/users')
    const { createTodo } = await import('../src/db/todos')
    const { createProgressNote } = await import('../src/db/progress')
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => { req.user = toPublicUser(getUserById(ken)!); next() })
    app.use('/api', dataRouter)
    const server = app.listen(0, '127.0.0.1')
    try {
      await new Promise<void>((resolve) => { if (server.listening) resolve(); else server.once('listening', resolve) })
      const { port } = server.address() as { port: number }
      const task = createTodo({ title: '展示の準備', status: 'active', assignee_id: aoi }, aoi)
      const note = createProgressNote(task.id, aoi, '原稿まで終わりました')
      db.prepare('INSERT INTO TodoSubscriptions (user_id, todo_id, created_at) VALUES (?, ?, ?)').run(aoi, task.id, new Date().toISOString())
      const received = async (levels: Record<string, string>, route: string, body: string): Promise<Array<[string, boolean]>> => {
        for (const [type, level] of Object.entries(levels)) setNotificationLevel(aoi, type, level)
        db.exec('DELETE FROM Notifications')
        const response = await fetch(`http://127.0.0.1:${port}/api${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) })
        assert.equal(response.status, 200, await response.text())
        return listNotifications(aoi).map((row) => [row.type, row.popup])
      }
      const reply = `/progress-notes/${note.id}/comments`
      assert.deepEqual(await received({ progress_reply: 'list', mention: 'popup' }, reply, '@aoi 確認をお願いします'), [['mention', true]], '返信が一覧だけでも、呼ばれたらポップアップを出す')
      assert.deepEqual(await received({ progress_reply: 'list', mention: 'popup' }, reply, '＠aoi 確認をお願いします'), [['mention', true]], '返信が一覧だけでも、呼ばれたらポップアップを出す')
      assert.deepEqual(await received({ mention: 'list' }, reply, '@aoi 確認をお願いします'), [['progress_reply', false]])
      assert.deepEqual(await received({ progress_reply: 'off' }, reply, '@aoi 確認をお願いします'), [['mention', false]])
      assert.deepEqual(await received({ progress_reply: 'popup' }, `/todos/${task.id}/progress-notes`, '@aoi 印刷に回しました'), [['progress_reply', true]], '更新通知がポップアップなら、名前を呼ばれた投稿でも出す')
      assert.deepEqual(await received({ tweet: 'popup' }, '/tweets', '@aoi おはよう'), [['tweet', true]])
      assert.deepEqual(await received({ tweet: 'list' }, '/tweets', '@aoi おはよう'), [['mention', false]])

      // 本文・返信の編集では、同じ宛先や元の投稿者・購読者に重ねて通知しない。
      const { createProgressNoteCommentWithId } = await import('../src/db/progress')
      const { createTweet } = await import('../src/shared/tweets')
      const post = createProgressNote(task.id, ken, '本文')
      const comment = createProgressNoteCommentWithId(note.id, ken, '返信')
      const tweet = createTweet(db, 'ひとこと', null, ken)
      const response = createTweet(db, 'ひとことへの返信', tweet.id, ken)
      // 名前を外したら、メンションの1件で済ませていた、ほかの理由（更新通知・返信先・新しいつぶやき）の知らせに替わる
      for (const [route, other] of [[`/progress-notes/${post.id}`, ['progress_reply']], [`/progress-note-comments/${comment.commentId}`, ['progress_reply']],
        [`/tweets/${tweet.id}`, ['tweet']], [`/tweets/${response.id}`, []]] as Array<[string, string[]]>) {
        db.exec('DELETE FROM Notifications')
        for (const body of ['@aoiから', '追記 @aoi @aoi', 'いったん外す']) {
          const result = await fetch(`http://127.0.0.1:${port}/api${route}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body })
          })
          assert.equal(result.status, 200, await result.text())
          assert.deepEqual(listNotifications(aoi).map(row => row.type), body === 'いったん外す' ? other : ['mention'], route)
        }
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  } finally {
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
