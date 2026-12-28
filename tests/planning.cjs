const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')
// 今年かどうかで日付の書き方が変わるので、「今日」を決めておく
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : ['2026-12-24T12:00:00'])) }
}
function load(name) {
  const code = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', name + '.ts')],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const sandbox = { module: { exports: {} }, Date: FixedDate, URL }
  vm.runInNewContext(code, sandbox)
  return sandbox.module.exports
}

const { planSuggestions } = load('planSuggestions')
const date = '2026-12-12'
const make = (id, data) => ({ id, title: id, status: 'active', updated_at: date, ...data })
const prior = make('prior', { due_date: '2026-12-11' })
const due = make('due', { due_date: date, priority: 5 })
const blocked = make('blocked', { due_date: '2026-12-10' })
const later = make('future', { start_date: '2026-12-13', priority: 5 })
const tasks = [later, due, blocked, make('soon', { due_date: '2026-12-14' }), make('late', { due_date: '2026-12-11' })]
const edges = [{ predecessor_todo_id: prior.id, successor_todo_id: blocked.id, lag_days: 1 }]
const suggest = (before, asOf = date) => planSuggestions(tasks, before ? [...tasks, before] : tasks, edges, asOf, date)
const { ready, waiting } = suggest(prior)
assert.deepEqual(Array.from(ready, row => row.todo.id), ['soon', 'late', 'due'], '期間中で進行中のものを先に')
assert.equal(waiting.length, 2)
assert.equal(waiting[0].reason, '開始前・12/13から', 'いつから始められるかを添える')
assert.equal(waiting[1].predecessor.id, prior.id)
assert.equal(suggest(null).waiting[1].predecessor, undefined)
assert.equal(suggest({ ...prior, list_mode: 1 }).waiting[1].reason, '先行を確認')
assert.match(suggest({ ...prior, status: 'done' }).waiting[1].reason, /待機/)
assert.equal(suggest({ ...prior, status: 'done' }, '2026-12-13').waiting.length, 0)

// 期限の書き方。遅れや近さは開いている日ではなく今日（12/24）と比べ、先のその日を開いているときだけ「この日まで」
const { dueLabel } = load('dueDate')
assert.deepEqual(['2026-12-22', '2026-12-24', '2026-12-25', '2026-12-28', '2027-01-08'].map((due) => dueLabel(due)), ['2日超過', '今日まで', '明日まで', '12/28まで', '2027/1/8まで'])
assert.deepEqual(['2026-12-22', '2026-12-24', '2026-12-28', '2027-01-08'].map((due) => dueLabel(due, '2026-12-28')), ['2日超過', '今日まで', 'この日まで', '2027/1/8まで'])

// 上の帯の計測: 日をまたいだか8時間を超えたら、止め忘れに気づけるように添える
const { recordedText, timerWarning } = load('workLog')
const clock = (text) => new Date(text).getTime()
assert.deepEqual([
  ['2026-12-28T09:00:00', '2026-12-28T17:00:00'], ['2026-12-28T09:00:00', '2026-12-28T17:00:01'],
  ['2026-12-27T23:50:00', '2026-12-28T00:10:00'], ['2026-12-25T17:00:00', '2026-12-28T08:30:00']
].map(([from, now]) => timerWarning(new Date(from).toISOString(), clock(now))), [null, '長時間', '昨日から', '12/25から'])
assert.equal(timerWarning(null, clock('2026-12-28T09:00:00')), null)
assert.deepEqual([59, 1500, 3600, 5400].map(recordedText), ['1分未満', '約25分', '約1時間', '約1時間30分'])

const { countHiddenChanges, meetingChanges } = load('meetingChanges')
const all = () => true
const now = Date.parse('2026-12-12T15:00:00.000Z')
const at = new Date(now).toISOString()
const visible = [make('A'), make('B'), make('private', { is_personal: 1 }), make('legacy', { legacy_excluded: 1 }),
  make('done', { status: 'done', completed_at: at }), make('reopened', { completed_at: at }),
  make('list', { status: 'done', completed_at: at, list_mode: 1 })]
