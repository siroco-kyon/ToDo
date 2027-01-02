import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import test from 'node:test'
import express, { type NextFunction, type Response as Reply } from 'express'
import cookieParser from 'cookie-parser'
import type Database from 'better-sqlite3'
import { WebSocket } from 'ws'

// でたらめな操作を、本物の HTTP と WebSocket で4人から続けて送り、1件ごとに DB の前後を比べる。
// 落ちたら、種と、失敗が残るまで減らした操作の並びを出す。
//   RANDOM_SEED=12 で1つの種だけ、RANDOM_SEEDS=50 RANDOM_STEPS=600 で多く、
//   RANDOM_IGNORE='正規表現' で分かっているものを飛ばす、RANDOM_STATS=1 で操作ごとの件数、RANDOM_SHRINK=0 で減らさない
const FIRST_SEED = Number(process.env.RANDOM_SEED ?? 1)
const SEEDS = Number(process.env.RANDOM_SEEDS ?? (process.env.RANDOM_SEED ? 1 : 6))
const STEPS = Number(process.env.RANDOM_STEPS ?? 250)
const SHRINK = process.env.RANDOM_SHRINK !== '0'
const IGNORE = process.env.RANDOM_IGNORE ? new RegExp(process.env.RANDOM_IGNORE) : null
/** この操作の数ごとに、全員の画面が読む内容を確かめる */
const READ_EVERY = Number(process.env.RANDOM_READ_EVERY ?? 20)

process.env.TZ ??= 'Asia/Tokyo'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
type Name = 'aoi' | 'ken' | 'rina' | 'boss'
const NAMES: Name[] = ['aoi', 'ken', 'rina', 'boss']
const DISPLAY: Record<Name, string> = { aoi: '葵', ken: '健', rina: '里奈', boss: '管理' }

// ─── 時計・番号・乱数（同じ種なら同じ結果にする） ─────────────────────────────
const RealDate = Date
const DAY = 86400000
let clock = 0
class TestDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(clock)
    else super(...(args as [number]))
  }
  static override now(): number { return clock }
}

/** 番号は操作ごとに決める。ほかの操作を抜いても、残りの操作の番号は変わらない */
let uuidScope = ''
let uuidCount = 0
let readCount = 0
function seededUuid(): `${string}-${string}-${string}-${string}-${string}` {
  const hex = crypto.createHash('sha1').update(`${uuidScope}:${uuidCount++}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

class Random {
  constructor(private state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(from: number, to: number): number { return from + Math.floor(this.next() * (to - from + 1)) }
  chance(p: number): boolean { return this.next() < p }
  pick<T>(list: readonly T[]): T | undefined { return list[Math.floor(this.next() * list.length)] }
  some<T>(list: readonly T[], p: number): T[] { return list.filter(() => this.chance(p)) }
  shuffle<T>(list: readonly T[]): T[] {
    const copy = [...list]
    for (let i = copy.length - 1; i > 0; i--) { const j = this.int(0, i); [copy[i], copy[j]] = [copy[j], copy[i]] }
    return copy
  }
  hex32(): string { return Array.from({ length: 32 }, () => this.int(0, 15).toString(16)).join('') }
}

const dateKey = (time: number): string => {
  const date = new RealDate(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const today = (): string => dateKey(clock)
const keyTime = (key: string): number => Date.parse(`${key.slice(0, 10)}T00:00:00Z`)
const plusDays = (key: string, days: number): string => new RealDate(keyTime(key) + days * DAY).toISOString().slice(0, 10)
const localMidnight = (daysAgo = 0): string => {
  const date = new RealDate(clock)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - daysAgo)
  return date.toISOString()
}

// ─── DB の写し ────────────────────────────────────────────────────────────────
const TABLES: Record<string, string> = {
  Users: 'id', Categories: 'id', Todos: 'id', SubTasks: 'id', TodoDependencies: 'id', TodoCoAssignees: 'todo_id,user_id',
  WorkLogs: 'id', RunningState: 'user_id', DailyPlanItems: 'id', TodoChangeLogs: 'id', SubTaskChangeLogs: 'id', SubTaskChecks: 'id',
  ProgressNotes: 'id', ProgressNoteComments: 'id', ProgressNoteReactions: 'id', ProgressCommentReactions: 'id', DiscussionState: 'note',
  Tweets: 'id', TweetReactions: 'tweet_id,actor_key,emoji', Notifications: 'id', TodoSubscriptions: 'user_id,todo_id', TodoReminders: 'todo_id,user_id',
  NotificationPreferences: 'user_id,type', Meetings: 'id', MeetingNotes: 'meeting_id,member_id', MeetingTodos: 'meeting_id,todo_id', CompanyDays: 'id',
  WorkSteps: 'id', StepPins: 'item,actor', StepAuto: 'sub', Settings: 'key', UserSettings: 'user_id,key', DesktopRequests: 'user_id,request_id'
}
type Snapshot = Record<string, Map<string, Row>>
interface Change { table: string; key: string; before?: Row; after?: Row; cols: string[] }

/** 書いた表だけを読み直せるよう、どの表に書いたかを一時トリガーで控える */
function watchTables(db: Database.Database): () => Snapshot {
  db.exec('CREATE TEMP TABLE Touched (name TEXT)')
  for (const table of Object.keys(TABLES)) for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TEMP TRIGGER touched_${table}_${event} AFTER ${event} ON main.${table} BEGIN INSERT INTO Touched VALUES ('${table}'); END`)
  }
  const touched = db.prepare('SELECT DISTINCT name FROM Touched').pluck(), clear = db.prepare('DELETE FROM Touched')
  const readers = Object.fromEntries(Object.keys(TABLES).map((table) => [table, db.prepare(`SELECT * FROM ${table}`)]))
  const read = (table: string): Map<string, Row> => {
    const keys = TABLES[table].split(',')
    return new Map((readers[table].all() as Row[]).map((row) => [keys.length === 1 ? String(row[keys[0]]) : keys.map((name) => row[name]).join('|'), row]))
  }
  let snap: Snapshot = Object.fromEntries(Object.keys(TABLES).map((table) => [table, read(table)]))
  return () => {
    const names = touched.all() as string[]
    if (!names.length) return snap
    clear.run()
    snap = { ...snap, ...Object.fromEntries(names.map((table) => [table, read(table)])) }
    return snap
  }
}

function diff(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = []
  for (const table of Object.keys(TABLES)) {
    if (before[table] === after[table]) continue
    for (const [key, row] of after[table]) {
      const old = before[table].get(key)
      if (!old) { changes.push({ table, key, after: row, cols: [] }); continue }
      let cols: string[] | undefined
      for (const name in row) if (row[name] !== old[name]) (cols ??= []).push(name)
      if (cols) changes.push({ table, key, before: old, after: row, cols })
    }
    for (const [key, row] of before[table]) if (!after[table].has(key)) changes.push({ table, key, before: row, cols: [] })
  }
  return changes
}

const all = (snap: Snapshot, table: string): Row[] => [...snap[table].values()]
const finished = (todo: Row): boolean => todo.status === 'done' || todo.status === 'archived'
const firstDay = (row: Row): string | null => {
  const [start, due] = [row.start_date?.slice(0, 10) ?? null, row.due_date?.slice(0, 10) ?? null]
  return start && due && due < start ? due : start ?? due
}
const lastDay = (row: Row): string | null => [row.start_date, row.due_date].filter(Boolean).map((key: string) => key.slice(0, 10)).sort().pop() ?? null

// ─── 操作 ─────────────────────────────────────────────────────────────────────
interface Draft {
  method: 'POST' | 'PUT' | 'DELETE'
  path: string
  body?: Row
  /** 「元に戻す」なら、戻す操作の番号 */
  undoOf?: number
}
interface Op extends Draft {
  id: number
  kind: string
  who: Name
  at: number
  /** 同じ番号の操作は、同時に届いたものとして続けて処理する */
  group: number
  /** わざと間違えた内容。断られ方の文は問わない */
  invalid?: boolean
}
interface Check { check: true; id: number; at: number }
type Entry = Op | Check

interface Outcome { status: number; body: unknown }
interface Problem { rule: string; detail: string }
class Broken extends Error {
  constructor(readonly problems: Problem[], readonly at: number) { super(problems.slice(0, 3).map((p) => `${p.rule}: ${p.detail}`).join('\n') + (problems.length > 3 ? `\nほか${problems.length - 3}件` : '')) }
}

/** 「PUT /todos/:id」のような形にする */
function routeOf({ method, path: route }: Draft): string {
  const words = route.split('?')[0].split('/').filter(Boolean)
  const fixed = new Set(['restore', 'reorder', 'archive', 'unarchive', 'change', 'subtasks', 'subscription', 'reminder', 'progress-notes', 'comments', 'reactions',
    'responder', 'discussion', 'move', 'shift', 'note', 'todos', 'finish', 'read', 'read-all', 'start', 'stop', 'cut', 'timer', 'quick-progress'])
  return `${method} /${words.map((word, i) => i === 0 || fixed.has(word) ? word : ':id').join('/')}`
}
const idIn = (route: string): string => route.split('/').filter(Boolean)[1] ?? ''

/** 取り消しで、元のとおりに戻ったかを比べるための控え */
interface Undoable { op: Op; before: Snapshot; after: Snapshot }

// 画面が読むものと、読み直すきっかけ（web の各画面の onDataChanged と同じ）
const weekAgo = (): string => dateKey(clock - 6 * DAY)
const monthAgo = (): string => dateKey(clock - 29 * DAY)
const RESOURCES: Record<string, { scopes: string[]; url: () => string }> = {
  categories: { scopes: ['category'], url: () => '/categories' },
  todos: { scopes: ['todo', 'category', 'user'], url: () => '/todos' },
  subtasks: { scopes: ['subtask', 'user'], url: () => '/subtasks' },
  calendar: { scopes: ['subtask', 'todo', 'category', 'user'], url: () => '/subtasks/calendar' },
  dependencies: { scopes: ['todo'], url: () => '/dependencies' },
  steps: { scopes: ['subtask', 'todo'], url: () => '/steps' },
  running: { scopes: ['todo'], url: () => '/timer/running' },
  plan: { scopes: ['plan', 'todo'], url: () => `/plan?date=${today()}` },
  worklogs: { scopes: ['todo'], url: () => '/worklogs/summary?days=14' },
  timeline: { scopes: ['progress', 'todo', 'category'], url: () => `/progress-notes/activity-timeline?from=${monthAgo()}&to=${today()}` },
  tweets: { scopes: ['progress'], url: () => `/tweets?from=${monthAgo()}&to=${today()}` },
  discussions: { scopes: ['progress', 'todo'], url: () => '/progress-notes/discussions' },
  activity: { scopes: ['progress', 'todo'], url: () => '/progress-notes/last-activity' },
  changes: { scopes: ['progress', 'todo'], url: () => `/todo-changes?from=${weekAgo()}&to=${today()}` },
  checks: { scopes: ['progress', 'todo', 'subtask'], url: () => `/subtask-checks/summary?from=${weekAgo()}&to=${today()}` },
  // 終え忘れた定例は、様子を読んだときに閉じられるので、一覧より先に読む
  meeting: { scopes: ['meeting', 'todo'], url: () => '/meetings/overview' },
  meetings: { scopes: ['meeting', 'todo'], url: () => '/meetings' },
  companyDays: { scopes: ['calendar'], url: () => '/company-days' },
  team: { scopes: ['todo', 'subtask', 'plan', 'progress', 'category', 'user'], url: () => '/team' },
  overview: { scopes: ['todo', 'subtask', 'plan', 'progress', 'category', 'user'], url: () => '/overview' },
  digest: { scopes: ['todo', 'user', 'progress', 'subtask', 'category'], url: () => `/progress-digest?from=${weekAgo()}&to=${today()}` },
  ownDigest: { scopes: ['todo', 'user', 'progress', 'subtask', 'category'], url: () => `/progress-digest?from=${weekAgo()}&to=${today()}&personalTaskScope=own` },
  notifications: { scopes: ['notification'], url: () => '/notifications' }
}
/** 時間がたつだけで変わる欄は比べない */
const MOVING = new Set(['elapsed_seconds', 'today_minutes', 'todayMinutes', 'weekMinutes'])
const still = (value: unknown): string => JSON.stringify(value, (key, item: unknown) => MOVING.has(key) ? undefined : item)

class Client {
  inbox: Row[] = []
  socket!: WebSocket
  private cache = new Map<string, { value: unknown; dirty: boolean }>()
  /** すぐ押せる「元に戻す」 */
  undos: Array<{ kind: string; draft: Draft }> = []
  constructor(readonly name: Name, readonly id: string, readonly token: string, private base: string, private cookie: string, private agent: http.Agent) {}

  send(method: string, route: string, body?: unknown, step?: number): Promise<Outcome> {
    const data = body === undefined ? undefined : JSON.stringify(body)
    return new Promise((resolve, reject) => {
      const request = http.request(`${this.base}${route}`, {
        method, agent: this.agent,
        headers: { Cookie: `${this.cookie}=${this.token}`, 'X-Hakobi-User': this.id, ...(data && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }), ...(step !== undefined && { 'X-Step': String(step) }) }
      }, (reply) => {
        let text = ''
        reply.setEncoding('utf8').on('data', (part: string) => { text += part }).on('end', () => resolve({ status: reply.statusCode!, body: text ? JSON.parse(text) : undefined })).on('error', reject)
      })
      request.on('error', reject).end(data)
    })
  }

  /** ここまでに送られた知らせが、全部届くまで待つ */
  async settle(): Promise<void> {
    this.socket.ping()
    await once(this.socket, 'pong')
  }

  /** 届いた知らせを見て、読み直すものに印を付ける */
  deliver(): void {
    for (const message of this.inbox.splice(0)) {
      const scope = message.type === 'notification:changed' ? 'notification' : message.scope
      for (const [name, entry] of this.cache) if (RESOURCES[name].scopes.includes(scope)) entry.dirty = true
    }
  }

  forget(): void { for (const entry of this.cache.values()) entry.dirty = true }

  async load(name: string): Promise<void> {
    const entry = this.cache.get(name)
    if (entry && !entry.dirty) return
    uuidScope = `read:${readCount++}`
    uuidCount = 0
    const { status, body } = await this.send('GET', RESOURCES[name].url())
    assert.equal(status, 200, `${RESOURCES[name].url()} ${JSON.stringify(body)}`)
    this.cache.set(name, { value: body, dirty: false })
  }

  rows(name: string): Row[] { return (this.cache.get(name)?.value ?? []) as Row[] }
  value(name: string): Row | null { return (this.cache.get(name)?.value ?? null) as Row | null }
  known(name: string): { value: unknown; dirty: boolean } | undefined { return this.cache.get(name) }
}

// ─── 操作を作る ───────────────────────────────────────────────────────────────
type Maker = (c: Client, g: Random, w: Words) => Draft | undefined
interface Kind { weight: number; needs: string[]; make: Maker }

/** ほかの人に見えてはいけない文を見つけられるよう、書く文には1つずつ違う番号を入れる */
class Words {
  private count = 0
  readonly mori: string
  /** これより多くなったら、消すほうを増やす */
  most = 26
  constructor(private ids: Record<Name | 'mori', string>) { this.mori = ids.mori }
  text(g: Random, mentions = false): string {
    const name = mentions && g.chance(0.35) ? g.pick(['@葵 ', '＠健さん ', '@里奈へ ', '@管理 ', '@葵@健 ', '@だれか ']) : ''
    return `${name}${g.pick(['配線', '台帳', '試験', '手順書', '見積もり'])}〔${++this.count}〕${g.chance(0.1) ? '\n2行目' : ''}`
  }
  title(g: Random): string { return this.text(g).replace('\n', ' ') }
  user(g: Random): string | null { return g.chance(0.15) ? null : g.pick(Object.values(this.ids))! }
}
const TOKEN = /〔\d+〕/g

const put = (route: string, body: Row): Draft => ({ method: 'PUT', path: route, body })
const post = (route: string, body: Row = {}): Draft => ({ method: 'POST', path: route, body })
const del = (route: string): Draft => ({ method: 'DELETE', path: route })

const live = (c: Client): Row[] => c.rows('todos').filter((todo) => todo.status !== 'archived' && (!todo.is_personal || todo.personal_owner_id === c.id))
const shared = (c: Client): Row[] => live(c).filter((todo) => !todo.is_personal)
const someDay = (g: Random): string => plusDays(today(), g.int(-12, 18))
const somePeriod = (g: Random): Row => {
  const start = someDay(g)
  const row = { start_date: start, due_date: plusDays(start, g.int(0, 6)) }
  return g.chance(0.15) ? { ...row, start_date: null } : g.chance(0.12) ? { ...row, due_date: null } : row
}
const recurrenceOf = (g: Random): Row => {
  const recurrence = g.pick(['daily', 'weekly', 'monthly', 'yearly'])!
  const rule = recurrence === 'weekly' ? `weeks:${g.int(2, 4)}:${g.int(0, 6)}` : recurrence === 'monthly' ? g.pick([`nth:${g.int(1, 4)}:${g.int(0, 6)}`, 'nth:last:5', 'last-workday'])! : null
  return { recurrence, recurrence_rule: rule && g.chance(0.5) ? rule : null,
    recurrence_copy_subtasks: g.int(0, 1), recurrence_skip_weekends: g.int(0, 1), recurrence_skip_holidays: g.int(0, 1) }
}
/** 画面と同じく、編集を始めたときの値を付ける */
const guarded = (g: Random, row: Row, data: Row, p = 0.7): Row => !g.chance(p) ? data : {
  ...data, expected_values: Object.fromEntries(Object.keys(data).map((field) => [field, field === 'co_assignee_ids' ? (row.co_assignees ?? []).map((user: Row) => user.user_id) : row[field] ?? null]))
}
const stepRows = (c: Client, todo: string): Row[] => c.rows('steps').filter((step) => step.todo_id === todo)
/** 完了にするとき、残ったチェック項目があれば画面は必ずどうするかを聞く */
const withSteps = (c: Client, g: Random, todo: string, sub: string | null, data: Row): Row => {
  const rows = stepRows(c, todo)
  return rows.some((step) => (!sub || step.subtask_id === sub) && !step.done) ? { ...data, stepDecision: { expected: JSON.stringify(rows), finish: g.chance(0.5) } } : data
}
const childrenOf = (c: Client, todo: string): Row[] => c.rows('subtasks').filter((sub) => sub.todo_id === todo)
const mySub = (c: Client, g: Random): { todo: Row; sub: Row } | undefined => {
  const todos = new Map(live(c).map((todo) => [todo.id, todo]))
  const sub = g.pick(c.rows('subtasks').filter((row) => todos.has(row.todo_id)))
  return sub && { sub, todo: todos.get(sub.todo_id)! }
}
const flatten = (comments: Row[]): Row[] => comments.flatMap((comment) => [comment, ...flatten(comment.replies)])
const openNotes = (c: Client): Row[] => {
  const mine = new Set(live(c).map((todo) => todo.id))
  return c.rows('timeline').filter((note) => mine.has(note.todo_id))
}

