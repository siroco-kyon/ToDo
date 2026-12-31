const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 報告タブの「まとめて報告」の計算と送信（lib/batchReport.ts）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/batchReport.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} }, Error }
vm.runInNewContext(bundle, sandbox)
const lib = sandbox.module.exports
const plain = (value) => JSON.parse(JSON.stringify(value))

// 件数が同じでも、一覧とまとめて報告のタスクが違うことがある。副担当・報告済みは数えない。
{
  const row = (id, pending = true) => ({ todo: { id }, pending })
  const batch = [row('a'), row('b'), row('c', false)]
  assert.deepEqual(plain(lib.batchPendingScope(batch, [row('d'), row('e')])), { total: 2, outside: 2 })
  assert.deepEqual(plain(lib.batchPendingScope(batch, [row('b'), row('c')])), { total: 2, outside: 1 })
  assert.deepEqual(plain(lib.batchPendingScope(batch, [row('b'), row('a')])), { total: 2, outside: 0 })
  assert.deepEqual(plain(lib.batchPendingScope([row('c', false)], [])), { total: 0, outside: 0 })
}

// 前回の自分の報告
const note = (id, user_id, created_at, body = '') => ({ id, user_id, created_at, body })
assert.equal(lib.latestOwnNote([note('a', 'me', '2026-12-10T01:00:00Z'), note('b', 'you', '2026-12-20T01:00:00Z'), note('c', 'me', '2026-12-17T01:00:00Z')], 'me').id, 'c')
assert.equal(lib.latestOwnNote([note('b', 'you', '2026-12-20T01:00:00Z')], 'me'), null)

// 「次にやること」
assert.equal(lib.nextActionOf('やったこと：設計\n次にやること：試作を頼む\n困っていること：なし'), '試作を頼む')
assert.equal(lib.nextActionOf('次にやること:\n・試作\n・評価\n\n困っていること:\nなし'), '・試作\n・評価')
assert.equal(lib.nextActionOf('次にやること：10:30に連絡'), '10:30に連絡')
assert.equal(lib.nextActionOf('次にやること：\n困っていること：部品'), null)
assert.equal(lib.nextActionOf('来週は試作を頼む'), null)

// 前回からの変化。同じ日でも、前回の報告より前の変更は入れない
const change = (field, old_value, new_value, created_at, subtask_id = null, todo_id = 't') => ({ todo_id, subtask_id, field, old_value, new_value, created_at })
const since = '2026-12-17T03:00:00.000Z'
assert.deepEqual(plain(lib.changesSince('t', [{ id: 's1', title: '見積もり', done: 1 }, { id: 's2', title: '発注', done: 0 }], [
  change('progress', '20', '40', '2026-12-17T01:00:00.000Z'),
  change('progress', '40', '50', '2026-12-17T05:00:00.000Z'),
  change('progress', '50', '60', '2026-12-18T05:00:00.000Z'),
  change('due_date', '2027-01-05', '2027-01-08', '2026-12-18T05:00:00.000Z'),
  change('progress', '0', '100', '2026-12-18T06:00:00.000Z', 's1'),
  change('progress', '0', '100', '2026-12-18T06:00:00.000Z', 's2'),
  change('progress', '0', '90', '2026-12-18T06:00:00.000Z', null, 'other')
], since)), { progress: { from: 40, to: 60 }, due: { from: '2027-01-05', to: '2027-01-08' }, finishedSubTasks: ['見積もり'] })
assert.deepEqual(plain(lib.changesSince('t', [], [change('progress', '40', '50', '2026-12-18T05:00:00Z'), change('progress', '50', '40', '2026-12-18T06:00:00Z')], since)),
  { progress: null, due: null, finishedSubTasks: [] }, '元に戻した変更は出さない')

// 自分の作業時間と停止メモ。報告より前に始めた記録は、報告のあとの分だけ。同じメモは1つにする
const log = (start_time, end_time, note = '', todo_id = 't') => ({ todo_id, start_time, end_time, duration_seconds: (Date.parse(end_time) - Date.parse(start_time)) / 1000, note })
const work = plain(lib.ownWorkSince('t', [
  log('2026-12-18T01:00:00.000Z', '2026-12-18T02:00:00.000Z', ' 型番を確認 '),
  log('2026-12-17T02:00:00.000Z', '2026-12-17T03:30:00.000Z', '図面を直した'),
  log('2026-12-17T01:00:00.000Z', '2026-12-17T02:00:00.000Z', '前回の分'),
  log('2026-12-18T03:00:00.000Z', '2026-12-18T03:10:00.000Z', '型番を確認'),
  log('2026-12-18T01:00:00.000Z', '2026-12-18T09:00:00.000Z', '別のタスク', 'other')
], since))
assert.deepEqual(work, { seconds: 6000, memos: ['図面を直した', '型番を確認'] })

