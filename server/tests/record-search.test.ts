import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express from 'express'
import cookieParser from 'cookie-parser'
import type { RecordSearchResult } from '../src/shared/record-search'

test('過去の記録を文で探す: 見られるものだけを、新しい順に返す', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-records-'))
  process.env.TODO_DATA_DIR = dataDir
  const { initDb, getDb } = await import('../src/db/connection')
  const { attachUser, createSession } = await import('../src/auth')
  const { createUser } = await import('../src/db/users')
  const { dataRouter } = await import('../src/routes/data')
  const { SESSION_COOKIE } = await import('../src/config')
  initDb()
  const db = getDb()
  const sato = createUser({ username: 'sato', display_name: '佐藤 健', password_hash: 'fixture' })
  const tanaka = createUser({ username: 'tanaka', display_name: '田中 美咲', password_hash: 'fixture' })
  const admin = createUser({ username: 'admin', display_name: '管理者', role: 'admin', password_hash: 'fixture' })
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
    assert.equal(response.status, 200, `${method} ${route} ${JSON.stringify(data)}`)
    return data
  }
  const search = (as: keyof typeof token, q: string, more = ''): Promise<RecordSearchResult> => call(as, 'GET', `/records/search?q=${encodeURIComponent(q)}${more}`)
  const kinds = async (as: keyof typeof token, q: string, more = ''): Promise<string[]> => (await search(as, q, more)).hits.map((hit) => hit.kind).sort()
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/records/search?q=abc`)).status, 401)
    const shared = await call('sato', 'POST', '/todos', { title: '監視の見直し' })
    const secret = await call('sato', 'POST', '/todos', { title: '自分の用事', is_personal: 1 })
    const note = await call('sato', 'POST', `/todos/${shared.id}/progress-notes`, { body: 'Ｇｒａｆａｎａ のｻｰﾊﾞｰを更新' })
    const reply = await call('tanaka', 'POST', `/progress-notes/${note.id}/comments`, { body: 'grafana は動いています' })
    await call('sato', 'POST', `/todos/${secret.id}/progress-notes`, { body: 'grafana の個人メモ' })
    const tweet = await call('tanaka', 'POST', '/tweets', { body: 'Grafana の色が変わった？' })
    const meeting = (await call('sato', 'POST', '/meetings')).current.id
    await call('tanaka', 'PUT', `/meetings/${meeting}/note`, { memberId: sato.id, body: 'grafana は次回まで', version: 0 })
    assert.deepEqual(await kinds('tanaka', 'grafana'), ['note', 'reply', 'tweet'], '進行中の定例は、過去の定例で読めないので出さない')
    await call('sato', 'POST', `/meetings/${meeting}/finish`, { keep: true })

    assert.deepEqual(await kinds('sato', 'grafana'), ['meeting', 'note', 'note', 'reply', 'tweet'], '自分の「自分だけ」のタスクは出る')
    assert.deepEqual(await kinds('sato', 'grafana', '&hidePersonal=1'), ['meeting', 'note', 'reply', 'tweet'], '「自分だけのタスクを隠す」のあいだは出さない')
    for (const other of ['tanaka', 'admin'] as const) {
      const result = await search(other, 'grafana')
      assert.equal(result.total, 4)
      assert.ok(!JSON.stringify(result).includes('個人メモ') && !JSON.stringify(result).includes('自分の用事'), `${other} には、ほかの人の「自分だけ」の記録を返さない`)
      assert.deepEqual(await search(other, '個人メモ'), { hits: [], total: 0 })
    }

    const found = (await search('sato', 'ＧＲＡＦＡＮＡ　さーばー')).hits
    assert.deepEqual(found.map(({ kind, id, author_name, todo_id, todo_title }) => ({ kind, id, author_name, todo_id, todo_title })),
      [{ kind: 'note', id: note.id, author_name: '佐藤 健', todo_id: shared.id, todo_title: '監視の見直し' }], '全角・半角とひらがな・カタカナをそろえ、すべての語を含むもの')
    const replied = (await search('sato', 'grafana 田中 監視')).hits
    assert.equal(replied[0].kind, 'reply', '書いた人とタスク名でも絞れる')
    assert.equal(replied[0].note_id, note.id)
    assert.equal(replied.length, 1)
    assert.ok(JSON.stringify(reply).includes(replied[0].id))
    assert.equal((await search('sato', '田中')).total, 0, '書いた人の名前だけでは当てない')
    assert.equal((await search('sato', 'が変わった')).hits[0].id, tweet.id)
    const minute = (await search('admin', '次回まで')).hits[0]
    assert.deepEqual([minute.kind, minute.id, minute.member_id, minute.member_name, minute.author_name], ['meeting', meeting, sato.id, '佐藤 健', '田中 美咲'])
    assert.deepEqual(await search('sato', 'の'), { hits: [], total: 0 }, '1文字では探さない')
    assert.deepEqual(await search('sato', ' '), { hits: [], total: 0 })

    // 6人が数年使った量（投稿2万件）でも1秒以内。新しい順に、頼んだ件数だけ返す
    const insert = db.prepare('INSERT INTO ProgressNotes (id, todo_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    const text = '共有フォルダの権限を確かめて、使っていない人を外しました。残りは来週の定例のあとで確認します。'.repeat(3)
    db.transaction(() => {
      for (let i = 0; i < 20_000; i += 1) {
        const at = new Date(Date.UTC(2024, 0, 1) + i * 3_600_000).toISOString()
        insert.run(crypto.randomUUID(), shared.id, sato.id, `${i}件目 ${text}`, at, at)
      }
    })()
    const started = performance.now()
    const many = await search('tanaka', '共有フォルダ 件目', '&limit=8')
    const elapsed = performance.now() - started
    assert.equal(many.total, 20_000)
    assert.deepEqual(many.hits.map((hit) => hit.body.split('件目')[0]), ['19999', '19998', '19997', '19996', '19995', '19994', '19993', '19992'])
    assert.ok(elapsed < 1000, `2万件の検索に ${Math.round(elapsed)}ms かかりました`)
    console.log(`2万件の検索: ${Math.round(elapsed)}ms`)
  } finally {
    listener.close()
    db.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