let scheduleTools: typeof import('../src/shared/schedule-impact')

/** ガントのバーを動かす（ganttPreview.ts の buildPreview と同じ） */
function drag(c: Client, g: Random, todo: Row): Row {
  const todos = new Map(c.rows('todos').map((row) => [row.id as string, row]))
  const mode = g.pick(['move', 'move', 'start', 'end'])!
  const days = g.int(-6, 8) || 1
  const from = todo.start_date ?? todo.due_date, to = todo.due_date ?? todo.start_date
  let start = mode === 'end' ? from : plusDays(from, days)
  let due = mode === 'start' ? to : plusDays(to, days)
  if (start > due) { if (mode === 'start') start = due; else due = start }
  const edit = {
    start_date: mode !== 'start' && !todo.start_date ? null : start,
    due_date: mode !== 'end' && !todo.due_date ? null : due, move: mode === 'move'
  }
  const latest = (id: string): string | null => childrenOf(c, id).map((sub) => sub.due_date?.slice(0, 10)).filter(Boolean).sort().pop() ?? null
  type Impact = typeof scheduleTools.scheduleImpact
  const impact = scheduleTools.scheduleImpact(todo.id, c.rows('dependencies') as Parameters<Impact>[1], (id) => todos.get(id) as ReturnType<Parameters<Impact>[2]>,
    latest, (id) => childrenOf(c, id) as ReturnType<Parameters<Impact>[4]>, edit)
  return { start_date: edit.start_date, due_date: edit.due_date, gantt_schedule: { move: edit.move, expected: scheduleTools.scheduleSignature(impact) },
    expected_values: { start_date: todo.start_date, due_date: todo.due_date } }
}

function stepAction(c: Client, g: Random, todo: Row, w: Words): { sub: string | null; action: Row } | undefined {
  const children = childrenOf(c, todo.id)
  const sub = g.chance(0.5) ? g.pick(children)?.id ?? null : null
  const rows = stepRows(c, todo.id).filter((step) => step.subtask_id === sub)
  const id = g.pick(rows)?.id
  const kind = id === undefined ? (sub && g.chance(0.2) ? 'demote' : 'add') : g.pick(['add', 'check', 'check', 'check', 'pin', 'rename', 'move', 'order', 'remove', 'promote', 'finish', 'auto', 'auto'])!
  const action: Row = { kind, id }
  if (kind === 'add') action.titles = Array.from({ length: g.int(1, 3) }, () => w.title(g))
  if (kind === 'check') action.done = !rows.find((step) => step.id === id)!.done
  if (kind === 'pin') action.date = g.chance(0.7) ? today() : null
  if (kind === 'rename') action.title = w.title(g)
  if (kind === 'move') action.target = g.pick([null, ...children.map((row) => row.id)])
  if (kind === 'order') action.to = g.pick(rows)!.id
  if (kind === 'finish') action.includeChildren = g.chance(0.5)
  if (kind === 'auto') action.enabled = g.chance(0.8)
  if (kind === 'demote') action.title = children.find((row) => row.id === sub)!.title
  return { sub, action }
}

const KINDS: Record<string, Kind> = {
  'todo.create': { weight: 9, needs: ['categories', 'todos'], make: (c, g, w) => {
    const full = live(c).length > w.most
    const body: Row = { title: w.title(g), priority: g.int(1, 5), requestId: g.hex32(), category_id: g.chance(0.6) ? g.pick(c.rows('categories'))?.id ?? null : null }
    if (full && g.chance(0.7)) return del(`/todos/${g.pick(live(c))!.id}`)
    if (g.chance(0.5)) body.description = w.text(g)
    if (g.chance(0.3)) body.memo = w.text(g)
    if (g.chance(0.65)) Object.assign(body, somePeriod(g))
    if (g.chance(0.25)) body.is_personal = 1
    else {
      if (g.chance(0.7)) body.assignee_id = w.user(g)
      if (g.chance(0.2)) body.co_assignee_ids = [w.user(g), w.user(g)].filter(Boolean)
    }
    if (g.chance(0.18)) body.list_mode = 1
    else if (g.chance(0.25)) Object.assign(body, recurrenceOf(g))
    if (g.chance(0.25)) body.status = g.pick(['active', 'on_hold', 'done'])
    return post('/todos', body)
  } },
  'todo.text': { weight: 7, needs: ['todos'], make: (c, g, w) => {
    const todo = g.pick(live(c))
    return todo && put(`/todos/${todo.id}`, guarded(g, todo, g.pick<Row>([{ title: w.title(g) }, { memo: w.text(g) }, { memo: w.text(g) }, { description: w.text(g) }, { priority: g.int(1, 5) }])!))
  } },
  'todo.people': { weight: 6, needs: ['todos'], make: (c, g, w) => {
    const todo = g.pick(shared(c))
    return todo && put(`/todos/${todo.id}`, guarded(g, todo, g.chance(0.65) ? { assignee_id: w.user(g) } : { co_assignee_ids: [w.user(g), w.user(g)].filter(Boolean) }))
  } },
  'todo.category': { weight: 3, needs: ['todos', 'categories'], make: (c, g) => {
    const todo = g.pick(live(c))
    return todo && put(`/todos/${todo.id}`, guarded(g, todo, { category_id: g.pick([null, ...c.rows('categories').map((row) => row.id)]) }))
  } },
  'todo.status': { weight: 13, needs: ['todos', 'steps', 'running'], make: (c, g, w) => {
    const todo = g.pick(live(c))
    const status = g.pick(['not_started', 'active', 'on_hold', 'done', 'done', 'done'])!
    if (!todo) return
    const data = withSteps(c, g, todo.id, null, { status })
    if (status !== 'done') delete data.stepDecision
    if (['done', 'on_hold'].includes(status) && c.value('running')?.todo_id === todo.id && g.chance(0.5)) data.stop_note = w.text(g)
    return put(`/todos/${todo.id}`, data)
  } },
  'todo.progress': { weight: 7, needs: ['todos', 'steps'], make: (c, g) => {
    const todo = g.pick(live(c))
    if (!todo) return
    const progress = g.pick([0, 10, 50, 80, 99, 100])!
    const data = guarded(g, todo, { progress })
    return put(`/todos/${todo.id}`, progress === 100 ? withSteps(c, g, todo.id, null, data) : data)
  } },
  'todo.dates': { weight: 8, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c))
    if (!todo) return
    const { start_date: start, due_date: due } = somePeriod(g)
    const data = g.pick<Row>([{ start_date: start, due_date: due }, { start_date: todo.due_date && start > todo.due_date ? todo.due_date : start }, { due_date: todo.start_date && due < todo.start_date ? todo.start_date : due }, { due_date: null }, { start_date: null, due_date: null }])!
    return put(`/todos/${todo.id}`, guarded(g, todo, data))
  } },
  'todo.drag': { weight: 10, needs: ['todos', 'dependencies', 'subtasks'], make: (c, g) => {
    const todo = g.pick(live(c).filter((row) => !row.list_mode && (row.start_date || row.due_date)))
    // 読み直しの途中で、つながる相手がまだ手元にないときは、画面でも動かせない
    try { return todo && put(`/todos/${todo.id}`, drag(c, g, todo)) } catch { return undefined }
  } },
  'todo.recurrence': { weight: 3, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c))
    return todo && put(`/todos/${todo.id}`, guarded(g, todo, g.chance(0.8) ? recurrenceOf(g) : { recurrence: null }))
  } },
  'todo.list': { weight: 3, needs: ['todos', 'steps'], make: (c, g) => {
    const todo = g.pick(live(c).filter((row) => row.list_mode || !stepRows(c, row.id).length))
    return todo && put(`/todos/${todo.id}`, { list_mode: todo.list_mode ? 0 : 1, ...(g.chance(0.3) ? { due_date: null } : {}) })
  } },
  'todo.personal': { weight: 4, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c).filter((row) => row.is_personal || row.created_by === c.id))
    return todo && put(`/todos/${todo.id}`, guarded(g, todo, { is_personal: todo.is_personal ? 0 : 1 }))
  } },
  'todo.form': { weight: 4, needs: ['todos', 'steps', 'categories'], make: (c, g, w) => {
    // 詳細の「保存」。変えた欄をまとめて送る
    const todo = g.pick(live(c))
    if (!todo) return
    const data: Row = {}
    if (g.chance(0.5)) data.title = w.title(g)
    if (g.chance(0.5)) Object.assign(data, somePeriod(g))
    if (g.chance(0.4)) data.status = g.pick(['not_started', 'active', 'on_hold', 'done'])
    if (g.chance(0.3)) data.progress = g.pick([0, 30, 100])
    if (g.chance(0.3)) data.category_id = g.pick(c.rows('categories'))?.id ?? null
    if (g.chance(0.2)) Object.assign(data, recurrenceOf(g))
    if (!todo.is_personal && g.chance(0.3)) data.assignee_id = w.user(g)
    if (!Object.keys(data).length) return
    const body = guarded(g, todo, data, 0.9)
    return put(`/todos/${todo.id}`, data.status === 'done' || data.progress === 100 ? withSteps(c, g, todo.id, null, body) : body)
  } },
  'todo.archive': { weight: 4, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c))
    return todo && post(`/todos/${todo.id}/archive`)
  } },
  'todo.unarchive': { weight: 4, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(c.rows('todos').filter((row) => row.status === 'archived' && (!row.is_personal || row.personal_owner_id === c.id)))
    return todo && post(`/todos/${todo.id}/unarchive`)
  } },
  'todo.delete': { weight: 2, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(c.rows('todos').filter((row) => (row.status === 'archived' || g.chance(0.1)) && (!row.is_personal || row.personal_owner_id === c.id)))
    return todo && del(`/todos/${todo.id}`)
  } },
  'todo.reorder': { weight: 1, needs: ['todos'], make: (c, g) => post('/todos/reorder', { orderedIds: g.shuffle(live(c).map((todo) => todo.id)) }) },
  'gantt.change': { weight: 10, needs: ['todos', 'dependencies'], make: (c, g) => {
    const edge = g.pick(c.rows('dependencies'))
    if (edge && g.chance(0.5)) {
      return post('/gantt/change', g.chance(0.5) ? { kind: 'lag', id: edge.id, previous: edge.lag_days, lag: g.int(0, 5) } : { kind: 'remove', id: edge.id, previous: edge.lag_days })
    }
    const [from, to] = g.shuffle(shared(c))
    return to && post('/gantt/change', { kind: 'create', from: from.id, to: to.id, lag: g.int(0, 3) })
  } },
  'dependency': { weight: 5, needs: ['todos', 'dependencies'], make: (c, g) => {
    const edge = g.pick(c.rows('dependencies'))
    if (edge && g.chance(0.4)) return g.chance(0.5) ? put(`/dependencies/${edge.id}`, { lagDays: g.int(0, 5) }) : del(`/dependencies/${edge.id}`)
    const [from, to] = g.shuffle(shared(c))
    return to && post('/dependencies', { predecessorTodoId: from.id, successorTodoId: to.id, lagDays: g.int(0, 3) })
  } },
  'batch': { weight: 4, needs: ['todos', 'categories'], make: (c, g, w) => {
    const ids = g.shuffle(shared(c)).slice(0, g.int(g.chance(0.05) ? 0 : 1, 6)).map((todo) => todo.id)
    return post('/batch-todos', { ids, ...g.pick<Row>([{ kind: 'shift', days: g.int(-7, 9), business: g.chance(0.5) }, { kind: 'shift', days: g.int(1, 5), business: false },
      { kind: 'assign', value: w.user(g) }, { kind: 'category', value: g.pick(c.rows('categories'))?.id ?? null }])!, ...(g.chance(0.3) ? { reason: w.title(g) } : {}) })
  } },
  'sub.create': { weight: 8, needs: ['todos', 'subtasks'], make: (c, g, w) => {
    const todo = g.pick(live(c))
    if (!todo || childrenOf(c, todo.id).length > 6) return
    const body: Row = { title: w.title(g), requestId: g.hex32() }
    if (!todo.is_personal && g.chance(0.4)) body.assignee_id = w.user(g)
    if (todo.list_mode) {
      if (g.chance(0.6)) Object.assign(body, { recurrence: g.pick(['daily', 'weekly', 'monthly', 'yearly']), recurrence_workdays: g.int(0, 1), recurrence_day: g.pick([null, 0, 3, 31, 229]) })
      if (g.chance(0.2)) body.expected_list_personal = Boolean(todo.is_personal)
    } else {
      if (g.chance(0.6)) Object.assign(body, somePeriod(g))
      if (g.chance(0.2)) body.status = g.pick(['not_started', 'active', 'on_hold', 'done'])
      if (g.chance(0.1)) body.progress = g.pick([20, 100])
    }
    return post(`/todos/${todo.id}/subtasks`, body)
  } },
  'sub.edit': { weight: 7, needs: ['todos', 'subtasks'], make: (c, g, w) => {
    const found = mySub(c, g)
    if (!found) return
    const { sub, todo } = found
    const period = somePeriod(g)
    const options: Row[] = [{ title: w.title(g) }, { description: w.text(g) }, period, { ...period, gantt_move: true }, { ...period, gantt_move: true }, { due_date: null }]
    if (!todo.is_personal) options.push({ assignee_id: w.user(g) })
    if (todo.list_mode) options.push({ recurrence: g.pick([null, 'daily', 'weekly', 'monthly']), start_date: null, due_date: null }, { recurrence_workdays: g.int(0, 1) }, { recurrence_day: g.pick([null, 1, 5]) })
    const { gantt_move, ...data } = g.pick(options)!
    return put(`/subtasks/${sub.id}`, { ...guarded(g, sub, data), ...(gantt_move ? { gantt_move } : {}) })
  } },
  'sub.state': { weight: 12, needs: ['todos', 'subtasks', 'steps'], make: (c, g) => {
    const found = mySub(c, g)
    if (!found) return
    const { sub, todo } = found
    const data = g.pick<Row>(todo.list_mode ? [{ done: !sub.done }] : [{ done: !sub.done }, { progress: g.pick([0, 20, 60, 99, 100]) }, { status: g.pick(['not_started', 'active', 'on_hold', 'done']) }])!
    const body = guarded(g, sub, data)
    return put(`/subtasks/${sub.id}`, data.done || data.progress === 100 || data.status === 'done' ? withSteps(c, g, todo.id, sub.id, body) : body)
  } },
  'sub.delete': { weight: 4, needs: ['todos', 'subtasks'], make: (c, g) => {
    const found = mySub(c, g)
    return found && del(`/subtasks/${found.sub.id}`)
  } },
  'sub.reorder': { weight: 1, needs: ['todos', 'subtasks'], make: (c, g) => {
    const found = mySub(c, g)
    return found && post(`/todos/${found.todo.id}/subtasks/reorder`, { orderedIds: g.shuffle(childrenOf(c, found.todo.id).map((sub) => sub.id)) })
  } },
  'steps': { weight: 11, needs: ['todos', 'subtasks', 'steps'], make: (c, g, w) => {
    const todo = g.pick(live(c))
    const edit = todo && stepAction(c, g, todo, w)
    return edit && post('/steps', { todo: todo.id, sub: edit.sub, expected: JSON.stringify(stepRows(c, todo.id)), action: edit.action })
  } },
  'plan': { weight: 7, needs: ['todos', 'plan'], make: (c, g) => {
    const items = c.rows('plan')
    const item = g.pick(items)
    const time = (): string => `${String(g.int(8, 18)).padStart(2, '0')}:${g.pick(['00', '15', '30', '45'])}`
    if (!item || (items.length < 8 && g.chance(0.4))) {
      const todo = g.pick(live(c))
      return todo && post('/plan', { date: today(), todoId: todo.id, options: { scheduled_start: g.chance(0.6) ? time() : null, estimated_minutes: g.int(1, 8) * 15, lane: g.int(0, 2), allowDuplicate: g.chance(0.3) } })
    }
    const timed = items.filter((row) => row.scheduled_start)
    return g.pick([put(`/plan/${item.id}`, { scheduled_start: time() }), put(`/plan/${item.id}`, { estimated_minutes: g.int(1, 8) * 15, lane: g.int(0, 2) }), del(`/plan/${item.id}`),
      post(`/plan/${item.id}/shift`, { deltaMinutes: g.pick([-30, 15, 60]) }), post('/plan/reorder', { date: today(), orderedIds: g.shuffle(items.map((row) => row.id)) }),
      post('/plan-moves', { date: today(), changes: g.some(timed, 0.6).map((row) => ({ id: row.id, from: row.scheduled_start, to: time() })) })])
  } },
  'timer': { weight: 9, needs: ['todos', 'running'], make: (c, g, w) => {
    const running = c.value('running')
    if (running && g.chance(0.6)) {
      const expected = { expectedUserId: c.id, todoId: running.todo_id, expectedStartTime: running.start_time }
      const from = Date.parse(running.start_time) + g.int(0, 30) * 60000
      return g.pick([post('/timer/stop', g.chance(0.5) ? { note: w.text(g) } : {}), post('/desktop/timer/stop', expected),
        post('/desktop/timer/cut', { ...expected, from: new RealDate(from).toISOString(), to: new RealDate(from + g.int(0, 30) * 60000).toISOString(), resume: g.chance(0.5) }),
        post('/desktop/quick-progress', { ...expected, requestId: g.hex32(), body: w.text(g, true), stopTimer: g.chance(0.6) })])
    }
    const todo = g.pick(live(c))
    return todo && (g.chance(0.85) ? post('/timer/start', { todoId: todo.id }) : post('/desktop/quick-progress', { requestId: g.hex32(), expectedUserId: c.id, todoId: todo.id, body: w.text(g, true), stopTimer: false }))
  } },
  'worklog': { weight: 6, needs: ['todos', 'worklogs'], make: (c, g) => {
    const log = g.pick(c.rows('worklogs'))
    if (!log) return
    const expected = { id: log.id, start_time: log.start_time, end_time: log.end_time, edit_version: log.edit_version }
    if (g.chance(0.3)) return post('/worklogs/change', { kind: 'delete', expected })
    const minute = (iso: string, move: number): string => new RealDate(Math.floor(Date.parse(iso) / 60000 + move) * 60000).toISOString()
    return post('/worklogs/change', { kind: 'edit', expected, start: minute(log.start_time, g.pick([0, 0, -20, 5])!), end: minute(log.end_time, g.pick([0, 0, 10, -3])!), ...(g.chance(0.4) ? { todoId: g.pick(live(c))?.id } : {}) })
  } },
  'note.create': { weight: 9, needs: ['todos'], make: (c, g, w) => {
    const todo = g.pick(live(c))
    return todo && post(`/todos/${todo.id}/progress-notes`, { body: w.text(g, true), requestId: g.hex32(), ...(g.chance(0.3) ? { needsDiscussion: true } : {}) })
  } },
  'note.edit': { weight: 4, needs: ['todos', 'timeline'], make: (c, g, w) => {
    const note = g.pick(openNotes(c).filter((row) => row.user_id === c.id))
    return note && (g.chance(0.75) ? put(`/progress-notes/${note.id}`, { body: w.text(g, true) }) : del(`/progress-notes/${note.id}`))
  } },
  'note.reply': { weight: 7, needs: ['todos', 'timeline'], make: (c, g, w) => {
    const note = g.pick(openNotes(c))
    return note && post(`/progress-notes/${note.id}/comments`, { body: w.text(g, true), parentCommentId: g.chance(0.5) ? g.pick(flatten(note.comments))?.id : undefined, requestId: g.hex32(),
      ...(note.needs_discussion && g.chance(0.4) ? { resolve: true } : {}) })
  } },
  'note.replyEdit': { weight: 3, needs: ['todos', 'timeline'], make: (c, g, w) => {
    const reply = g.pick(openNotes(c).flatMap((note) => flatten(note.comments)).filter((row) => row.user_id === c.id))
    return reply && (g.chance(0.7) ? put(`/progress-note-comments/${reply.id}`, { body: w.text(g, true) }) : del(`/progress-note-comments/${reply.id}`))
  } },
  'note.reaction': { weight: 6, needs: ['todos', 'timeline'], make: (c, g) => {
    const note = g.pick(openNotes(c))
    const reply = note && g.chance(0.4) ? g.pick(flatten(note.comments)) : undefined
    return note && post(reply ? `/progress-note-comments/${reply.id}/reactions` : `/progress-notes/${note.id}/reactions`, { emoji: g.pick(['👍', '👍', '🎉']) })
  } },
  'note.discussion': { weight: 5, needs: ['todos', 'timeline'], make: (c, g, w) => {
    const note = g.pick(openNotes(c))
    return note && (g.chance(0.5) ? put(`/progress-notes/${note.id}/discussion`, { value: !note.needs_discussion }) : put(`/progress-notes/${note.id}/responder`, { responder: w.user(g) }))
  } },
  'note.move': { weight: 2, needs: ['todos', 'timeline'], make: (c, g) => {
    const note = g.pick(openNotes(c).filter((row) => row.user_id === c.id))
    return note && post(`/progress-notes/${note.id}/move`)
  } },
  'tweet': { weight: 8, needs: ['todos', 'tweets'], make: (c, g, w) => {
    const thread = g.pick(c.rows('tweets'))
    if (!thread || g.chance(0.3)) return post('/tweets', { body: w.text(g, true), parentId: null, requestId: g.hex32() })
    const posts = [thread, ...flatten(thread.comments)]
    const any = g.pick(posts)!, own = g.pick(posts.filter((row) => row.user_id === c.id))
    const todo = g.pick(live(c))
    return g.pick([post('/tweets', { body: w.text(g, true), parentId: any.id, requestId: g.hex32() }), post(`/tweets/${any.id}/reactions`, { emoji: g.pick(['👍', '🎉']) }),
      ...(own ? [put(`/tweets/${own.id}`, { body: w.text(g, true) }), g.chance(0.4) ? del(`/tweets/${own.id}`) : put(`/tweets/${own.id}`, { body: w.text(g, true) })] : []),
      ...(todo && thread.user_id === c.id ? [post(`/tweets/${thread.id}/move`, { todoId: todo.id })] : [])])
  } },
  'category': { weight: 4, needs: ['categories'], make: (c, g, w) => {
    const rows = c.rows('categories')
    const row = g.pick(rows)
    if (!row || (rows.length < 5 && g.chance(0.4))) return post('/categories', { name: w.title(g), color: '#123456', isPrivate: g.chance(0.2) })
    return g.pick([put(`/categories/${row.id}`, guarded(g, row, g.pick<Row>([{ name: w.title(g) }, { color: '#abcdef' }, { description: w.text(g) }])!)), del(`/categories/${row.id}`), post('/categories/reorder', { orderedIds: g.shuffle(rows.map((item) => item.id)) })])
  } },
  'meeting': { weight: 6, needs: ['todos', 'meeting', 'meetings'], make: (c, g, w) => {
    const current = (c.value('meeting')?.current ?? null) as Row | null
    if (!current) return g.chance(0.7) ? post('/meetings') : g.pick(c.rows('meetings')) && del(`/meetings/${g.pick(c.rows('meetings'))!.id}`)
    const member = g.pick(['', '*', c.id])!
    const note = (current.notes as Row[]).find((row) => row.member_id === member)
    const todo = g.pick(shared(c))
    return g.pick([put(`/meetings/${current.id}/note`, { memberId: member, body: w.text(g), version: note?.version ?? 0 }), put(`/meetings/${current.id}/note`, { memberId: member, body: w.text(g), version: note?.version ?? 0 }),
      ...(todo ? [post(`/meetings/${current.id}/todos`, { todoId: todo.id, memberId: member })] : []), ...(g.chance(0.4) ? [post(`/meetings/${current.id}/finish`, { keep: g.chance(0.5) })] : [])])
  } },
  'reminder': { weight: 2, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c))
    return todo && post(`/todos/${todo.id}/reminder`, { remindAt: g.chance(0.8) ? new RealDate(clock + g.int(1, 3000) * 60000).toISOString() : null })
  } },
  'subscription': { weight: 2, needs: ['todos'], make: (c, g) => {
    const todo = g.pick(live(c))
    return todo && post(`/todos/${todo.id}/subscription`, { subscribed: g.chance(0.7) })
  } },
  'companyDay': { weight: 2, needs: ['companyDays'], make: (c, g, w) => {
    const row = g.pick(c.rows('companyDays'))
    const start = someDay(g)
    const body = { kind: g.pick(['closed', 'event']), name: w.title(g), start_date: start, end_date: g.chance(0.5) ? plusDays(start, g.int(0, 4)) : null }
    return row && g.chance(0.5) ? (g.chance(0.5) ? del(`/company-days/${row.id}`) : put(`/company-days/${row.id}`, body)) : post('/company-days', body)
  } },
  'notification': { weight: 4, needs: ['notifications'], make: (c, g) => {
    const row = g.pick(c.rows('notifications'))
    return g.pick([...(row ? [post(`/notifications/${row.id}/read`), post(`/notifications/${row.id}/read`)] : []), ...(g.chance(0.5) ? [post('/notifications/read-all')] : []),
      post('/notification-levels', { type: g.pick(['task_assigned', 'mention', 'progress_reply', 'progress_reaction', 'task_due', 'tweet', 'task_ready', 'request_done', 'reminder']), level: g.pick(['popup', 'popup', 'list', 'off']) })])
  } },
  'member': { weight: 0.6, needs: [], make: (_c, g, w) => put(`/users/${w.mori}`, { is_active: g.chance(0.6) }) },
  'member.delete': { weight: 0.04, needs: [], make: (_c, _g, w) => ({ method: 'DELETE', path: `/users/${w.mori}`, body: { confirmationUsername: 'mori' } }) },
  'undo': { weight: 9, needs: [], make: (c, g) => c.undos.splice(g.chance(0.8) ? c.undos.length - 1 : g.int(0, Math.max(0, c.undos.length - 1)), 1)[0]?.draft }
}

