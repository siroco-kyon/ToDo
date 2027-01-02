const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { webcrypto } = require('node:crypto')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const bundle = buildSync({ entryPoints: [path.join(root, 'web/lib/client.ts')], bundle: true, platform: 'node', format: 'cjs', write: false,
  alias: { '@renderer': path.join(root, 'src/renderer/src') } }).outputFiles[0].text

function createClient(fallbackSucceeds = true, fakeTimers = false, session = new Map()) {
  const events = { deniedWrites: 0, fallbackCalls: 0, removed: 0, requests: [], timers: new Map() }
  const sockets = []
  class WebSocket {
    static OPEN = 1
    static CONNECTING = 0
    constructor() { sockets.push(this) }
    close() { this.closed = true }
    message(data) { this.onmessage({ data: JSON.stringify(data) }) }
  }
  class HTMLElement {
    focus(options) { events.restoredFocus = options?.preventScroll }
    closest() { return null }
  }
  const module = { exports: {} }
  const context = vm.createContext({ module, exports: module.exports, require, console, crypto: webcrypto, URLSearchParams, URL, Blob, AbortController, WebSocket, location: { protocol: 'http:', host: 'localhost', pathname: '/', hash: '' },
    setTimeout: fakeTimers ? (callback, ms) => { const id = {}; events.timers.set(id, { callback: () => { events.timers.delete(id); callback() }, ms }); return id } : setTimeout,
    clearTimeout: fakeTimers ? (id) => events.timers.delete(id) : clearTimeout,
    navigator: { clipboard: { writeText: async () => { events.deniedWrites++; throw new Error('Write permission denied') } } },
    window: { isSecureContext: true, addEventListener() {}, location: { reload() {} }, localStorage: { removeItem() {} },
      sessionStorage: { getItem: (key) => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) } },
    HTMLElement,
    document: {
      activeElement: new HTMLElement(),
      createElement: () => ({ style: {}, click() { events.file = this.download }, focus() {}, select() {}, addEventListener: (type, listener) => { if (type === 'copy') events.copyListener = listener }, remove() { events.removed++ } }),
      body: { appendChild() {} },
      execCommand: (command) => { assert.equal(command, 'copy'); events.fallbackCalls++; if (fallbackSucceeds && !events.copyBlocked) events.copyListener?.({}); return fallbackSucceeds }
    },
    fetch: async (url, options) => {
      events.requests.push({ url, options })
      const response = events.respond ? await events.respond(url, options) : { status: 200, data: { markdown: '# 作業ログ\n確認しました' } }
      return { ok: response.status < 400, status: response.status, text: async () => JSON.stringify(response.data) }
    }
  })
  vm.runInContext("Date.now = () => Date.parse('2026-12-31T15:00:00Z')", context)
  vm.runInContext(bundle, context)
  return { sockets, bind: module.exports.bindSession, api: module.exports.api, fetchDesktopTaskSnapshot: module.exports.fetchDesktopTaskSnapshot, events, window: context.window, location: context.location }
}

