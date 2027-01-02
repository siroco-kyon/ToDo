const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// ガントの計算（横へ送る位置・期間を伸ばす量）を確かめる
const load = (file, globals = {}) => {
  const sandbox = { module: { exports: {} }, ...globals }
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
const { unitPosition, barSpan, draggedDates } = load('ganttScale.ts')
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

// バー全体を月・年で動かしても、期間の日数は変えない（変わると、サブタスクが付いてこず期限だけ残る）
const drag = (mode, start, end, scale, units) => { const { startDate, endDate } = draggedDates(mode, start, end, scale, units); return `${startDate}〜${endDate}` }
assert.equal(drag('move', '2026-12-18', '2027-01-02', 'month', 2), '2027-02-18〜2027-03-05')
assert.equal(drag('move', '2026-12-18', '2027-01-02', 'month', -1), '2026-11-18〜2026-12-03', '前へ送ると期限も動く')
assert.equal(drag('move', '2026-12-31', '2027-01-02', 'month', 2), '2027-02-28〜2027-03-02', '同じ日がない月は末日にする')
assert.equal(drag('move', '2028-02-29', '2028-03-01', 'year', 1), '2029-02-28〜2029-03-01')
assert.equal(drag('move', '2026-12-28', '2026-12-30', 'week', -1), '2026-12-21〜2026-12-23')
assert.equal(drag('resizeEnd', '2026-12-18', '2026-12-31', 'month', 2), '2026-12-18〜2027-02-28', '端の伸縮は、その端だけを送る')
assert.equal(drag('resizeEnd', '2026-12-18', '2027-01-02', 'month', -2), '2026-12-18〜2026-12-18', '期限は開始日より前にしない')
assert.equal(drag('resizeStart', '2026-12-18', '2027-01-02', 'month', 3), '2027-01-02〜2027-01-02')

// 表で開始を期限より後ろにしたら、期間の日数を保って期限も送る
const { dueAfterStart } = load('ganttScale.ts')
assert.equal(dueAfterStart('2027-01-08', { start: '2026-12-30', due: '2027-01-02' }), '2027-01-11')
assert.equal(dueAfterStart('2027-01-02', { start: '2026-12-30', due: '2027-01-02' }), null, '期限と同じ日なら動かさない')
assert.equal(dueAfterStart('2027-01-08', { start: null, due: '2027-01-02' }), '2027-01-08', '期限だけのタスクは1日のバーになる')
assert.equal(dueAfterStart('2027-01-08', { start: '2026-12-30', due: null }), null)

// 「＋」で足すサブタスクの初めの日付。親の期間の中に入れ、親を前や後ろへ延ばさない
const { newSubTaskDates } = load('ganttScale.ts')
for (const [start_date, due_date, expected, why] of [
  ['2027-01-06', '2027-01-12', ['2027-01-06', '2027-01-12'], 'これから始まる親は、親の開始から'],
  ['2026-12-28', '2027-01-12', ['2027-01-02', '2027-01-12'], '始まっている親は今日から'],
  ['2026-12-20', '2026-12-29', ['2026-12-29', '2026-12-29'], '期限を過ぎた親は期限の日'],
  ['2026-12-20', null, ['2027-01-02', ''], '期限のない親には期限を付けない'],
  [null, '2027-01-12', ['2027-01-02', '2027-01-12'], '期限だけの親']
]) assert.deepEqual(Object.values(newSubTaskDates({ start_date, due_date }, '2027-01-02')), expected, why)

const { scheduleNotice, batchNotice, batchUndoNotice, movedTasks, cascadeNotice, shortRange, conflictMessage } = load('ganttNotice.ts')
const notice = (start_date, due_date, rest = {}) => scheduleNotice({ title: '更新', dates: { start_date, due_date }, ...rest }, '2026-12-28')
assert.equal(notice('2026-12-30', '2027-01-07', { followers: 1 }), '「更新」を 12/30〜1/7 にしました。後続1件も移動')
assert.equal(notice('2026-12-30', '2026-12-30', { followers: 2, children: 3, adjusted: true }), '「更新」を 12/30 にしました。後続2件・サブタスク3件も移動。先行やサブタスクの日程に合わせました')
assert.equal(notice(null, '2027-01-07'), '「更新」の期限を 1/7 にしました')
assert.equal(notice('2026-12-30', null), '「更新」を 12/30 開始（期限なし）にしました')
assert.equal(notice(null, null), '「更新」の日程を外しました')
assert.equal(notice('2026-12-30', '2027-12-07'), '「更新」を 12/30〜2027/12/7 にしました', '遠い日付には年を付ける')
assert.equal(batchNotice('shift', [{ direct: true }, { direct: true }, { direct: false }, { direct: false, child: true }]), '2件の日程を変えました。後続1件・サブタスク1件も移動')
assert.equal(batchNotice('assign', [{ direct: true }]), '1件の担当を変えました')
assert.equal(batchUndoNotice('shift', 3, 0), null)
assert.equal(batchUndoNotice('shift', 3, 1), '元に戻しました。あとから変わった日程に合わせたため、1件は元の日付になっていません')
assert.equal(batchUndoNotice('assign', 2, 1), '元に戻しました。あとから変わっていた1件の担当は、そのままにしています')
assert.equal(batchUndoNotice('category', 0, 2), 'あとから変わっていたため、戻したものはありません')

// 依存関係・サブタスクで日程が動いたときの知らせ
const task = (id, start_date, due_date, assignee) => ({ id, title: id.toUpperCase(), start_date, due_date, assignee_id: assignee ?? null, assignee_name: assignee ? `${assignee}さん` : null, status: 'active', list_mode: 0 })
const edges = [['a', 'b'], ['b', 'c'], ['c', 'd']].map(([from, to]) => ({ predecessor_todo_id: from, successor_todo_id: to, lag_days: 0 }))
const before = [task('a', '2026-12-20', '2026-12-28'), task('b', '2026-12-20', '2026-12-21', 'me'), task('c', '2026-12-22', '2026-12-23', 'sato'), task('d', '2027-01-20', '2027-01-20'), task('x', '2026-12-01', '2026-12-02')]
const after = [before[0], task('b', '2026-12-29', '2026-12-30', 'me'), task('c', '2026-12-31', '2027-01-01', 'sato'), before[3], task('x', '2026-12-05', '2026-12-06')]
const moved = movedTasks('b', edges, before, after)
assert.deepEqual(plain(moved.map((row) => row.id)), ['b', 'c'], '関係のないタスクの変更は数えない')
assert.equal(cascadeNotice('「A」のあとに「B」をつなぎました', 'b', moved, 'me', '2026-12-28'), '「A」のあとに「B」をつなぎました。「B」は 12/29〜12/30 になりました。後続1件も移動（satoさんの担当を含む）')
assert.equal(cascadeNotice('つなぎました', 'b', [], 'me', '2026-12-28'), 'つなぎました')
assert.equal(shortRange('2026-12-22 〜 2027-01-05', '2026-12-28'), '12/22〜1/5')
assert.equal(shortRange('未定 〜 2026-12-22', '2026-12-28'), '未定〜12/22')
assert.equal(conflictMessage(new Error('他のメンバーまたは別の画面で「開始日」が変更されています。入力をコピーしてから最新の内容を確認してください'), ''), '他のメンバーまたは別の画面で「開始日」が変更されています。最新の内容を確認してください')

// ドラッグしても動かなかった理由
const { blockedReason } = load('ganttPreview.ts')
const linked = [before[0], task('b', '2026-12-29', '2026-12-30')]
assert.equal(blockedReason(linked, edges, [], { targetId: 'b', mode: 'move', previewStartDate: '2027-01-05', previewEndDate: '2027-01-06' }), '先行（A）の日程により動かせません')
assert.equal(blockedReason(linked, edges, [{ id: 's', todo_id: 'b', title: '確認', start_date: null, due_date: '2026-12-30' }], { targetId: 'b', mode: 'resizeEnd', previewStartDate: '2026-12-29', previewEndDate: '2026-12-29' }), 'サブタスク（確認）の期限より前にはできません')

// 残っている手順の確認で「戻る」を押したら、失敗ではなく自分でやめたと分かる
const element = () => ({ style: {}, append() {}, addEventListener() {}, remove() {}, showModal() { this.returnValue = 'cancel'; this.onclose() } })
const { withSteps, isStepsCancelled } = load('stepCompletion.ts', {
  document: { createElement: element, body: element() },
  window: { api: { stepsGet: async () => [{ id: 's', todo_id: 't', subtask_id: null, title: '確認', done: 0 }] } }
})
withSteps('t', null, { status: 'done' }).then(() => assert.fail('やめたら送らない'), (error) => assert.equal(isStepsCancelled(error), true)).then(() => {
  assert.equal(isStepsCancelled(new Error('保存できませんでした')), false)
  console.log('gantt lib checks passed')
}).catch((error) => { console.error(error); process.exitCode = 1 })
