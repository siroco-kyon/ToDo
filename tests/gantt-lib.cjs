const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// ガントの計算（横へ送る位置・期間を伸ばす量）を確かめる
const load = (file) => {
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text, sandbox)
  return sandbox.module.exports
}

const { scrollLeftToShowBar, timelineRoom } = load('ganttScroll.ts')
const show = (barLeft, barRight, todayX = null) => scrollLeftToShowBar({ visibleLeft: 1000, visibleWidth: 800, barLeft, barRight, todayX })
assert.equal(show(200, 1400), null, '左端が切れていても、十分に見えていれば動かさない')
assert.equal(show(1100, 1140), null, '短いバーは全部見えていれば動かさない')
assert.equal(show(980, 1020), 880, '短いバーが半分切れていたら出す')
assert.equal(show(200, 1050, 700), 500, '今日を含むバーは今日を左から1/4に置く')
assert.equal(show(200, 1050), 350, '長いバーは期限の側を見せる')
assert.equal(show(400, 700), 300, '左に隠れた短いバーは開始から見せる')
assert.equal(show(2000, 2300), 1600, '右に隠れたバーは期限まで見せる')
assert.equal(show(10, 60), 0, '時間軸の左端より前へは送らない')
assert.equal(scrollLeftToShowBar({ visibleLeft: 0, visibleWidth: 0, barLeft: 0, barRight: 10, todayX: null }), null)

const plain = (value) => JSON.parse(JSON.stringify(value))
assert.deepEqual(plain(timelineRoom(300, 800, 2000, 56)), { before: 0, after: 0 })
assert.deepEqual(plain(timelineRoom(-392, 800, 2000, 56)), { before: 7, after: 0 }, '左の端より先は前へ伸ばす')
assert.deepEqual(plain(timelineRoom(1300, 800, 2000, 56)), { before: 0, after: 2 }, '右の端より先は後ろへ伸ばす')

// バーは、どの表示単位でも本当の日付の位置に出す
const { unitPosition, barSpan } = load('ganttScale.ts')
assert.equal(unitPosition('2027-01-03', '2026-12-28', 'day'), 6)
assert.equal(unitPosition('2027-01-03', '2026-12-28', 'week'), 6 / 7, '週の途中から始まる')
assert.equal(unitPosition('2027-01-16', '2026-12-01', 'month'), 1 + 15 / 31)
assert.equal(unitPosition('2028-07-01', '2027-01-01', 'year'), 1 + 182 / 366, 'うるう年')
assert.equal(unitPosition('2026-12-21', '2026-12-28', 'week'), -1)
const span = (startDate, endDate, scale, start, units = 10) => plain(barSpan({ startDate, endDate }, { start, scale, unitWidth: 70, units }, 4))
assert.deepEqual(span('2026-12-29', '2026-12-30', 'day', '2026-12-28'), { left: 74, width: 132 }, '日表示は今までどおり4pxずつ空ける')
assert.deepEqual(span('2027-01-03', '2027-01-09', 'week', '2026-12-28'), { left: 61, width: 68 })
assert.deepEqual(span('2027-01-03', '2027-01-03', 'week', '2026-12-28'), { left: 61, width: 8 }, '1日でも8pxは残す')
assert.deepEqual(span('2026-12-01', '2027-06-30', 'week', '2026-12-28'), { left: 1, width: 698 }, '時間軸の外は切る')

const { scheduleNotice, batchNotice, batchUndoNotice } = load('ganttNotice.ts')
const notice = (start_date, due_date, rest = {}) => scheduleNotice({ title: '更新', dates: { start_date, due_date }, ...rest }, '2026-12-28')
assert.equal(notice('2026-12-30', '2027-01-07', { followers: 1 }), '「更新」を 12/30〜1/7 にしました。後続1件も移動')
assert.equal(notice('2026-12-30', '2026-12-30', { followers: 2, children: 3, adjusted: true }), '「更新」を 12/30 にしました。後続2件・サブタスク3件も移動。先行やサブタスクの日程に合わせました')
assert.equal(notice(null, '2027-01-07'), '「更新」の期限を 1/7 にしました')
assert.equal(notice('2026-12-30', null), '「更新」を 12/30 開始（期限なし）にしました')
assert.equal(notice(null, null), '「更新」の日程を外しました')
assert.equal(notice('2026-12-30', '2027-12-07'), '「更新」を 12/30〜2027/12/7 にしました', '遠い日付には年を付ける')
assert.equal(batchNotice('shift', [{ direct: true }, { direct: true }, { direct: false }, { direct: false, child: true }]), '2件の日程を変えました。後続1件・サブタスク1件も移動')
assert.equal(batchNotice('assign', [{ direct: true }]), '1件の担当を変えました')
assert.equal(batchUndoNotice(3, 0), null)
assert.equal(batchUndoNotice(3, 1), '元に戻しました。あとから変わった日程に合わせたため、1件は元の日付になっていません')
assert.equal(batchUndoNotice(0, 2), 'あとから変わっていたため、戻したものはありません')

console.log('gantt lib checks passed')
