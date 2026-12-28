// 定例のメモの保存: 入力が止まったら保存・続けて書いた分・ほかの人とのぶつかり・つながらないときの控え・終わったあとに送る分
const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { mock } = require('node:test')
const { buildSync } = require('esbuild')

const load = (name) => {
  const sandbox = { exports: {} }
  vm.runInThisContext(`(function(module, exports){${buildSync({
    entryPoints: [path.join(__dirname, `../src/renderer/src/lib/${name}.ts`)], bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text}\n})`)(sandbox, sandbox.exports)
  return sandbox.exports
}
const { MeetingNoteStore, sendLeftNotes } = load('meetingNotes')
const { mergeText } = load('mergeText')
const { createMeetingProgress, goToPage, joinMeeting, leaveMeeting, pauseMeeting, readMeetingProgress, resumeMeeting, spentSecondsOf } = load('meetingProgress')
const { isAfterPeriodStart, isInPeriod, meetingPeriod } = load('meetingRange')

mock.timers.enable({ apis: ['setTimeout', 'Date'] })
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
const pass = async (ms) => { mock.timers.tick(ms); await settle() }

/** サーバーの代わり。版を比べて保存する */
function makeServer() {
  const server = {
    notes: new Map(), calls: [], offline: false, lostAnswer: false, limit: Infinity, hold: null,
    write(memberId, body, by = 'ほかの人') {
      const note = { member_id: memberId, member_name: null, body, version: (server.notes.get(memberId)?.version ?? 0) + 1, updated_by_name: by, updated_at: '' }
      server.notes.set(memberId, note)
      return note
    },
    async send(memberId, body, version) {
      server.calls.push([memberId, body, version])
      const respond = () => {
        if (server.offline) throw new Error('つながりません')
        if (body.length > server.limit) throw Object.assign(new Error('長すぎます'), { status: 400 })
        const saved = server.notes.get(memberId) ?? { member_id: memberId, member_name: null, body: '', version: 0, updated_by_name: null, updated_at: '' }
        if (saved.body === body) return { note: saved, conflict: false }
        if (saved.version !== version) return { note: saved, conflict: true }
        return { note: server.write(memberId, body, '自分'), conflict: false }
      }
      const result = respond()
      if (server.hold) await server.hold
      if (server.lostAnswer) throw new Error('返事がありません')
      return result
    },
    all: () => [...server.notes.values()]
  }
  return server
}
function makeStorage(initial = {}) {
  const kept = { ...initial }
  return { kept, read: () => ({ ...kept }), write: (memberId, draft) => { if (draft) kept[memberId] = draft; else delete kept[memberId] } }
}

