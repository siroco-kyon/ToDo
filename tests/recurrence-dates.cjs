const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// タスクの繰り返し（毎日・毎週・毎月・毎年）の次回の日付と表記を確かめる。
// DB 側（server/src/shared/todo-recurrence.ts）と画面側（src/renderer/src/lib/recurrence.ts）の計算が一致することも確かめる。
function load(file) {
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, '..', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const sandbox = { module: { exports: {} }, Date }
  vm.runInNewContext(bundle, sandbox)
  return sandbox.module.exports
}
const shared = load('server/src/shared/todo-recurrence.ts')
const view = load('src/renderer/src/lib/recurrence.ts')

// 毎年: 同じ月日。2/29 は平年なら 2/28。12/31 は翌年の 12/31
assert.equal(shared.nextRecurrenceDateKey('2026-10-18', 'yearly'), '2027-10-18', '通常の日付')
assert.equal(shared.nextRecurrenceDateKey('2028-02-29', 'yearly'), '2029-02-28', '2/29 の次の年（平年）は 2/28')
assert.equal(shared.nextRecurrenceDateKey('2024-02-29', 'yearly'), '2025-02-28')
assert.equal(shared.nextRecurrenceDateKey('2027-02-28', 'yearly'), '2028-02-28', '2/28 はうるう年でも 2/28')
assert.equal(shared.nextRecurrenceDateKey('2026-12-31', 'yearly'), '2027-12-31', '12/31')
assert.equal(shared.nextRecurrenceDateKey('2026-01-01', 'yearly'), '2027-01-01')
assert.equal(shared.nextRecurrenceDateKey('2026-10-18T09:30:00.000Z', 'yearly'), '2027-10-18', '時刻つきでも日付で数える')

// これまでの繰り返しは変わらない（毎月は末日に丸める）
assert.equal(shared.nextRecurrenceDateKey('2026-12-31', 'daily'), '2027-01-01')
assert.equal(shared.nextRecurrenceDateKey('2026-12-28', 'weekly'), '2027-01-04')
assert.equal(shared.nextRecurrenceDateKey('2026-01-31', 'monthly'), '2026-02-28')
assert.equal(shared.nextRecurrenceDateKey('2024-01-31', 'monthly'), '2024-02-29')
assert.equal(shared.nextRecurrenceDateKey('2026-12-31', 'monthly'), '2027-01-31')
assert.equal(shared.nextRecurrenceDateKey('2026-11-30', 'monthly'), '2026-12-30')

// 画面側の計算は DB 側と同じ（2023〜2029年の全部の日で確かめる）
for (let time = Date.UTC(2023, 0, 1); time <= Date.UTC(2029, 11, 31); time += 86400000) {
  const key = new Date(time).toISOString().slice(0, 10)
  for (const recurrence of shared.TODO_RECURRENCES) {
    assert.equal(view.nextRecurrenceDateKey(key, recurrence), shared.nextRecurrenceDateKey(key, recurrence), `${key} ${recurrence}`)
  }
}
assert.deepEqual(Array.from(view.TODO_RECURRENCE_OPTIONS, (option) => option.value), Array.from(shared.TODO_RECURRENCES), '画面の選択肢と保存できる値が同じ')

// 入力チェック
assert.equal(shared.normalizeTodoRecurrence('yearly'), 'yearly')
assert.equal(shared.normalizeTodoRecurrence(''), null, '空は「なし」')
assert.equal(shared.normalizeTodoRecurrence(null), null)
assert.equal(shared.normalizeTodoRecurrence(undefined), null)
assert.throws(() => shared.normalizeTodoRecurrence('biweekly'), /繰り返しの指定が正しくありません/)
assert.throws(() => shared.normalizeTodoRecurrence('YEARLY'), /繰り返しの指定が正しくありません/)
assert.throws(() => shared.normalizeTodoRecurrence(1), /繰り返しの指定が正しくありません/)
assert.equal(shared.isTodoRecurrence('yearly'), true)
assert.equal(shared.isTodoRecurrence('hourly'), false)

