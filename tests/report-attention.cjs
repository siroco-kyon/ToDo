const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 報告タブの「気になる順」の区分（lib/reportAttention.ts）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/reportAttention.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} } }
vm.runInNewContext(bundle, sandbox)
const lib = sandbox.module.exports
const plain = (value) => JSON.parse(JSON.stringify(value))
const base = { status: 'active', isList: false, hasDate: true, isDueToday: false, hasOpenDiscussion: false, isOverdue: false, isBehind: false, needsReport: false, isNotStarted: false }
const of = (facts) => lib.attentionSectionOf({ ...base, ...facts })

// いくつも当てはまるときは、いちばん重い理由の1つに入れる
assert.equal(of({ hasOpenDiscussion: true, isOverdue: true, isBehind: true, needsReport: true }), 'discussion')
assert.equal(of({ isOverdue: true, needsReport: true }), 'overdue')
assert.equal(of({ status: 'on_hold', isOverdue: true }), 'overdue')
assert.equal(of({ isBehind: true, needsReport: true }), 'behind')
assert.equal(of({ needsReport: true }), 'needsReport')
assert.equal(of({ status: 'on_hold' }), 'onHold')
assert.equal(of({}), 'onTrack')
// 完了したタスクでも、相談が残っていれば相談に出す
assert.equal(of({ status: 'done' }), 'done')
assert.equal(of({ status: 'done', hasOpenDiscussion: true }), 'discussion')
// ToDoリストは報告を求めない。相談と期限超過だけを拾う
assert.equal(of({ isList: true }), 'undated')
assert.equal(of({ isList: true, isOverdue: true }), 'overdue')
assert.equal(of({ isList: true, hasOpenDiscussion: true }), 'discussion')
// 未着手
assert.equal(of({ status: 'not_started', isNotStarted: true }), 'upcoming')
assert.equal(of({ status: 'not_started', isNotStarted: true, hasDate: false }), 'undated')

// 区分ごとの合計は全体と一致し、開いている行は開いたときの区分に残る
const rows = [['a', 'onTrack'], ['b', 'overdue'], ['c', 'onTrack'], ['d', 'done']].map(([id, section]) => ({ id, section }))
const group = (pinned) => plain(lib.groupByAttention(rows, (row) => row.id, (row) => row.section, new Map(pinned)).map((item) => [item.key, item.rows.map((row) => row.id)]))
assert.deepEqual(group([]), [['overdue', ['b']], ['onTrack', ['a', 'c']], ['done', ['d']]])
assert.deepEqual(group([['c', 'needsReport']]), [['overdue', ['b']], ['needsReport', ['c']], ['onTrack', ['a']], ['done', ['d']]])

const due = of({ status: 'not_started', isNotStarted: true, isDueToday: true })
assert.equal(due, 'dueToday')
assert.equal(lib.ATTENTION_SECTIONS.some(section => section.key === due && !section.folded), true)
assert.equal(of({ status: 'not_started', isNotStarted: true, isDueToday: true, hasOpenDiscussion: true }), 'discussion')

// 「報告なし」全13件のうち、5件はほかの区分、8件は「その他の未報告」
const missing = (count) => Array.from({ length: count }, () => ({ needsReport: true }))
const sections = [
  { key: 'discussion', rows: missing(1) },
  { key: 'overdue', rows: [...missing(2), { needsReport: false }] },
  { key: 'behind', rows: missing(2) },
  { key: 'needsReport', rows: missing(8) }
]
assert.equal(lib.missingInOtherSections(sections), 5)
assert.equal(lib.missingInOtherSections(sections.slice(-1)), 0)
assert.equal(lib.missingInOtherSections([{ key: 'filtered', rows: missing(13) }]), 0)

console.log('report-attention: ok')
