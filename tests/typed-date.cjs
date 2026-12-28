// 日付の欄に続けて打った日付（lib/typedDate.ts）の読み方。React も DB も使わない
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const result = buildSync({
  entryPoints: [path.resolve(__dirname, '../src/renderer/src/lib/typedDate.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs'
})
const sandbox = { exports: {} }
new Function('module', 'exports', 'require', result.outputFiles[0].text)(sandbox, sandbox.exports, require)
const { isPeriodDate, readTypedDate } = sandbox.exports

const read = (text, near = '2026-12-26') => readTypedDate(text, near)

// 年つき。区切りは / . - のどれでもよい。年を4桁打つと欄が月へ進むので、年のあとの区切りはなくてもよい
for (const text of ['2027/1/8', '2027/01/08', '2027.1.8', '2027-1-8', '20271/8', '27/1/8', '20270108']) assert.equal(read(text), '2027-01-08', text)
// 打っている途中では、まだ日付にしない
for (const text of ['', '2', '2027', '2027/', '2027/1', '2027/1/', '2027010', '0108', '1', '1/', '27/1']) assert.equal(read(text), null, text)
// 日を2桁で打つ途中
assert.deepEqual(['2027/1/1', '2027/1/18'].map((text) => read(text)), ['2027-01-01', '2027-01-18'])

// 年なし。欄の今の日付にいちばん近い年にする
assert.equal(read('1/8'), '2027-01-08')
assert.equal(read('12/20'), '2026-12-20')
assert.equal(read('4/1', '2028-03-10'), '2028-04-01')
assert.equal(read('12/31', '2026-01-05'), '2025-12-31')
// 年を決めてから実在を調べる。遠い年のうるう日に飛ばさない
assert.equal(read('2/29', '2027-03-01'), null)
assert.equal(read('2/29', '2029-02-28'), null)
assert.equal(read('2/29', '2028-02-02'), '2028-02-29')
assert.equal(read('2027/2/29'), null)
assert.equal(read('2/29', '2027-12-01'), '2028-02-29')
assert.equal(read('2/29', '2026-06-01'), null)

// 期限だけは、古い期限の値に引きずられず、今日と開始日の遅いほうから先を見る
const due = (text, start = null, today = '2026-12-28') => readTypedDate(text, '2025-06-29', { start, today })
assert.equal(due('6/30'), '2027-06-30')
assert.equal(due('12/28'), '2026-12-28')
assert.equal(due('12/27', '2026-01-01'), '2027-12-27')
assert.equal(due('12/31', ''), '2026-12-31')
assert.equal(due('6/30', '2028-07-01'), '2029-06-30')
assert.equal(due('6/30', '2028-06-30'), '2028-06-30')
assert.equal(due('2/29'), null)
assert.equal(due('2/29', '2027-12-01'), '2028-02-29')
assert.equal(due('2/29', '2028-03-01'), null)
assert.equal(due('4/31'), null)
assert.equal(due('1/1', '2099-12-31'), null)
for (const text of ['2025/6/30', '25/6/30', '20250630']) assert.equal(due(text, '2028-07-01'), '2025-06-30', text)
assert.equal(read('6/30', '2026-12-28'), '2026-06-30', '開始日・集計期間は最も近い年のまま')

// ない日付と、受け付けない年
for (const text of ['2027/2/30', '2027/13/1', '13/1', '0/5', '1/0', '1999/1/8', '2100/1/8', '2027/1/8/9', '2027//1/8', '20270230', '202701080']) assert.equal(read(text), null, text)
assert.deepEqual(['2027-01-08', '2027-02-30', '1999-12-31', '202701-08-26', '', null].map(isPeriodDate), [true, false, false, false, false, false])

// 欄が空のときは、今日にいちばん近い年
const now = new Date()
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
assert.equal(read(`${now.getMonth() + 1}/${now.getDate()}`, ''), today)

console.log('typed-date: ok')