/** 壊れた内容・古い番号・見えないはずのタスクの番号に差し替える */
function spoil(draft: Draft, g: Random, snap: Snapshot, who: string): Draft {
  const personal = g.pick(all(snap, 'Todos').filter((todo) => todo.personal_owner_id && todo.personal_owner_id !== who))
  const hidden = (route: string): string | undefined => {
    if (!personal) return
    if (route.startsWith('/todos/')) return personal.id
    const table = route.startsWith('/subtasks/') ? 'SubTasks' : route.startsWith('/progress-notes/') ? 'ProgressNotes' : undefined
    return table && g.pick(all(snap, table).filter((row) => row.todo_id === personal.id))?.id
  }
  const words = draft.path.split('/')
  const other = g.chance(0.7) ? hidden(draft.path) : undefined
  if (words.length > 2 && /^[0-9a-f]{8}/.test(words[2]) && (other || g.chance(0.2))) {
    words[2] = other ?? seededUuid()
    return { ...draft, path: words.join('/') }
  }
  const body: Row = { ...draft.body }
  const field = g.pick(Object.keys(body))
  if (!field) return draft
  const isTodo = ['todoId', 'todo', 'from', 'to', 'predecessorTodoId', 'successorTodoId'].includes(field)
  body[field] = isTodo && personal ? personal.id : g.pick<unknown>([null, '', 'x', -1, 101, '2027-02-30', {}, [], true, seededUuid()])
  return { ...draft, body }
}

// ─── 1件の操作が、関係のない行を変えていないか ────────────────────────────────
const SCHEDULE_ROUTES = new Set(['PUT /todos/:id', 'POST /gantt/change', 'POST /dependencies', 'PUT /dependencies/:id', 'DELETE /dependencies/:id', 'POST /batch-todos',
  'POST /todos/:id/subtasks', 'PUT /subtasks/:id', 'POST /subtasks/:id/restore'])
const TIMER_ROUTES = new Set(['POST /timer/start', 'POST /timer/stop', 'POST /desktop/timer/stop', 'POST /desktop/timer/cut', 'POST /desktop/quick-progress', 'POST /todos/:id/archive', 'PUT /users/:id'])
const DATES = ['start_date', 'due_date']
const only = (change: Change, allowed: string[]): boolean => Boolean(change.before && change.after) && change.cols.every((col) => allowed.includes(col))

interface Context { op: Op; route: string; body: Row; user: string; before: Snapshot; after: Snapshot; changes: Change[] }

function reach(x: Context, roots: string[]): Set<string> {
  const edges = [...all(x.before, 'TodoDependencies'), ...all(x.after, 'TodoDependencies')]
  const seen = new Set(roots)
  for (const id of seen) for (const edge of edges) if (edge.predecessor_todo_id === id) seen.add(edge.successor_todo_id)
  return seen
}

/** 操作が直接の相手にしているタスク */
function rootsOf({ route, op, body, before, changes }: Context): string[] {
  const id = idIn(op.path)
  const edge = (key: string): string[] => { const row = before.TodoDependencies.get(key); return row ? [row.successor_todo_id] : [] }
  if (route.includes(' /todos/')) return [id]
  if (route === 'PUT /subtasks/:id') return [before.SubTasks.get(id)?.todo_id]
  if (route === 'POST /subtasks/:id/restore') return changes.filter((change) => change.table === 'SubTasks').map((change) => change.after!.todo_id)
  if (route === 'POST /dependencies') return [body.successorTodoId]
  if (route.includes(' /dependencies/')) return edge(id)
  if (route === 'POST /batch-todos') return body.ids ?? changes.filter((change) => change.table === 'Todos').map((change) => change.key)
  if (route === 'POST /gantt/change') return body.kind === 'create' ? [body.to] : body.kind === 'undo' ? changes.filter((change) => change.table === 'Todos').map((change) => change.key) : edge(body.id)
  return []
}

function todoChangeAllowed(change: Change, x: Context): boolean {
  const { route, body, op, after } = x
  if (!change.before) {
    return route === 'POST /todos' || (route === 'PUT /todos/:id' && change.after!.recurrence_source_id === idIn(op.path))
  }
  if (!change.after) return route === 'DELETE /todos/:id' && change.key === idIn(op.path)
  const own = change.key === idIn(op.path)
  if (route === 'DELETE /users/:id') return only(change, ['assignee_id', 'updated_at']) && change.before.assignee_id === idIn(op.path)
  if (route === 'PUT /todos/:id' && own) {
    const given = Object.keys(body)
    const allowed = ['updated_at', 'recurrence_basis', ...given]
    if ('progress' in body) allowed.push('status', 'completed_at')
    if ('status' in body) allowed.push('completed_at', 'archived_at', 'on_hold_since', ...DATES)
    if ('start_date' in body || 'due_date' in body || body.undo_schedule || 'list_mode' in body) allowed.push(...DATES)
    if ('is_personal' in body) allowed.push('personal_owner_id', 'legacy_excluded', 'assignee_id')
    if ('list_mode' in body) allowed.push('recurrence', 'recurrence_rule')
    if ('recurrence' in body) allowed.push('recurrence_rule')
    return only(change, allowed)
  }
  if (route === 'POST /todos/:id/archive' && own) return only(change, ['status', 'archived_at', 'updated_at'])
  if (route === 'POST /todos/:id/unarchive' && own) return only(change, ['status', 'archived_at', 'completed_at', 'on_hold_since', 'updated_at'])
  if (route === 'POST /todos/reorder') return only(change, ['sort_order'])
  if (route === 'DELETE /categories/:id') return only(change, ['category_id']) && change.before.category_id === idIn(op.path) && change.after.category_id === null
  if (route === 'POST /categories/:id/restore') return only(change, ['category_id']) && change.before.category_id === null && change.after.category_id === idIn(op.path)
  if (route === 'POST /batch-todos') {
    if (only(change, ['category_id', 'updated_at']) || only(change, ['assignee_id', 'updated_at'])) return !body.ids || body.ids.includes(change.key)
  }
  if (SCHEDULE_ROUTES.has(route)) {
    if (!only(change, [...DATES, 'recurrence_basis', 'updated_at'])) return false
    if (!body.undo_schedule && !body.stepDecision && !reach(x, rootsOf(x)).has(change.key)) return false
    // 完了・アーカイブ済みの後続は、連鎖では動かさない
    if (finished(after.Todos.get(change.key)!) && !body.undo && body.kind !== 'undo' && !body.undo_schedule && !rootsOf(x).includes(change.key)) return false
    return true
  }
  return false
}

function subTaskChangeAllowed(change: Change, x: Context): boolean {
  const { route, body, op, before, after, changes } = x
  const row = (change.after ?? change.before)!
  const moved = new Set(changes.filter((item) => item.table === 'Todos' && item.cols.some((col) => DATES.includes(col))).map((item) => item.key))
  if (!change.before) {
    return route === 'POST /todos/:id/subtasks' || (route === 'POST /subtasks/:id/restore' && change.key === idIn(op.path)) || (route === 'POST /steps' && body.action?.kind === 'promote')
      || (!before.Todos.has(row.todo_id) && ['POST /todos', 'PUT /todos/:id'].includes(route))
  }
  if (route === 'DELETE /users/:id') return only(change, ['assignee_id'])
  if (!change.after) return (route === 'DELETE /subtasks/:id' && change.key === idIn(op.path)) || (route === 'POST /steps' && body.action?.kind === 'demote' && change.key === body.sub) || !after.Todos.has(row.todo_id)
  const state = ['progress', 'done', 'status', 'completed_at', 'work_state']
  if (route === 'PUT /subtasks/:id' && change.key === idIn(op.path)) {
    const given = Object.keys(body)
    return only(change, [...given, ...(given.some((key) => state.includes(key)) ? state : []), ...('recurrence' in body ? ['recurrence_day'] : []), ...(moved.has(row.todo_id) ? DATES : [])])
  }
  if (route === 'POST /subtasks/:id/restore' || route.endsWith('/subtasks/reorder')) { if (only(change, ['sort_order'])) return true }
  if (route === 'POST /steps' && only(change, state)) return body.todo === row.todo_id && after.StepAuto.has(change.key)
  if (route === 'PUT /todos/:id' && row.todo_id === idIn(op.path)) {
    if ('list_mode' in body && only(change, ['work_state', 'status', 'progress', 'recurrence', 'recurrence_workdays', 'recurrence_day', ...DATES])) return true
    if (body.stepDecision && only(change, [...state, ...DATES])) return true
  }
  return SCHEDULE_ROUTES.has(route) && only(change, DATES) && (moved.has(row.todo_id) || body.kind === 'undo')
}

/** ToDoリストの繰り返しの項目は、前の回のチェックを、次の読み書きのときに外す（終えていたリストを再開した直後など） */
const isReset = ({ table, before, after }: Change): boolean => Boolean(before && after && !after.done)
  && ((table === 'SubTasks' && before!.recurrence && before!.completed_at && dateKey(Date.parse(before!.completed_at)) < today())
    || (table === 'WorkSteps' && before!.subtask_id && before!.checked_at && dateKey(Date.parse(before!.checked_at)) < today()))

