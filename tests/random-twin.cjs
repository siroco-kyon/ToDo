// 個人用（src/main）とサーバー版（server/src）に、同じでたらめな操作を同じ順で行い、結果・保存された行・集計を比べる。
// 画面が使う window.api の2つの実装をそのまま通す（個人用は preload + ipc、サーバー版は web/lib/client + ルート）。
// いつも同じ番号から始める。TWIN_SEED=番号 で別の並び、TWIN_RUNS=回数・TWIN_OPS=1回の操作数 で増やす。失敗したときは番号を出す
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')

if (process.env.TWIN_SIDE) worker().catch((error) => { process.stderr.write(`${error?.stack}\n`, () => process.exit(1)) })
else parent().catch((error) => { console.error(error); process.exit(1) })

// ─── 2つのプロセスを動かして1行ずつ比べる ───────────────────────
async function parent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-twin-'))
  const runs = Number(process.env.TWIN_RUNS) || 5
  const ops = Number(process.env.TWIN_OPS) || 400
  const first = Number(process.env.TWIN_SEED) || 1
  try {
    await bundle(dir)
    let total = 0
    for (let seed = first; seed < first + runs; seed++) {
      const line = await compare(dir, seed, ops)
      if (line !== null) {
        const [local, team] = await Promise.all(['local', 'team'].map((side) => show(dir, side, seed, ops, line)))
        throw new Error(`個人用とサーバー版の結果が違います。再現: TWIN_SEED=${seed} TWIN_RUNS=1 TWIN_OPS=${ops}\n` + describe(local, team))
      }
      total += ops
    }
    console.log(`Random twin passed: ${runs} runs, ${total} operations (TWIN_SEED=${first})`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function start(dir, side, seed, ops, line) {
  const data = fs.mkdtempSync(path.join(dir, `${side}-`))
  const executable = side === 'local' ? require('electron') : process.execPath
  const env = { ...process.env, TWIN_SIDE: side, TWIN_BUNDLE: path.join(dir, `${side}.cjs`), TWIN_SEED: String(seed), TWIN_OPS: String(ops), TWIN_SHOW: String(line), TWIN_SHOW_FILE: path.join(data, 'show.json'),
    TODO_DATA_DIR: data, TODO_ENV_FILE: path.join(dir, 'server.env') }
  if (process.platform !== 'win32') env.TZ = 'Asia/Tokyo'
  if (side === 'local') env.ELECTRON_RUN_AS_NODE = '1'
  return { child: spawn(executable, [__filename], { env, stdio: ['ignore', 'pipe', 'inherit'] }), file: env.TWIN_SHOW_FILE }
}

/** 初めて違った行の番号。同じなら null */
async function compare(dir, seed, ops) {
  const children = ['local', 'team'].map((side) => start(dir, side, seed, ops, '').child)
  const exits = children.map((child) => new Promise((resolve) => child.on('close', resolve)))
  const readers = children.map((child) => require('node:readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]())
  try {
    for (let index = 0; ; index++) {
      const [a, b] = await Promise.all(readers.map((reader) => reader.next()))
      if (a.value !== b.value) return index
      if (a.done) break
    }
    const codes = await Promise.all(exits)
    if (codes.some(Boolean)) throw new Error(`操作の途中で止まりました（TWIN_SEED=${seed}、終了コード ${codes}）`)
    return null
  } finally { for (const child of children) child.kill() }
}

/** 同じ操作をもう一度行い、違った行の中身を取り出す */
async function show(dir, side, seed, ops, line) {
  const { child, file } = start(dir, side, seed, ops, line)
  child.stdout.resume()
  await new Promise((resolve) => child.on('close', resolve))
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}

function describe(local, team) {
  const found = []
  const walk = (a, b, at) => {
    if (found.length >= 12 || JSON.stringify(a) === JSON.stringify(b)) return
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], `${at}.${key}`)
    } else found.push(`${at}\n  個人用:     ${JSON.stringify(a)?.slice(0, 600)}\n  サーバー版: ${JSON.stringify(b)?.slice(0, 600)}`)
  }
  walk(local, { ...team, recent: local.recent }, '')
  return [`直前の操作:\n${(local.recent ?? []).join('\n')}`, ...found].join('\n')
}

// ─── 両側をまとめる ───────────────────────────────────────
async function bundle(dir) {
  const { build } = require('esbuild')
  fs.writeFileSync(path.join(dir, 'server.env'), '')
  const native = (base) => ({ name: 'native', setup(b) {
    b.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: path.join(root, base, 'better-sqlite3'), external: true }))
  } })
  const stub = (name, filter, contents) => ({ name, setup(b) {
    b.onResolve({ filter }, () => ({ path: name, namespace: name }))
    b.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  } })
  const common = { platform: 'node', format: 'cjs', bundle: true, logLevel: 'error' }
  const preview = `export { buildPreview } from ${JSON.stringify(path.join(root, 'src/renderer/src/lib/ganttPreview.ts'))}\n`
  await build({ ...common, outfile: path.join(dir, 'local.cjs'),
    stdin: { resolveDir: root, loader: 'ts', contents: preview + `
      import './src/preload/index.ts'
      import { registerIpcHandlers } from './src/main/ipc'
      import { initDb, getDb } from './src/main/db'
      import { generateDailyMarkdown } from './src/main/markdown'
      export const start = async () => {
        initDb(); registerIpcHandlers({} as any, () => {}, () => {}, () => {}, () => {})
        return { api: (globalThis as any).twinApi, db: getDb(), markdown: async () => generateDailyMarkdown() }
      }` },
    plugins: [native('node_modules'),
      stub('config', /^\.\/config$/, `exports.getDataDir = exports.getDefaultDataDir = () => process.env.TODO_DATA_DIR; exports.isFirstLaunch = () => false; exports.setDataDir = () => {}`),
      stub('electron', /^electron$/, `
        const handlers = new Map(), sent = (channel, scope) => { if (channel === 'data:changed') globalThis.twinScopes.push(scope) }
        class Notification { on() {} show() {} }
        module.exports = { Notification, app: {}, dialog: {}, clipboard: {}, globalShortcut: {}, nativeImage: {},
          BrowserWindow: { getAllWindows: () => [{ webContents: { send: sent } }] },
          contextBridge: { exposeInMainWorld: (_name, api) => { globalThis.twinApi = api } },
          ipcMain: { handle: (channel, run) => handlers.set(channel, run) },
          ipcRenderer: { on() {}, invoke: async (channel, ...args) => {
            try { return structuredClone(await handlers.get(channel)({}, ...structuredClone(args))) }
            catch (error) { throw new Error("Error invoking remote method '" + channel + "': " + error) }
          } } }`)] })
  await build({ ...common, outfile: path.join(dir, 'team.cjs'), alias: { '@renderer': path.join(root, 'src/renderer/src') },
    define: { __dirname: JSON.stringify(path.join(root, 'server/src')) },
    stdin: { resolveDir: path.join(root, 'server/src'), loader: 'ts', contents: preview + `
      import http from 'http'
      import express from 'express'
      import cookieParser from 'cookie-parser'
      import { initDb, getDb } from './db/connection'
      import { attachUser } from './auth'
      import { dataRouter } from './routes/data'
      import { runReminders } from './db/notifications'
      import { resetRecurringSubTasks } from './db/subtasks'
      import { broadcastDataChanged } from './realtime'
      import { toLocalDateKey } from './shared/recurring-period'
      import { api } from '../../web/lib/client'
      export const start = async () => {
        initDb()
        const db = getDb(), now = new Date().toISOString()
        db.prepare("INSERT INTO Users (id,username,display_name,password_hash,role,color,created_at,updated_at) VALUES ('local','me','自分','x','admin','#6366f1',?,?)").run(now, now)
        db.prepare("INSERT INTO Sessions (token,user_id,created_at,expires_at) VALUES ('twin','local',?,'2099-01-01T00:00:00.000Z')").run(now)
        const app = express()
        app.use(express.json({ limit: '2mb' })); app.use(cookieParser()); app.use(attachUser); app.use('/api', dataRouter)
        const server = http.createServer(app)
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), { port } = server.address() as any
        ;(globalThis as any).fetch = (url: string, init: any) => new Promise((resolve, reject) => {
          const body = init?.body === undefined ? undefined : Buffer.from(init.body)
          const req = http.request({ host: '127.0.0.1', port, agent, path: url, method: init?.method ?? 'GET',
            headers: { ...init?.headers, cookie: 'todo_session=twin', ...(body && { 'content-length': body.length }) } }, (res) => {
            const parts: Buffer[] = []
            res.on('data', (part) => parts.push(part))
            res.on('end', () => resolve({ status: res.statusCode, ok: res.statusCode! < 300, text: async () => Buffer.concat(parts).toString() }))
          })
          req.on('error', reject); req.end(body)
        })
        // server/src/index.ts の1分ごとの点検と同じ
        let lastDayKey = toLocalDateKey(new Date())
        setInterval(() => {
          if (runReminders().length) broadcastDataChanged('todo')
          const dayKey = toLocalDateKey(new Date())
          if (dayKey !== lastDayKey) { lastDayKey = dayKey; resetRecurringSubTasks(); broadcastDataChanged('subtask') }
        }, 60000)
        return { api, db, markdown: async () => (await (await (globalThis as any).fetch('/api/markdown')).text().then(JSON.parse)).markdown }
      }` },
    plugins: [native('server/node_modules'),
      stub('realtime', /\/realtime$/, `exports.broadcastDataChanged = (scope) => globalThis.twinScopes.push(scope); exports.sendNotificationChanged = () => {}`)] })
}