async function run() {
  // 定例で見る期間: 報告タブの期間と前回の定例のうち、早いほうから
  {
    const at = (day, time) => new Date(`${day}T${time}:00`)
    const week = { from: '2026-12-30', to: '2027-01-05' }
    const previous = at('2026-12-29', '10:00').getTime()
    const period = meetingPeriod(week, previous, '2027-01-05')
    assert.deepEqual(period, { from: '2026-12-29', to: '2027-01-05', since: previous }, '前回の定例当日から')
    assert.equal(isInPeriod(at('2026-12-29', '15:00').toISOString(), period), true, '前回の定例のあとに書いた報告を落とさない')
    assert.equal(isInPeriod(at('2026-12-29', '09:00').toISOString(), period), false, '前回までに報告した分は、今回の報告に数えない')
    assert.equal(isInPeriod(at('2027-01-06', '09:00').toISOString(), period), false)
    assert.equal(isAfterPeriodStart(at('2027-01-06', '09:00').toISOString(), period), true)
    assert.equal(meetingPeriod(week, at('2027-01-04', '10:00').getTime(), '2027-01-05'), week, '前回が期間の中なら、報告タブと同じ')
    assert.equal(meetingPeriod(week, null, '2027-01-05'), week, '前回がなければ、報告タブと同じ')
    assert.deepEqual(meetingPeriod(week, at('2026-08-01', '10:00').getTime(), '2027-01-05'), { from: '2026-11-06', to: '2027-01-05' }, '長く空いたときは60日前まで')
    assert.equal(meetingPeriod({ from: '2026-12-28', to: '2027-01-03' }, previous, '2027-01-05').to, '2027-01-05', '「先週」を選んだままでも、今日の報告まで入れる')
  }

  // 決まったことの書きかけは、見ているページと一緒に残る。前の版が残した進み具合も読める
  {
    const kept = new Map()
    globalThis.window = { localStorage: { getItem: (key) => kept.get(key) ?? null } }
    const { decisions: _none, ...old } = createMeetingProgress('m1')
    kept.set('old', JSON.stringify(old))
    assert.deepEqual(readMeetingProgress('old').decisions, {})
    const draft = { title: '書きかけ', due: null }
    const writing = { ...createMeetingProgress('m1'), decisions: { sato: draft } }
    kept.set('new', JSON.stringify(writing))
    assert.deepEqual(readMeetingProgress('new').decisions, { sato: draft })
    assert.deepEqual(joinMeeting(leaveMeeting(writing), 'm2').decisions, { sato: draft }, '次の定例に入っても消さない')
    delete globalThis.window
  }

  // 入力が止まって1.5秒で保存する。打つたびには送らない
  {
    const server = makeServer(), storage = makeStorage()
    const store = new MeetingNoteStore(server.send, storage)
    store.receive([])
    store.edit('ken', '納期')
    await pass(1000)
    store.edit('ken', '納期は来週')
    assert.deepEqual([store.view('ken').status, storage.kept.ken], ['waiting', { body: '納期は来週', base: '', version: 0 }], '保存し終えるまで控えを残す')
    await pass(1499)
    assert.equal(server.calls.length, 0)
    await pass(1)
    assert.deepEqual(server.calls, [['ken', '納期は来週', 0]])
    assert.deepEqual([store.view('ken').status, store.view('ken').saved.version, storage.kept.ken], ['saved', 1, undefined])
    store.edit('ken', '納期は再来週')
    store.edit('ken', '納期は来週')
    assert.deepEqual([store.view('ken').status, store.unsaved()], ['saved', []], '元の文に戻したら、保存するものはない')
    await pass(5000)
    assert.equal(server.calls.length, 1)
  }

  // 書き続けているあいだも、5秒ごとには保存する
  {
    const server = makeServer()
    const store = new MeetingNoteStore(server.send, makeStorage())
    for (let second = 1; second <= 12; second += 1) {
      store.edit('ken', 'あ'.repeat(second))
      await pass(1000)
    }
    assert.deepEqual(server.calls.map(([, body, version]) => [body.length, version]), [[5, 0], [10, 1]])
    await pass(1500)
    assert.equal(server.notes.get('ken').body.length, 12)
  }

  // 保存しているあいだに書き足した分は、続けて保存する。自分の保存の読み直しが遅れて届いても、書いている文は変わらない
  {
    const server = makeServer(), storage = makeStorage()
    const store = new MeetingNoteStore(server.send, storage)
    let release
    server.hold = new Promise((resolve) => { release = resolve })
    store.edit('ken', 'あ')
    await pass(1500)
    assert.equal(store.view('ken').status, 'saving')
    store.edit('ken', 'あい')
    store.receive(server.all())
    assert.equal(store.view('ken').body, 'あい')
    server.hold = null
    release()
    await settle()
    assert.deepEqual([store.view('ken').body, store.view('ken').status, storage.kept.ken.version], ['あい', 'waiting', 1])
    await pass(1500)
    assert.deepEqual([server.notes.get('ken').body, server.notes.get('ken').version, store.view('ken').status], ['あい', 2, 'saved'])
    store.receive([{ ...server.notes.get('ken'), body: 'あ', version: 1 }])
    assert.equal(store.view('ken').body, 'あい', '古い内容が遅れて届いても戻らない')
  }

  // ほかの人が書いたものは、書きかけがなければそのまま出す。書きかけがあれば残し、保存のときに両方を見せる
  {
    const server = makeServer(), storage = makeStorage()
    const store = new MeetingNoteStore(server.send, storage)
    server.write('ken', '一')
    store.receive(server.all())
    assert.equal(store.view('ken').body, '一')
    store.edit('ken', '一と二')
    server.write('ken', '一と三')
    store.receive(server.all())
    assert.equal(store.view('ken').body, '一と二', '書いている文は入れ替えない')
    await pass(1500)
    assert.deepEqual([store.view('ken').status, store.view('ken').theirs.body, server.notes.get('ken').body], ['conflict', '一と三', '一と三'])
    store.edit('ken', '一と二と四')
    await pass(5000)
    assert.equal(server.calls.length, 1, '選んでもらうまで送らない')
    assert.deepEqual(await store.flush(), ['ken'])
    server.write('ken', '一と三と五')
    store.receive(server.all())
    assert.equal(store.view('ken').theirs.body, '一と三と五', '選ぶ前に変わったら、新しい方を見せる')
    store.resolve('ken', 'both')
    await settle()
    assert.deepEqual([server.notes.get('ken').body, store.view('ken').status], ['一と三と五\n一と二と四', 'saved'])

    const clash = async () => {
      store.edit('ken', '自分の文')
      server.write('ken', '相手の文')
      await pass(1500)
      assert.equal(store.view('ken').status, 'conflict')
    }
    await clash()
    store.resolve('ken', 'theirs')
    assert.deepEqual([store.view('ken').body, store.view('ken').status, storage.kept.ken], ['相手の文', 'saved', undefined])
    await clash()
    store.resolve('ken', 'mine')
    await settle()
    assert.deepEqual([server.notes.get('ken').body, store.view('ken').status], ['自分の文', 'saved'])
  }

  // つながらないあいだは控えに残し、読み直したときと、もう一度書いたときに送り直す
  {
    const server = makeServer(), storage = makeStorage()
    const store = new MeetingNoteStore(server.send, storage)
    server.offline = true
    store.edit('ken', '書いた文')
    store.edit('', '未割り当ての分')
    await pass(1500)
    assert.deepEqual([store.view('ken').status, storage.kept.ken.body, store.unsaved()], ['failed', '書いた文', ['ken', '']])
    assert.deepEqual(await store.flush(), ['ken', ''])
    server.offline = false
    store.receive([])
    await settle()
    assert.deepEqual([server.notes.get('ken').body, server.notes.get('').body, storage.kept], ['書いた文', '未割り当ての分', {}])

    // 閉じてから開き直したとき（控えから戻す）
    const again = new MeetingNoteStore(server.send, makeStorage({ ken: { body: '書いた文と続き', base: '書いた文', version: 1 }, aoi: { body: '前の版から書いた文', base: '', version: 0 } }))
    assert.equal(again.view('ken').body, '書いた文と続き')
    server.write('aoi', '先に書かれた文')
    again.receive(server.all())
    await settle()
    assert.deepEqual([server.notes.get('ken').body, again.view('ken').status, again.view('aoi').status], ['書いた文と続き', 'saved', 'conflict'])

    // 保存できたのに返事が届かなかった文は、読み直しで保存済みになる
    const lost = new MeetingNoteStore(server.send, makeStorage({ ken: { body: '書いた文と続き', base: '書いた文', version: 1 } }))
    const count = server.calls.length
    lost.receive(server.all())
    await settle()
    assert.deepEqual([lost.view('ken').status, server.calls.length], ['saved', count])
  }

  // 保存できたのに返事が届かないまま続きを書いたときも、自分の文とはぶつからない
  for (const rereads of [false, true]) {
    const server = makeServer(), storage = makeStorage()
    const store = new MeetingNoteStore(server.send, storage)
    server.lostAnswer = true
    store.edit('ken', '前半')
    await pass(1500)
    assert.deepEqual([store.view('ken').status, server.notes.get('ken').body], ['failed', '前半'])
    server.lostAnswer = false
    store.edit('ken', '前半と後半')
    if (rereads) store.receive(server.all())
    for (let i = 0; i < 3; i += 1) await pass(1500)
    assert.deepEqual([store.view('ken').status, server.notes.get('ken').body, server.notes.get('ken').version, storage.kept], ['saved', '前半と後半', 2, {}])
  }

  // サーバーが受け付けない文（長すぎる）は控えに残し、直せば保存する
  {
    const server = makeServer(), storage = makeStorage()
    server.limit = 5
    const store = new MeetingNoteStore(server.send, storage)
    store.edit('ken', '六文字の文章')
    await pass(1500)
    assert.deepEqual([store.view('ken').status, store.view('ken').refused, store.view('ken').error, storage.kept.ken.body], ['failed', true, '長すぎます', '六文字の文章'])
    store.receive([])
    assert.equal(server.calls.length, 1, 'ほかの人の更新が届くたびに、送り直さない')
    store.edit('ken', '短い文')
    assert.equal(store.view('ken').refused, false)
    await pass(1500)
    assert.deepEqual([store.view('ken').status, server.notes.get('ken').body], ['saved', '短い文'])
  }

  // 終わった定例でぶつかったら、聞かずに両方を残す
  {
    const server = makeServer()
    server.write('ken', '終わる前に書かれた文')
    const store = new MeetingNoteStore(server.send, makeStorage({ ken: { body: '届いていなかった文', base: '', version: 0 } }))
    store.receive(server.all(), true)
    await settle()
    assert.deepEqual([server.notes.get('ken').body, store.unsaved()], ['終わる前に書かれた文\n届いていなかった文', []])
  }

  // 待たずに保存し終える（終える前・画面を閉じるとき）
  {
    const server = makeServer()
    const store = new MeetingNoteStore(server.send, makeStorage())
    store.edit('ken', '書いてすぐ終える')
    store.edit('*', '全体のメモ')
    assert.deepEqual(await store.flush(), [])
    assert.deepEqual([...server.notes.values()].map((note) => note.body), ['書いてすぐ終える', '全体のメモ'])
    await pass(5000)
    assert.equal(server.calls.length, 2)
  }

  // 定例が終わったあとに、端末に残っていた文を送る
  {
    const servers = { ended: makeServer(), deleted: makeServer(), long: makeServer(), viewing: makeServer(), other: makeServer() }
    servers.ended.write('ken', '議題\n先に書かれた文')
    servers.long.limit = 3
    const kept = { getItem: (key) => kept[key] ?? null, setItem: (key, value) => { kept[key] = value }, removeItem: (key) => { delete kept[key] } }
    for (const name of ['getItem', 'setItem', 'removeItem']) Object.defineProperty(kept, name, { enumerable: false })
    const keep = (meeting, body, base = '', version = 0, user = 'me') => kept.setItem(`hakobi-meeting-note:${user}:${meeting}:ken`, JSON.stringify({ body, base, version }))
    keep('ended', '議題\n届いていなかった文', '議題', 0)
    keep('deleted', '消えた記録への文')
    keep('long', '長い文章')
    keep('viewing', '書いている途中の文')
    keep('other', 'ほかの人の文', '', 0, 'someone')
    let offline = true
    globalThis.window = {
      localStorage: kept,
      api: {
        meetingGet: async (id) => {
          if (offline || id === 'deleted') throw new Error('読めません')
          return { id, notes: servers[id].all() }
        },
        meetingList: async () => {
          if (offline) throw new Error('つながりません')
          return ['ended', 'long', 'viewing', 'other'].map((id) => ({ id }))
        },
        meetingSaveNote: async (id, { memberId, body, version }) => {
          if (id === 'deleted') throw Object.assign(new Error('この定例の記録は削除されています'), { status: 400 })
          return servers[id].send(memberId, body, version)
        }
      }
    }
    assert.equal(await sendLeftNotes('me', ['viewing', undefined]), null, 'つながらないあいだは、控えに残しておく')
    assert.equal(Object.keys(kept).length, 5)
    offline = false
    const lost = await sendLeftNotes('me', ['viewing', undefined])
    assert.equal(servers.ended.notes.get('ken').body, '議題\n先に書かれた文\n届いていなかった文')
    assert.deepEqual([lost.text, lost.reason], ['消えた記録への文\n\n長い文章', 'この定例の記録は削除されています・長すぎます'])
    assert.deepEqual([servers.viewing.calls.length, servers.other.calls.length], [0, 0], 'いま見ている定例と、ほかの人の分は送らない')
    assert.deepEqual(Object.keys(kept).map((key) => key.split(':').slice(1, 3).join(' ')), ['me deleted', 'me long', 'me viewing', 'someone other'], '入れられなかった文は、コピーするか捨てるまで残す')
    lost.forget()
    assert.deepEqual(Object.keys(kept).map((key) => key.split(':')[2]), ['viewing', 'other'])
    assert.equal(await sendLeftNotes('me', ['viewing']), null)
    const { previousMeetingMemo, readMeetingProgress, writeMeetingProgress } = load('meetingProgress')
    const key = 'report.meeting:me'
    const old = JSON.stringify({ index: 0, startedAt: 1, labels: { s: '佐藤' }, notes: { s: '議事録' }, createdTasks: { s: ['確認'] } })
    kept.setItem(key, old)
    assert.equal(previousMeetingMemo(key), '佐藤\n議事録\n・確認')
    assert.equal(readMeetingProgress(key, 86400000), null)
    writeMeetingProgress(key, createMeetingProgress('next', 86400000))
    assert.equal(readMeetingProgress(key, 86400001).meetingId, 'next')
    writeMeetingProgress(key, null)
    assert.equal(kept.getItem(key), old)
    assert.equal(previousMeetingMemo('report.meeting:other'), null)
    delete globalThis.window
  }

  // 2人の文をまとめる: どちらが書いた行も残し、同じ行は重ねない
  for (const [name, base, theirs, mine, expected] of [
    ['それぞれが続きを書いた', 'a\nb', 'a\nb\nx', 'a\nb\ny', 'a\nb\nx\ny'],
    ['まとめた文から、もう一度', 'a\nx\ny', 'a\nx\ny\nx2', 'a\nx\ny\ny2', 'a\nx\ny\nx2\ny2'],
    ['相手が続きを書き、自分は前の行を直した', 'a\nb', 'a\nb\nx', 'a2\nb', 'a2\nb\nx'],
    ['同じ行を直した', 'a\nb\nc', 'a\nb1\nc', 'a\nb2\nc', 'a\nb1\nb2\nc'],
    ['相手が消した行は、自分が消していなければ残す', 'a\nb', 'a', 'a\nb\ny', 'a\nb\ny'],
    ['同じ行を足した', 'a', 'a\n・部品', 'a\n・部品\n・納期', 'a\n・部品\n・納期'],
    ['最初から別々に書いた', '', '一', '二', '一\n二'],
    ['片方がもう片方を含む', '', '長い文の中に短い文', '短い文', '長い文の中に短い文'],
    ['自分だけが書いた', '', '', '自分だけ', '自分だけ']
  ]) assert.equal(mergeText(base, theirs, mine), expected, name)

  // 見ていたページと時間: 途中で始まった定例に入っても、入っていた定例がなくなっても、1人のページはそのまま
  const watching = goToPage(createMeetingProgress(null, 0), 'person', 'ito', 5000)
  assert.deepEqual(spentSecondsOf(watching, 60000), {}, '見ているだけのあいだは計らない')
  const joined = joinMeeting({ ...watching, targetMinutes: 5 }, 'm1', 60000)
  assert.deepEqual([joined.page, joined.memberId, joined.targetMinutes, spentSecondsOf(joined, 90000)], ['person', 'ito', 5, { ito: 30 }])
  const paused = pauseMeeting(goToPage(joined, 'person', 'sato', 90000), 100000)
  assert.deepEqual(spentSecondsOf(resumeMeeting(paused, 500000), 510000), { ito: 30, sato: 20 }, '閉じていた時間は入れない')
  const left = leaveMeeting(goToPage(joined, 'person', 'sato', 90000), 95000)
  assert.deepEqual([left.meetingId, left.page, left.memberId, left.targetMinutes, left.spentSeconds], [null, 'person', 'sato', 5, {}])
  assert.equal(leaveMeeting(goToPage(joined, 'end', undefined, 90000), 95000).page, 'start', 'なくなった定例の「まとめ」には残らない')
  console.log('meeting-notes: ok')
}

run().catch((error) => { console.error(error); process.exit(1) })