function changeAllowed(change: Change, x: Context): boolean {
  if (isReset(change)) return true
  const { route, body, op, before, after, user } = x
  const row = (change.after ?? change.before)!
  const id = idIn(op.path)
  const noTodo = (todoId: string): boolean => !after.Todos.has(todoId)
  // メンバーの削除は、その人の担当・設定・計測だけを外す
  if (route === 'DELETE /users/:id' && change.table !== 'Todos' && change.table !== 'SubTasks') return change.table === 'Users' ? change.key === id : change.table === 'DiscussionState' ? only(change, ['responder']) : row.user_id === id
  const posts = /^(POST|PUT|DELETE) \/(progress-notes|progress-note-comments|tweets)/.test(route)
  switch (change.table) {
    case 'Todos': return todoChangeAllowed(change, x)
    case 'SubTasks': return subTaskChangeAllowed(change, x)
    case 'TodoChangeLogs': return change.before ? !change.after && noTodo(row.todo_id) : true
    case 'SubTaskChangeLogs': return change.before ? !change.after && !after.SubTasks.has(row.subtask_id) : true
    case 'SubTaskChecks': return ['PUT /subtasks/:id', 'POST /steps', 'POST /todos/:id/subtasks', 'PUT /todos/:id', 'POST /subtasks/:id/restore'].includes(route) && !(change.before && change.after) || !after.SubTasks.has(row.subtask_id)
    case 'TodoDependencies':
      if (change.before && change.after) return only(change, ['lag_days'])
      return /dependencies|gantt/.test(route) || noTodo(row.predecessor_todo_id) || noTodo(row.successor_todo_id)
    case 'TodoCoAssignees':
      return noTodo(row.todo_id) || (route === 'PUT /todos/:id' && ('co_assignee_ids' in body || 'is_personal' in body) && row.todo_id === id) || (!change.before && !before.Todos.has(row.todo_id))
    case 'WorkLogs':
      if (noTodo(row.todo_id)) return true
      if (route === 'POST /worklogs/change') return row.user_id === user
      return !change.before && (TIMER_ROUTES.has(route) ? route === 'PUT /users/:id' || row.user_id === user : route === 'PUT /todos/:id' && row.todo_id === id)
    case 'RunningState':
      if (noTodo(row.todo_id) && !change.after) return true
      return TIMER_ROUTES.has(route) ? route === 'PUT /users/:id' || row.user_id === user : route === 'PUT /todos/:id' && !change.after && row.todo_id === id
    case 'DailyPlanItems': return noTodo(row.todo_id) || (/ \/plan/.test(route) && row.user_id === user)
    case 'ProgressNotes':
      if (!change.before) return route === 'POST /todos/:id/progress-notes' || route === 'POST /desktop/quick-progress' || (route === 'POST /tweets/:id/move' && change.key === id)
      if (!change.after) return noTodo(row.todo_id) || ((route === 'DELETE /progress-notes/:id' || route === 'POST /progress-notes/:id/move') && change.key === id)
      return change.key === id && (only(change, ['needs_discussion']) ? posts : route === 'PUT /progress-notes/:id' && only(change, ['body', 'updated_at']))
    case 'ProgressNoteComments':
      if (change.before && change.after) return route === 'PUT /progress-note-comments/:id' && change.key === id && only(change, ['body', 'updated_at'])
      if (!change.before) return (route === 'POST /progress-notes/:id/comments' && row.note_id === id) || (route === 'POST /tweets/:id/move' && row.note_id === id)
      return !after.ProgressNotes.has(row.note_id) || (route === 'DELETE /progress-note-comments/:id' && (change.key === id || !after.ProgressNoteComments.has(row.parent_comment_id)))
    case 'ProgressNoteReactions': return !(change.before && change.after) && ((route === 'POST /progress-notes/:id/reactions' && row.note_id === id && row.user_id === user) || route === 'POST /tweets/:id/move' || !after.ProgressNotes.has(row.note_id))
    case 'ProgressCommentReactions': return !(change.before && change.after) && ((route === 'POST /progress-note-comments/:id/reactions' && row.comment_id === id && row.user_id === user) || route === 'POST /tweets/:id/move' || !after.ProgressNoteComments.has(row.comment_id))
    case 'DiscussionState': return !after.ProgressNotes.has(row.note) || posts || route === 'POST /todos/:id/progress-notes' || (route === 'PUT /todos/:id' && 'is_personal' in body)
    case 'Tweets':
      if (change.before && change.after) return route === 'PUT /tweets/:id' && change.key === id && only(change, ['body', 'updated_at'])
      if (!change.before) return route === 'POST /tweets' || (route === 'POST /progress-notes/:id/move' && row.thread_id === id)
      return (route === 'DELETE /tweets/:id' && (change.key === id || !after.Tweets.has(row.parent_id))) || (route === 'POST /tweets/:id/move' && row.thread_id === id)
    case 'TweetReactions': return (route === 'POST /tweets/:id/reactions' && row.tweet_id === id && row.user_id === user) || route === 'POST /progress-notes/:id/move' || !after.Tweets.has(row.tweet_id)
    case 'Notifications':
      if (!change.before) return true
      if (!change.after) return change.before.read_at === null || /DELETE|is_personal|move/.test(route + Object.keys(body).join())
      return only(change, ['read_at']) ? change.before.read_at === null && (row.type === 'task_due' || (/notifications/.test(route) && row.user_id === user)) : row.type === 'task_due' || route.endsWith('/move')
    case 'TodoSubscriptions': return noTodo(row.todo_id) || (route === 'POST /todos/:id/subscription' && row.user_id === user) || (route === 'PUT /todos/:id' && 'is_personal' in body && row.user_id !== user)
    case 'TodoReminders': return noTodo(row.todo_id) || (route === 'POST /todos/:id/reminder' && row.user_id === user && row.todo_id === id)
    case 'NotificationPreferences': return route.startsWith('POST /notification-levels') && row.user_id === user
    case 'Meetings': return / \/meetings/.test(route)
    case 'MeetingNotes': return route === 'PUT /meetings/:id/note' ? row.meeting_id === id && row.member_id === body.memberId : !after.Meetings.has(row.meeting_id)
    case 'MeetingTodos': return (route === 'POST /meetings/:id/todos' && !change.before) || !after.Meetings.has(row.meeting_id) || noTodo(row.todo_id)
    case 'CompanyDays': return / \/company-days/.test(route)
    case 'Categories': return / \/categories/.test(route) && (route === 'POST /categories/reorder' ? only(change, ['sort_order']) : route === 'POST /categories' ? !change.before : change.key === id)
    case 'WorkSteps':
      if (route === 'POST /steps') return row.todo_id === body.todo
      if (!change.before) return !before.Todos.has(row.todo_id)
      if (!change.after) return noTodo(row.todo_id)
      return only(change, ['subtask_id']) ? / \/subtasks/.test(route) : Boolean(body.stepDecision?.finish) && only(change, ['done', 'checked_at'])
    case 'StepPins': return (route === 'POST /steps' && (row.actor === user || !after.WorkSteps.has(row.item))) || !after.WorkSteps.has(row.item)
    case 'StepAuto': return route === 'POST /steps' || Boolean(body.stepDecision) || !after.SubTasks.has(row.sub) || route === 'POST /subtasks/:id/restore'
    case 'DesktopRequests': return route === 'POST /desktop/quick-progress'
    case 'Users': return route === 'PUT /users/:id' && change.key === id
    default: return false
  }
}

// ─── いつでも成り立つこと ─────────────────────────────────────────────────────
const brokenCache = new WeakMap<Snapshot, Problem[]>()
function brokenRows(snap: Snapshot): Problem[] {
  const cached = brokenCache.get(snap) ?? findBroken(snap)
  brokenCache.set(snap, cached)
  return cached
}

function findBroken(snap: Snapshot): Problem[] {
  const found: Problem[] = []
  const bad = (rule: string, row: unknown): void => { found.push({ rule, detail: JSON.stringify(row) }) }
  const todos = snap.Todos
  const children = new Map<string, Row[]>()
  for (const sub of snap.SubTasks.values()) children.set(sub.todo_id, [...(children.get(sub.todo_id) ?? []), sub])
  const personal = (id: string, user: string | null): boolean => { const owner = todos.get(id)?.personal_owner_id; return Boolean(owner) && owner !== user }
  for (const todo of todos.values()) {
    const archived = todo.status === 'archived'
    if (!['not_started', 'active', 'on_hold', 'done', 'archived'].includes(todo.status)) bad('状態が不正', todo)
    if (!Number.isInteger(todo.progress) || todo.progress < 0 || todo.progress > 100) bad('進捗が不正', todo)
    if (archived !== Boolean(todo.archived_at)) bad('アーカイブの日時が状態と違う', todo)
    if (!archived && (todo.status === 'done') !== Boolean(todo.completed_at)) bad('完了の日時が状態と違う', todo)
    if (!archived && (todo.status === 'on_hold') !== Boolean(todo.on_hold_since)) bad('保留の日時が状態と違う', todo)
    if (todo.list_mode && todo.recurrence) bad('ToDoリストに繰り返しがある', todo)
    if (todo.recurrence_rule && !todo.recurrence) bad('繰り返しがないのに決まりがある', todo)
    for (const field of DATES) if (todo[field] && !/^\d{4}-\d{2}-\d{2}$/.test(todo[field])) bad('日付の形が不正', todo)
    if (todo.personal_owner_id && todo.assignee_id !== todo.personal_owner_id) bad('自分だけのタスクの担当が持ち主でない', todo)
    const latest = (children.get(todo.id) ?? []).map((sub) => sub.due_date).filter(Boolean).sort().pop()
    if (!todo.list_mode && latest && (!todo.due_date || todo.due_date < latest)) bad('親の期限がサブタスクより前', { todo, latest })
  }
  for (const sub of snap.SubTasks.values()) {
    if (Boolean(sub.done) !== (sub.progress === 100) || Boolean(sub.done) !== Boolean(sub.completed_at) || (sub.done && sub.work_state)) bad('サブタスクの完了と進捗が違う', sub)
    if (!todos.get(sub.todo_id)?.list_mode && sub.recurrence) bad('ふつうのタスクの項目に繰り返しがある', sub)
    if (todos.get(sub.todo_id)?.list_mode && ['active', 'on_hold'].includes(sub.work_state)) bad('ToDoリストの項目に状態がある', sub)
    if (personal(sub.todo_id, sub.assignee_id) && sub.assignee_id) bad('自分だけのタスクの項目に、ほかの人の担当がある', sub)
  }
  for (const auto of snap.StepAuto.values()) {
    const steps = all(snap, 'WorkSteps').filter((step) => step.subtask_id === auto.sub)
    const done = steps.filter((step) => step.done).length
    const progress = done === steps.length ? 100 : Math.min(99, Math.round((100 * done) / steps.length))
    if (!steps.length || snap.SubTasks.get(auto.sub)?.progress !== progress) bad('自動計算の進捗がチェック項目と違う', { steps, sub: snap.SubTasks.get(auto.sub) })
  }
  for (const step of snap.WorkSteps.values()) if (step.subtask_id && snap.SubTasks.get(step.subtask_id)?.todo_id !== step.todo_id) bad('チェック項目がほかのタスクのサブタスクに付いている', step)
  const next = new Map<string, string[]>()
  for (const edge of snap.TodoDependencies.values()) {
    if (personal(edge.predecessor_todo_id, null) || personal(edge.successor_todo_id, null)) bad('自分だけのタスクに依存関係がある', edge)
    next.set(edge.predecessor_todo_id, [...(next.get(edge.predecessor_todo_id) ?? []), edge.successor_todo_id])
  }
  const done = new Set<string>(), open = new Set<string>()
  const visit = (id: string): boolean => {
    if (open.has(id)) return true
    if (done.has(id)) return false
    open.add(id)
    const loop = (next.get(id) ?? []).some(visit)
    open.delete(id)
    done.add(id)
    return loop
  }
  if ([...next.keys()].some(visit)) bad('依存関係が循環している', all(snap, 'TodoDependencies'))
  const logs = all(snap, 'WorkLogs').sort((a, b) => a.start_time < b.start_time ? -1 : 1)
  const last = new Map<string, Row>()
  for (const log of logs) {
    const seconds = Math.floor((Date.parse(log.end_time) - Date.parse(log.start_time)) / 1000)
    if (seconds < 0 || seconds !== log.duration_seconds) bad('作業時間が開始・終了と違う', log)
    const prior = last.get(log.user_id)
    if (prior && prior.end_time > log.start_time) bad('作業ログが重なっている', { prior, log })
    if (!prior || prior.end_time < log.end_time) last.set(log.user_id, log)
    if (personal(log.todo_id, log.user_id)) bad('ほかの人の自分だけのタスクに作業ログがある', log)
  }
  for (const running of snap.RunningState.values()) {
    if (last.get(running.user_id)?.end_time > running.start_time) bad('計測中の時間が作業ログと重なっている', { running, log: last.get(running.user_id) })
    if (todos.get(running.todo_id)?.status === 'on_hold') bad('保留中のタスクを計測している', { running, todo: todos.get(running.todo_id) })
  }
  for (const table of ['WorkLogs', 'RunningState', 'DailyPlanItems', 'ProgressNotes']) for (const row of snap[table].values()) if (personal(row.todo_id, row.user_id)) bad(`自分だけのタスクに、ほかの人の記録がある（${table}）`, row)
  for (const row of snap.Notifications.values()) {
    if (row.todo_id && personal(row.todo_id, row.user_id)) bad('ほかの人の自分だけのタスクの知らせが残っている', row)
    if (row.user_id === row.actor_user_id) bad('自分の操作を自分に知らせている', row)
  }
  const assigned = all(snap, 'Notifications').filter((row) => row.type === 'task_assigned' && !row.read_at)
  for (const row of assigned) {
    const todo = todos.get(row.todo_id)!
    if (todo.status !== 'archived' && !snap.Users.get(row.user_id)!.deleted_at && todo.assignee_id !== row.user_id && !snap.TodoCoAssignees.has(`${todo.id}|${row.user_id}`)) bad('担当でない人に、担当の知らせが未読で残っている', { row, todo })
  }
  const twice = new Set<string>()
  for (const row of assigned) { const key = `${row.todo_id}|${row.user_id}`; if (twice.has(key)) bad('担当の知らせが二重にある', row); twice.add(key) }
  for (const link of snap.MeetingTodos.values()) if (personal(link.todo_id, null)) bad('自分だけのタスクが定例の記録にある', link)
  if (all(snap, 'Meetings').filter((row) => !row.ended_at).length > 1) bad('進行中の定例が2つある', all(snap, 'Meetings'))
  return found
}

/** 表を変えたら、その表を読んでいる画面に読み直してもらう知らせ（どれか1つでよい） */
const SCOPES: Record<string, string[]> = {
  Todos: ['todo', 'category', 'user'], TodoCoAssignees: ['todo', 'user'], TodoDependencies: ['todo'], SubTasks: ['subtask', 'user'], SubTaskChecks: ['subtask'], WorkSteps: ['subtask', 'todo'], StepAuto: ['subtask', 'todo'],
  WorkLogs: ['todo', 'user'], RunningState: ['todo', 'user'], DailyPlanItems: ['plan', 'todo'], ProgressNotes: ['progress'], ProgressNoteComments: ['progress'], ProgressNoteReactions: ['progress'], ProgressCommentReactions: ['progress'],
  Tweets: ['progress'], TweetReactions: ['progress'], Meetings: ['meeting'], MeetingNotes: ['meeting'], MeetingTodos: ['meeting'], CompanyDays: ['calendar'], Categories: ['category']
}

const finishedChanged = (x: Context): boolean => x.changes.some((change) => change.table === 'Todos' && change.cols.includes('status'))

/** 日程・依存関係・終わったかどうかが、どれも変わっていないか */
function sameSchedule(a: Snapshot, b: Snapshot): boolean {
  const view = (snap: Snapshot): string => JSON.stringify([all(snap, 'Todos').map((row) => [row.id, row.start_date, row.due_date, finished(row), row.list_mode, row.personal_owner_id]), all(snap, 'SubTasks').map((row) => [row.id, row.start_date, row.due_date]), [...snap.TodoDependencies.values()].map((row) => [row.id, row.lag_days])])
  return view(a) === view(b)
}

/** 失敗の知らせに出す、変わった所 */
function describe(changes: Change[]): string {
  return changes.slice(0, 12).map(({ table, key, before, after, cols }) => `${table} ${key} ` + (!before ? `追加 ${JSON.stringify(after)}` : !after ? `削除 ${JSON.stringify(before)}`
    : cols.map((col) => `${col}: ${JSON.stringify(before[col])} → ${JSON.stringify(after[col])}`).join(', '))).join('\n') + (changes.length > 12 ? `\nほか${changes.length - 12}件` : '')
}

/** 画面が「元に戻す」で送る内容（lib/undoTodo.ts などと同じ） */
function undoDrafts(op: Op, reply: unknown, before: Snapshot): Draft[] {
  const route = routeOf(op)
  const body = op.body ?? {}
  const id = idIn(op.path)
  const saved = (reply ?? {}) as Row
  const gantt = typeof reply === 'string' ? reply : saved.gantt_undo_id as string | undefined
  if (route === 'POST /gantt/change' && gantt) return [post('/gantt/change', { kind: 'undo', id: gantt })]
  if (route === 'PUT /todos/:id' && !body.undo_schedule && !op.undoOf) {
    const row = before.Todos.get(id)!
    if (row.status === 'archived') return []
    const given = Object.keys(body).filter((key) => key in row && !DATES.includes(key))
    if (given.some((key) => ['is_personal', 'list_mode', 'recurrence', 'recurrence_rule'].includes(key)) || 'co_assignee_ids' in body || 'is_personal' in body) return []
    const dated = 'start_date' in body || 'due_date' in body
    const status = row.status !== saved.status || 'progress' in body
    const undo: Row = Object.fromEntries(given.filter((key) => key !== 'status').map((key) => [key, row[key]]))
    if (status) Object.assign(undo, { status: row.status, progress: row.progress }, row.status === 'done' && { restore_completed_at: row.completed_at }, row.status === 'on_hold' && { restore_on_hold_since: row.on_hold_since })
    if (!gantt) return Object.keys(undo).length ? [put(`/todos/${id}`, { ...undo, expected_values: Object.fromEntries(Object.keys(undo).filter((key) => !key.startsWith('restore_')).map((key) => [key, saved[key]])) })] : []
    if (!Object.keys(undo).length) return [post('/gantt/change', { kind: 'undo', id: gantt })]
    return dated || status ? [put(`/todos/${id}`, { ...undo, undo_schedule: gantt })] : []
  }
  if (route === 'POST /todos/:id/archive' && before.Todos.get(id)!.status !== 'archived') return [post(`/todos/${id}/unarchive`, { status: before.Todos.get(id)!.status })]
  if (route === 'PUT /subtasks/:id') {
    if (gantt) return [post('/gantt/change', { kind: 'undo', id: gantt })]
    const row = before.SubTasks.get(id)!
    if ('recurrence' in body || 'recurrence_workdays' in body || 'recurrence_day' in body || body.stepDecision || op.undoOf) return []
    if ('done' in body || 'progress' in body || 'status' in body) {
      // ToDoリストの項目のチェックには「元に戻す」がない
      if (before.Todos.get(row.todo_id)!.list_mode) return []
      return [put(`/subtasks/${id}`, { progress: row.progress, status: row.status, ...(row.completed_at && { restore_completed_at: row.completed_at }), expected_values: { status: saved.status, progress: saved.progress } })]
    }
    const field = ['title', 'description', 'assignee_id'].find((key) => key in body)
    return field ? [put(`/subtasks/${id}`, { [field]: row[field], expected_values: { [field]: saved[field] } })] : []
  }
  if (route === 'DELETE /subtasks/:id' && before.SubTasks.has(id)) return [post(`/subtasks/${id}/restore`)]
  if (route === 'DELETE /categories/:id' && before.Categories.has(id)) return [post(`/categories/${id}/restore`)]
  if (route === 'POST /batch-todos' && saved.undo_id) return [post('/batch-todos', { undo: saved.undo_id })]
  if (route === 'POST /worklogs/change' && saved.token) return [post('/worklogs/change', { kind: 'undo', token: saved.token })]
  if (route === 'POST /plan-moves') return [post('/plan-moves', { date: body.date, changes: body.changes.map(({ id: item, from, to }: Row) => ({ id: item, from: to, to: from })) })]
  return []
}