// 表記: 毎年は月日を付ける（期限、なければ開始日）
const todo = (recurrence, due_date = null, start_date = null, extra = {}) => ({
  recurrence, due_date, start_date, recurrence_created_id: 'new-id', recurrence_skip_weekends: 0, recurrence_skip_holidays: 0, ...extra
})
assert.equal(view.todoRecurrenceLabel(todo('yearly', '2026-10-18')), '毎年 10/18')
assert.equal(view.todoRecurrenceLabel(todo('yearly', null, '2028-02-29')), '毎年 2/29', '期限がなければ開始日')
assert.equal(view.todoRecurrenceLabel(todo('yearly', '2026-12-31', '2026-12-01')), '毎年 12/31', '期限を優先')
assert.equal(view.todoRecurrenceLabel(todo('yearly')), '毎年', '日付がなければ月日なし')
assert.equal(view.todoRecurrenceLabel(todo('monthly', '2026-10-18')), '毎月')
assert.equal(view.todoRecurrenceLabel(todo('weekly')), '毎週')
assert.equal(view.todoRecurrenceLabel(todo('daily')), '毎日')
assert.equal(view.todoRecurrenceLabel(todo(null, '2026-10-18')), null)
assert.equal(view.todoRecurrenceLabel(todo('hourly')), null, '知らない値は表記しない')
assert.equal(view.recurrenceKindLabel('yearly'), '毎年')

// 完了したときの知らせ
const today = new Date(2026, 9, 18)
assert.equal(view.recurrenceDoneMessage(todo('yearly', '2026-10-18'), today), '毎年 10/18の次回分（期限 2027/10/18）を作りました')
assert.equal(view.recurrenceDoneMessage(todo('weekly', '2026-10-20'), today), '毎週の次回分（期限 10/27）を作りました')
assert.equal(view.recurrenceDoneMessage(todo('yearly', null, '2028-02-29'), today), '毎年 2/29の次回分（開始日 2029/2/28）を作りました')
assert.equal(view.recurrenceDoneMessage(todo('yearly'), today), '毎年の次回分を作りました')
assert.equal(view.recurrenceDoneMessage(todo('yearly', '2026-01-01', null, { recurrence_skip_holidays: 1 }), today), '毎年 1/1の次回分を作りました', '祝日でずれるかは画面で分からないので日付を書かない')
assert.equal(view.recurrenceDoneMessage(todo(null, '2026-10-18'), today), null)
// 土日をスキップ: 2026-10-17（土）の次の年は 2027-10-17（日）→ 月曜の 10/18
assert.equal(view.nextRecurrenceDue(todo('yearly', '2026-10-17', null, { recurrence_skip_weekends: 1 })).dateKey, '2027-10-18')

// 一覧などの短い日付: 今年でない日付には年を付ける（毎年の次回分を今年と見間違えない）
const dueDate = load('src/renderer/src/lib/dueDate.ts')
assert.equal(dueDate.formatShortDate('2026-10-20', today), '10/20')
assert.equal(dueDate.formatShortDate('2027-10-20', today), '2027/10/20')
assert.equal(dueDate.formatShortDate('2025-12-31T00:00:00.000Z', today), '2025/12/31')

assert.equal(view.recurrenceDoneMessage(todo('monthly', '2026-02-28', null, { recurrence_created_id: undefined }), today), null)
const february = shared.nextRecurrenceDates({ start_date: null, due_date: '2026-01-31' }, 'monthly', day => day)
assert.equal(view.nextRecurrenceDue(todo('monthly', february.due_date, null, february)).dateKey, '2026-03-31')

