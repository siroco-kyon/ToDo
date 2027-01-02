// ガントの「共有用に書き出す」。載せてよいものだけが入ること・件数・遅れの日数・通信しないことを、画面を使わずに確かめる
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const lib = path.join(__dirname, '../src/renderer/src/lib')
function load(...files) {
  const bundle = buildSync({
    stdin: { contents: files.map((file) => `export * from './${file}'`).join('\n'), resolveDir: lib, loader: 'ts' },
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const loaded = { exports: {} }
  new Function('module', 'exports', bundle)(loaded, loaded.exports)
  return loaded.exports
}
const { buildGanttShare, countGanttShare, buildGanttShareHtml, readLightTokens, shareAxis, escapeHtml, SHARE_SCRIPT, SHARE_SCRIPT_HASH, requestedBy, getScheduleHealth, getTodoBar } =
  load('ganttShare', 'ganttShareHtml', 'assigneeFilter', 'ganttBars')

const todayKey = '2027-01-15'
const user = (id, display_name, color = '#4F46E5') => ({ id, username: `LOGIN_${id}`, display_name, color, role: 'member', is_active: 1, created_at: '', updated_at: '' })
const users = [user('USERID_ito', '伊藤 遥'), user('USERID_sato', '佐藤 健'), user('USERID_mori', '森 葵')]
const categories = [
  { id: 'CATID_b', name: '運用', color: '#22c55e', description: 'SECRET_category', sort_order: 2, is_private: 0, created_at: '' },
  { id: 'CATID_a', name: '開発', color: 'red;background:url(//evil.example)', description: 'SECRET_category', sort_order: 1, is_private: 0, created_at: '' }
]
let serial = 0
const todo = (title, values = {}) => {
  serial += 1
  const assignee = users.find((item) => item.id === values.assignee_id)
  const category = categories.find((item) => item.id === values.category_id)
  return {
    id: `TODOID_${serial}`, title, description: 'SECRET_description', memo: 'SECRET_memo', category_id: null, category_name: category?.name ?? null, category_color: category?.color ?? null,
    assignee_id: null, assignee_name: assignee?.display_name ?? null, assignee_color: assignee?.color ?? null, created_by: 'USERID_ito', status: 'active', priority: 0, progress: 0,
    start_date: null, due_date: null, sort_order: serial, recurrence: null, recurrence_copy_subtasks: 0, recurrence_skip_weekends: 0, recurrence_skip_holidays: 0, list_mode: 0,
    is_personal: 0, personal_owner_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', completed_at: null, archived_at: null, ...values
  }
}
const sub = (parent, title, values = {}) => ({
  id: `SUBID_${serial += 1}`, todo_id: parent.id, title, description: 'SECRET_subtask', assignee_id: null, assignee_name: null, assignee_color: null, start_date: null, due_date: null,
  progress: 0, done: 0, completed_at: null, sort_order: serial, created_at: '2026-12-01T00:00:00Z', recurrence: null, recurrence_workdays: 0, recurrence_day: null, ...values
})

const overdue = todo('期限を過ぎた', { assignee_id: 'USERID_ito', category_id: 'CATID_a', start_date: '2027-01-04', due_date: '2027-01-12', progress: 60, co_assignees: [{ user_id: 'USERID_sato', display_name: '佐藤 健', color: '#fff' }] })
const behind = todo('遅れている', { assignee_id: 'USERID_sato', category_id: 'CATID_a', start_date: '2027-01-06T00:00:00', due_date: '2027-01-25', progress: 10 })
const onTrack = todo('順調 <img src=x onerror=alert(1)>"\'&', { assignee_id: 'USERID_sato', category_id: 'CATID_b', start_date: '2027-01-14', due_date: '2027-01-30', progress: 20 })
const noDue = todo('開始日だけ', { start_date: '2027-01-10' })
const undated = todo('日付なし', { assignee_id: 'USERID_ito' })
const personal = todo('SECRET_personal', { assignee_id: 'USERID_ito', is_personal: 1, personal_owner_id: 'USERID_ito', start_date: '2027-01-10', due_date: '2027-01-20' })
const legacy = todo('SECRET_legacy', { legacy_excluded: 1, start_date: '2027-01-10', due_date: '2027-01-20' })
const held = todo('保留のもの', { assignee_id: 'USERID_mori', category_id: 'CATID_b', status: 'on_hold', start_date: '2026-12-01', due_date: '2026-12-20', progress: 30 })
const done = todo('終わったもの', { assignee_id: 'USERID_ito', category_id: 'CATID_b', status: 'done', start_date: '2026-12-10', due_date: '2026-12-20', progress: 100, completed_at: '2026-12-20T00:00:00Z' })
const archived = todo('SECRET_archived', { status: 'archived', start_date: '2027-01-10', due_date: '2027-01-20' })
const list = todo('毎週の点検', { list_mode: 1, start_date: '2027-01-01' })
const todos = [overdue, behind, onTrack, noDue, undated, personal, legacy, held, done, archived, list]
const subTasks = [
  sub(overdue, '設計の見直し', { start_date: '2027-01-04', due_date: '2027-01-08', done: 1, progress: 100 }),
  sub(overdue, '試験', { start_date: '2027-01-09', due_date: '2027-01-12', progress: 40, assignee_id: 'USERID_mori', assignee_name: '森 葵' }),
  sub(overdue, '日付のないサブタスク'),
  sub(done, '残っている片付け', { start_date: '2027-01-20', due_date: '2027-01-22' }),
  sub(personal, 'SECRET_personal_sub', { start_date: '2027-01-10', due_date: '2027-01-20' })
]
const subTasksByTodo = new Map()
for (const item of subTasks) subTasksByTodo.set(item.todo_id, [...(subTasksByTodo.get(item.todo_id) ?? []), item])

const holidayNames = new Map([['2027-01-01', '元日'], ['2027-01-11', '成人の日'], ['2027-01-29', 'SECRET_closed']])
const schedule = { behindThresholdDays: 2, workingDaysOnly: false, holidayNames }
const source = (values = {}) => ({ todos, subTasksByTodo, categories, users, todayKey, schedule, showArchived: false, groupMode: 'category', order: 'start', collapsedTodoIds: [], matchesExtra: () => true, ...values })
const open = ['not_started', 'active', 'on_hold']
const options = (values = {}) => ({ assignee: null, categoryIds: [], states: open, period: null, showSubtasks: true, showTodoLists: false, useExtra: false, ...values })
const view = { scale: 'day', zoom: 'normal', offDays: { names: holidayNames, closed: new Set(['2027-01-29']) }, exportedAt: '2027-01-15 09:05', behindThresholdDays: 2, workingDaysOnly: false }
const tokens = readLightTokens(fs.readFileSync(path.join(__dirname, '../src/renderer/src/styles/theme.css'), 'utf8'))
const html = (from, chosen, shown = view) => buildGanttShareHtml(buildGanttShare(from, chosen), shown, tokens)
const titles = (share) => share.sections.map((section) => [section.label, ...section.tasks.map((task) => task.title)])
const tasksOf = (share) => share.sections.flatMap((section) => section.tasks)
const find = (share, task) => tasksOf(share).find((item) => item.title === task.title)

// ---- 載せるもの・載せないもの
{
  const share = buildGanttShare(source(), options())
  assert.deepEqual(titles(share), [['開発', overdue.title, behind.title], ['運用', held.title, onTrack.title, done.title], ['未分類', noDue.title]], 'カテゴリの並び・開始日順。親の日程を出さない行は、サブタスクの日付で並べる')
  assert.deepEqual(countGanttShare(source(), options()), { tasks: 6, subTasks: 2, hiddenPersonal: 2, hiddenUndated: 1 }, '載せない件数も出す')
  assert.equal(tasksOf(share).length, countGanttShare(source(), options()).tasks, '画面の件数と書き出す件数は同じ')
  assert.deepEqual(find(share, overdue).subTasks.map((item) => item.title), ['試験'], '終わったサブタスクは、完了を選んだときだけ')
  assert.deepEqual(find(buildGanttShare(source(), options({ states: [...open, 'done'] })), overdue).subTasks.map((item) => [item.title, item.delay?.text ?? null, item.person]), [['設計の見直し', null, null], ['試験', '3日超過', '森 葵']])
  // 完了したタスクに残っているサブタスク。親の日程は出さない（画面と同じ）
  assert.deepEqual([find(share, done).bar, find(share, done).start, find(share, done).subTasks.length], [null, null, 1])

  // 渡すデータそのものに、決めた項目しかない
  const keys = (value) => Object.keys(value).sort()
  assert.deepEqual(keys(share), ['conditions', 'people', 'period', 'sections', 'todayKey'])
  assert.deepEqual(keys(share.sections[0]), ['color', 'label', 'tasks'])
  assert.deepEqual(keys(share.sections[0].tasks[0]), ['bar', 'collapsed', 'delay', 'due', 'health', 'list', 'people', 'progress', 'start', 'status', 'subTasks', 'title'])
  assert.deepEqual(keys(share.sections[0].tasks[0].subTasks[0]), ['bar', 'delay', 'done', 'due', 'person', 'progress', 'start', 'title'])

  // できたファイルの中身。全部載せる選び方でも、ID・ログイン名・説明・メモ・自分だけのタスクは入らない
  for (const groupMode of ['category', 'assignee']) {
    for (const chosen of [options(), options({ states: [...open, 'done'], showTodoLists: true }), options({ assignee: ['USERID_ito', requestedBy('USERID_ito'), ''], categoryIds: ['CATID_a', 'CATID_b', ''] })]) {
      const text = html(source({ groupMode }), chosen)
      assert.doesNotMatch(text, /SECRET|TODOID|SUBID|USERID|CATID|LOGIN_/, 'メモ・説明・ID・ログイン名・自分だけのタスクを入れない')
      assert.ok(text.includes('期限を過ぎた'))
    }
  }
  // 自分だけのサブタスクと、担当の一覧にも出ない
  assert.equal(countGanttShare(source({ todos: [personal, legacy] }), options()).tasks, 0)
}

// ---- 条件
{
  const names = (chosen, from = source()) => tasksOf(buildGanttShare(from, chosen)).map((task) => task.title)
  assert.deepEqual(names(options({ assignee: ['USERID_sato'] })), [overdue.title, behind.title, onTrack.title], 'サブ担当も含める')
  assert.deepEqual(names(options({ assignee: ['USERID_mori'] })), [held.title])
  assert.deepEqual(names(options({ assignee: [''] })), [noDue.title])
  assert.deepEqual(names(options({ categoryIds: [''] })), [noDue.title])
  assert.deepEqual(names(options({ states: ['on_hold'] })), [held.title])
  assert.deepEqual(names(options({ states: ['done'], showSubtasks: false })), [done.title])
  assert.deepEqual(names(options({ showSubtasks: false })), [overdue.title, behind.title, held.title, onTrack.title, noDue.title], 'サブタスクを載せないときは、終わった親を出さない')
  assert.deepEqual(names(options({ showTodoLists: true })).includes(list.title), true)
  // 期間にかかるものだけ。両端を含む
  assert.deepEqual(names(options({ period: { from: '2027-01-12', to: '2027-01-13' } })), [overdue.title, behind.title])
  assert.deepEqual(names(options({ period: { from: '2027-01-26', to: '2027-02-10' } })), [onTrack.title])
  assert.deepEqual(names(options({ period: { from: '2027-01-21', to: '2027-01-21' }, categoryIds: ['CATID_b'] })), [onTrack.title, done.title], '期間に合うサブタスクがあれば親も出す')
  // ガントのほかの条件は、使うと選んだときだけ
  const extra = source({ matchesExtra: (item) => item === behind })
  assert.deepEqual(names(options({ useExtra: true }), extra), [behind.title])
  assert.equal(names(options(), extra).length, 6)
  // 並び順・担当者別
  assert.deepEqual(names(options({ showSubtasks: false, categoryIds: ['CATID_b'] }), source({ order: 'list' })), [onTrack.title, held.title])
  assert.deepEqual(titles(buildGanttShare(source({ groupMode: 'assignee' }), options({ showSubtasks: false }))).map(([label]) => label), ['伊藤 遥', '佐藤 健', '森 葵', '未割り当て'])
  assert.deepEqual(buildGanttShare(source(), options({ assignee: ['USERID_ito', ''], categoryIds: ['CATID_a'], period: { from: '2027-01-05', to: '2027-03-31' }, useExtra: true })).conditions,
    ['担当: 伊藤 遥、未割り当て', 'カテゴリ: 開発', '状態: 未完了', '期間: 2027/1/5〜2027/3/31', 'ほかの条件でも絞り込んでいます'])
  assert.deepEqual(buildGanttShare(source(), options({ states: [...open, 'done'] })).conditions, [])
}

// ---- 遅れの日数は、ガントの画面と同じ計算
{
  const share = buildGanttShare(source(), options())
  for (const task of [overdue, behind, onTrack]) {
    const health = getScheduleHealth(task, getTodoBar(task), todayKey, schedule)
    assert.equal(find(share, task).health, health.status)
    assert.equal(find(share, task).delay?.text, health.shortLabel)
  }
  assert.deepEqual([find(share, overdue).delay, find(share, behind).delay, find(share, onTrack).delay], [{ text: '3日超過', kind: 'overdue' }, { text: '8日遅れ', kind: 'behind' }, null])
  const startOnly = sub(onTrack, '開始だけ', { start_date: '2027-01-04' })
  const withStartOnly = buildGanttShare(source({ subTasksByTodo: new Map([[onTrack.id, [startOnly]]]) }), options())
  assert.deepEqual([find(withStartOnly, onTrack).subTasks[0].due, find(withStartOnly, onTrack).subTasks[0].delay], [null, null], '開始日だけのサブタスクは超過にしない')
  assert.deepEqual(find(share, held).delay, { text: '26日超過', kind: 'overdue' }, '保留中でも、期限を過ぎていれば画面の「超過」と同じに数える')
  assert.equal(find(share, noDue).delay, null)
  assert.equal(getScheduleHealth(archived, getTodoBar(archived), '2027-02-01', schedule), null, 'アーカイブしたタスクは期限超過に数えない')
  const working = { ...schedule, workingDaysOnly: true }
  assert.equal(find(buildGanttShare(source({ schedule: working }), options()), behind).delay.text, getScheduleHealth(behind, getTodoBar(behind), todayKey, working).shortLabel, '土日・祝日を数えない設定も同じ')
}

// ---- 1つの HTML
{
  const text = html(source({ collapsedTodoIds: [overdue.id] }), options())
  // 名前はタグにも属性の終わりにもならない
  assert.equal(escapeHtml('<a href="x">\'&'), '&#60;a href=&#34;x&#34;&#62;&#39;&#38;')
  assert.doesNotMatch(text, /<img|onerror=alert\(1\)>/)
  assert.ok(text.includes('順調 &#60;img src=x onerror=alert(1)&#62;&#34;&#39;&#38;'))
  assert.doesNotMatch(text, /evil\.example/, '色ではない値は使わない')
  // 外のファイルも通信もない
  assert.doesNotMatch(html(source({ todos: todos.filter((item) => item !== onTrack) }), options()), /https?:|\/\/[a-z]|url\(|@import|<link|<iframe|\ssrc=|fetch\(|XMLHttpRequest/i)
  assert.equal((text.match(/<script/g) ?? []).length, 1)
  assert.match(text, /default-src 'none'/)
  const hash = `sha256-${createHash('sha256').update(SHARE_SCRIPT).digest('base64')}`
  assert.equal(SHARE_SCRIPT_HASH, hash, 'スクリプトを変えたら SHARE_SCRIPT_HASH も直す')
  assert.ok(text.includes(`<script>${SHARE_SCRIPT}</script>`) && text.includes(`script-src '${hash}'`))
  assert.match(text, /2027\/1\/15 09:05 時点/)
  assert.equal((text.match(/ data-closed/g) ?? []).length, 1, 'ガントで畳んでいるタスクは畳んで始める')
  // 使う色はすべて値が入っている
  const style = text.slice(text.indexOf('<style>'), text.indexOf('</style>'))
  for (const [, name] of text.matchAll(/var\(--([\w-]+)/g)) assert.ok(style.includes(`--${name}:`) || text.includes(`--${name}:`), `--${name} の値がない`)
  assert.ok(style.includes('--gray-900:#ffffff'), '書き出す人のテーマに関係なくライト')

  // 半年より離れた日付には、ガントの表と同じく年を付け、その分だけ列を広げる
  const years = html(source({ todos: [todo('年またぎ', { start_date: '2026-03-01', due_date: '2027-01-20' })] }), options())
  assert.ok(years.includes('<span class="c">2026/3/1</span><span class="c">1/20</span>') && years.includes('80px 80px 52px 72px'))
  assert.ok(html(source({ todos: [onTrack] }), options()).includes('52px 52px 52px 72px'))

  // 個人用は担当を出さない
  const own = html(source({ users: [] }), options())
  assert.doesNotMatch(own, /担当/)
  assert.doesNotMatch(own, /伊藤|佐藤/)
  // タスクのない期間でも壊れない
  assert.match(html(source({ todos: [] }), options()), /0件/)
}

// ---- 時間軸
{
  const share = (values) => buildGanttShare(source({ todos: [todo('軸', values)], subTasksByTodo: new Map() }), options())
  const axis = (values, scale = 'day') => { const { start, end, scale: used, units } = shareAxis(share(values), scale, 'normal'); return [start, end, used, units] }
  assert.deepEqual(axis({ start_date: '2027-01-10', due_date: '2027-01-20' }), ['2027-01-05', '2027-01-25', 'day', 21], '今日を含み、前後に5日')
  assert.deepEqual(axis({ start_date: '2027-02-10', due_date: '2027-02-20' }), ['2027-01-10', '2027-02-25', 'day', 47])
  assert.deepEqual(axis({ start_date: '2020-01-10', due_date: '2027-01-20' }, 'month').slice(0, 2), ['2026-01-01', '2027-01-31'], '左は今日の1年前まで')
  assert.equal(axis({ start_date: '2027-01-10', due_date: '2099-12-31' })[2], 'year', '遠い期限が1件あっても、マスを増やしすぎない')
  assert.equal(axis({ start_date: '2027-01-10', due_date: '2060-12-31' })[2], 'month')
  const limited = buildGanttShare(source(), options({ period: { from: '2027-01-12', to: '2027-01-13' } }))
  assert.deepEqual([shareAxis(limited, 'day', 'normal').start, shareAxis(limited, 'day', 'normal').units], ['2027-01-12', 2], '選んだ期間だけを描く')
}
console.log('gantt-share: OK')