// ─── 1つの種を進める ──────────────────────────────────────────────────────────
type Modules = Awaited<ReturnType<typeof loadModules>>
async function loadModules() {
  return {
    ...await import('../src/db/connection'), ...await import('../src/auth'), ...await import('../src/db/users'), ...await import('../src/routes/data'),
    ...await import('../src/routes/users'), ...await import('../src/realtime'), ...await import('../src/config'), ...await import('../src/db/subtasks'), ...await import('../src/db/notifications')
  }
}
const stats = new Map<string, { ok: number; refused: Map<string, number> }>()
/** 内容がおかしいときの、英語のままの文（直した画面からは送らないもの） */
const rough = new Map<string, number>()
let counting = true

class World {
  clients = {} as Record<Name, Client>
  ids = {} as Record<Name | 'mori', string>
  entries: Entry[] = []
  private db!: Database.Database
  private server!: http.Server
  private agent = new http.Agent({ keepAlive: true })
  private gate = new Map<number, { next: NextFunction; res: Reply }>()
  private group: Op[] = []
  private problems: Problem[] = []
  private snapshot!: () => Snapshot
  private undoable = new Map<number, Undoable>()
  private lastWrite: Op | null = null
  private sent = new Map<string, number>()
  private quiet = new Set<string>()
  private taken = new Map<string, number>()
  private completedBy = new Map<string, string>()
  private outcomes = new Map<number, Outcome>()
  private told = new Set<Name>()
  private at = -1
  private turn = 0

  constructor(private m: Modules, private seed: number, start: number) { clock = start }