// 長い休みで後ろへずれた回の次が、同じ日にならない（休業 12/29〜1/4、土日・祝日・休業日をスキップ）
{
  const off = { has: (key) => (key >= '2026-12-29' && key <= '2027-01-04') || key === '2026-12-23' }
  const adjust = (key) => { while (off.has(key) || [0, 6].includes(new Date(key + 'T00:00:00').getDay())) key = shared.nextRecurrenceDateKey(key, 'daily'); return key }
  const run = (dates, count, parentDates) => {
    const rows = []
    for (let row = dates, parent = parentDates ?? dates; rows.length < count;) {
      const next = shared.nextRecurrenceDates(row, 'weekly', adjust, parent)
      parent = parentDates ? shared.nextRecurrenceDates(parent, 'weekly', adjust) : next
      rows.push([next.start_date, next.due_date])
      row = next
    }
    return rows
  }
  assert.deepEqual(run({ start_date: null, due_date: '2026-12-22' }, 3).map((row) => row[1]), ['2027-01-05', '2027-01-12', '2027-01-19'])
  assert.deepEqual(run({ start_date: '2026-12-22', due_date: null }, 2).map((row) => row[0]), ['2027-01-05', '2027-01-12'], '開始日だけでも')
  assert.deepEqual(run({ start_date: '2026-12-21', due_date: '2026-12-22' }, 2), [['2026-12-28', '2027-01-05'], ['2027-01-11', '2027-01-12']], '開始日も同じ週に進む')
  assert.deepEqual(run({ start_date: null, due_date: '2026-12-21' }, 2, { start_date: null, due_date: '2026-12-22' }).map((row) => row[1]), ['2026-12-28', '2027-01-11'], 'サブタスクも本体と同じ週に進む')
  const loop = { recurrence_skip_weekends: 1, recurrence_skip_holidays: 1 }
  assert.deepEqual(Array.from(view.upcomingRecurrenceDates(todo('weekly', '2026-12-22', null, loop), off, 3)), ['2027-01-05', '2027-01-12', '2027-01-19'], '画面の予告も同じ')
}

// ─── 細かい決まり（N週ごと・第○曜日・最終営業日） ───
const rules = load('server/src/shared/recurrence-rule.ts')
const holidayData = require('@holiday-jp/holiday_jp').holidays
const holidays = new Set(Object.keys(holidayData))
const none = new Set()
const rule = (text) => rules.parseRecurrenceRule(text)
const series = (from, text, count, offDays = holidays) => {
  const keys = []
  for (let key = from; keys.length < count;) keys.push(key = rules.nextRuleDateKey(key, rule(text), offDays))
  return keys
}
// 読めない値は決まりなし。合わない繰り返しでは効かない
for (const bad of ['', null, undefined, 3, 'weeks:1:3', 'weeks:9:3', 'weeks:2:7', 'nth:5:3', 'nth:0:3', 'last-workday ', 'NTH:2:3']) assert.equal(rule(bad), null, String(bad))
for (const text of ['weeks:2:0', 'weeks:8:6', 'nth:1:1', 'nth:last:5', 'last-workday']) assert.equal(rules.formatRecurrenceRule(rule(text)), text)
assert.equal(rules.activeRecurrenceRule({ recurrence: 'weekly', recurrence_rule: 'nth:2:3' }), null, '古い版で種類だけ変えた行は、ふつうの毎週')
assert.equal(rules.activeRecurrenceRule({ recurrence: null, recurrence_rule: 'nth:2:3' }), null)
assert.equal(rules.recurrenceRuleToSave('monthly', undefined, 'nth:2:3'), 'nth:2:3', '送られてこなければ残す')
assert.equal(rules.recurrenceRuleToSave('weekly', undefined, 'nth:2:3'), null, '種類が変わったら外す')
assert.equal(rules.recurrenceRuleToSave(null, 'nth:2:3'), null)
assert.throws(() => rules.recurrenceRuleToSave('weekly', 'nth:2:3'), /細かい指定が正しくありません/)
assert.throws(() => rules.recurrenceRuleToSave('monthly', 'nth:6:3'), /細かい指定が正しくありません/)

// N週ごと: 年またぎ・うるう日。曜日でない日からは、その週（月曜始まり）から数える
assert.deepEqual(series('2026-12-16', 'weeks:2:3', 3), ['2026-12-30', '2027-01-13', '2027-01-27'])
assert.deepEqual(series('2028-02-15', 'weeks:2:2', 2), ['2028-02-29', '2028-03-14'], '2/29 を通る')
assert.deepEqual(series('2027-01-15', 'weeks:2:3', 1), ['2027-01-27'], '水曜の分を金曜に延ばしても、2週後の水曜')
assert.deepEqual(series('2027-01-11', 'weeks:3:0', 2), ['2027-02-07', '2027-02-28'], '日曜は週の終わり')
assert.deepEqual(series('2026-12-31', 'weeks:8:4', 1), ['2027-02-25'])