const change = (id, more) => ({ id, todo_id: id, created_at: at, operation_id: 'move', field: 'due_date', old_value: date, new_value: '2026-12-13', ...more })
const talk = (id, more) => ({ id: 'note-' + id, todo_id: id, body: ' 相談\n したい ', needs_discussion: 1, created_at: '2026-12-01T03:00:00.000Z', author_name: '葵', ...more })
const snapshot = { through: now, since: now - 1000, todos: visible,
  discussions: [...visible.map(todo => talk(todo.id)), talk('A', { id: 'later-note', responder: 'ken', created_at: new Date(now + 1).toISOString() }), talk('B', { id: 'solved', needs_discussion: 0 })],
  changes: [change('A'), change('B', { change_reason: 'dependency' }), change('private'), change('legacy'),
    change('A', { id: 'later', created_at: new Date(now + 1).toISOString(), operation_id: 'future' })] }
const plain = value => JSON.parse(JSON.stringify(value))
const result = plain(meetingChanges(snapshot, all, id => id === 'ken' ? '健' : null))
assert.equal(result.discussions.length, 6, '相談は、会議が始まってから書かれたものも出す')
assert.deepEqual([result.discussions[0].detail, result.discussions[0].meta, result.discussions[5].meta.endsWith('・回答 健')], ['相談 したい', '葵・12/1', true])
assert.deepEqual(result.moved, [{ key: 'A', todoId: 'A', title: 'A', detail: '期限 12/12 → 12/13', linked: [{ todoId: 'B', title: 'B', detail: '期限 12/12 → 12/13' }] }], '一緒に動いた分は、動かしたタスクの下にまとめる')
assert.deepEqual(result.done.map(row => row.title), ['done'])
assert.doesNotMatch(JSON.stringify(result), /private|legacy/)
const next = plain(meetingChanges({ ...snapshot, through: now + 1000, since: now,
  changes: snapshot.changes }, all))
assert.deepEqual(next.moved.map(row => row.title), ['A'], '会議中の変更は次回に出し、前回出したものはもう出さない')
assert.equal(next.done.length, 0)
const twice = [change('A', { id: '2', created_at: new Date(now - 10).toISOString(), old_value: '2026-12-15', new_value: '2026-12-20' }),
  change('A', { id: '1', created_at: new Date(now - 20).toISOString(), new_value: '2026-12-15' }),
  change('B', { id: '3', field: 'start_date', old_value: null }), change('done', { id: '4', new_value: date }),
  change('reopened', { id: '5', operation_id: null, change_reason: 'dependency' })]
assert.deepEqual(plain(meetingChanges({ ...snapshot, changes: twice }, all)).moved.map(row => [row.title, row.detail, row.meta]),
  [['A', '期限 12/12 → 12/20', undefined], ['B', '開始 なし → 12/13', undefined], ['reopened', '期限 12/12 → 12/13', '依存関係で移動']], '何度変えても1行。元に戻したものは出さない')
assert.deepEqual(plain(meetingChanges(snapshot, todo => todo.id === 'B')).moved.map(row => row.title), ['B'], '絞り込みで隠れたタスクは出さない')
// B だけに絞ると、相談 5件（B の1件以外）・予定の変更の A・完了の done が隠れる。A に連動していた B は、1行として出ている
assert.deepEqual([countHiddenChanges(snapshot, todo => todo.id === 'B'), countHiddenChanges(snapshot, todo => todo.id !== 'B'), countHiddenChanges(snapshot, all)], [7, 2, 0])
assert.equal(plain(meetingChanges({ ...snapshot, todos: [make('put away', { status: 'archived', completed_at: at })] }, all)).done.length, 1, '完了してアーカイブしたものも完了に出す')