// 「文に入れる」: 作業時間は入れない。押し直しても重ねず、進捗だけ新しくする
const facts = Array.from(lib.factLines({ progress: { from: 40, to: 60 }, due: { from: null, to: '2027-01-08' }, finishedSubTasks: ['見積もり', '発注'] }, work))
assert.deepEqual(facts, ['終わったサブタスク: 見積もり、発注', '進捗 40% → 60%', '図面を直した', '型番を確認'])
assert.equal(lib.factLines(null, null).length, 0)
assert.equal(lib.withFactLines('', facts), facts.join('\n'))
assert.equal(lib.withFactLines(lib.withFactLines('書きかけ\n', facts), facts), ['書きかけ', ...facts].join('\n'))
assert.equal(lib.withFactLines('進捗 40% → 50%\n続き', ['進捗 40% → 60%']), '進捗 40% → 60%\n続き')
// サブタスクがもう1つ終わったら、前に入れた行を書き換える。自分で書き足した行は残す
assert.equal(lib.withFactLines('終わったサブタスク: 見積もり\n続き', ['終わったサブタスク: 見積もり、発注']), '終わったサブタスク: 見積もり、発注\n続き')
assert.equal(lib.withFactLines('終わったサブタスク: 下調べ', ['終わったサブタスク: 見積もり']), '終わったサブタスク: 下調べ\n終わったサブタスク: 見積もり')
// 進捗を戻したら、入れてあった行だけを消す
assert.equal(lib.replaceFactLine('やったこと\n進捗 30% → 100%\n続き', '進捗 30% → 100%', null), 'やったこと\n続き')
assert.equal(lib.replaceFactLine('進捗 30% → 100%', '進捗 30% → 100%', '進捗 30% → 60%'), '進捗 30% → 60%')
assert.equal(lib.withFactLines('やったこと：\n次にやること：試作\n困っていること：', facts.slice(0, 2)), ['やったこと：', ...facts.slice(0, 2), '次にやること：試作', '困っていること：'].join('\n'))

// 送信
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status })
function fakeServer(plan = {}) {
  const notes = []
  const calls = []
  return {
    notes, calls, plan,
    get flags() { return notes.filter((entry) => entry.needs_discussion).map((entry) => entry.id) },
    api: {
      userId: 'me',
      create: async (todoId, body, needsDiscussion) => {
        calls.push(`create:${todoId}`)
        const step = plan[todoId]?.shift()
        if (step === 'refuse') throw httpError(400)
        if (step === 'offline') throw new Error('サーバーに接続できませんでした')
        const created = { id: `n${notes.length + 1}`, todo_id: todoId, user_id: 'me', body, needs_discussion: Number(needsDiscussion) }
        notes.push(created)
        if (step === 'lost') throw new Error('応答を確認できませんでした')
        if (step === 'lost500') throw httpError(502)
        return created
      },
      setNeedsDiscussion: async (id, value) => {
        calls.push('flag:' + id)
        const entry = notes.find((note) => note.id === id)
        if (plan.flag?.shift() === 'offline') throw new Error('印を保存できませんでした')
        entry.needs_discussion = Number(value)
        return entry
      },
      listNotes: async (todoId) => { calls.push(`list:${todoId}`); return notes.filter((item) => item.todo_id === todoId) }
    }
  }
}
const send = async (server, items) => {
  const states = {}
  const result = await lib.sendReports(items, server.api, (id, state) => { states[id] = plain(state) })
  return { result: plain(result), states }
}
const item = (todoId, extra = {}) => ({ todoId, body: `${todoId}の報告`, needsDiscussion: false, state: { status: 'idle' }, knownNoteIds: [], ...extra })