// 第○曜日・最終: 指示どおりの例、年またぎ、第5週のない月、2月、うるう年
assert.deepEqual(series('2026-12-28', 'nth:2:3', 3), ['2027-01-13', '2027-02-10', '2027-03-10'])
assert.deepEqual(series('2026-11-30', 'nth:1:1', 3), ['2026-12-07', '2027-01-04', '2027-02-01'], '1日が月曜の月')
assert.deepEqual(series('2027-01-01', 'nth:last:5', 4), ['2027-01-29', '2027-02-26', '2027-03-26', '2027-04-30'], '金曜が4回の月と5回の月')
assert.deepEqual(series('2028-01-31', 'nth:last:2', 2), ['2028-02-29', '2028-03-28'], 'うるう年の2月')
assert.deepEqual(series('2027-01-31', 'nth:4:0', 2), ['2027-02-28', '2027-03-28'], '28日しかない2月')
assert.equal(rules.nextRuleDateKey('2027-01-13', rule('nth:2:3'), none), '2027-02-10', 'その日は含まない')
assert.equal(rules.firstRuleDateKey('2027-01-13', rule('nth:2:3'), none), '2027-01-13')
assert.equal(rules.firstRuleDateKey('2027-01-14', rule('nth:2:3'), none), '2027-02-10')
assert.equal(rules.firstRuleDateKey('2027-01-11', rule('weeks:2:3'), none), '2027-01-13')

// 最終営業日: 土日・祝日が続くとき、2月、年末。休業日も渡せる
assert.deepEqual(series('2026-12-31', 'last-workday', 4), ['2027-01-29', '2027-02-26', '2027-03-31', '2027-04-30'])
assert.equal(rules.nextRuleDateKey('2024-03-31', rule('last-workday'), holidays), '2024-04-30', '4/29（祝）の次の平日')
assert.equal(rules.nextRuleDateKey('2028-03-31', rule('last-workday'), holidays), '2028-04-28', '4/29（土・祝）・4/30（日）をよける')
assert.deepEqual(series('2028-01-31', 'last-workday', 1), ['2028-02-29'], 'うるう年の2月')
assert.deepEqual(series('2026-12-30', 'last-workday', 1), ['2026-12-31'], '年末年始は祝日ではないので平日')
const closed = new Set([...holidays, '2026-12-29', '2026-12-30', '2026-12-31'])
assert.deepEqual(series('2026-12-01', 'last-workday', 2, closed), ['2026-12-28', '2027-01-29'], '休業日を混ぜて渡す')
assert.equal(rules.nextRuleDateKey('2026-12-31', rule('last-workday'), { has: (key) => key.startsWith('2027-01') }), '2027-01-31', '月の全部が休みなら月末')

// 2024〜2035年の全部の日: 当たる日は毎月1回で、必ず先へ進む
for (const text of ['nth:1:0', 'nth:4:6', 'nth:last:3', 'last-workday']) {
  const keys = series('2023-12-31', text, 144)
  assert.equal(new Set(keys.map((key) => key.slice(0, 7))).size, 144, text)
  assert.equal(keys.at(-1).slice(0, 7), '2035-12', text)
}