// 遅れているもの: 期限超過を日数の多い順に、続けて進捗の遅れ。完了と、絞り込みで隠れたものは出さない
const lateDays = { A: [false, 9], B: [true, 2], reopened: [true, 5], done: [true, 30], private: [true, 40] }
const lateOf = todo => lateDays[todo.id] ? { overdue: lateDays[todo.id][0], days: lateDays[todo.id][1], detail: todo.id + 'の遅れ' } : null
assert.deepEqual(plain(meetingChanges(snapshot, all, undefined, lateOf)).late.map(row => [row.title, row.detail]), [['reopened', 'reopenedの遅れ'], ['B', 'Bの遅れ'], ['A', 'Aの遅れ']])
assert.equal(countHiddenChanges(snapshot, todo => todo.id === 'B', lateOf), 9, '遅れの2件も、隠れた数に入る')
const { changesMarkdown } = load('meetingMinutes')
assert.match(changesMarkdown('定例', meetingChanges(snapshot, all, undefined, lateOf), null), /## 決めたいこと[^]*## 遅れているもの\n- reopened: reopenedの遅れ[^]*## 予定の変更/)

// カンバンの並び。期限を過ぎたものを古い期限から上に、完了は新しい順にして14日より前を畳む（今日は 12/24）
const { compareDoneCards, compareOpenCards, isRecentlyDone } = load('kanbanOrder')
const card = (id, due_date, priority, more) => make(id, { due_date, priority, sort_order: 0, ...more })
assert.deepEqual([card('高', '2026-12-30', 5), card('昨日', '2026-12-23', 1), card('近い', '2026-12-25', 3), card('先週', '2026-12-17', 3), card('期限なし', null, 3), card('今日', '2026-12-24', 1)]
  .sort(compareOpenCards).map(row => row.id), ['先週', '昨日', '高', '近い', '期限なし', '今日'])
const closed = (id, completed_at) => make(id, { status: 'done', completed_at, sort_order: 0 })
assert.deepEqual([closed('記録なし', null), closed('前', '2026-12-10T12:00:00'), closed('新しい', '2026-12-24T09:00:00'), closed('14日前まで', '2026-12-11T12:00:00')]
  .sort(compareDoneCards).map(row => [row.id, isRecentlyDone(row)]), [['新しい', true], ['14日前まで', true], ['前', false], ['記録なし', false]])

// ガントの並び。初めは開始日順で、一覧を手動で並べていた人だけ一覧と同じにする。日程を直しても、行は控えた値の位置に残る
const { compareGanttRows, keepGanttOrderKeys, readGanttOrder } = load('ganttOrder')
assert.deepEqual([readGanttOrder(undefined, null), readGanttOrder(undefined, '{"field":"sort_order"}'), readGanttOrder('due', '{"field":"sort_order"}'), readGanttOrder('x', '{')], ['start', 'list', 'due', 'start'])
const kept = new Map()
const bars = [{ id: 'a', start: '2026-12-20', due: '2026-12-30', priority: 1 }, { id: 'b', start: '2026-12-10', due: null, priority: 5 }, { id: 'c', start: null, due: '2026-12-12', priority: 3 }, { id: 'd', start: null, due: null, priority: 3 }]
const ordered = by => { keepGanttOrderKeys(kept, bars); return bars.map(row => row.id).sort((x, y) => compareGanttRows(by, kept.get(x), kept.get(y))).join('') }
assert.deepEqual([ordered('start'), ordered('due'), ordered('priority'), ordered('list')], ['bcad', 'cabd', 'bcda', 'abcd'])
bars[0].start = '2026-12-01'
bars[3].start = '2026-12-11'
assert.equal(ordered('start'), 'bdca', '動かした a はその場に残り、日付が付いた d は並ぶ')

// 議事録: 全体・人の並び・未割り当ての順。取りやめたタスクは載せない
const { meetingMinutesMarkdown, recordMinutes } = load('meetingMinutes')
const note = (member_id, body) => ({ member_id, body, version: 1 })
const decided = (title, member_id, more) => ({ title, member_id, cancelled: false, assignee_name: null, due_date: null, ...more })
const startedAt = new Date(2026, 11, 24, 10, 2)
const record = { started_at: startedAt.toISOString(), ended_at: new Date(2026, 11, 24, 10, 44).toISOString(),
  notes: [note('', '誰がやるか決める'), note('ken', '部品は手配済み\n納期は来週'), note('*', '年末は休み'), note('aoi', ' ')],
  tasks: [decided('見積書を出し直す', 'ken', { assignee_name: '健', due_date: '2026-12-28' }), decided('やめた件', 'aoi', { cancelled: true }),
    decided('引き継ぎ', 'left', { member_name: '退職した人' })] }
const people = [{ id: 'aoi', display_name: '葵' }, { id: 'ken', display_name: '健' }]
assert.equal(meetingMinutesMarkdown(recordMinutes(record, people, { aoi: 125 })), [
  '# 定例 12/24（木）', '', '- 時間: 10:02〜10:44（42分）', '', '## 全体', '- メモ', '  年末は休み', '', '## 葵（2分）',
  '', '## 健', '- 決まったこと（タスクにしたもの）', '  - 見積書を出し直す（健・期限 12/28）', '- メモ', '  部品は手配済み', '  納期は来週',
  '', '## 退職した人', '- 決まったこと（タスクにしたもの）', '  - 引き継ぎ',
  '', '## 未割り当て', '- メモ', '  誰がやるか決める', ''].join('\n'))
assert.match(meetingMinutesMarkdown({ ...recordMinutes(record, people), leftDiscussions: ['A: いつにするか（健・12/24）'] }), /決める\n\n## 相談中のまま残った件\n- A: いつにするか（健・12\/24）\n$/)

// 書式つきのコピー: 見出し・入れ子の箇条書き・続きの行。利用者が書いた記号はそのまま文字で出す
const { markdownToHtml } = load('markdownHtml')
assert.equal(markdownToHtml(['# 定例', '', '- 時間: 10:02〜10:44', '', '## 健', '- 決まったこと', '  - A <b> & "c"', '- メモ', '  1行目', '  - 部品', '', '  2行目 https://example.com/?a=1&b=2', '- [x] 済み', '- [進行中] 途中', '', '> 引用', '段落1', '段落2'].join('\n')), [
  '<h1>定例</h1><ul><li>時間: 10:02〜10:44</li></ul><h2>健</h2>',
  '<ul><li>決まったこと<ul><li>A &lt;b&gt; &amp; &quot;c&quot;</li></ul></li><li>メモ<br>1行目<ul><li>部品</li></ul><br>2行目 <a href="https://example.com/?a=1&amp;b=2">https://example.com/?a=1&amp;b=2</a></li>',
  '<li>☑ 済み</li><li>[進行中] 途中</li></ul><blockquote>引用</blockquote><p>段落1<br>段落2</p>'].join(''))


// Ctrl+K の「最近開いたタスク」: 新しい順、重複なし、10件まで。壊れた値は空にする
const { parseRecentTasks, pushRecentTask, recentTasksKey } = load('recentTasks')
assert.deepEqual(Array.from(pushRecentTask(['a', 'b', 'c'], 'c')), ['c', 'a', 'b'])
assert.equal(pushRecentTask(Array.from({ length: 10 }, (_, i) => String(i)), 'new').length, 10)
assert.deepEqual(Array.from(parseRecentTasks('{')), [])
assert.deepEqual(Array.from(parseRecentTasks('["a",1,"b"]')), ['a', 'b'])
assert.notEqual(recentTasksKey('one'), recentTasksKey(null))

// 以前の既定のフォントは今の既定に読み替え、自分で選んだフォントは変えない。最初の描画で使う index.html も同じ値
const { FONT_FAMILY_DEFAULT, FONT_PRESETS, resolveFontFamily } = load('fontSettings')
assert.equal(resolveFontFamily("-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"), FONT_FAMILY_DEFAULT)
assert.equal(resolveFontFamily(null), FONT_FAMILY_DEFAULT)
for (const preset of FONT_PRESETS) assert.equal(resolveFontFamily(preset.value), preset.value)
for (const file of ['../src/renderer/index.html', '../web/index.html']) {
  assert.ok(require('node:fs').readFileSync(path.join(__dirname, file), 'utf8').includes(`--font-family: ${FONT_FAMILY_DEFAULT};`), file)
}

// 右下に出す「あとで知らせる」: その日のまだ読んでいない分だけを、新しい順に
const { pendingReminders } = load('reminder')
const notice = (id, data) => ({ id, type: 'reminder', popup: true, read_at: null, created_at: '2026-12-24T01:00:00.000Z', ...data })
assert.deepEqual(Array.from(pendingReminders([
  notice('early'), notice('late', { created_at: '2026-12-24T02:00:00.000Z' }), notice('read', { read_at: '2026-12-24T03:00:00.000Z' }),
  notice('list-only', { popup: false }), notice('yesterday', { created_at: '2026-12-23T14:59:00.000Z' }), notice('mention', { type: 'mention' })
], '2026-12-23T15:00:00.000Z'), (item) => item.id), ['late', 'early'])

// 計画の繰り越しは、直前に予定のあった日から。月曜なら金曜、14日より前は見ない。
// その日が休みなら、その前の、予定のある稼働日の分まで一緒に集める
const { findPreviousPlans, isRestDay, carryOverNote } = load('planCarryOver')
const offDays = new Map([['2026-12-30', '年末年始休業'], ['2026-12-31', '年末年始休業'], ['2027-01-01', '元日']])
const previousDayOf = async (from, planned) => {
  const asked = []
  const found = await findPreviousPlans(from, async (key) => { asked.push(key); return planned.includes(key) ? [key] : [] }, (key) => isRestDay(key, offDays))
  return { days: Array.from(found), asked: asked.length }
}
void (async () => {
  assert.deepEqual(await previousDayOf('2026-12-21', ['2026-12-18', '2026-12-17']), { days: ['2026-12-18'], asked: 3 })
  assert.deepEqual(await previousDayOf('2026-12-22', ['2026-12-21', '2026-12-18']), { days: ['2026-12-21'], asked: 1 })
  assert.deepEqual(await previousDayOf('2027-01-08', ['2026-12-25']), { days: ['2026-12-25'], asked: 14 })
  assert.deepEqual(await previousDayOf('2027-01-09', ['2026-12-25']), { days: [], asked: 14 })
  assert.deepEqual(await previousDayOf('2026-12-21', ['2026-12-19', '2026-12-18', '2026-12-17']), { days: ['2026-12-19', '2026-12-18'], asked: 3 }, '金曜に「→」で土曜へ移しても、金曜の残りが出る')
  assert.deepEqual(await previousDayOf('2027-01-04', ['2026-12-30', '2026-12-29', '2026-12-28']), { days: ['2026-12-30', '2026-12-29'], asked: 6 }, '休業日へ移したとき')
  assert.deepEqual(await previousDayOf('2027-01-12', ['2027-01-10']), { days: ['2027-01-10'], asked: 14 }, '14日より前は見ない')
  assert.deepEqual([[], ['2026-12-18'], ['2026-12-19', '2026-12-18', '2026-12-18'], ['2027-01-02', '2026-12-29', '2026-12-30']].map(carryOverNote),
    ['', '12/18（金）の予定から', '12/18（金）・12/19（土）の予定から', '12/29（火）〜2027/1/2（土）の予定から'])
  console.log('Plan suggestions, meeting changes, recent tasks, font default and carry-over checks passed')
})().catch((error) => { console.error(error); process.exit(1) })