// ─── 片側で操作を続ける ─────────────────────────────────────
async function worker() {
  const team = process.env.TWIN_SIDE === 'team'
  console.log = console.error = () => {} // 標準出力は比べる行だけにする
  const ops = Number(process.env.TWIN_OPS), showLine = process.env.TWIN_SHOW === '' ? -1 : Number(process.env.TWIN_SHOW)
  let state = Number(process.env.TWIN_SEED) | 0
  const random = () => { // mulberry32
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n) => Math.floor(random() * n)
  const chance = (p) => random() < p
  const pick = (list) => list[int(list.length)]
  const between = (from, to) => from + int(to - from + 1)

  const mixed = chance(0.3) // 担当なしのタスクも混ぜる回

  // 時計と番号は両側で同じように進める。番号は作った順に大きくなる
  const RealDate = Date
  let clock = RealDate.parse('2026-01-05T00:00:00Z') + int(700 * 86400) * 1000
  class FakeDate extends RealDate { constructor(...args) { args.length ? super(...args) : super(clock) } static now() { return clock } }
  globalThis.Date = FakeDate
  const crypto = require('node:crypto')
  let ids = 0
  crypto.randomUUID = () => `${(++ids).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: crypto.randomUUID })
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, value: (bytes) => { bytes.fill(0); ids++; for (let i = 0; i < 4; i++) bytes[i] = (ids >>> (24 - 8 * i)) & 255; return bytes } })
  const ticks = []
  const realInterval = globalThis.setInterval
  globalThis.setInterval = (run, ms, ...rest) => { if (ms === 60000) { ticks.push(run); return { unref() {} } } return realInterval(run, ms, ...rest) }
  globalThis.twinScopes = []
  const stored = new Map()
  globalThis.window = { addEventListener() {}, sessionStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) } }
  globalThis.location = { pathname: '/', host: '' }
  const { start: open, buildPreview } = require(process.env.TWIN_BUNDLE)
  const { api: target, db, markdown } = await open()
  // 呼んだ順と中身を、失敗したときに見せる
  const api = new Proxy(target, { get: (_target, name) => async (...args) => {
    if (!READS[name]) recent[recent.length - 1] += `\n    ${name}(${JSON.stringify(args).slice(1, -1).slice(0, 700)})`
    const value = await target[name](...args)
    // 中身のない返事は、サーバー版では { ok: true } になる
    return value && Object.keys(value).join() === 'ok' ? undefined : value
  } })

  // ── 出力。利用者の欄を除き、番号は出てきた順の名前にする ──
  const PERSON = /^(user_id|user_name|author_name|author_color|assignee_id|assignee_name|assignee_color|created_by|personal_owner_id|personal_owner_deleted|co_assignees|coAssignees|assigneeId|assigneeName|assigneeColor|parent_(co_)?assignee.*|actor_key|display_name|responder|reactors|who)$/
  const labels = new Map()
  const clean = (value) => {
    if (Array.isArray(value)) return value.map((item) => clean(item))
    if (value && typeof value === 'object') {
      const out = {}
      for (const name of Object.keys(value).sort()) {
        if (PERSON.test(name) || value[name] === undefined || (mixed && name === 'next_ready')) continue
        // 個人用の計測中は1行だけの表なので、その番号（1）が付く
        if (name === 'id' && value.id === 1) continue
        // 相談を解決した日時は SQLite が本物の時計で入れるので、あるかどうかだけを比べる
        out[name] = name === 'resolved_at' ? value[name] !== null : clean(value[name])
      }
      return out
    }
    return value
  }
  let line = 0
  const recent = []
  const emit = (name, value) => {
    const text = JSON.stringify(clean(value ?? null)).replace(/(?:report-)?(?:[0-9a-f]{8}-0000-4000-8000-0{12}|[0-9a-f]{8}0{24})/g, (id) => {
      const key = id.replace('report-', '').slice(0, 8)
      if (!labels.has(key)) labels.set(key, `#${labels.size + 1}`)
      return labels.get(key)
    })
    if (showLine < 0) process.stdout.write(crypto.createHash('md5').update(name + text).digest('hex') + '\n')
    else if (line === showLine) { fs.writeFileSync(process.env.TWIN_SHOW_FILE, JSON.stringify({ name, value: JSON.parse(text), recent })); process.exit(0) }
    line++
  }

  // ── 材料 ──
  const sql = (text, ...params) => db.prepare(text).all(...params)
  const day = (offset) => { const date = new Date(clock + offset * 86400000); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
  const date = () => chance(0.15) ? null : chance(0.01) ? pick(['', '2026-02-30', '1999-01-01', day(3) + 'T09:00']) : day(between(-20, 25))
  const WORDS = ['資料作成', '点検', 'サーバー更新', '定例', 'ﾊﾞｯｸｱｯﾌﾟ確認', 'Zabbix', '棚卸し', '見積もり', 'A/B 比較', '💡案']
  const title = () => chance(0.01) ? pick(['', '  ']) : pick(WORDS) + (chance(0.5) ? int(30) : '')
  const text = () => chance(0.02) ? '  ' : pick(WORDS) + pick(['を進めた', ' 完了\n次へ', ' @自分 お願いします', 'で困っている', ' 予定どおり'])
  // サーバー版の「自分だけ」は持ち主の欄で持つ
  const personal = (item) => ({ ...item, is_personal: item.is_personal ?? Number(item.personal_owner_id !== null) })
  const todo = (where = '1') => { const found = pick(sql(`SELECT * FROM Todos WHERE ${where} ORDER BY rowid`)); return found && personal(found) }
  const live = () => todo(chance(0.97) ? "status <> 'archived'" : '1')
  const sub = (where = '1') => pick(sql(`SELECT * FROM SubTasks WHERE ${where} ORDER BY rowid`))
  const row = (table) => pick(sql(`SELECT * FROM ${table} ORDER BY rowid`))
  const category = () => chance(0.3) ? null : row('Categories')?.id ?? null
  const shuffle = (list) => list.map((item) => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item)
  const recurrence = () => pick([null, null, 'daily', 'weekly', 'monthly', 'yearly'])
  const rule = (kind) => chance(0.02) ? 'nth:9:9' : chance(0.4) ? null : kind === 'weekly' ? `weeks:${between(2, 8)}:${int(7)}` : kind === 'monthly' ? pick([`nth:${pick([1, 2, 3, 4, 'last'])}:${int(7)}`, 'last-workday']) : null
  const time = () => chance(0.2) ? null : `${String(int(24)).padStart(2, '0')}:${pick(['00', '15', '30', '45'])}`
  const progress = () => chance(0.05) ? pick([-5, 120, 33.4]) : pick([0, 10, 50, 75, 90, 100])
  const status = () => pick(['not_started', 'active', 'on_hold', 'done'])
  // サーバー版では自分を担当にする。「次は…」は自分の担当だけに出るので、担当なしも混ぜる回では比べない
  const assigned = () => { const mine = !mixed || chance(0.5); return team ? { assignee_id: mine ? 'local' : null } : {} }
  const maybe = (p, patch) => chance(p) ? patch() : {}
  const undos = [], batches = [], logUndos = [], deletedCategories = [], deletedSubs = [], stamps = []
  const keep = (list, value) => { if (value) { list.push(value); if (list.length > 12) list.shift() } }
  const recall = (list) => pick(list.slice(-pick([1, 1, 3, 12])))
  const expectedOf = (current, patch) => {
    if (!chance(0.3)) return {}
    const expected_values = {}
    for (const field of Object.keys(patch)) if (field in current && field !== 'assignee_id') expected_values[field] = chance(0.05) ? '違う値' : current[field]
    return { expected_values }
  }
  const decision = async (id) => chance(0.3) ? { stepDecision: { expected: JSON.stringify(await api.stepsGet(id)), finish: chance(0.6) } } : {}
  const scheduled = (result) => { keep(undos, result?.gantt_undo_id); return result }

  async function changeTodo() {
    const current = live()
    if (!current) return
    const { id } = current
    const patch = await pick([
      () => ({ status: status(), ...maybe(0.3, () => ({ stop_note: pick(['', 'メモ']) })) }), () => ({ status: status() }), () => ({ progress: progress() }),
      async () => ({ status: 'done', ...await decision(id), ...maybe(0.2, () => ({ restore_completed_at: recall(stamps) ?? null })) }),
      () => ({ status: 'on_hold', ...maybe(0.5, () => ({ restore_on_hold_since: recall(stamps) ?? null })) }),
      () => ({ start_date: date(), due_date: date() }), () => ({ due_date: date() }), () => ({ start_date: date() }),
      () => ({ start_date: date(), due_date: date() }), () => ({ title: title() }), () => ({ memo: text() }), () => ({ description: text() }),
      () => ({ category_id: category() }), () => ({ priority: between(1, 5) }),
      () => { const kind = recurrence(); return { recurrence: kind, ...maybe(0.7, () => ({ recurrence_rule: rule(kind) })), recurrence_copy_subtasks: int(2), recurrence_skip_weekends: int(2), recurrence_skip_holidays: int(2) } },
      () => ({ recurrence_rule: rule(current.recurrence) }),
      () => ({ list_mode: int(2), ...maybe(0.3, () => ({ due_date: null })) }), () => ({ is_personal: Number(!mixed && chance(0.3)) }),
      () => chance(0.3) ? { status: 'archived' } : { title: title(), memo: text(), priority: between(1, 5), due_date: date(), status: status() },
      () => ({ status: status(), undo_schedule: recall(undos) })
    ])()
    return scheduled(await api.todoUpdate(id, { ...patch, ...expectedOf(current, patch) }))
  }
  async function dragTodo() {
    const current = live()
    if (!current) return
    const [todos, edges, children] = await Promise.all([api.todoGetAll(), api.todoDependencyGetAll(), api.subtaskGetAll()])
    const from = day(between(-15, 20))
    const plan = buildPreview(todos, edges, children, { targetId: current.id, mode: pick(['move', 'resizeStart', 'resizeEnd']), previewStartDate: from, previewEndDate: pick([from, day(between(-5, 30))]) })
    if (plan) return scheduled(await api.todoUpdate(current.id, plan.update))
  }
  async function editSteps() {
    const existing = chance(0.6) && row('WorkSteps')
    const owner = existing ? { id: existing.todo_id } : live()
    if (!owner) return
    const all = await api.stepsGet(owner.id)
    const children = sql('SELECT * FROM SubTasks WHERE todo_id = ? ORDER BY rowid', owner.id)
    const child = existing ? existing.subtask_id : chance(0.5) ? pick(children)?.id ?? null : null
    const mine = all.filter((item) => item.subtask_id === child)
    const id = pick(mine)?.id
    const action = id === undefined && chance(0.8) ? { kind: chance(0.7) ? 'add' : 'demote', titles: [title(), title()], title: children.find((item) => item.id === child)?.title ?? '' } : pick([
      () => ({ kind: 'add', titles: Array.from({ length: between(1, 3) }, title) }), () => ({ kind: 'add', titles: [title()] }),
      () => ({ kind: 'auto', enabled: chance(0.7) }), () => ({ kind: 'finish', includeChildren: chance(0.5) }),
      () => ({ kind: 'demote', title: children.find((item) => item.id === child)?.title ?? '' }),
      () => ({ kind: 'check', id, done: chance(0.7) }), () => ({ kind: 'check', id, done: true }), () => ({ kind: 'pin', id, date: pick([null, day(0)]) }),
      () => ({ kind: 'rename', id, title: title() }), () => ({ kind: 'move', id, target: pick([null, pick(children)?.id ?? null]) }),
      () => ({ kind: 'order', id, to: pick(mine)?.id ?? '' }), () => ({ kind: pick(['remove', 'promote']), id })
    ])()
    return api.stepsEdit({ todo: owner.id, sub: child, expected: chance(0.03) ? '[]' : JSON.stringify(all), action })
  }
  async function batch() {
    const ids = shuffle(sql(chance(0.9) ? "SELECT id FROM Todos WHERE status <> 'archived' ORDER BY rowid" : 'SELECT id FROM Todos ORDER BY rowid').map((item) => item.id)).slice(0, between(1, 6))
    const request = { ids, ...pick([() => ({ kind: 'shift', days: pick([-7, -1, 1, 3, 10]), business: chance(0.5) }), () => ({ kind: 'shift', days: between(-3, 5), business: chance(0.5) }), () => ({ kind: 'category', value: category() })])(), ...maybe(0.3, () => ({ reason: pick(['', '都合により']) })) }
    const preview = await api.batchTodos(request)
    emit('まとめて変更の予告', { ...preview, signature: '' })
    if (chance(0.2)) return
    const result = await api.batchTodos({ ...request, expected: preview.signature })
    keep(batches, result.undo_id)
    return { ...result, signature: '' }
  }
  async function editWorkLog() {
    const log = row('WorkLogs')
    if (!log) return
    const expected = { id: log.id, start_time: log.start_time, end_time: log.end_time, edit_version: chance(0.03) ? 'x' : log.edit_version }
    const minute = (iso, spread) => new Date(Math.floor(Date.parse(iso) / 60000 + between(-spread, spread)) * 60000).toISOString()
    const spread = pick([0, 2, 30])
    const change = chance(0.25) ? { kind: 'delete', expected }
      : { kind: 'edit', expected, start: minute(log.start_time, spread), end: minute(log.end_time, spread), ...maybe(0.4, () => ({ todoId: live()?.id })) }
    const result = await api.worklogChange(change)
    keep(logUndos, result.token)
    return result
  }

  const OPS = {
    カテゴリを作る: [2, () => api.categoryCreate(pick(WORDS) + int(4), '#123456', chance(0.3))],
    カテゴリを変える: [2, () => { const current = row('Categories'); if (!current) return; const patch = pick([{ name: pick(WORDS) + int(4) }, { color: '#abcdef' }, { description: text() }]); return api.categoryUpdate(current.id, { ...patch, ...expectedOf(current, patch) }) }],
    カテゴリを消す: [1, () => { const id = row('Categories')?.id; if (!id) return; keep(deletedCategories, id); return api.categoryDelete(id) }],
    カテゴリを戻す: [1, () => { const id = recall(deletedCategories); return id && api.categoryRestore(id) }],
    カテゴリの並べ替え: [0.5, () => api.categoryReorder(shuffle(sql('SELECT id FROM Categories ORDER BY rowid').map((item) => item.id)))],
    タスクを作る: [9, () => { const kind = recurrence(); return api.todoCreate({ title: title(), ...assigned(), description: pick(['', text()]), memo: pick(['', text()]), category_id: category(), start_date: date(), due_date: date(),
      ...maybe(0.4, () => ({ status: status() })), ...maybe(0.3, () => ({ progress: progress() })), ...maybe(0.5, () => ({ priority: between(1, 5) })),
      ...maybe(0.3, () => ({ recurrence: kind, recurrence_rule: rule(kind), recurrence_copy_subtasks: int(2), recurrence_skip_weekends: int(2), recurrence_skip_holidays: int(2) })),
      ...maybe(0.2, () => ({ list_mode: 1 })), ...maybe(0.05, () => ({ is_personal: Number(!mixed) })) }) }],
    前の版で集計から外したタスク: [0.3, () => { const id = live()?.id; if (id) db.prepare('UPDATE Todos SET legacy_excluded = 1 WHERE id = ?').run(id) }],
    タスクを変える: [26, changeTodo],
    バーを動かす: [5, dragTodo],
    アーカイブ: [3, () => { const id = live()?.id; return id && api.todoArchive(id) }],
    アーカイブから戻す: [2, () => { const current = todo(chance(0.95) ? "status = 'archived'" : '1'); return current && api.todoUnarchive(current.id, pick([undefined, 'not_started', 'active', 'on_hold', ...(current.completed_at ? ['done'] : [])])) }],
    タスクを消す: [1.5, () => { const id = todo()?.id; return id && api.todoDelete(id) }],
    タスクの並べ替え: [0.5, () => api.todoReorder(shuffle(sql('SELECT id FROM Todos ORDER BY rowid').map((item) => item.id)))],
    依存関係を足す: [3, () => { const from = live()?.id, to = live()?.id; return from && api.todoDependencyCreate(from, to, pick([0, 0, 1, 3, -2, 99])) }],
    依存関係を変える: [1, () => { const id = row('TodoDependencies')?.id; return id && api.todoDependencyUpdate(id, between(0, 5)) }],
    依存関係を外す: [1, () => { const id = row('TodoDependencies')?.id; return id && api.todoDependencyDelete(id) }],
    ガントで変える: [5, async () => {
      const edge = row('TodoDependencies'), from = live()?.id, to = live()?.id
      if (!from) return
      const action = edge && chance(0.5) ? chance(0.5) ? { kind: 'lag', id: edge.id, previous: chance(0.05) ? 9 : edge.lag_days, lag: between(0, 6) } : { kind: 'remove', id: edge.id, previous: edge.lag_days } : { kind: 'create', from, to, lag: between(0, 3) }
      const undo = await api.ganttChange(action); keep(undos, undo); return undo
    }],
    日程を元に戻す: [5, () => { const id = recall(undos); return id && api.ganttChange({ kind: 'undo', id }) }],
    まとめて変更: [4, batch],
    まとめて変更を戻す: [2, async () => { const undo = recall(batches); return undo && api.batchTodos({ undo }) }],
    手順を変える: [10, editSteps],
    サブタスクを作る: [8, () => { const target = live(); if (!target) return; const kind = recurrence(); return api.subtaskCreate(target.id, { title: title() || 'x', start_date: date(), due_date: date(), ...maybe(0.3, () => ({ progress: progress() })), ...maybe(0.3, () => ({ status: status() })), ...maybe(0.2, () => ({ description: text() })),
      ...maybe(target.list_mode ? 0.8 : 0.1, () => ({ recurrence: kind, recurrence_workdays: int(2), recurrence_day: pick([null, 0, 3, 15, 31, 415]) })), ...maybe(0.1, () => ({ expected_list_personal: chance(0.3) })) }) }],
    サブタスクを変える: [16, async () => {
      const current = sub(chance(0.5) ? 'recurrence IS NOT NULL' : '1') ?? sub()
      if (!current) return
      const patch = await pick([() => ({ done: chance(0.7) }), () => ({ done: true }), () => ({ progress: progress() }), () => ({ status: status() }), async () => ({ done: true, ...await decision(current.todo_id) }),
        () => ({ start_date: date(), due_date: date() }), () => ({ due_date: date() }), () => ({ title: title() || 'x', description: text() }), () => ({ status: 'done', ...maybe(0.5, () => ({ restore_completed_at: recall(stamps) ?? null })) }),
        () => ({ recurrence: recurrence(), ...maybe(0.5, () => ({ recurrence_workdays: int(2) })), ...maybe(0.5, () => ({ recurrence_day: pick([null, 0, 3, 15, 31, 415]) })) }), () => ({ recurrence_day: pick([null, 1, 5, 30, 1231]) }),
        () => ({ gantt_move: true, start_date: date(), due_date: date() })])()
      return scheduled(await api.subtaskUpdate(current.id, { ...patch, ...expectedOf({ ...current, done: Boolean(current.done) }, patch) }))
    }],
    サブタスクを消す: [2, () => { const id = sub()?.id; if (!id) return; keep(deletedSubs, id); return api.subtaskDelete(id) }],
    サブタスクを戻す: [1.5, () => { const id = recall(deletedSubs); return id && api.subtaskRestore(id) }],
    サブタスクの並べ替え: [1, () => { const owner = sub()?.todo_id; return owner && api.subtaskReorder(owner, shuffle(sql('SELECT id FROM SubTasks WHERE todo_id = ? ORDER BY rowid', owner).map((item) => item.id)).slice(chance(0.05) ? 1 : 0)) }],
    計測を始める: [7, () => { const id = live()?.id; return id && api.timerStart(id) }],
    計測を止める: [4, () => api.timerStop(pick([undefined, '', text()]))],
    作業ログを直す: [5, editWorkLog],
    作業ログを戻す: [3, () => { const token = recall(logUndos); return token && api.worklogChange({ kind: 'undo', token }) }],
    予定に足す: [4, () => { const id = live()?.id; return id && api.dailyPlanAdd(day(between(0, 1)), id, chance(0.3) ? undefined : { ...maybe(0.5, () => ({ allowDuplicate: true })), ...maybe(0.7, () => ({ scheduled_start: time() })), ...maybe(0.5, () => ({ estimated_minutes: pick([null, 0, 7, 30, 2000]) })), ...maybe(0.4, () => ({ lane: between(-1, 9) })) }) }],
    予定を変える: [3, () => { const id = row('DailyPlanItems')?.id; return id && api.dailyPlanUpdate(id, pick([{ scheduled_start: time() }, { estimated_minutes: pick([null, 15, 90]) }, { lane: between(0, 3), scheduled_start: time() }])) }],
    予定をずらす: [1.5, () => { const id = row('DailyPlanItems')?.id; return id && api.dailyPlanShift(id, pick([-30, 15, 600])) }],
    予定をまとめて動かす: [1.5, () => { const plan = row('DailyPlanItems')?.plan_date; return plan && api.dailyPlanMove(plan, sql('SELECT * FROM DailyPlanItems WHERE plan_date = ? AND scheduled_start IS NOT NULL ORDER BY rowid', plan).slice(0, 3).map((item) => ({ id: item.id, from: chance(0.03) ? '00:07' : item.scheduled_start, to: time() ?? '09:00' }))) }],
    予定を外す: [1, () => { const id = row('DailyPlanItems')?.id; return id && api.dailyPlanDelete(id) }],
    予定の並べ替え: [1, () => { const plan = row('DailyPlanItems')?.plan_date; return plan && api.dailyPlanReorder(plan, shuffle(sql('SELECT id FROM DailyPlanItems WHERE plan_date = ? ORDER BY rowid', plan).map((item) => item.id))) }],
    進捗ログを書く: [6, () => { const id = live()?.id; return id && api.progressNoteCreate(id, text(), chance(0.3) ? { needsDiscussion: chance(0.8) } : undefined) }],
    進捗ログを直す: [1.5, () => { const id = row('ProgressNotes')?.id; return id && api.progressNoteUpdate(id, text()) }],
    進捗ログを消す: [0.7, () => { const id = row('ProgressNotes')?.id; return id && api.progressNoteDelete(id) }],
    返信する: [4, () => { const parent = chance(0.5) ? row('ProgressNoteComments') : null, id = parent?.note_id ?? row('ProgressNotes')?.id; return id && api.progressNoteCommentCreate(id, text(), parent?.id) }],
    返信を直す: [1, () => { const id = row('ProgressNoteComments')?.id; return id && api.progressNoteCommentUpdate(id, text()) }],
    返信を消す: [0.7, () => { const id = row('ProgressNoteComments')?.id; return id && api.progressNoteCommentDelete(id) }],
    いいね: [2, () => { const id = row('ProgressNotes')?.id; return id && api.progressNoteReactionToggle(id, pick(['👍', '🎉', ' '])) }],
    返信にいいね: [1.5, () => { const id = row('ProgressNoteComments')?.id; return id && api.progressNoteCommentReactionToggle(id, pick(['👍', '🎉'])) }],
    要相談: [1.5, () => { const id = row('ProgressNotes')?.id; return id && api.progressNoteSetNeedsDiscussion(id, chance(0.5)) }],
    相談に答える: [1.5, () => { const id = pick(sql(`SELECT id FROM ProgressNotes WHERE needs_discussion = 1 OR ${Number(chance(0.1))} ORDER BY rowid`))?.id; return id && api.discussionResolve(id, text()) }],
    つぶやく: [3, () => api.tweetCreate(text(), chance(0.5) ? row('Tweets')?.id : undefined)],
    つぶやきを直す: [1, () => { const id = row('Tweets')?.id; return id && api.tweetUpdate(id, text()) }],
    つぶやきを消す: [0.5, () => { const id = row('Tweets')?.id; return id && api.tweetDelete(id) }],
    つぶやきにいいね: [1, () => { const id = row('Tweets')?.id; return id && api.tweetReactionToggle(id, pick(['👍', '🎉'])) }],
    進捗ログに移す: [1, () => { const id = row('Tweets')?.id, to = live()?.id; return id && to && api.tweetMoveToNote(id, to) }],
    つぶやきに移す: [1, () => { const id = row('ProgressNotes')?.id; return id && api.progressNoteMoveToTweet(id) }],
    休業日: [1, () => { const id = chance(0.4) ? row('CompanyDays')?.id : undefined, from = day(between(-10, 40)); return chance(0.2) && id ? api.companyDayDelete(id) : api.companyDaySave({ ...(id && { id }), kind: pick(['closed', 'event']), name: pick(['年末年始', '監査', '']), start_date: from, end_date: pick([null, from, day(between(0, 45))]) }) }],
    知らせる日時: [1, () => { const id = live()?.id; return id && api.todoReminderSet(id, chance(0.2) ? null : new Date(clock + between(-2, 72) * 3600000).toISOString()) }],
    設定: [0.5, () => chance(0.5) ? api.settingsSet('mdHeaderTpl', pick(['# {{date}}', '日報 {{date}} {{x}}'])) : api.settingsSet(pick(['workHours', 'themeMode', 'mdEntryTpl']), pick(['a', '{{start}}-{{end}} {{note}}']))],
    時計の点検: [3, () => { for (const tick of ticks) tick() }]
  }
  const names = Object.keys(OPS), sum = names.reduce((total, name) => total + OPS[name][0], 0)
  const choose = () => { let at = random() * sum; return names.find((name) => (at -= OPS[name][0]) < 0) ?? names[0] }

  // 断る理由の文は、両側で言い方が違うものだけをそろえる
  const SAME_REASON = [[/^処理に失敗しました|^選んだカテゴリ|^入力した内容では|^サーバーのデータを/, 'データベースが断った'], [/依存関係があるため、自分だけに変更できません$/, '自分だけに変更できない'],
    [/^日程または依存関係が変更されたため元に戻せません|^(依存関係の対象)?タスクが見つかりません$|^依存関係が見つかりません$|^依存関係が変更されました/, '見つからない・変わった']]
  const reason = ({ message }) => SAME_REASON.find(([pattern]) => pattern.test(message))?.[1] ?? message

  // ── 読み出し ──
  const TABLES = ['Categories', 'Todos', 'TodoDependencies', 'SubTasks', 'SubTaskChecks', 'WorkSteps', 'StepAuto', 'StepPins', 'WorkLogs', 'DailyPlanItems', 'TodoChangeLogs', 'SubTaskChangeLogs',
    'ProgressNotes', 'ProgressNoteComments', 'ProgressNoteReactions', 'ProgressCommentReactions', 'DiscussionState', 'Tweets', 'TweetReactions', 'CompanyDays', 'TodoReminders']
  const dump = async () => {
    await api.subtaskGetAll() // 前の周期のチェックを戻すのは、次に読んだとき。先に読んでそろえる
    for (const table of TABLES) emit(`表 ${table}`, sql(`SELECT * FROM ${table} ORDER BY ${table === 'StepPins' ? 'item' : 'rowid'}`).map((item) => table === 'Todos' ? personal(item) : item))
  }
  const range = () => { const from = day(-pick([0, 1, 6, 30, 90])); return [from, chance(0.8) ? day(0) : day(-3)] }
  const READS = {
    categoryGetAll: () => [], todoGetAll: () => [], todoDependencyGetAll: () => [], stepsGet: () => [live()?.id], subtaskGetByTodo: () => [live()?.id], subtaskGetAll: () => [], subtaskGetForCalendar: () => [], timerGetRunning: () => [],
    worklogGetByTodo: () => [live()?.id], worklogGetAll: () => [], worklogGetByDate: () => [day(-int(3))], worklogGetSummary: () => [pick([1, 7, 30])],
    overviewGetData: () => [pick([undefined, {}, { includePrivate: false }])], dailyPlanGetByDate: () => [day(int(2))], progressNoteGetByTodo: () => [live()?.id], progressNoteGetByDate: () => [day(-int(2))], progressNoteGetByRange: range, progressNoteGetTimeline: range,
    progressNoteGetLastActivity: () => [], progressNoteGetOpenDiscussions: () => [], todoChangeGetByRange: range, todoChangeGetByTodo: () => [live()?.id, pick([undefined, { limit: 5, offset: 3 }])], subtaskCheckSummaryGetByRange: range,
    tweetGetTimeline: range, tweetGet: () => [row('Tweets')?.id], recordSearch: () => [pick(['定例', 'zabbix 困', 'バックアップ', 'x', '自分 お願い']), { limit: pick([3, 30]), hidePersonal: chance(0.5) }], companyDayList: () => [], todoReminderGet: () => [live()?.id],
    settingsGet: () => [pick(['mdHeaderTpl', 'workHours', 'ない設定'])],
    progressDigestGet: () => { const [from, to] = range(); return [{ from, to, ...pick([{}, { includePrivate: false }, { personalTaskScope: 'own' }]) }] }
  }
  // サーバー版の「要相談」には、自分だけのタスクの分を出さない（チームの定例で使うため）
  const hidden = team ? '' : db.prepare('SELECT 1 FROM Todos WHERE id = ? AND (is_personal = 1 OR legacy_excluded = 1)')
  const shared = (name, value) => name === 'progressNoteGetOpenDiscussions' && hidden ? value.filter((note) => !hidden.get(note.todo_id)) : value
  const read = async (name) => {
    const args = READS[name]()
    if (args.length && args[0] === undefined && name !== 'overviewGetData') return
    try { emit(`${name}(${JSON.stringify(args)})`.replace(/(?:report-)?[0-9a-f-]{32,}/g, '番号'), shared(name, await api[name](...args))) } catch (error) { emit(`${name} 失敗`, reason(error)) }
  }

  const calm = pick([0.5, 0.8, 0.95]), often = pick([1, 4, 15]), full = pick([20, 50])
  for (let index = 0; index < ops; index++) {
    // ふだんは数秒〜数十分、ときどき日・週をまたぐ
    clock += chance(calm) ? between(1, 900000) : chance(0.7) ? between(1, 10 * 3600000) : chance(0.85) ? between(1, 3) * 86400000 : between(4, 40) * 86400000
    const name = choose()
    const at = new Date().toISOString()
    globalThis.twinScopes.length = 0
    if (recent.push(`${index} ${at} ${name}`) > 15) recent.shift()
    let result
    try { result = { ok: await OPS[name][1]() } } catch (error) { if (/^(Type|Reference)Error$/.test(error.name)) throw error; result = { error: reason(error) } }
    recent[recent.length - 1] += `\n    → ${JSON.stringify(result).slice(0, 200)}`
    stamps.push(at); if (stamps.length > 12) stamps.shift()
    // 「あとで知らせる」を画面に伝える道は違う（サーバー版は通知の件数で伝える）
    const scopes = name === '知らせる日時' || name === '時計の点検' || (name === 'サブタスクを戻す' && !result.ok) ? [] : [...new Set(globalThis.twinScopes)].sort()
    emit(name, { result, scopes, state })
    if (index % often === 0 || index === ops - 1) await dump()
    if (index % full === full - 1 || index === ops - 1) { for (const method of Object.keys(READS)) await read(method); emit('markdown', await markdown()) }
    else if (chance(0.5)) await read(pick(Object.keys(READS)))
  }
  process.stdout.write('', () => process.exit(0))
}