// 次回分: 期限を決まりの日へ動かし、開始日とサブタスクは同じ日数だけ動かす
const ruled = (source, text, parent = source, offDays = holidays, adjust = (day) => day) => {
  const active = rule(text)
  return shared.nextRuleDates(source, parent, rules.ruleRecurrence(active), active, offDays, adjust)
}
const monthEnd = { start_date: '2027-01-25', due_date: '2027-01-29' }
const february2027 = ruled(monthEnd, 'last-workday')
assert.deepEqual([february2027.start_date, february2027.due_date], ['2027-02-22', '2027-02-26'])
const child = ruled({ start_date: null, due_date: '2027-01-27' }, 'last-workday', monthEnd)
assert.deepEqual([child.start_date, child.due_date], [null, '2027-02-24'], 'サブタスクは親と同じ日数')
assert.deepEqual([ruled({ start_date: null, due_date: null }, 'nth:2:3').start_date], [null])
assert.equal(ruled({ start_date: '2027-01-13', due_date: null }, 'nth:2:3').start_date, '2027-02-10', '期限がなければ開始日で数える')
assert.equal(ruled({ start_date: null, due_date: '2027-01-13' }, 'nth:2:3', { start_date: null, due_date: null }).due_date, '2027-02-10', '親に日付がなければ自分の日付で数える')
// 祝日でずらした分は、次の回に持ち越さない（2027-05-05 水・祝 → 5/6。次は 6/2）
const skipHoliday = (day) => { while (holidays.has(day)) day = rules.addDaysToKey(day, 1); return day }
const may = ruled({ start_date: '2027-04-05', due_date: '2027-04-07' }, 'nth:1:3', undefined, holidays, skipHoliday)
assert.deepEqual([may.start_date, may.due_date], ['2027-05-06', '2027-05-06'])
const june = ruled(may, 'nth:1:3', may, holidays, skipHoliday)
assert.deepEqual([june.start_date, june.due_date], ['2027-05-31', '2027-06-02'], '元の間隔（2日）に戻る')
// 早めた回・翌月へ延ばした回
assert.equal(ruled({ ...february2027, due_date: '2027-02-20' }, 'last-workday').due_date, '2027-03-31', '早めても同じ月の分を作り直さない')
assert.equal(ruled({ ...february2027, due_date: '2027-03-02' }, 'last-workday').due_date, '2027-03-31', '翌月へ延ばしても、その月の分は飛ばさない')
// 手で直した欄があっても、次回分の開始日が期限を、サブタスクが本体の期限を追い越さない
const order = (first, edits, count, adjust = (day) => day) => {
  const rows = []
  for (let row = first; rows.length < count; row = { ...row, ...edits[rows.length] }) { row = shared.nextRecurrenceDates(row, 'monthly', adjust); rows.push([row.start_date, row.due_date]) }
  return rows
}
assert.deepEqual(order({ start_date: '2027-01-31', due_date: '2027-02-01' }, { 1: { due_date: '2027-02-28' } }, 4),
  [['2027-02-28', '2027-03-01'], ['2027-03-31', '2027-03-31'], ['2027-04-30', '2027-04-30'], ['2027-05-31', '2027-05-31']], '期限を月末の開始日と同じ日に早めたあとも、月末に戻る')
const skipWeekend = (day) => { while ([0, 6].includes(new Date(day + 'T00:00:00').getDay())) day = rules.addDaysToKey(day, 1); return day }
assert.deepEqual(order({ start_date: '2027-09-01', due_date: '2027-09-02' }, { 1: { start_date: '2027-10-04' } }, 3, skipWeekend),
  [['2027-10-01', '2027-10-04'], ['2027-11-02', '2027-11-02'], ['2027-12-02', '2027-12-02']], '開始日を、土日でずれた期限と同じ日にしたとき')
assert.deepEqual(order({ start_date: '2027-09-01', due_date: '2027-09-02' }, { 1: { start_date: '2027-10-03' } }, 3, skipWeekend),
  [['2027-10-01', '2027-10-04'], ['2027-11-02', '2027-11-02'], ['2027-12-02', '2027-12-02']], '開始日を、ずれる前と後の間の日にしたとき')
