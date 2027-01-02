process.env.TZ = 'Asia/Tokyo'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

// 報告タブの期間・Markdown・CSV を、画面と同じ関数で確かめる
const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.report-export-test-'))
try {
  const sourcePath = path.join(root, 'src/renderer/src/components/ReportView.tsx')
  const output = path.join(dir, 'report.cjs')
  buildSync({
    stdin: {
      contents: fs.readFileSync(sourcePath, 'utf8') + "\nexport { buildRow, presetRange, reportToCsv, reportToMarkdown, toCsv };export { progressPatch, subTaskUndo } from '../lib/undoTodo';export { MeetingDecisions } from './MeetingPersonPanel'",
      resolveDir: path.dirname(sourcePath), loader: 'tsx', sourcefile: sourcePath
    },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', packages: 'external', loader: { '.css': 'empty' }
  })
  const { buildRow, presetRange, reportToCsv, reportToMarkdown, toCsv, progressPatch, subTaskUndo, MeetingDecisions } = require(output)
  const plain = (value) => JSON.parse(JSON.stringify(value))

  // ─── 期間。年をまたいでも正しい ───
  assert.deepEqual(presetRange('lastMonth', '2027-01-02'), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(presetRange('lastMonth', '2027-03-31'), { from: '2027-02-01', to: '2027-02-28' })
  assert.deepEqual(presetRange('lastWeek', '2027-01-02'), { from: '2026-12-21', to: '2026-12-27' })

  // ─── 期間中の進捗 ───
  const range = { from: '2026-12-21', to: '2026-12-27' }
  const now = { from: '2026-12-27', to: '2027-01-02' }
  const todo = (patch) => ({
    id: 't', title: '設計', status: 'active', progress: 80, priority: 3, memo: '', description: '', list_mode: 0, start_date: '2026-12-14', due_date: '2027-01-15',
    assignee_id: null, assignee_name: null, co_assignees: [], category_id: null, category_name: null, on_hold_since: null, completed_at: null, created_at: '2026-12-01T00:00:00.000Z', ...patch
  })
  const sub = (patch) => ({
    id: 's', todo_id: 't', title: '配線', description: '', status: 'active', progress: 70, done: 0, start_date: null, due_date: null, assignee_name: null,
    completed_at: null, created_at: '2026-12-01T00:00:00.000Z', recurrence: null, ...patch
  })
  const change = (old_value, new_value, created_at, subtask_id = null) => ({ id: new_value + created_at, todo_id: 't', subtask_id, field: 'progress', old_value, new_value, created_at })
  const rowOf = (item, children, period, changes, activity) => buildRow(item, children, [], activity, period, changes, [], new Map(), null, null)
  const options = { mode: 'category', multiUser: false, subGroupMode: null, categories: [], users: [], subTaskMode: 'all' }
  const exported = (row, period) => {
    const groups = [{ key: '', label: '未分類', color: null, isMe: false, rows: [row] }]
    return { md: reportToMarkdown(groups, period, { ...options, period }), csv: reportToCsv(groups, 'all', period).split('\r\n').slice(1, -1).map((line) => line.split(',')) }
  }
  const PROGRESS = 9, DELTA = 10

  // 先週 0→30、今週 30→80。先週の報告には 30% までを出す（サブタスクも同じ）
  const past = exported(rowOf(todo(), [sub()], range, [change('0', '30', '2026-12-23T01:00:00.000Z'), change('10', '40', '2026-12-23T01:00:00.000Z', 's')]), range)
  assert.match(past.md, /期間中の進捗: 0% → 30%（\+30）/)
  assert.match(past.md, /配線（70%・期間中 10% → 40%（\+30））/)
  assert.equal(past.csv[0][DELTA], '0% → 30%（+30）')
  assert.equal(past.csv[1][DELTA], '10% → 40%（+30）')

  // 60% のまま完了にしたものは 100%。期間のあとに完了したものは、期間中の変化には入れない
  const done = todo({ status: 'done', progress: 60, completed_at: '2026-12-30T01:00:00.000Z' })
  const finished = exported(rowOf(done, [], now, []), now)
  assert.match(finished.md, /### 設計（100%・完了）/)
  assert.match(finished.md, /期間中の進捗: 60% → 100%（\+40）/)
  assert.equal(finished.csv[0][PROGRESS], '100')
  const later = exported(rowOf(done, [], range, [change('0', '60', '2026-12-23T01:00:00.000Z')]), range)
  assert.match(later.md, /期間中の進捗: 0% → 60%（\+60）/)
  assert.equal(rowOf(done, [], range, []).progressStart, null)
  // 期間の前に完了したものは、変化なし
  assert.equal(rowOf({ ...done, completed_at: '2026-12-20T01:00:00.000Z' }, [], now, []).progressStart, null)

  // 期間のあとに作ったタスクに、報告は求めない。期間の最後の日に作ったものは求める
  const born = (created_at, patch = {}) => rowOf(todo({ created_at, ...patch }), [], range, [])
  assert.equal(born('2026-12-27T14:59:00.000Z').needsReport, true)
  assert.equal(born('2026-12-27T15:00:00.000Z').needsReport, false)
  assert.equal(born('2026-12-30T01:00:00.000Z', { status: 'not_started' }).needsReport, false)
  const newer = exported(born('2026-12-30T01:00:00.000Z'), range)
  assert.match(newer.md, /### 設計（80%・進行中・期間のあとに作成）/)
  assert.equal(newer.csv[0][4], '進行中 / 期間のあとに作成')

  // ─── サブタスクの状態 ───
  const states = exported(rowOf(todo(), [sub({ status: 'on_hold' }), sub({ id: 's2', status: 'not_started', progress: 0 }), sub({ id: 's3', status: 'done', done: 1, progress: 60, completed_at: '2026-12-01T00:00:00.000Z' })], now, []), now)
  assert.deepEqual(states.csv.slice(1).map((line) => [line[4], line[PROGRESS]]), [['保留中', '70'], ['未着手', '0'], ['完了', '100']])
  assert.match(states.md, /\[ \] 配線（70%・保留中）/)

  // ─── CSV ───
  const reported = exported(rowOf(todo(), [], now, [], { last_note_at: '2026-12-30T01:05:00.000Z', last_memo_at: null }), now)
  assert.equal(reported.csv[0][12], '2026/12/30 10:05', '最終報告に年を付ける')
  const cells = ['=1+1', '- 配線\n- 確認', '+81-90-1234', '@佐藤', '\tタブ', '-5', '+3.5', '-20%', -5, 12, '2026-12-30', '60% → 80%（+20）', 'a,"b"', null]
  assert.equal(toCsv(['見出し'], [cells]), `${String.fromCharCode(0xfeff)}見出し\r\n'=1+1,"'- 配線\n- 確認",'+81-90-1234,'@佐藤,'\tタブ,-5,+3.5,-20%,-5,12,2026-12-30,60% → 80%（+20）,"a,""b""",\r\n`)

  // ─── サブタスクの「元に戻す」 ───
  const before = sub({ status: 'on_hold', progress: 40, completed_at: null })
  const saved = sub({ status: 'done', progress: 100, done: 1, completed_at: '2027-01-02T00:00:00.000Z' })
  assert.deepEqual(plain(subTaskUndo(before, { done: true }, saved)), { status: 'on_hold', progress: 40, expected_values: { status: 'done', progress: 100 } })
  assert.deepEqual(plain(subTaskUndo(saved, { progress: 50 }, sub({ progress: 50 }))), { status: 'done', progress: 100, restore_completed_at: saved.completed_at, expected_values: { status: 'active', progress: 50 } })
  assert.deepEqual(plain(subTaskUndo(sub({ due_date: null }), { due_date: '2027-01-08' }, sub({ due_date: '2027-01-08' }))), { due_date: null, expected_values: { due_date: '2027-01-08' } })

  // ─── 完了のタスクの進捗を100%より下げたら、完了を外す ───
  assert.deepEqual([60, 0, 100].map((value) => progressPatch({ status: 'done' }, value)), [{ progress: 60, status: 'active' }, { progress: 0, status: 'not_started' }, { progress: 100 }])
  assert.deepEqual(progressPatch({ status: 'on_hold' }, 60), { progress: 60 })
  // 定例で、無効にした人のページを開いたときは、担当の欄でも分かるようにする
  const meeting = require('react-dom/server').renderToStaticMarkup(require('react').createElement(MeetingDecisions, {
    users: [{ id: 'a', display_name: '佐藤', is_active: 1 }, { id: 'b', display_name: '鈴木', is_active: 0 }], categories: [], initial: { assigneeId: 'b', categoryId: null },
    draft: { title: '', due: null }, onDraftChange: () => {}, tasks: [], onCreate: async () => true, onOpenTodo: () => {}
  }))
  assert.match(meeting, />佐藤<\/option>/)
  assert.match(meeting, />鈴木（無効）<\/option>/)
  console.log('report export checks passed')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