async function main() {
  const client = createClient()
  const success = await client.api.markdownExport('clipboard')
  assert.equal(success.success, true)
  assert.equal(client.events.deniedWrites, 1)
  assert.equal(client.events.fallbackCalls, 1)
  assert.equal(client.events.removed, 1)
  assert.equal(client.events.restoredFocus, true)
  const file = createClient()
  assert.equal((await file.api.markdownExport('file')).success, true)
  assert.equal(file.events.file, 'worklog-2027-01-01.md')
  const blocked = createClient(false)
  const failure = await blocked.api.markdownExport('clipboard')
  assert.equal(failure.success, false, 'denial plus failed fallback must not announce a successful copy')
  assert.match(failure.message, /コピーできません/)
  assert.equal(blocked.events.removed, 1)
  assert.equal(blocked.events.restoredFocus, true)

  const realtime = createClient(true, true)
  const scopes = [], unread = []
  let expired = 0
  realtime.api.onDataChanged(scope => scopes.push(scope))
  realtime.api.onNotificationsChanged(count => unread.push(count))
  realtime.events.respond = () => ({ status: 200, data: { unread: 3 } })
  const bind = () => realtime.bind({ userId: 'a', expired: () => expired++ })
  const unbind = bind()
  const timer = ms => [...realtime.events.timers.values()].find(t => t.ms === ms)
  const [first] = realtime.sockets
  first.onopen()
  first.message({ type: 'hello', user: { id: 'a' } })
  assert.equal(timer(60000), undefined)
  first.message({ type: 'hello', user: { id: 'a' }, heartbeat: true })
  const old = timer(60000)
  first.message({ type: 'heartbeat' })
  assert.notEqual(timer(60000), old)
  timer(60000).callback()
  assert.equal(first.closed, true)
  timer(2000).callback()
  realtime.sockets[1].onopen()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(unread, [3])
  for (const scope of ['progress', 'user', 'category', 'subtask', 'plan']) assert.ok(scopes.includes(scope))
  realtime.sockets[1].onclose({ code: 4401 })
  assert.equal(expired, 1)
  unbind()
  bind()
  realtime.events.respond = () => ({ status: 401 })
  realtime.sockets.at(-1).onclose({ code: 1006 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(expired, 2)
  assert.equal(timer(2000), undefined)
  const snapshot = createClient()
  const controller = new AbortController()
  snapshot.events.respond = (url) => ({ status: 200, data: url === '/api/auth/me' ? { user: { id: 'user' } } : url === '/api/todos' ? [{ id: 'task' }] : { todo_id: 'task', start_time: '2026-10-09T00:00:00Z' } })
  const data = await snapshot.fetchDesktopTaskSnapshot(controller.signal)
  assert.equal(data.user.id, 'user')
  assert.equal(data.todos[0].id, 'task')
  assert.equal(data.running.todo_id, 'task')
  assert.equal(snapshot.events.requests.length, 3)
  assert.ok(snapshot.events.requests.every(({ options }) => options.signal === controller.signal && options.credentials === 'same-origin'))

  const anonymous = createClient()
  anonymous.events.respond = () => ({ status: 401, data: { error: 'ログインが必要です' } })
  assert.equal((await anonymous.fetchDesktopTaskSnapshot(controller.signal)).user, null)
  assert.equal(anonymous.events.requests.length, 1, 'never fetch task data after an expired login')
  assert.equal(await anonymous.api.authGetCurrentUser(), null, 'shared UI authentication still treats an expired login as anonymous')

  const boundedAuth = createClient(true, true)
  boundedAuth.events.respond = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const auth = boundedAuth.api.authGetCurrentUser()
  const rejection = assert.rejects(auth, /応答を確認できません/)
  const deadline = [...boundedAuth.events.timers.values()].find((timer) => timer.ms === 10000)
  assert.ok(deadline, 'draft recovery account checks require a deadline')
  deadline.callback()
  await rejection
  assert.equal(boundedAuth.events.requests[0].options.signal.aborted, true)
  assert.equal(boundedAuth.events.timers.size, 0)

  const cancelled = createClient()
  cancelled.events.respond = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const abort = new AbortController()
  const pending = cancelled.fetchDesktopTaskSnapshot(abort.signal)
  abort.abort()
  await assert.rejects(pending, /aborted/)
  // 通信の失敗は日本語で、原因と対処を伝える（英語の「Failed to fetch」をそのまま出さない）
  const offline = createClient()
  offline.events.respond = () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(offline.api.todoGetAll(), /サーバーに接続できませんでした/)
  // 応答のない書き込みは上限で打ち切り、保存されたかを確かめるよう伝える
  const hung = createClient(true, true)
  hung.events.respond = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const write = hung.api.todoCreate({ title: 'x' })
  const writeRejection = assert.rejects(write, /保存されたかを画面で確かめて/)
  const writeDeadline = [...hung.events.timers.values()].find((timer) => timer.ms === 30000)
  assert.ok(writeDeadline, 'writes have a default deadline')
  writeDeadline.callback()
  await writeRejection
  // 保存できたのに応答が途切れたら、同じ内容を送り直しても同じ番号にする（サーバーが1件と分かる）。送れたら新しい番号にする
  const stored = new Map()
  const resend = (lost) => {
    const client = createClient(true, false, stored)
    client.events.respond = () => { if (lost) throw new TypeError('Failed to fetch'); return { status: 200, data: {} } }
    client.bind({ userId: 'a', expired() {} })
    return client
  }
  const idOf = (client) => JSON.parse(client.events.requests.at(-1).options.body).requestId
  const sends = {
    note: (api, text) => api.progressNoteCreate('task', text),
    reply: (api, text) => api.progressNoteCommentCreate('note', text, null),
    resolve: (api, text) => api.discussionResolve('note', text),
    tweet: (api, text) => api.tweetCreate(text),
    tweetReply: (api, text) => api.tweetCreate(text, 'tweet'),
    todo: (api, text) => api.todoCreate({ title: text }),
    subtask: (api, text) => api.subtaskCreate('task', { title: text }),
    step: (api, text) => api.stepsEdit({ todo: 'task', sub: null, expected: '[]', action: { kind: 'add', titles: [text] } })
  }
  const used = new Set()
  for (const [name, send] of Object.entries(sends)) {
    const first = resend(true)
    await assert.rejects(send(first.api, '同じ文'))
    const id = idOf(first)
    assert.match(id, /^[a-f0-9]{32}$/, name)
    assert.ok(!used.has(id), `${name}: 送り先が違えば別の番号`)
    used.add(id)
    await assert.rejects(send(first.api, '書き直した文'))
    assert.notEqual(idOf(first), id, `${name}: 文が違えば別の番号`)
    const reloaded = resend(false)
    await send(reloaded.api, '同じ文')
    assert.equal(idOf(reloaded), id, `${name}: 読み直したあとも同じ番号で送り直す`)
    await send(reloaded.api, '同じ文')
    assert.notEqual(idOf(reloaded), id, `${name}: 送れたあとの同じ文は、もう1件として送る`)
  }
  const twice = resend(false)
  await Promise.all([twice.api.todoCreate({ title: '続けて同じ名前' }), twice.api.todoCreate({ title: '続けて同じ名前' })])
  assert.equal(new Set(twice.events.requests.filter(({ options }) => options.body).map(({ options }) => JSON.parse(options.body).requestId)).size, 2, '応答を待たずに同じ名前を足したら2件')
  const refused = resend(false)
  refused.events.respond = () => ({ status: 400, data: { error: '断りました' } })
  await assert.rejects(refused.api.tweetCreate('断られた文'), /断りました/)
  const refusedId = idOf(refused)
  await assert.rejects(refused.api.tweetCreate('断られた文'), /断りました/)
  assert.notEqual(idOf(refused), refusedId, 'サーバーが断った番号は使い続けない')
  // 別ウィンドウのガントは詳細を持たないので、新しいタブで開く。ふつうの画面では、その画面の中で開く
  const pages = createClient()
  const opened = [], navigated = []
  pages.window.open = (...args) => { opened.push(args) }
  pages.api.onNavigateTodo((id) => navigated.push(id))
  await pages.api.windowOpenTodo('task-1')
  assert.deepEqual([opened, navigated], [[], ['task-1']])
  pages.location.hash = '#gantt-only'
  await pages.api.windowOpenTodo('task-2')
  assert.deepEqual([opened, navigated], [[['/?view=detail&task=task-2', '_blank', 'noopener']], ['task-1']])
  console.log('Web client regressions passed: clipboard fallback, abortable desktop refresh and bounded draft recovery account checks, Japanese network errors and default write deadline')
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