;(async () => {
  // 1件断られても次へ進み、直してから送り直すと1回だけ載る
  let server = fakeServer({ b: ['refuse'] })
  let run = await send(server, [item('a'), item('b'), item('c', { needsDiscussion: true })])
  assert.deepEqual(run.result, { sent: ['a', 'c'], failed: 1 })
  assert.equal(run.states.b.attempted, null)
  assert.equal(server.flags.length, 1)
  run = await send(server, [item('a', { state: { status: 'sent' } }), item('b', { state: run.states.b })])
  assert.deepEqual(run.result, { sent: ['b'], failed: 0 })
  assert.equal(server.notes.length, 3)

  // 応答が返らなかった行は、送り直す前に載っているかを確かめる（同じ文を2回載せない）
  for (const lost of ['lost', 'lost500']) {
    server = fakeServer({ a: [lost] })
    run = await send(server, [item('a', { needsDiscussion: true }), item('b')])
    assert.equal(run.states.b?.status, lost === 'lost' ? undefined : 'sent', 'サーバーに届かないときは残りを送らない')
    run = await send(server, [item('a', { needsDiscussion: true, state: run.states.a })])
    assert.equal(run.states.a.status, 'sent')
    assert.equal(server.notes.filter((entry) => entry.todo_id === 'a').length, 1)
    assert.equal(server.flags.length, 1, '要相談の印は付ける')
    assert.ok(!server.calls.includes('flag:n1'), '既に同じ印なら更新しない')
  }

  // 応答が途切れたあとで印を付ける・外す。印の保存が失敗しても、次の再送で同じ投稿を見つけられる
  for (const checked of [true, false]) {
    server = fakeServer({ a: ['lost'], flag: ['offline'] })
    run = await send(server, [item('a', { needsDiscussion: !checked })])
    const retry = () => send(server, [item('a', { needsDiscussion: checked, state: run.states.a })])
    run = await retry()
    assert.deepEqual(run.result, { sent: [], failed: 1 })
    assert.equal(run.states.a.status, 'failed')
    assert.equal(server.notes[0].needs_discussion, Number(!checked))
    run = await retry()
    assert.deepEqual(run.result, { sent: ['a'], failed: 0 })
    assert.equal(server.notes.length, 1)
    assert.equal(server.notes[0].needs_discussion, Number(checked))
    assert.deepEqual(server.calls, ['create:a', 'list:a', 'flag:n1', 'list:a', 'flag:n1'])
  }

  // 前からある同じ文（「予定どおり進んでいます。」など）は、今回の投稿と取り違えない
  server = fakeServer({ a: ['offline'] })
  server.notes.push({ id: 'old', todo_id: 'a', user_id: 'me', body: 'aの報告' })
  run = await send(server, [item('a', { knownNoteIds: ['old'] })])
  run = await send(server, [item('a', { knownNoteIds: ['old'], state: run.states.a })])
  assert.equal(server.notes.length, 2)

  // 載っていた文を書き直していたときは、勝手に2つ目を載せない
  server = fakeServer({ a: ['lost'] })
  run = await send(server, [item('a')])
  run = await send(server, [item('a', { body: '書き直した文', state: run.states.a })])
  assert.equal(run.states.a.status, 'failed')
  assert.equal(server.notes.length, 1)
  run = await send(server, [item('a', { body: '書き直した文', state: run.states.a })])
  assert.equal(server.notes.length, 2)

  // 画面で進捗ログを読めていなかった行でも、送る前に読んで、二重に載せない
  server = fakeServer({ a: ['lost'] })
  run = await send(server, [item('a', { knownNoteIds: null })])
  run = await send(server, [item('a', { knownNoteIds: null, state: run.states.a })])
  assert.equal(run.states.a.status, 'sent')
  assert.equal(server.notes.length, 1)

  // 要相談の行も、投稿と印で1回の保存。失敗したら両方とも未保存
  server = fakeServer({ a: ['refuse'] })
  run = await send(server, [item('a', { needsDiscussion: true })])
  assert.equal(run.states.a.status, 'failed')
  assert.equal(server.notes.length, 0)
  assert.equal(server.flags.length, 0)
  run = await send(server, [item('a', { needsDiscussion: true, state: run.states.a })])
  assert.equal(run.states.a.status, 'sent')
  assert.deepEqual(server.flags, [server.notes[0].id])
  console.log('batch-report: ok')
})().catch((error) => { console.error(error); process.exit(1) })