const october = shared.nextRecurrenceDates({ start_date: null, due_date: '2027-09-02' }, 'monthly', skipWeekend)
assert.equal(shared.nextRecurrenceDates({ start_date: null, due_date: '2027-10-04' }, 'monthly', skipWeekend, october).due_date, '2027-11-02', 'ずれた期限に合わせて足したサブタスクは、次も本体の期限まで')
assert.equal(ruled({ start_date: null, due_date: '2027-05-06' }, 'nth:1:3', may, holidays, skipHoliday).due_date, '2027-06-02', '決まりのあるタスクでも')
// 間隔より長い休業をまたいでも、同じ期限を2回作らない（休業 8/7〜8/22）
{
  const off = { has: (key) => key >= '2027-08-07' && key <= '2027-08-22' }
  const keys = []
  for (let row = { start_date: null, due_date: '2027-07-26' }; keys.length < 3; keys.push(row.due_date)) row = ruled(row, 'weeks:2:1', row, off, (day) => { while (off.has(day)) day = rules.addDaysToKey(day, 1); return day })
  assert.deepEqual(keys, ['2027-08-23', '2027-09-06', '2027-09-20'])
}
// 決まりを変えたら前の基準を使わない。古い版は毎月としてそのまま続けられる
assert.equal(shared.nextRecurrenceDates(february2027, 'monthly', (day) => day).due_date, '2027-03-26')

// 表記と予告
const repeat = (recurrence, recurrence_rule, due_date = null, start_date = null, extra = {}) => ({ ...todo(recurrence, due_date, start_date, extra), recurrence_rule })
assert.equal(view.todoRecurrenceLabel(repeat('monthly', 'nth:2:3')), '毎月 第2水曜')
assert.equal(view.todoRecurrenceLabel(repeat('monthly', 'nth:last:5')), '毎月 最終金曜')
assert.equal(view.todoRecurrenceLabel(repeat('monthly', 'last-workday')), '毎月 最終営業日')
assert.equal(view.todoRecurrenceLabel(repeat('weekly', 'weeks:2:3')), '2週ごと 水曜')
assert.equal(view.todoRecurrenceLabel(repeat('weekly', 'nth:2:3')), '毎週', '合わない決まりは出さない')
assert.equal(view.todoRecurrenceLabel(repeat('monthly', '???')), '毎月')
const january = new Date(2027, 0, 4)
const preview = (item, offDays = null) => view.formatRecurrenceDates(view.upcomingRecurrenceDates(item, offDays), january)
assert.equal(preview(repeat('monthly', 'nth:2:3', null, '2027-01-04')), '1/13（水）、2/10（水）、3/10（水）')
assert.equal(preview(repeat('monthly', 'last-workday', '2027-03-31'), holidays), '4/30（金）、5/31（月）、6/30（水）')
assert.equal(preview(repeat('weekly', null, '2027-12-22')), '12/29（水）、2028/1/5（水）、1/12（水）', '年が変わる所だけ年を付ける')
assert.equal(preview(repeat('monthly', null, '2027-01-31')), '2/28（日）、3/31（水）、4/30（金）', '今までの繰り返しの予告も実際の作られ方と同じ')
assert.equal(preview(repeat('monthly', 'nth:2:3')), '', '日付がなければ予告なし')
assert.equal(view.nextRecurrenceDue(repeat('monthly', 'last-workday', '2027-01-29')).holidayMayShift, true)
assert.equal(view.recurrenceDoneMessage(repeat('monthly', 'nth:2:3', '2027-01-13'), january), '毎月 第2水曜の次回分（期限 2/10）を作りました')
assert.equal(view.recurrenceDoneMessage(repeat('monthly', 'last-workday', '2027-01-29'), january), '毎月 最終営業日の次回分を作りました')
// 選んだときの初めの決まりと、期限を合わせる提案
const start = (kind, day) => rules.formatRecurrenceRule(view.defaultRecurrenceRule(kind, day))
assert.equal(start('nth', '2027-01-13'), 'nth:2:3')
assert.equal(start('nth', '2027-01-29'), 'nth:last:5')
assert.equal(start('weeks', '2027-01-13'), 'weeks:2:3')
const suggest = (text, due_date, start_date = null) => view.suggestedRuleDue(rule(text), { due_date, start_date }, holidays, '2027-01-04')
assert.equal(suggest('nth:2:3', '2027-01-13'), null, '当たっていれば出さない')
assert.equal(suggest('nth:2:3', '2027-01-08'), '2027-01-13')
assert.equal(suggest('nth:2:3', '2026-11-02'), '2027-01-13', '過ぎた日には合わせない')
assert.equal(suggest('last-workday', null), '2027-01-29')
console.log('recurrence date checks passed')