  async open(): Promise<void> {
    const { m } = this
    fs.rmSync(m.DB_PATH, { force: true }); fs.rmSync(m.DB_PATH + '-wal', { force: true }); fs.rmSync(m.DB_PATH + '-shm', { force: true })
    uuidScope = `seed:${this.seed}`; uuidCount = 0
    m.initDb()
    this.db = m.getDb()
    // 同じ SQL を何万回も組み立て直さない（pluck は使うたびに付け直されるので、外してから返す）
    const prepare = this.db.prepare.bind(this.db), ready = new Map<string, Database.Statement>()
    this.db.prepare = ((sql: string) => {
      const statement = ready.get(sql) ?? prepare(sql)
      ready.set(sql, statement)
      return statement.reader ? statement.pluck(false) : statement
    }) as typeof this.db.prepare
    this.snapshot = watchTables(this.db)
    const app = express()
    app.use(express.json(), cookieParser(), m.attachUser)
    app.use('/api', (req, res, next) => { this.arrive(Number(req.get('x-step') ?? NaN), res, next) })
    app.use('/api/users', m.usersRouter)
    app.use('/api', m.dataRouter)
    app.use((error: Error, _req: express.Request, res: Reply, _next: NextFunction) => { res.status(500).json({ error: String(error?.stack ?? error) }) })
    this.server = http.createServer(app)
    m.initRealtime(this.server)
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
    const { port } = this.server.address() as { port: number }
    for (const name of NAMES) {
      const user = m.createUser({ username: name, display_name: DISPLAY[name], role: name === 'boss' ? 'admin' : 'member', password_hash: 'fixture' })
      this.ids[name] = user.id
      const client = this.clients[name] = new Client(name, user.id, m.createSession(user.id), `http://127.0.0.1:${port}/api`, m.SESSION_COOKIE, this.agent)
      client.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `${m.SESSION_COOKIE}=${client.token}` } })
      client.socket.on('message', (data) => {
        const message = JSON.parse(String(data)) as Row
        if (message.type === 'data:changed' || message.type === 'notification:changed') {
          if (Object.keys(message).sort().join() !== (message.type === 'data:changed' ? 'scope,type' : 'type,unreadCount')) this.fail('知らせに余分な中身がある', JSON.stringify(message))
          client.inbox.push(message)
        }
      })
      await once(client.socket, 'open')
    }
    this.ids.mori = m.createUser({ username: 'mori', display_name: '森', password_hash: 'fixture' }).id
  }

  async close(): Promise<void> {
    for (const client of Object.values(this.clients)) client.socket?.terminate()
    this.agent.destroy()
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
    this.db.close()
  }

  private fail(rule: string, detail: string): void {
    if (!IGNORE?.test(`${rule}: ${detail}`)) this.problems.push({ rule, detail })
  }

  private throwIfBroken(): void { if (this.problems.length) throw new Broken(this.problems, this.at) }

  /** 同時に送った分が全部着いてから、決めた順に1件ずつ処理させる */
  private arrive(step: number, res: Reply, next: NextFunction): void {
    if (!this.group.some((op) => op.id === step)) return next()
    this.gate.set(step, { next, res })
    if (this.gate.size < this.group.length) return
    for (const op of this.group) { const { next: run, res: reply } = this.gate.get(op.id)!; this.perform(op, run, reply) }
    this.gate.clear()
  }

  private perform(op: Op, next: NextFunction, res: Reply): void {
    clock = op.at
    uuidScope = `op:${this.seed}:${op.id}`; uuidCount = 0
    const before = this.snapshot()
    let body: unknown
    const json = res.json.bind(res)
    res.json = (value) => { body = value; return json(value) }
    const told: string[] = [], send = WebSocket.prototype.send
    WebSocket.prototype.send = function (this: WebSocket, ...args: Parameters<typeof send>) { told.push(String(args[0])); return send.apply(this, args) } as typeof send
    try { next() } finally { WebSocket.prototype.send = send }
    const outcome = { status: res.statusCode, body }
    this.outcomes.set(op.id, outcome)
    if (!res.writableEnded) this.fail('応答がその場で返らない', `${op.method} ${op.path}`)
    this.judge(op, outcome, before, this.snapshot())
    const scopes = new Set(told.map((text) => (JSON.parse(text) as Row).scope as string))
    const gone = outcome.status < 400 && routeOf(op) === 'DELETE /todos/:id'
    for (const { table } of gone ? [] : diff(before, this.snapshot())) {
      if (SCOPES[table] && !SCOPES[table].some((scope) => scopes.has(scope))) { this.fail('変わったことがほかの画面に知らされない', `#${op.id} ${op.who} ${op.method} ${op.path} ${JSON.stringify(op.body)}\n${table} 知らせ ${[...scopes]}`); break }
    }
  }

  private judge(op: Op, { status, body: reply }: Outcome, before: Snapshot, after: Snapshot): void {
    const route = routeOf(op)
    const body = op.body ?? {}
    const user = this.ids[op.who]
    const where = `#${op.id} ${op.who} ${op.method} ${op.path} ${JSON.stringify(body).slice(0, 400)}`
    const changes = diff(before, after)
    const message = String((reply as Row | null)?.error ?? '')
    const count = stats.get(op.kind) ?? { ok: 0, refused: new Map<string, number>() }
    if (counting) stats.set(op.kind, count)
    if (status < 400) count.ok++
    else if (!op.invalid) count.refused.set(message.slice(0, 60), (count.refused.get(message.slice(0, 60)) ?? 0) + 1)

    if (status >= 500) this.fail('サーバーのエラー', `${where}\n${message}`)
    if (status >= 400) {
      if (changes.length) this.fail('断ったのに変わった', `${where}\n${message}\n${describe(changes)}`)
      if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(message) || /Cannot read|is not|undefined/.test(message)) {
        if (op.invalid && counting) rough.set(`${route} ${message.slice(0, 80)}`, (rough.get(`${route} ${message.slice(0, 80)}`) ?? 0) + 1)
        else if (!op.invalid) this.fail('英語のままのエラー', `${where}\n${message}`)
      }
      const undo = this.undoOf(op)
      if (undo && op.who === undo.op.who && !op.invalid && (this.lastWrite === undo.op || (body.kind === 'undo' && body.id && sameSchedule(undo.after, before)))) this.fail('まわりが変わっていないのに「元に戻す」が断られた', `${where}\n${message}\n元の操作: ${JSON.stringify(undo.op)}`)
      this.noSecrets(op.who, reply, after, `${where} の断り`)
      return
    }

    const x: Context = { op, route, body, user, before, after, changes }
    for (const change of changes) if (!changeAllowed(change, x)) this.fail('関係のない行が変わった', `${where}\n${describe([change])}`)
    for (const change of changes) {
      // ほかの人の「自分だけ」のタスクと、その中身には触れない
      const todo = change.table === 'Todos' ? change.before : change.before && before.Todos.get(change.before.todo_id)
      if (todo?.personal_owner_id && todo.personal_owner_id !== user && !/ \/categories/.test(route) && !(change.table === 'Notifications')) this.fail('ほかの人の自分だけのタスクが変わった', `${where}\n${describe([change])}`)
    }
    for (const problem of brokenRows(after)) {
      // 古い画面から、アーカイブした直後のタスクの計測を始めていると、保留中に戻したときに残る
      if (problem.rule === '保留中のタスクを計測している' && route.endsWith('/unarchive')) continue
      if (!brokenRows(before).some((old) => old.rule === problem.rule && old.detail === problem.detail)) this.fail(problem.rule, `${where}\n${problem.detail}\n${describe(changes)}`)
    }
    this.schedule(x, where)
    this.history(x, where)
    this.applied(x, where, reply)
    this.repeat(x, where)
    this.restored(x, where)
    this.notices(x, where)
    this.noSecrets(op.who, reply, after, where)
    if (changes.length) this.lastWrite = op
  }

  /** 連鎖: 先行の日程に合っていた後続が、関係のない理由で食い違わない。開始と期限が逆にならない */
  private schedule(x: Context, where: string): void {
    const gap = (snap: Snapshot, edge: Row): number | null => {
      const [from, to] = [snap.Todos.get(edge.predecessor_todo_id), snap.Todos.get(edge.successor_todo_id)]
      if (!from || !to || finished(to)) return null
      const [end, start] = [lastDay(from), firstDay(to)]
      return end && start ? (keyTime(start) - keyTime(end)) / DAY - 1 - edge.lag_days : null
    }
    const exempt = x.body.undo_schedule || x.body.kind === 'undo' || x.body.undo || x.route === 'POST /todos/:id/unarchive' || 'restore_completed_at' in x.body
    for (const [id, edge] of x.after.TodoDependencies) {
      const old = x.before.TodoDependencies.get(id)
      const now = gap(x.after, edge), was = old ? gap(x.before, old) : 0
      if (now !== null && now < 0 && (was === null || was >= 0) && !exempt) this.fail('後続が先行より前に始まる', `${where}\n前 ${was} 後 ${now}\n${JSON.stringify({ from: x.after.Todos.get(edge.predecessor_todo_id), to: x.after.Todos.get(edge.successor_todo_id), edge })}`)
    }
    // 間をあけずにつながっていた後続は、先行が早まったら一緒に早まる
    if (!exempt && !finishedChanged(x)) for (const [id, edge] of x.after.TodoDependencies) {
      const old = x.before.TodoDependencies.get(id)
      if (!old || old.lag_days !== edge.lag_days || gap(x.before, old) !== 0 || !(gap(x.after, edge)! > 0)) continue
      if (x.changes.some((change) => change.table === 'Todos' && change.key === edge.successor_todo_id) || all(x.after, 'TodoDependencies').filter((row) => row.successor_todo_id === edge.successor_todo_id).length > 1) continue
      this.fail('先行が早まったのに後続が残った', `${where}\n${JSON.stringify({ from: x.after.Todos.get(edge.predecessor_todo_id), to: x.after.Todos.get(edge.successor_todo_id), edge })}`)
    }
    for (const change of x.changes) {
      if (!['Todos', 'SubTasks'].includes(change.table) || !change.after) continue
      const flipped = (row?: Row): boolean => Boolean(row?.start_date && row.due_date && row.start_date > row.due_date)
      if (flipped(change.after) && !flipped(change.before) && !x.op.invalid && !exempt && !(change.key === idIn(x.op.path) && 'start_date' in x.body !== 'due_date' in x.body)) this.fail('開始が期限より後になった', `${where}\n${describe([change])}`)
    }
  }

  /** 変更履歴が、実際に変わった欄と同じか */
  private history(x: Context, where: string): void {
    if (/ \/categories| \/users/.test(x.route)) return
    const fields: Record<string, string> = { title: 'title', description: 'description', memo: 'memo', status: 'status', priority: 'priority', progress: 'progress', start_date: 'start_date', due_date: 'due_date', category_id: 'category', assignee_id: 'assignee', list_mode: 'list_mode' }
    const logs = x.changes.filter((change) => change.table === 'TodoChangeLogs' && !change.before).map((change) => change.after!)
    for (const change of x.changes) {
      if (change.table !== 'Todos' || !change.before || !change.after) continue
      for (const col of change.cols) {
        // 優先度などに null を入れた壊れた内容は、履歴では文字の "null" になる（画面からは送らない）
        if (!fields[col] || (x.op.invalid && change.after[col] === null)) continue
        const log = logs.filter((row) => row.todo_id === change.key && row.field === fields[col])
        const plain = !col.endsWith('_id')
        const ends = log.length > 0 && (!plain || (String(log[0].old_value ?? '') === String(change.before[col] ?? '') && String(log.at(-1)!.new_value ?? '') === String(change.after[col] ?? '')))
        if (!ends || log.some((row) => row.user_id !== x.user)) this.fail('変更履歴が実際の変更と違う', `${where}\n${describe([change])}\n${JSON.stringify(log)}`)
      }
    }
    for (const log of logs) {
      const [old, now] = [x.before.Todos.get(log.todo_id), x.after.Todos.get(log.todo_id)]
      if (old && now && x.body.kind !== 'undo' && fields[log.field] && logs.filter((row) => row.todo_id === log.todo_id && row.field === log.field).length > 1) this.fail('1回の操作で同じ欄の履歴が2つ残った', `${where}\n${JSON.stringify(logs)}`)
    }
  }

  /** 頼んだとおりになったか */
  private applied(x: Context, where: string, reply: unknown): void {
    const { op, route, body, before, after, user } = x
    // 完了にした人（進捗レポートの数え方と比べる）
    for (const change of x.changes) if (change.table === 'Todos' && change.after?.completed_at && change.after.completed_at !== change.before?.completed_at && !this.completedBy.has(`${change.key} ${change.after.completed_at}`)) this.completedBy.set(`${change.key} ${change.after.completed_at}`, user)
    if (op.invalid) return
    const id = idIn(op.path)
    const same = (row: Row | undefined, fields: string[]): void => {
      for (const field of fields) if (field in body && (row?.[field] ?? null) !== (body[field] ?? null)) this.fail('送った内容で保存されていない', `${where}\n${field}: ${JSON.stringify(row)}`)
    }
    const matches = (table: string, row: Row | null): void => {
      const saved = row && after[table].get(row.id)
      if (!saved) { this.fail('返した行が DB にない', `${where}\n${JSON.stringify(row)}`); return }
      for (const key in saved) if (key in row && row[key] !== saved[key]) this.fail('返した内容が保存した内容と違う', `${where}\n${key}: ${row[key]} ≠ ${saved[key]}`)
    }
    const row = after.Todos.get(route === 'POST /todos' ? (reply as Row).id : id)
    const was = before.Todos.get(id)
    const resent = Boolean(body.requestId) && this.sent.has(`${op.who}:${body.requestId}`)
    if (route === 'POST /todos' && !resent) {
      same(row, ['title', 'description', 'memo', 'category_id', 'priority', 'start_date', 'due_date', ...(body.is_personal ? [] : ['assignee_id']), ...(body.list_mode ? [] : ['recurrence'])])
      matches('Todos', reply as Row)
    }
    if (route === 'PUT /todos/:id') {
      same(row, ['title', 'description', 'memo', 'category_id', 'priority', 'progress', 'status', ...(row?.personal_owner_id ? [] : ['assignee_id']), ...(body.undo_schedule ? [] : ['list_mode'])])
      if ('is_personal' in body && Boolean(row!.personal_owner_id) !== Boolean(body.is_personal)) this.fail('公開範囲が変わっていない', where)
      const linked = all(after, 'TodoDependencies').some((edge) => edge.successor_todo_id === id) || all(after, 'SubTasks').some((sub) => sub.todo_id === id && sub.due_date)
      if (!linked) same(row, DATES)
      if ('co_assignee_ids' in body) {
        const saved = all(after, 'TodoCoAssignees').filter((item) => item.todo_id === id).map((item) => item.user_id).sort()
        if (saved.join() !== [...new Set(body.co_assignee_ids as string[])].sort().join()) this.fail('サブ担当が違う', `${where}\n${saved}`)
      }
      matches('Todos', reply as Row)
    }
    // 繰り返し: 完了にしたときだけ、次回分がちょうど1つできる
    if (route === 'PUT /todos/:id' || route === 'POST /todos') {
      const spawned = x.changes.filter((change) => change.table === 'Todos' && !change.before && change.after!.recurrence_source_id).map((change) => change.after!)
      const became = row?.status === 'done' && (route === 'POST /todos' ? !resent : was!.status !== 'done')
      const kept = Date.parse(body.restore_completed_at ?? '') <= clock
      const already = all(before, 'Todos').some((todo) => todo.recurrence_source_id === row?.id && !(todo.status === 'archived' && !todo.completed_at))
      const expected = became && row!.recurrence && !row!.list_mode && !kept && !already ? 1 : 0
      if (spawned.length !== expected) this.fail('次回分の数が違う', `${where}\n期待 ${expected} 実際 ${spawned.length}\n${JSON.stringify(row)}`)
      const [next] = spawned
      if (next) {
        const wrong = ['title', 'description', 'memo', 'category_id', 'assignee_id', 'personal_owner_id', 'recurrence', 'recurrence_rule'].filter((key) => next[key] !== row![key])
        if (wrong.length || next.status !== 'not_started' || next.progress !== 0) this.fail('次回分の中身が違う', `${where}\n${wrong}\n${JSON.stringify([row, next])}`)
        const [from, to] = [row!.due_date ?? row!.start_date, next.due_date ?? next.start_date]
        if (from && !(to > from)) this.fail('次回分の日付が進んでいない', `${where}\n${JSON.stringify([row, next])}`)
        for (const field of DATES) if (Boolean(next[field]) !== Boolean(row![field]) && !(field === 'due_date' && row!.recurrence_copy_subtasks)) this.fail('次回分の日付の有無が違う', `${where}\n${JSON.stringify([row, next])}`)
        // 休みを飛ばさない毎日・毎週は、どの日付もちょうど1日・7日あとになる
        const step = ({ daily: 1, weekly: 7 } as Record<string, number>)[row!.recurrence]
        if (step && !row!.recurrence_rule && !row!.recurrence_skip_weekends && !row!.recurrence_skip_holidays && row!.recurrence_basis === '{}' && !row!.recurrence_copy_subtasks) {
          for (const field of DATES) if (row![field] && next[field] !== plusDays(row![field], step)) this.fail('次回分の日付が1回分と違う', `${where}\n${JSON.stringify([row, next])}`)
        }
        const [subs, copies] = [row!.id, next.id].map((todo) => all(after, 'SubTasks').filter((sub) => sub.todo_id === todo))
        if (copies.length !== (row!.recurrence_copy_subtasks ? subs.length : 0) || copies.some((sub) => sub.done || sub.progress)) this.fail('次回分のサブタスクが違う', `${where}\n${JSON.stringify([subs, copies])}`)
      }
    }
    if (route === 'POST /todos/:id/subtasks' && !resent) { same(after.SubTasks.get((reply as Row).id), ['title', 'assignee_id', 'start_date', 'due_date', 'status']); matches('SubTasks', reply as Row) }
    if (route === 'PUT /subtasks/:id') {
      const sub = after.SubTasks.get(id)
      same(sub, ['title', 'description', 'assignee_id', 'start_date', 'due_date', ...(body.status === undefined ? ['progress'] : ['status'])])
      if (body.status === undefined && body.done !== undefined && Boolean(sub!.done) !== body.done) this.fail('チェックが変わっていない', where)
      matches('SubTasks', reply as Row)
    }
    // 止まった計測は、始めた時刻から今までの作業ログになる（席を離れた時間を除く操作だけは別）
    for (const change of x.changes) {
      if (change.table !== 'RunningState' || !change.before || route === 'POST /desktop/timer/cut' || !after.Todos.has(change.before.todo_id)) continue
      const { user_id: who, todo_id: todo, start_time: from } = change.before
      if (!x.changes.some((item) => item.table === 'WorkLogs' && !item.before && item.after!.user_id === who && item.after!.todo_id === todo && item.after!.start_time === from && item.after!.end_time === new RealDate(clock).toISOString())) this.fail('止めた計測が作業ログに残らない', where)
    }
    if (route.endsWith('/move') && /tweets|progress-notes/.test(route)) {
      // 投稿を移しても、番号・返信のつながり・日時・リアクションは同じまま
      const view = (snap: Snapshot): string => JSON.stringify(snap.Tweets.has(id) ? [
        all(snap, 'Tweets').filter((item) => item.thread_id === id).map((item) => [item.id, item.parent_id, item.user_id, item.body, item.created_at, item.updated_at]),
        all(snap, 'TweetReactions').filter((item) => snap.Tweets.get(item.tweet_id)!.thread_id === id).map((item) => [item.tweet_id, item.user_id, item.emoji, item.created_at])
      ].map((rows) => rows.map(String).sort()) : [
        [...[snap.ProgressNotes.get(id)!].map((item) => [item.id, null, item.user_id, item.body, item.created_at, item.updated_at]), ...all(snap, 'ProgressNoteComments').filter((item) => item.note_id === id).map((item) => [item.id, item.parent_comment_id ?? id, item.user_id, item.body, item.created_at, item.updated_at])],
        [...all(snap, 'ProgressNoteReactions').filter((item) => item.note_id === id).map((item) => [item.note_id, item.user_id, item.emoji, item.created_at]), ...all(snap, 'ProgressCommentReactions').filter((item) => snap.ProgressNoteComments.get(item.comment_id)?.note_id === id).map((item) => [item.comment_id, item.user_id, item.emoji, item.created_at])]
      ].map((rows) => rows.map(String).sort()))
      if (view(before) !== view(after)) this.fail('移した投稿の中身が違う', `${where}\n${view(before)}\n${view(after)}`)
    }
    if (route === 'POST /desktop/timer/cut') {
      const running = before.RunningState.get(user)!
      const [from, to] = [Math.max(Date.parse(body.from), Date.parse(running.start_time)), Math.min(Date.parse(body.to), clock)]
      const kept = x.changes.filter((change) => change.table === 'WorkLogs').reduce((sum, change) => sum + change.after!.duration_seconds, 0)
      const whole = (clock - Date.parse(running.start_time) - (to - from) - (body.resume ? clock - to : 0)) / 1000
      // 1分より短い続きは残さない
      if (kept > whole + 1 || kept < whole - 61 || Boolean(body.resume) !== after.RunningState.has(user)) this.fail('席を離れた時間を除いた残りが違う', `${where}\n残った秒 ${kept} 期待 ${whole}\n${JSON.stringify(running)}`)
    }
    if (route === 'POST /batch-todos' && body.expected && body.kind === 'shift' && !body.business) {
      for (const key of body.ids as string[]) {
        const [old, now] = [before.Todos.get(key)!, after.Todos.get(key)!]
        if (all(after, 'TodoDependencies').some((edge) => edge.successor_todo_id === key) || all(after, 'SubTasks').some((sub) => sub.todo_id === key && sub.due_date)) continue
        for (const field of DATES) if (now[field] !== (old[field] && plusDays(old[field], body.days))) this.fail('一括で動かした日数が違う', `${where}\n${JSON.stringify([old, now])}`)
      }
    }
    if (route === 'POST /batch-todos' && body.expected && body.kind !== 'shift') for (const key of body.ids as string[]) {
      if ((after.Todos.get(key)![body.kind === 'assign' ? 'assignee_id' : 'category_id'] ?? null) !== body.value) this.fail('一括の変更が入っていない', `${where}\n${key}`)
    }
    if (route === 'POST /steps') {
      const { kind, id: item, title, titles, target, done, to } = body.action
      const step = after.WorkSteps.get(item), old = before.WorkSteps.get(item)
      const added = x.changes.filter((change) => change.table === 'WorkSteps' && !change.before).map((change) => change.after!)
      const right = kind === 'add' ? added.map((row) => row.title).join('|') === titles.map((text: string) => text.trim()).join('|') && added.every((row) => row.subtask_id === body.sub && !row.done)
        : kind === 'check' ? Boolean(step!.done) === done : kind === 'rename' ? step!.title === title.trim() : kind === 'move' ? (step!.subtask_id ?? null) === target : kind === 'remove' ? !step
          : kind === 'promote' ? !step && x.changes.some((change) => change.table === 'SubTasks' && !change.before && change.after!.title === old!.title && change.after!.done === old!.done)
            : kind === 'demote' ? added.length === 1 && added[0].done === before.SubTasks.get(body.sub)!.done : kind === 'order' ? Boolean(after.WorkSteps.get(to)) : true
      if (!right) this.fail('チェック項目の操作が入っていない', `${where}\n${describe(x.changes)}`)
    }
    if (route.endsWith('/reactions') && x.changes.filter((change) => change.table.endsWith('Reactions')).length !== 1) this.fail('リアクションが1つだけ変わっていない', `${where}\n${describe(x.changes)}`)
    if (route === 'PUT /meetings/:id/note') {
      const note = after.MeetingNotes.get(`${id}|${body.memberId}`)
      const { conflict, note: shown } = reply as Row
      if ((note?.body ?? '') !== (conflict ? shown.body : body.body) || (conflict && x.changes.length)) this.fail('定例のメモが保存されていない', `${where}\n${JSON.stringify([reply, note])}`)
    }
    if (route === 'POST /timer/start' && after.RunningState.get(user)?.todo_id !== body.todoId) this.fail('計測が始まっていない', where)
    if (route === 'POST /timer/stop' && after.RunningState.has(user)) this.fail('計測が止まっていない', where)
    if (op.method === 'DELETE') for (const table of ['Todos', 'SubTasks', 'TodoDependencies', 'DailyPlanItems', 'ProgressNotes', 'ProgressNoteComments', 'Tweets', 'Categories', 'CompanyDays', 'Meetings']) if (after[table].has(id)) this.fail('消えていない', where)
    if (/^PUT \/(progress-notes|progress-note-comments|tweets)\/:id$/.test(route)) {
      const post = after.ProgressNotes.get(id) ?? after.ProgressNoteComments.get(id) ?? after.Tweets.get(id)
      if (post?.body !== String(body.body).trim()) this.fail('投稿が直っていない', where)
    }
  }

  /** 同じ送信番号の送り直しで増えない */
  private repeat(x: Context, where: string): void {
    const key = x.body.requestId && `${x.op.who}:${x.body.requestId}`
    if (!key || x.op.invalid) return
    // 前の1件が消されたあとなら、もう一度作ってよい
    const id = x.body.requestId as string
    const there = ['Todos', 'SubTasks', 'ProgressNotes', 'ProgressNoteComments', 'Tweets', 'DesktopRequests'].some((table) => [id, `report-${id}`, `${this.ids[x.op.who]}|${id}`].some((item) => x.before[table].has(item)))
    if (this.sent.has(key) && there && x.changes.length) this.fail('送り直しで二重になった', `${where}\n${describe(x.changes)}`)
    this.sent.set(key, x.op.id)
  }

  /** この操作が戻そうとしている操作。並びを減らして元の操作の中身が変わったときは、比べない */
  private undoOf(op: Op): Undoable | undefined {
    const undo = this.undoable.get(op.undoOf ?? -1)
    return undo && undoDrafts(undo.op, this.outcomes.get(undo.op.id)!.body, undo.before).some((draft) => JSON.stringify(draft.body) === JSON.stringify(op.body)) ? undo : undefined
  }

  /** 「元に戻す」で、控えたとおりの行に戻ったか */
  private restored(x: Context, where: string): void {
    const { op, before, after, changes } = x
    const undo = this.undoOf(op)
    if (undo && !op.invalid) {
      const immediate = this.lastWrite === undo.op
      const dates = (row?: Row): string => JSON.stringify(row && [row.start_date, row.due_date])
      const skipped = ((this.outcomes.get(op.id)?.body ?? {}) as Row)?.skipped
      for (const table of ['Todos', 'SubTasks']) {
        for (const [key, row] of undo.before[table]) {
          // 日程は、あとから押しても、変えた行が全部元の日付になる（一括だけは、戻せなかった件数を返す）
          const changed = dates(row) !== dates(undo.after[table].get(key)) && undo.after[table].has(key)
          const scheduled = x.body.kind === 'undo' || x.body.undo_schedule || (x.body.undo && !skipped)
          if ((immediate || changed) && scheduled && after[table].has(key) && dates(row) !== dates(after[table].get(key))) this.fail('元に戻しても日付が戻らない', `${where}\n元 ${dates(row)} 今 ${dates(after[table].get(key))} ${JSON.stringify(row)}\n元の操作: ${JSON.stringify(undo.op)}`)
        }
      }
      if (immediate) this.exactly(undo, after, where, x)
    }
    if (changes.length) this.undoable.set(op.id, { op, before, after })
    if (this.undoable.size > 60) this.undoable.delete(this.undoable.keys().next().value!)
  }

  /** ほかに何も変わっていないときは、全部の表が元どおりになる */
  private exactly(undo: Undoable, after: Snapshot, where: string, x: Context): void {
    // work_state は、見える状態（status）が同じならよい
    // recurrence_basis は、日付を変える前の日付を控えておく列。戻したあとも残るが、次の日付は変わらない
    const loose = new Set(['updated_at', 'edit_version', 'work_state', 'recurrence_basis'])
    // 一括の担当変更は、無効にしたメンバーには戻さず、戻さなかった件数を返す
    if (undo.op.body?.kind === 'assign' && all(after, 'Users').some((row) => !row.is_active)) return
    const full = !undo.op.body?.stepDecision
    const tables = ['Todos', 'SubTasks', 'TodoDependencies', 'SubTaskChecks', 'WorkSteps', 'StepAuto', 'Categories', 'TodoCoAssignees', 'WorkLogs']
    for (const table of full ? tables : []) {
      for (const [key, row] of undo.before[table]) {
        const now = after[table].get(key)
        const cols = Object.keys(row).filter((col) => !loose.has(col) && !(table === 'TodoDependencies' && col === 'created_at') && now?.[col] !== row[col])
        if (!now || cols.length) this.fail('すぐに元に戻しても同じにならない', `${where}\n${table} ${key} ${now ? cols.map((col) => `${col}: 元 ${row[col]} 今 ${now[col]}`) : '行がない'}\n元の操作: ${JSON.stringify(undo.op)}`)
      }
      // 完了にしたときの次回分と、止まった計測の記録は残る
      if (!['Todos', 'SubTasks', 'WorkSteps', 'TodoCoAssignees', 'WorkLogs'].includes(table)) for (const key of after[table].keys()) if (!undo.before[table].has(key)) this.fail('元に戻したのに行が増えた', `${where}\n${table} ${JSON.stringify(after[table].get(key))}`)
    }
    if (/archive/.test(x.route)) {
      const unread = (snap: Snapshot): string => all(snap, 'Notifications').filter((row) => row.type === 'task_assigned' && !row.read_at).map((row) => row.id).sort().join()
      if (unread(undo.before) !== unread(after)) this.fail('元に戻しても担当の知らせが戻らない', where)
    }
  }

  /** 知らせ: 自分には出さず、1人に1件まで。未読の数が変わった人には必ず伝える */
  private notices(x: Context, where: string): void {
    const added = x.changes.filter((change) => change.table === 'Notifications' && !change.before).map((change) => change.after!).filter((row) => !['task_due', 'reminder', 'report_reminder'].includes(row.type))
    const seen = new Set<string>()
    for (const row of added) {
      const key = `${row.user_id} ${x.route === 'POST /batch-todos' || ['task_ready', 'request_done'].includes(row.type) ? row.id : ''}`
      if (seen.has(key)) this.fail('1回の操作で同じ人に2件知らせた', `${where}\n${JSON.stringify(added)}`)
      seen.add(key)
    }
    this.mustTell(x, where)
    const touched = new Set(x.changes.filter((change) => change.table === 'Notifications' && (change.before?.read_at ?? null) === null && (change.after ?? change.before)!.type !== 'task_due').map((change) => (change.after ?? change.before)!.user_id as string))
    for (const name of NAMES) if (touched.has(this.ids[name])) this.told.add(name)
  }

  /** 新しく担当にした人・「@名前」で呼んだ人・返信した相手には、オフにしていないかぎり必ず届く */
  private mustTell({ op, route, body, before, after, user, changes }: Context, where: string): void {
    if (op.invalid) return
    const wants = (who: string, type: string): boolean => who !== user && Boolean(after.Users.get(who)?.is_active) && after.NotificationPreferences.get(`${who}|${type}`)?.enabled !== 0
    const notices = all(after, 'Notifications')
    const people = (snap: Snapshot, todo: string): string[] => [snap.Todos.get(todo)?.assignee_id, ...all(snap, 'TodoCoAssignees').filter((row) => row.todo_id === todo).map((row) => row.user_id)].filter(Boolean)
    if (route === 'POST /todos' || (route === 'PUT /todos/:id' && ('assignee_id' in body || 'co_assignee_ids' in body)) || (route === 'POST /batch-todos' && body.kind === 'assign')) {
      for (const change of changes) {
        if (change.table !== 'Todos' || !change.after || change.after.recurrence_source_id) continue
        const had = people(before, change.key)
        for (const who of people(after, change.key)) if (!had.includes(who) && wants(who, 'task_assigned') && !notices.some((row) => row.type === 'task_assigned' && row.todo_id === change.key && row.user_id === who) && !this.quiet.has(`${change.key} ${who}`) && !(this.taken.get(`${change.key} ${who} ${user}`)! > clock - 5 * 60000)) this.fail('担当にした人に知らせが届かない', `${where}\n${who}`)
        // 同じ人がすぐ戻したときは、選び間違いを直しただけなので知らせ直さない
        for (const who of had) if (!people(after, change.key).includes(who)) this.taken.set(`${change.key} ${who} ${user}`, clock)
        // 受け取らない設定のあいだに担当になった人は、同じ人が外して戻しても知らせないので控えておく
        for (const who of people(after, change.key)) if (!had.includes(who) && !wants(who, 'task_assigned')) this.quiet.add(`${change.key} ${who}`)
      }
    }
    const made = changes.find((change) => !change.before && ['ProgressNotes', 'ProgressNoteComments', 'Tweets'].includes(change.table))?.after
    if (!made || route.endsWith('/move')) return
    const note = made.note_id ? after.ProgressNotes.get(made.note_id)! : made
    if (note.todo_id && after.Todos.get(note.todo_id)!.personal_owner_id) return
    const told = new Set(changes.filter((change) => change.table === 'Notifications' && !change.before).map((change) => change.after!.user_id as string))
    const names: Record<string, string> = { '@葵': this.ids.aoi, '＠健': this.ids.ken, '@健': this.ids.ken, '@里奈': this.ids.rina, '@管理': this.ids.boss }
    for (const [name, who] of Object.entries(names)) if (made.body.includes(name) && wants(who, 'mention') && !told.has(who)) this.fail('「@名前」の人に知らせが届かない', `${where}\n${name}`)
    const replied = [made.note_id && note.user_id, made.parent_comment_id && after.ProgressNoteComments.get(made.parent_comment_id)?.user_id, made.thread_id !== made.id && after.Tweets.get(made.thread_id)?.user_id, after.Tweets.get(made.parent_id)?.user_id].filter(Boolean) as string[]
    for (const who of replied) if (wants(who, 'progress_reply') && !told.has(who)) this.fail('返信した相手に知らせが届かない', `${where}\n${who}`)
  }

  /** 見えないはずのタスクの番号・文が、応答に入っていないか */
  private noSecrets(who: Name, value: unknown, snap: Snapshot, where: string, strict = false): void {
    const viewer = this.ids[who]
    if (who === 'boss' && !strict) return
    const text = JSON.stringify(value)
    if (!text) return
    const { ids, words } = this.secrets(snap, viewer)
    if (!ids.size) return
    for (const id of text.replace(/"(recurrence_source_id|cause_todo_id)":"[^"]*"/g, '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}/g) ?? []) if (ids.has(id)) { this.fail('ほかの人の自分だけのタスクの番号が見える', `${where}\n${who} ${id} ${text.slice(Math.max(0, text.indexOf(id) - 200), text.indexOf(id) + 200)}`); return }
    for (const word of text.match(TOKEN) ?? []) if (words.has(word)) { this.fail('ほかの人の自分だけのタスクの文が見える', `${where}\n${who} ${word} ${text.slice(Math.max(0, text.indexOf(word) - 200), text.indexOf(word) + 200)}`); return }
  }

  private secretCache = new WeakMap<Snapshot, Map<string, { ids: Set<string>; words: Set<string> }>>()
  private secrets(snap: Snapshot, viewer: string): { ids: Set<string>; words: Set<string> } {
    const cached = this.secretCache.get(snap) ?? new Map<string, { ids: Set<string>; words: Set<string> }>()
    this.secretCache.set(snap, cached)
    const found = cached.get(viewer)
    if (found) return found
    const hidden = { ids: new Set<string>(), words: new Set<string>() }
    const open = new Set<string>()
    const add = (row: Row, todoId: string, texts: string[], id = row.id): void => {
      const owner = snap.Todos.get(todoId)?.personal_owner_id
      const secret = owner && owner !== viewer
      if (secret) hidden.ids.add(id.replace(/^report-/, ''))
      for (const text of texts) for (const word of String(row[text] ?? '').match(TOKEN) ?? []) (secret ? hidden.words : open).add(word)
    }
    for (const row of snap.Todos.values()) add(row, row.id, ['title', 'description', 'memo'])
    for (const row of snap.SubTasks.values()) add(row, row.todo_id, ['title', 'description'])
    for (const row of snap.WorkSteps.values()) add(row, row.todo_id, ['title'])
    for (const row of snap.WorkLogs.values()) add(row, row.todo_id, ['note'])
    for (const row of snap.ProgressNotes.values()) add(row, row.todo_id, ['body'])
    for (const row of snap.ProgressNoteComments.values()) add(row, snap.ProgressNotes.get(row.note_id)!.todo_id, ['body'])
    for (const row of snap.TodoChangeLogs.values()) if (!snap.Todos.get(row.todo_id)?.personal_owner_id) for (const word of `${row.old_value} ${row.new_value}`.match(TOKEN) ?? []) open.add(word)
    // 共有だったころの題名は、共有のほうの知らせに残っていてよい
    for (const row of snap.Notifications.values()) if (row.user_id === viewer) for (const word of String(row.body).match(TOKEN) ?? []) open.add(word)
    for (const word of open) hidden.words.delete(word)
    cached.set(viewer, hidden)
    return hidden
  }

  // ─── 読む側 ─────────────────────────────────────────────────────────────────
  /** 全員の画面を読み直し、知らせだけで追いついているか、数が行から数え直した数と同じかを確かめる */
  private async check(): Promise<void> {
    await Promise.all(Object.values(this.clients).map((client) => client.settle()))
    for (const client of Object.values(this.clients)) client.deliver()
    // 全員の分は時間がかかるので、2人ずつ代わる代わる読む。残りの人の画面は、次の番まで古いままにする
    const turn = this.turn++
    for (const client of NAMES.filter((_, i) => i % 2 === turn % 2).map((name) => this.clients[name])) {
      const view: Record<string, unknown> = {}
      for (const name of Object.keys(RESOURCES)) {
        const known = client.known(name)
        // 消したタスクのサブタスクは画面に残っても、親がないので出ない
        const was = known && !known.dirty ? still(name === 'subtasks' ? (known.value as Row[]).filter((row) => this.snapshot().Todos.has(row.todo_id)) : known.value) : undefined
        if (known) known.dirty = true
        await client.load(name)
        view[name] = client.known(name)!.value
        // 期限の知らせは、読んだときに作られる
        if (was !== undefined && name !== 'notifications' && was !== still(view[name])) this.fail('ほかの人の変更が画面に届かない', `${client.name} ${RESOURCES[name].url()}\n${firstDifference(was, still(view[name]))}`)
      }
      const snap = this.snapshot()
      for (const [name, value] of Object.entries(view)) this.noSecrets(client.name, value, snap, RESOURCES[name].url(), ['discussions', 'meetings', 'meeting', 'team', 'overview', 'digest', 'notifications'].includes(name))
      this.lists(client, view as Record<string, Row[]>, snap)
      await this.numbers(client, view, snap)
      await this.details(client, snap)
    }
    this.throwIfBroken()
  }

  private equal(what: string, client: Client, actual: unknown, expected: unknown): void {
    const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
    if (a !== b) this.fail(`数え直すと違う（${what}）`, `${client.name}\n返った値 ${a}\n行から ${b}`)
  }

  private lists(client: Client, view: Record<string, Row[]>, snap: Snapshot): void {
    const sees = (todoId: string): boolean => { const owner = snap.Todos.get(todoId)!.personal_owner_id; return !owner || owner === client.id || client.name === 'boss' }
    const ids = (rows: Row[]): string[] => rows.map((row) => row.id as string).sort()
    const mine = all(snap, 'Todos').filter((todo) => sees(todo.id))
    this.equal('タスク一覧', client, ids(view.todos), ids(mine))
    this.equal('サブタスク一覧', client, ids(view.subtasks), ids(all(snap, 'SubTasks').filter((row) => sees(row.todo_id))))
    this.equal('チェック項目', client, ids(view.steps), ids(all(snap, 'WorkSteps').filter((row) => sees(row.todo_id))))
    this.equal('依存関係', client, ids(view.dependencies), ids(all(snap, 'TodoDependencies')))
    this.equal('今日の予定', client, ids(view.plan), ids(all(snap, 'DailyPlanItems').filter((row) => row.user_id === client.id && row.plan_date === today())))
    this.equal('作業ログ', client, ids(view.worklogs), ids(all(snap, 'WorkLogs').filter((row) => row.user_id === client.id && row.start_time >= localMidnight(13))))
    const inRange = (times: string[]): boolean => { const last = dateKey(Date.parse(times.sort().pop()!)); return monthAgo() <= last && last <= today() }
    const replies = new Map<string, Row[]>()
    for (const row of snap.ProgressNoteComments.values()) replies.set(row.note_id, [...(replies.get(row.note_id) ?? []), row])
    const notes = all(snap, 'ProgressNotes').filter((note) => sees(note.todo_id) && inRange([note.created_at, ...(replies.get(note.id) ?? []).map((row) => row.created_at)]))
    this.equal('進捗ログ', client, ids(view.timeline), ids(notes))
    this.equal('進捗ログの返信', client, ids(view.timeline.flatMap((note) => flatten(note.comments))), ids(notes.flatMap((note) => replies.get(note.id) ?? [])))
    this.equal('返信の数', client, view.timeline.map((note) => note.comment_count), view.timeline.map((note) => flatten(note.comments).length))
    const threads = new Map<string, Row[]>()
    for (const row of snap.Tweets.values()) threads.set(row.thread_id, [...(threads.get(row.thread_id) ?? []), row])
    const shown = [...threads].filter(([, rows]) => inRange(rows.map((row) => row.created_at)))
    this.equal('つぶやき', client, ids(view.tweets.flatMap((tweet) => [tweet, ...flatten(tweet.comments)])), ids(shown.flatMap(([, rows]) => rows)))
    this.equal('つぶやきの返信の数', client, view.tweets.map((tweet) => tweet.comment_count), view.tweets.map((tweet) => flatten(tweet.comments).length))
    const reactions = (rows: Row[]): string[] => rows.flatMap((row) => (row.reactions as Row[]).flatMap((item) => (item.reactors as Row[]).map((user) => `${row.id} ${item.emoji} ${user.user_id} ${item.count} ${item.reacted_by_me}`))).sort()
    const stored = (rows: Row[], key: string): string[] => rows.map((row) => {
      const same = rows.filter((other) => other[key] === row[key] && other.emoji === row.emoji)
      return `${row[key]} ${row.emoji} ${row.user_id} ${same.length} ${same.some((other) => other.user_id === client.id)}`
    })
    const noteIds = new Set(ids(notes)), replyIds = new Set(ids(notes.flatMap((note) => replies.get(note.id) ?? [])))
    this.equal('リアクション', client, reactions(view.timeline.flatMap((note) => [note, ...flatten(note.comments)])),
      [...stored(all(snap, 'ProgressNoteReactions').filter((row) => noteIds.has(row.note_id)), 'note_id'), ...stored(all(snap, 'ProgressCommentReactions').filter((row) => replyIds.has(row.comment_id)), 'comment_id')].sort())
    this.equal('相談', client, ids(view.discussions), ids(all(snap, 'ProgressNotes').filter((note) => note.needs_discussion && !snap.Todos.get(note.todo_id)!.personal_owner_id)))
    // 定例: 件数と、前回の宿題
    const ended = all(snap, 'Meetings').filter((row) => row.ended_at && !row.discarded)
    const decided = all(snap, 'MeetingTodos').map((row) => ({ ...row, todo: snap.Todos.get(row.todo_id)! }) as Row).filter((row) => !row.todo.personal_owner_id)
    const dropped = (todo: Row): boolean => Boolean(todo.archived_at) && !todo.completed_at
    this.equal('過去の定例', client, view.meetings.map((row) => `${row.id} ${row.note_count} ${row.task_count}`).sort(),
      ended.map((row) => `${row.id} ${all(snap, 'MeetingNotes').filter((note) => note.meeting_id === row.id && note.body.trim()).length} ${decided.filter((item) => item.meeting_id === row.id && !dropped(item.todo)).length}`).sort())
    const overview = view.meeting as unknown as Row
    const previous = ended.sort((a, b) => a.started_at < b.started_at ? 1 : -1)[0]
    this.equal('前回の定例', client, overview.previous?.id, previous?.id)
    this.equal('前回の宿題', client, (overview.homework as Row[]).map((row) => row.todo_id).sort(), decided.filter((row) => ended.some((item) => item.id === row.meeting_id) && !dropped(row.todo)
      && (row.meeting_id === previous.id || !row.todo.completed_at || row.todo.completed_at >= previous.started_at)).map((row) => row.todo_id).sort())
    for (const sub of view.subtasks) {
      if (sub.recurrence === 'daily' && !sub.recurrence_workdays && sub.done && !finished(snap.Todos.get(sub.todo_id)!) && dateKey(Date.parse(sub.completed_at)) !== today()) this.fail('毎日の項目が、前の日のチェックのまま', JSON.stringify(sub))
    }
    for (const item of view.checks) {
      // 繰り返しの項目: 済みの表示と、今の回の記録が同じ
      const sub = snap.SubTasks.get(item.subtask_id)!
      const records = all(snap, 'SubTaskChecks').filter((row) => row.subtask_id === sub.id)
      // 前の回のチェックが外れたあとで曜日などを変えると、その記録が今の回に入ることはある
      const wrong = sub.done ? !item.checked_keys.includes(item.current_key) : records.some((row) => row.period_key === item.current_key)
      if (item.current_key && !finished(snap.Todos.get(sub.todo_id)!) && wrong) this.fail('項目の済みと、今の回の記録が違う', `${client.name}\n${JSON.stringify([sub, item, records])}`)
    }
  }

  private async numbers(client: Client, view: Record<string, unknown>, snap: Snapshot): Promise<void> {
    const team = view.team as Row
    const todos = all(snap, 'Todos').filter((todo) => !todo.personal_owner_id && todo.status !== 'archived')
    const open = todos.filter((todo) => todo.status !== 'done')
    const late = (todo: Row): boolean => Boolean(todo.due_date) && todo.due_date < today()
    const soon = (todo: Row): boolean => Boolean(todo.due_date) && todo.due_date >= today() && todo.due_date <= plusDays(today(), 3)
    const keys = (rows: Row[], key: string): string[] => rows.map((row) => row[key] as string).sort()
    this.equal('期限超過', client, keys(team.overdue, 'todo_id'), keys(open.filter(late), 'id'))
    this.equal('期限が近い', client, keys(team.dueSoon, 'todo_id'), keys(open.filter(soon), 'id'))
    const week = localMidnight(6)
    const co = (todo: Row): string[] => all(snap, 'TodoCoAssignees').filter((row) => row.todo_id === todo.id).map((row) => row.user_id)
    const loggedFrom = (since: string, user: string): number => all(snap, 'WorkLogs').filter((log) => log.user_id === user && log.start_time >= since && !snap.Todos.get(log.todo_id)!.personal_owner_id).reduce((sum, log) => sum + log.duration_seconds, 0)
    for (const load of team.workloads as Row[]) {
      const own = open.filter((todo) => todo.assignee_id === load.user_id)
      const silent = own.filter((todo) => !todo.list_mode && (todo.status === 'active' || (todo.status === 'not_started' && todo.start_date && todo.start_date < today()))
        && !all(snap, 'ProgressNotes').some((note) => note.todo_id === todo.id && note.created_at >= week && (note.user_id === todo.assignee_id || co(todo).includes(note.user_id)))
        && !all(snap, 'TodoChangeLogs').some((log) => log.todo_id === todo.id && log.field === 'memo' && log.created_at >= week))
      const running = snap.RunningState.get(load.user_id)
      // 日をまたいだ計測は、止めた記録と同じく始めた日に数える
      const runs = running && running.start_time >= localMidnight() && !snap.Todos.get(running.todo_id)!.personal_owner_id ? Math.floor((clock - Date.parse(running.start_time)) / 1000) : 0
      this.equal('メンバーの負荷', client, [load.active_tasks, load.on_hold_tasks, load.overdue_tasks, load.unreported_tasks, load.today_minutes],
        [own.filter((todo) => todo.status !== 'on_hold').length, own.filter((todo) => todo.status === 'on_hold').length, own.filter(late).length, silent.length, Math.round((loggedFrom(localMidnight(), load.user_id) + runs) / 60)])
    }
    this.equal('計測中', client, keys(team.now, 'user_id'), [...snap.RunningState.keys()].sort())
    for (const assignee of [undefined, client.id, '']) {
      const { summary, categories } = (await this.read(client, `/overview${assignee === undefined ? '' : `?assigneeId=${assignee}`}`)) as Row
      const rows = todos.filter((todo) => assignee === undefined || (assignee === '' ? !todo.assignee_id && !co(todo).length : todo.assignee_id === assignee || co(todo).includes(assignee)))
      const active = rows.filter((todo) => todo.status !== 'done')
      this.equal('概要', client, [summary.totalTasks, summary.activeTasks, summary.doneTasks, summary.overdueTasks, summary.dueSoonTasks], [rows.length, active.length, rows.length - active.length, active.filter(late).length, active.filter(soon).length])
      this.equal('カテゴリ別の合計', client, (categories as Row[]).reduce((sum, row) => sum + row.totalTasks, 0), rows.length)
    }
    const visible = todos.filter((todo) => !snap.Categories.get(todo.category_id)?.is_private)
    const { summary: plain } = (await this.read(client, '/overview?includePrivate=false')) as Row
    this.equal('概要（非公開カテゴリを除く）', client, [plain.totalTasks, plain.doneTasks, plain.overdueTasks], [visible.length, visible.filter((todo) => todo.status === 'done').length, visible.filter((todo) => todo.status !== 'done' && late(todo)).length])
    for (const [name, own] of [['digest', false], ['ownDigest', true]] as const) {
      const from = weekAgo()
      const within = (time: string | null): boolean => Boolean(time) && from <= dateKey(Date.parse(time!)) && dateKey(Date.parse(time!)) <= today()
      const counts = (todoId: string): boolean => { const owner = snap.Todos.get(todoId)!.personal_owner_id; return !owner || (own && owner === client.id) }
      const reported = (view[name] as Row).users as Row[]
      this.equal('レポートの人', client, keys(reported, 'user_id'), own ? [client.id] : all(snap, 'Users').filter((user) => user.is_active).map((user) => user.id).sort())
      for (const person of reported) {
        const id = person.user_id as string
        const pick = (table: string, by: string, time: string): string[] => all(snap, table).filter((row) => row[by] === id && within(row[time]) && counts(row.todo_id ?? row.id)).map((row) => row.id).sort()
        this.equal('レポートの追加したタスク', client, keys(person.added_todos, 'id'), pick('Todos', 'created_by', 'created_at'))
        this.equal('レポートの追加したサブタスク', client, keys(person.added_subtasks, 'id'), pick('SubTasks', 'created_by', 'created_at'))
        this.equal('レポートの進捗ログ', client, keys(person.notes, 'id'), pick('ProgressNotes', 'user_id', 'created_at'))
        this.equal('レポートの返信', client, keys(person.comments, 'id'), all(snap, 'ProgressNoteComments').filter((row) => row.user_id === id && within(row.created_at) && counts(snap.ProgressNotes.get(row.note_id)!.todo_id)).map((row) => row.id).sort())
        const finisher = (todo: Row): string | undefined => this.completedBy.get(`${todo.id} ${todo.completed_at}`)
        this.equal('レポートの完了したタスク', client, keys(person.completed_todos, 'id'), all(snap, 'Todos').filter((todo) => ['done', 'archived'].includes(todo.status) && within(todo.completed_at) && counts(todo.id) && finisher(todo) === id).map((todo) => todo.id).sort())
        const logs = all(snap, 'WorkLogs').filter((row) => row.user_id === id && within(row.start_time) && counts(row.todo_id))
        this.equal('レポートの作業時間', client, [person.work_log_count, person.work_minutes], [logs.length, Math.round(logs.reduce((sum, row) => sum + row.duration_seconds, 0) / 60)])
        this.equal('レポートの変更', client, keys(person.task_changes, 'id'), all(snap, 'TodoChangeLogs').filter((row) => row.user_id === id && within(row.created_at) && row.change_reason !== 'dependency' && counts(row.todo_id)).map((row) => row.id).sort())
      }
    }
    // 未読の数と、期限の知らせ
    const unread = (view.notifications as Row[]).filter((row) => !row.read_at)
    this.equal('未読の数', client, ((await this.read(client, '/notifications/unread-count')) as Row).unread, unread.length)
    const now = this.snapshot()
    this.equal('未読の一覧', client, keys(unread, 'id'), all(now, 'Notifications').filter((row) => row.user_id === client.id && !row.read_at).map((row) => row.id).sort())
    for (const row of unread) {
      if (row.type !== 'task_due') continue
      const todo = now.Todos.get(row.todo_id)!
      if (finished(todo) || !(todo.due_date <= plusDays(today(), 3)) || !(todo.assignee_id === client.id || co(todo).includes(client.id)) || !row.body.includes(todo.title)) this.fail('期限の知らせがタスクと違う', `${client.name}\n${JSON.stringify([row, todo])}`)
    }
    const spent = (view.worklogs as Row[]).reduce((sum, row) => sum + row.duration_seconds, 0)
    this.equal('作業時間の合計', client, spent, all(now, 'WorkLogs').filter((row) => row.user_id === client.id && row.start_time >= localMidnight(13)).reduce((sum, row) => sum + row.duration_seconds, 0))
  }

  private async read(client: Client, route: string): Promise<unknown> {
    uuidScope = `read:${readCount++}`
    const { status, body } = await client.send('GET', route)
    if (status !== 200) this.fail('読めない', `${client.name} ${route} ${status} ${JSON.stringify(body)}`)
    return body
  }

  /** 1件ずつ読む口と検索。見えないタスクはどこからも読めない */
  private async details(client: Client, snap: Snapshot): Promise<void> {
    const g = new Random(this.at * 31 + client.name.length + this.seed * 1009)
    const todo = g.pick(all(snap, 'Todos'))
    if (todo) {
      const allowed = !todo.personal_owner_id || todo.personal_owner_id === client.id || client.name === 'boss'
      for (const part of ['subtasks', 'worklogs', 'progress-notes', 'changes', 'subscription', 'reminder']) {
        uuidScope = `read:${readCount++}`
        const { status, body } = await client.send('GET', `/todos/${todo.id}/${part}`)
        if (status !== (allowed ? 200 : 404)) this.fail('読めるかどうかが違う', `${client.name} /todos/${todo.id}/${part} ${status}`)
        this.noSecrets(client.name, body, snap, part)
      }
      const { status } = await client.send('GET', `/steps?todo=${todo.id}`)
      if (status !== (allowed ? 200 : 404)) this.fail('読めるかどうかが違う', `${client.name} /steps ${status}`)
    }
    const posts = [...all(snap, 'ProgressNotes').map((row) => ({ ...row, todo: row.todo_id })), ...all(snap, 'ProgressNoteComments').map((row) => ({ ...row, todo: snap.ProgressNotes.get(row.note_id)!.todo_id })), ...all(snap, 'Tweets').map((row) => ({ ...row, todo: null }))] as Row[]
    const wanted = g.pick(posts)?.body.match(TOKEN)?.[0]
    if (wanted) {
      const { hits, total } = (await this.read(client, `/records/search?limit=100&q=${encodeURIComponent(wanted)}`)) as Row
      const expected = posts.filter((row) => row.body.includes(wanted) && (!row.todo || [null, client.id].includes(snap.Todos.get(row.todo)!.personal_owner_id))).map((row) => row.id).sort()
      const found = (hits as Row[]).filter((row) => row.kind !== 'meeting').map((row) => row.id).sort()
      this.equal('検索', client, found, expected)
      if (total < hits.length) this.fail('検索の件数が違う', `${total} ${hits.length}`)
    }
    for (const range of [`date=${today()}`, `from=${monthAgo()}&to=${today()}`]) this.noSecrets(client.name, await this.read(client, `/progress-notes/timeline?${range}`), snap, 'timeline')
    for (const route of ['/worklogs/all', `/worklogs/by-date?date=${today()}`, '/markdown', '/team?includePrivate=false', '/overview?includePrivate=false', '/users']) this.noSecrets(client.name, await this.read(client, route), snap, route, true)
  }

  /** サーバーの1分ごとの点検（index.ts と同じ） */
  private tick(day: boolean): void {
    const { m } = this
    uuidScope = `tick:${this.seed}:${clock}`; uuidCount = 0
    if (day) { m.resetRecurringSubTasks(); m.broadcastDataChanged('subtask') }
    const before = this.snapshot()
    const due = all(before, 'TodoReminders').filter((row) => Date.parse(row.remind_at) <= clock)
    const reminded = m.runReminders()
    for (const row of due) {
      const todo = before.Todos.get(row.todo_id)!
      const sent = all(this.snapshot(), 'Notifications').some((item) => item.type === 'reminder' && item.user_id === row.user_id && item.todo_id === row.todo_id && !before.Notifications.has(item.id))
      const wanted = !finished(todo) && (!todo.personal_owner_id || todo.personal_owner_id === row.user_id) && before.NotificationPreferences.get(`${row.user_id}|reminder`)?.enabled !== 0
      if (sent !== wanted || this.snapshot().TodoReminders.has(`${row.todo_id}|${row.user_id}`)) this.fail('「あとで知らせる」が時刻どおりに出ない', JSON.stringify([row, todo, sent]))
    }
    for (const user of [...reminded, ...m.runReportReminders()]) m.sendNotificationChanged(user, m.countUnreadNotifications(user))
    for (const user of Object.values(this.ids)) m.countUnreadNotifications(user)
    for (const problem of brokenRows(this.snapshot())) if (problem.rule !== '保留中のタスクを計測している') this.fail(`点検のあと: ${problem.rule}`, problem.detail)
  }

  private advance(to: number): void {
    const [minute, day] = [Math.floor(clock / 60000), today()]
    clock = to
    if (Math.floor(to / 60000) === minute) return
    this.tick(today() !== day)
    if (today() !== day) for (const client of Object.values(this.clients)) client.forget()
  }

  /** 操作（同時なら何件か）を送り、確かめる */
  async play(group: Op[]): Promise<void> {
    this.at = group[0].id
    this.advance(group[0].at)
    this.group = group
    this.told.clear()
    await Promise.all(group.map((op) => this.clients[op.who].send(op.method, op.path, op.body, op.id)))
    this.group = []
    this.entries.push(...group)
    for (const who of this.told) {
      await this.clients[who].settle()
      const unread = all(this.snapshot(), 'Notifications').filter((row) => row.user_id === this.ids[who] && !row.read_at).length
      const count = this.clients[who].inbox.filter((message) => message.type === 'notification:changed').at(-1)?.unreadCount
      if (count !== unread) this.fail('未読の数が本人に伝わらない', `${who} 伝わった数 ${count} 実際 ${unread}\n${group.map((op) => `#${op.id} ${op.who} ${op.method} ${op.path} ${JSON.stringify(op.body)}`).join('\n')}`)
    }
    this.throwIfBroken()
  }

  async verify(entry: Check): Promise<void> {
    assert.deepEqual(this.db.pragma('foreign_key_check'), [])
    this.at = entry.id
    this.entries.push(entry)
    this.advance(entry.at)
    this.throwIfBroken()
    await this.check()
  }

  finish(): void {
    assert.equal(this.db.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(this.db.pragma('foreign_key_check'), [])
  }

  // ─── でたらめに進める ───────────────────────────────────────────────────────
  async wander(steps: number): Promise<void> {
    const g = new Random(this.seed * 7919)
    const w = new Words(this.ids)
    const names = Object.keys(KINDS)
    // 種ごとに操作の種類とタスクの数を偏らせ、同じタスクに同じ種類の操作が続けて重なるようにする
    const weight = Object.fromEntries(names.map((name) => [name, KINDS[name].weight * (['todo.create', 'undo'].includes(name) ? 1 : g.pick([0, 0.3, 1, 1, 4])!)]))
    const total = names.reduce((sum, name) => sum + weight[name], 0)
    w.most = g.pick([4, 8, 14, 26])!
    const recent: Op[] = []
    let id = 0
    const draw = async (fresh: boolean): Promise<{ kind: string; who: Name; draft: Draft; invalid?: boolean } | undefined> => {
      let at = g.next() * total
      const kind = names.find((name) => (at -= weight[name]) < 0) ?? names[0]
      const who = g.pick(NAMES)!
      const client = this.clients[who]
      if (fresh) { await client.settle(); client.deliver() }
      for (const need of KINDS[kind].needs) await client.load(need)
      const draft = KINDS[kind].make(client, g, w)
      if (!draft) return
      uuidScope = `spoil:${this.seed}:${id}`; uuidCount = 0
      if (kind.startsWith('member')) return { kind, who: 'boss', draft }
      return g.chance(0.04) ? { kind, who, draft: spoil(draft, g, this.snapshot(), client.id), invalid: true } : { kind, who, draft }
    }
    while (id < steps) {
      const at = clock + (g.chance(0.02) ? g.int(6, 40) * 3600000 : g.chance(0.08) ? g.int(5, 150) * 60000 : g.chance(0.5) ? g.int(1, 900) : g.int(1000, 200000))
      this.advance(at)
      this.throwIfBroken()
      const group: Op[] = []
      const add = (item: { kind: string; who: Name; draft: Draft; invalid?: boolean }): void => {
        group.push({ id: id + group.length, kind: item.kind, who: item.who, at: at + group.length, group: id, ...item.draft, ...(item.invalid && { invalid: true }) })
      }
      const before = this.snapshot()
      const size = g.chance(0.12) ? g.int(2, 4) : 1
      const again = g.chance(0.05) ? g.pick(recent) : undefined
      if (again) add({ kind: 'resend', who: again.who, draft: { method: again.method, path: again.path, body: again.body }, invalid: again.invalid })
      for (let i = again ? 1 : 0; i < size; i++) {
        const item = await draw(!g.chance(0.25))
        if (!item) continue
        add(item)
        if (item.draft.body?.requestId && g.chance(0.05)) add({ ...item, kind: 'resend' })
      }
      if (!group.length) continue
      const single = group.length === 1
      await this.play(group)
      id += group.length
      for (const op of group) {
        const { status, body } = this.outcomes.get(op.id)!
        if (status >= 400 || op.invalid) continue
        recent.push(op)
        if (recent.length > 12) recent.shift()
        const client = this.clients[op.who]
        if (op.kind === 'batch' && (body as Row)?.signature && !op.body!.expected && !op.body!.undo) {
          const next = { id, kind: 'batch', who: op.who, at: clock + 1, group: id, ...post('/batch-todos', { ...op.body, expected: (body as Row).signature }) } as Op
          const now = this.snapshot()
          await this.play([next])
          id++
          const done = this.outcomes.get(next.id)!
          if (done.status < 400) for (const draft of undoDrafts(next, done.body, now)) {
            if (g.chance(0.5)) { await this.play([{ id, kind: 'undo', who: op.who, at: clock + 1, group: id, ...draft, undoOf: next.id }]); id++ }
            else client.undos.push({ kind: 'batch', draft: { ...draft, undoOf: next.id } })
          }
          continue
        }
        if (!single || !this.undoable.has(op.id)) continue
        for (const draft of undoDrafts(op, body, before)) {
          const undo = { ...draft, undoOf: op.id }
          if (g.chance(0.3)) { await this.play([{ id, kind: 'undo', who: op.who, at: clock + g.int(1, 5000), group: id, ...undo }]); id++ }
          else client.undos.push({ kind: op.kind, draft: undo })
        }
        if (client.undos.length > 12) client.undos.shift()
      }
      if (Math.floor(id / READ_EVERY) !== Math.floor((id - group.length) / READ_EVERY)) await this.verify({ check: true, id: id - 0.5, at: clock })
    }
    await this.verify({ check: true, id: id + 0.5, at: clock })
    this.finish()
  }
}

function firstDifference(a: string, b: string): string {
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return `画面 …${a.slice(Math.max(0, i - 300), i + 120)}\n実際 …${b.slice(Math.max(0, i - 300), i + 120)}`
}

// ─── 実行と、失敗した並びを短くする ───────────────────────────────────────────
const startOf = (seed: number): number => Date.parse(['2026-12-25T00:30:00Z', '2027-01-29T01:00:00Z', '2027-02-26T05:00:00Z', '2027-04-28T00:10:00Z', '2027-06-30T07:50:00Z'][seed % 5])

async function replay(m: Modules, seed: number, entries: Entry[]): Promise<Broken | null> {
  const world = new World(m, seed, startOf(seed))
  await world.open()
  try {
    for (let i = 0; i < entries.length;) {
      const entry = entries[i]
      if ('check' in entry) { await world.verify(entry); i++; continue }
      const group: Op[] = []
      while (i < entries.length && !('check' in entries[i]) && (entries[i] as Op).group === entry.group) group.push(entries[i++] as Op)
      await world.play(group)
    }
    return null
  } catch (error) {
    if (error instanceof Broken) return error
    throw error
  } finally {
    await world.close()
  }
}

/** 同じ決まりで落ちるあいだ、操作を半分・4分の1…と抜いていく */
async function shrink(m: Modules, seed: number, entries: Entry[], rule: string): Promise<{ entries: Entry[]; error: Broken } | null> {
  const until = RealDate.now() + 40000
  let best = entries, error = await replay(m, seed, entries)
  if (!error || !error.problems.some((item) => item.rule === rule)) return null
  // 読み直しは時間がかかる。最後の1回だけで出るなら、それだけにする
  const quick = entries.filter((entry, i) => !('check' in entry) || i === entries.length - 1)
  const same = await replay(m, seed, quick)
  if (same?.problems.some((item) => item.rule === rule)) { best = quick; error = same }
  for (let size = Math.ceil(best.length / 2); size >= 1 && RealDate.now() < until;) {
    let cut = false
    for (let from = 0; from < best.length && RealDate.now() < until;) {
      const fewer = [...best.slice(0, from), ...best.slice(from + size)]
      const next = fewer.length ? await replay(m, seed, fewer) : null
      if (next?.problems.some((item) => item.rule === rule)) { best = fewer; error = next; cut = true } else from += size
    }
    if (size === 1 && !cut) break
    size = size === 1 ? 1 : Math.ceil(size / 2)
  }
  return { entries: best, error }
}

test('でたらめな操作を続けても、行・数・見える範囲が食い違わない', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-random-'))
  process.env.TODO_DATA_DIR = dataDir
  const realUuid = crypto.randomUUID, realError = console.error
  crypto.randomUUID = seededUuid
  globalThis.Date = TestDate as DateConstructor
  const logged: string[] = []
  console.error = (...args) => { logged.push(args.map((arg) => arg instanceof Error ? arg.stack : String(arg)).join(' ')) }
  const failures: string[] = []
  let operations = 0
  try {
    const m = await loadModules()
    scheduleTools = await import('../src/shared/schedule-impact')
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
      const world = new World(m, seed, startOf(seed))
      await world.open()
      let broken: Broken | null = null
      try { await world.wander(STEPS) } catch (error) {
        if (!(error instanceof Broken)) { console.log(`種 ${seed}`); throw error }
        broken = error
      } finally { await world.close() }
      operations += world.entries.filter((entry) => !('check' in entry)).length
      if (!broken) continue
      const rule = broken.problems[0].rule
      counting = false
      const short = SHRINK ? await shrink(m, seed, world.entries, rule) : null
      counting = true
      const lines = (short?.entries ?? world.entries.slice(-12)).map((entry) => 'check' in entry ? `  （読み直し）` : `  #${entry.id} ${new RealDate(entry.at).toISOString()} ${entry.who} ${entry.method} ${entry.path} ${JSON.stringify(entry.body ?? {})}${entry.invalid ? ' ［壊した内容］' : ''}`)
      failures.push(`種 ${seed}（RANDOM_SEED=${seed} RANDOM_STEPS=${STEPS}）\n${(short?.error ?? broken).message}\n${short ? '減らした並び' : '最後の12件'}:\n${lines.join('\n')}`)
      if (process.env.RANDOM_STATS) console.log(failures.at(-1) + '\n')
    }
  } finally {
    globalThis.Date = RealDate
    crypto.randomUUID = realUuid
    console.error = realError
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
  if (process.env.RANDOM_STATS) {
    for (const [kind, { ok, refused }] of [...stats].sort()) console.log(`${kind} 成功 ${ok} 断り ${[...refused].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([text, n]) => `${n}×${text}`).join(' / ')}`)
    console.log(`英語のままの断り（壊した内容だけ）\n${[...rough].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([text, n]) => `  ${n}×${text}`).join('\n')}`)
    console.log('サーバーの記録', [...new Set(logged.map((line) => line.slice(0, 300)))].slice(0, 10))
    console.log(`操作 ${operations}`)
  }
  assert.equal(failures.length, 0, `\n${failures.join('\n\n')}`)
})
