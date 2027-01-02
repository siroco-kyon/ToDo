const path = require('node:path')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 作業時間の「月別」の表と CSV の組み立てを確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/workLogMonths.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const loaded = { exports: {} }
new Function('module', 'exports', bundle)(loaded, loaded.exports)
const { buildMonthTable, monthCsvName, monthName, monthPage, monthTableCsv } = loaded.exports

// 右端が今月。年をまたいでも続き、前のページと重ならない
const months = monthPage('2027-01', 0)
assert.deepEqual(months, ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01'])
assert.deepEqual(monthPage('2027-01', 1), ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'])
assert.deepEqual(monthPage('2026-12', 0).slice(-1), ['2026-12'])
assert.equal(monthName('2026-08'), '2026年8月')
assert.equal(monthCsvName(months), '作業時間_月別_2026-08_2027-01.csv')

const row = (todo_id, month, duration_seconds, category = null) => ({
  todo_id, title: todo_id, month, duration_seconds,
  category_id: category, category_name: category && `分類${category}`, category_color: category && '#123456'
})
const rows = [
  row('a', '2026-08', 3600, 'x'), row('a', '2027-01', 1800, 'x'), row('b', '2026-12', 7200, 'y'),
  row('c', '2026-12', 600), row('d', '2026-12', 300, 'x'), row('secret', '2026-12', 99999, 'z'), row('a', '2026-07', 5555, 'x')
]
const none = new Set()
const table = buildMonthTable(rows, months, new Set(['secret']), null)
assert.deepEqual(table.categories.map((category) => [category.name, category.total]), [['分類y', 7200], ['分類x', 5700], ['カテゴリなし', 600]], '合計の多い順。隠したタスクだけのカテゴリは出ない')
assert.deepEqual(table.categories[1].tasks.map((task) => [task.title, task.seconds]), [['a', [3600, 0, 0, 0, 0, 1800]], ['d', [0, 0, 0, 0, 300, 0]]])
assert.deepEqual(table.seconds, [3600, 0, 0, 0, 8100, 1800], '列の合計にも、隠したタスクと期間の外を入れない')
assert.equal(table.total, 13500)
assert.equal(table.taskCount, 4)
for (const index of months.keys()) assert.equal(table.categories.reduce((sum, category) => sum + category.seconds[index], 0), table.seconds[index])
assert.equal(buildMonthTable(rows, months, none, null).total, 113499)
assert.equal(buildMonthTable([], months, none, null).taskCount, 0)

// 計測中: 記録のないタスクも1行になり、始めた月の列に付く。合計には足さず、並びにだけ使う
const run = (data) => ({ todo_id: 'new', title: 'new', category_id: 'x', category_name: '分類x', category_color: null, month: '2027-01', elapsed: 9000, ...data })
const live = buildMonthTable(rows, months, new Set(['secret']), run())
assert.deepEqual(live.categories.map((category) => [category.id, category.running, category.total]), [['x', true, 5700], ['y', false, 7200], ['', false, 600]])
assert.deepEqual(live.categories[0].tasks.map((task) => [task.title, task.running, task.total]), [['new', true, 0], ['a', false, 5400], ['d', false, 300]])
assert.equal(live.runningColumn, 5)
assert.equal(live.total, table.total)
// 大晦日に始めた計測は12月の列。期間に入らない計測・隠したタスクの計測は出さない
assert.equal(buildMonthTable(rows, months, none, run({ month: '2026-12' })).runningColumn, 4)
assert.equal(buildMonthTable(rows, monthPage('2027-01', 1), none, run()).running, false)
assert.equal(buildMonthTable(rows, months, new Set(['secret', 'new']), run()).taskCount, 4)
// 記録のあるタスクは、記録のほうのカテゴリに入れて2行に分けない
assert.equal(buildMonthTable(rows, months, new Set(['secret']), run({ todo_id: 'a', category_id: 'y', category_name: '分類y' })).taskCount, 4)

// CSV: 分の整数。右の合計は、マスの数を足した数と必ず同じ。合計の行はない
const csvRows = (value) => value.replace(/^\ufeff/, '').trimEnd().split('\r\n')
assert.deepEqual(csvRows(monthTableCsv(table, 0)), [
  'カテゴリ,タスク,2026-08(分),2026-09(分),2026-10(分),2026-11(分),2026-12(分),2027-01(分),合計(分)',
  '分類y,b,0,0,0,0,120,0,120', '分類x,a,60,0,0,0,0,30,90', '分類x,d,0,0,0,0,5,0,5', 'カテゴリなし,c,0,0,0,0,10,0,10'
])
assert.equal(csvRows(monthTableCsv(live, 9000))[1], '分類x,new,0,0,0,0,0,150,150')
const rounded = buildMonthTable([row('r', '2026-08', 90), row('r', '2026-09', 90), row('r', '2026-10', 29)], months, none, null)
assert.equal(csvRows(monthTableCsv(rounded, 0))[1], 'カテゴリなし,r,2,2,0,0,0,0,4')
const title = (value) => buildMonthTable([{ ...row('t', '2026-08', 60), title: value }], months, none, null)
assert.match(monthTableCsv(title('=SUM(A1)'), 0), /カテゴリなし,'=SUM\(A1\),1/)
assert.match(monthTableCsv(title('a,"b"\nc'), 0), /カテゴリなし,"a,""b""\nc",1/)

console.log('Work log month checks passed')
