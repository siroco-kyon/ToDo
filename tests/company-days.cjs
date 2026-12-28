const path = require('node:path')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 休業日・行事の表し方と、休業日を除いた遅れの日数を確かめる
const load = (file) => {
  const module = { exports: {} }
  const { text } = buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)], bundle: true, write: false, format: 'cjs', platform: 'node' }).outputFiles[0]
  new Function('module', 'exports', text)(module, module.exports)
  return module.exports
}
const lib = load('companyDays.ts')
const { countScheduleDays } = load('scheduleHealth.ts')

const day = (kind, name, start_date, end_date = start_date) => ({ id: name, kind, name, start_date, end_date })
const winter = day('closed', '年末年始休業', '2026-12-31', '2027-01-03')
const outage = day('event', '全停電', '2026-12-30')

// 祝日と重なる日は両方の名前を出す。行事は休みにしない
const off = lib.buildOffDays(new Map([['2027-01-01', '元日'], ['2027-01-11', '成人の日']]), [winter, outage])
assert.deepEqual([...off.names], [['2027-01-01', '元日・年末年始休業'], ['2027-01-11', '成人の日'], ['2026-12-31', '年末年始休業'], ['2027-01-02', '年末年始休業'], ['2027-01-03', '年末年始休業']])
assert.deepEqual([...off.closed], ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])

// 12/28（月）〜1/8（金）: 土日を除いて10日、元日と12/31を除くと8日。設定がオフなら暦日のまま
const options = { behindThresholdDays: 2, workingDaysOnly: true, holidayNames: off.names }
assert.equal(countScheduleDays('2026-12-28', '2027-01-08', options), 8)
assert.equal(countScheduleDays('2026-12-28', '2027-01-08', { ...options, workingDaysOnly: false }), 12)

assert.equal(lib.companyDayPeriod(winter, '2026-12-28'), '12/31（木）〜1/3（日）')
assert.equal(lib.companyDayPeriod(outage, '2027-01-05'), '2026/12/30（水）')

const period = (start_date, end_date, today) => lib.nearDayPeriod({ start_date, end_date }, today)
assert.equal(period('2026-12-28', '2026-12-28', '2026-12-28'), '今日')
assert.equal(period('2026-12-29', '2026-12-30', '2026-12-28'), '明日〜12/30（水）')
assert.equal(period('2026-12-31', '2027-01-03', '2026-12-28'), '12/31（木）〜1/3（日）')
assert.equal(period('2026-12-31', '2027-01-03', '2027-01-02'), '1/3（日）まで')
assert.equal(period('2026-12-31', '2027-01-03', '2027-01-03'), '今日まで')
assert.equal(lib.nearDayName(winter), '年末年始休業')
assert.equal(lib.nearDayName(day('closed', '創立記念日', '2027-01-05')), '創立記念日（休業日）')
assert.equal(lib.nearDayName(outage), '全停電')

// 今日から7日以内（7日後を含む）。始まっている休みも、終わるまで出す
const near = (from, within) => lib.nearCompanyDays([winter, outage, day('event', '監査', '2027-01-04'), day('event', '出荷日', '2027-01-05')], from, within).map((item) => item.name)
assert.deepEqual(near('2026-12-28'), ['全停電', '年末年始休業', '監査'])
assert.deepEqual(near('2027-01-03'), ['年末年始休業', '監査', '出荷日'])
assert.deepEqual(near('2026-12-30', 0), ['全停電'])
assert.deepEqual(near('2027-01-06'), [])

// 名札: 重なるものは「ほか1件」にまとめ、右端では左へ寄せる
const width = (text) => text.length * 10
const labels = (marks, axis = 1000) => lib.layoutMarkLabels(marks.map(([x, name]) => ({ x, name })), axis, width, 100)
  .map((label) => [label.x, label.items[0].name + label.text])
assert.deepEqual(labels([[0, '監査'], [20, '出荷日'], [100, '全停電']]), [[0, '監査'], [20, '出荷日'], [100, '全停電']], '重ならなければそのまま')
assert.deepEqual(labels([[15, '出荷日'], [0, '監査'], [200, '全停電']]), [[0, '監査 ほか1件'], [200, '全停電']])
assert.deepEqual(labels([[0, '監査'], [0, '出荷日'], [30, '全停電']]), [[0, '監査 ほか2件']], '伸びた名札に重なるものもまとめる')
assert.deepEqual(labels([[990, '全停電']]), [[970, '全停電']])

console.log('company days checks passed')
