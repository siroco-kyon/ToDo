const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const { buildSync } = require('esbuild')
const moduleValue = { exports: {} }
const code = buildSync({ entryPoints: [path.resolve(__dirname, '../src/renderer/src/lib/editChanges.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text
vm.runInNewContext(code, { module: moduleValue, exports: moduleValue.exports })
const patch = (base, draft, current) => JSON.parse(JSON.stringify(moduleValue.exports.buildEditPatch(base, draft, current)))
const original = { title: '元の名前', status: 'active', priority: 3, due_date: null, co_assignee_ids: ['b', 'a'] }
assert.deepEqual(patch(original, { ...original, title: '新しい名前' }), { title: '新しい名前', expected_values: { title: '元の名前' } })
assert.deepEqual(patch(original, { ...original, due_date: undefined, co_assignee_ids: ['a', 'b', 'a'] }), {})
assert.deepEqual(patch(original, { ...original, due_date: '2026-10-20' }), { due_date: '2026-10-20', expected_values: { due_date: null } })
// 今の値がもう書いた値と同じなら、その欄は送らない（ほかの人が別の値にした欄は、開いたときの値と照合する）
assert.deepEqual(patch(original, { ...original, due_date: '2026-10-20', status: 'done' }, { ...original, due_date: '2026-10-20', status: 'on_hold' }), { status: 'done', expected_values: { status: 'active' } })
// 繰り返しは細かい決まりとの組で1つの値。片方だけ変えても両方を照合する（ほかの人が変えたもう片方を黙って消さない）
assert.deepEqual(patch({ recurrence: 'weekly', recurrence_rule: undefined, priority: 3 }, { recurrence: 'monthly', recurrence_rule: null, priority: 3 }),
  { recurrence: 'monthly', recurrence_rule: null, expected_values: { recurrence: 'weekly', recurrence_rule: null } })
const child = { id: 'child', title: '子', description: '説明', progress: 10, done: false }
assert.deepEqual(patch(child, { ...child, progress: 40 }), { progress: 40, expected_values: { progress: 10 } })
assert.deepEqual(patch(child, { ...child, done: true, progress: 100 }), { done: true, progress: 100, expected_values: { done: false, progress: 10 } })
// 返事が途切れた保存を送り直すとき、届いていた自分の変更は変更前の値に繰り入れ、ほかの人が別の値にした欄はぶつかりのまま残す
const rebase = (base, sent, latest) => JSON.parse(JSON.stringify(moduleValue.exports.baseAfterLostReply(base, sent, latest)))
const sentDraft = { ...original, title: '自分の名前', priority: 5 }
const landed = rebase(original, patch(original, sentDraft), { ...sentDraft, status: 'on_hold' })
assert.deepEqual(landed, { ...original, title: '自分の名前', priority: 5 })
assert.deepEqual(patch(landed, { ...sentDraft, title: '書き直した名前' }), { title: '書き直した名前', expected_values: { title: '自分の名前' } })
assert.deepEqual(patch(rebase(original, patch(original, sentDraft), { ...sentDraft, title: 'ほかの人の名前' }), sentDraft), { title: '自分の名前', expected_values: { title: '元の名前' } })
// 組で1つの繰り返しは、両方とも届いているときだけ
const repeatSent = { recurrence: 'weekly', recurrence_rule: 'weeks:2:3' }
assert.deepEqual(rebase({ recurrence: null, recurrence_rule: null }, repeatSent, { recurrence: 'weekly', recurrence_rule: null }), { recurrence: null, recurrence_rule: null })
assert.deepEqual(rebase({ recurrence: null, recurrence_rule: null }, repeatSent, repeatSent), repeatSent)

const load = (name) => {
  const loaded = { exports: {} }
  const text = buildSync({ entryPoints: [path.resolve(__dirname, '../src/renderer/src/lib', name)], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text
  new Function('module', 'exports', 'require', text)(loaded, loaded.exports, require)
  return loaded.exports
}
// 依存関係を足すときの待機日数は、いまの間隔（足しただけでは後続を動かさない）
const { suggestedDependencyLag: lag } = load('dependencyLag.ts')
const dates = (start_date, due_date) => ({ start_date, due_date })
assert.equal(lag(dates('2027-01-04', '2027-01-06'), dates('2027-01-12', '2027-01-14')), 5)
assert.equal(lag(dates('2026-12-28', '2026-12-31'), dates(null, '2027-01-01')), 0)
assert.equal(lag(dates('2027-01-04', '2027-01-06'), dates('2027-01-05', '2027-01-14')), 0)
assert.equal(lag(dates('2027-01-04', null), dates('2027-06-01', null)), 60)
assert.equal(lag(dates(null, null), dates('2027-06-01', null)), 0)
assert.equal(lag(undefined, dates('2027-06-01', null)), 0)

// 日程を保存したあとの知らせは、保存された値で書く
const { savedScheduleNotice: notice, changedScheduleText, schedulePatchOf } = load('scheduleNotice.ts')
const year = new Date().getFullYear()
const base = { start_date: `${year}-03-01`, due_date: `${year}-03-20`, recurrence: null, recurrence_rule: null }
const sent = (values) => ({ ...values, expected_values: Object.fromEntries(Object.keys(values).map((key) => [key, base[key]])) })
assert.deepEqual(notice(sent({ due_date: `${year}-03-10` }), base, { ...base, due_date: `${year}-03-10`, gantt_undo_id: 'u' }, null),
  { message: '期限を3/10にしました', undo: { due_date: `${year}-03-20`, expected_values: { due_date: `${year}-03-10` } } })
assert.deepEqual(notice(sent({ due_date: `${year}-03-10` }), base, base, `${year}-03-20`), { message: '期限は3/20のままです（サブタスクの期限に合わせました）' })
assert.deepEqual(notice(sent({ due_date: `${year}-03-10` }), base, { ...base, due_date: `${year}-03-15`, gantt_undo_id: 'u' }, `${year}-03-15`),
  { message: '期限を3/15にしました（サブタスクの期限に合わせました）', undo: { due_date: `${year}-03-20`, expected_values: { due_date: `${year}-03-15` } } })
// 先行のタスクに押されて動いたときは、サブタスクのせいとは書かない
assert.equal(notice(sent({ due_date: `${year}-03-10` }), base, { ...base, start_date: `${year}-03-05`, due_date: `${year}-03-14`, gantt_undo_id: 'u' }, null).message, '期限を3/14にしました（依存関係に合わせました）')
assert.deepEqual(notice(sent({ start_date: `${year}-02-01` }), base, base, null), { message: '日程は変わりませんでした（依存関係に合わせました）' })
// 自分が送っていない欄（ほかの人が変えた開始日）は、元に戻す対象にしない
assert.deepEqual(Object.keys(notice(sent({ due_date: `${year}-03-25` }), base, { ...base, start_date: `${year}-03-03`, due_date: `${year}-03-25`, gantt_undo_id: 'u' }, null).undo), ['due_date', 'expected_values'])
assert.deepEqual(notice(sent({ recurrence: 'weekly' }), base, { ...base, recurrence: 'weekly' }, null),
  { message: '繰り返しを「毎週」にしました', undo: { recurrence: null, recurrence_rule: null, expected_values: { recurrence: 'weekly', recurrence_rule: null } } })
assert.equal(changedScheduleText(sent({ due_date: `${year}-03-10` }), base, { ...base, start_date: `${year}-03-02`, due_date: `${year}-03-23` }), '期限 3/23')
assert.equal(changedScheduleText(sent({ due_date: `${year}-03-10` }), base, base), '')
// 保存は届いて返事だけが途切れたとき、自分の変更を「ほかの人の変更」と言わない
assert.equal(changedScheduleText(sent({ due_date: `${year}-03-10` }), base, { ...base, due_date: `${year}-03-10` }), '')
// 開始日だけを変えて、ほかで早まった期限と逆さになったときは、欄に見えていない今の期限を出す
assert.equal(changedScheduleText({ ...base, start_date: `${year}-03-15` }, base, { ...base, due_date: `${year}-03-12` }), '期限 3/12')

// 日程の欄からは、開いたときから自分が変えた分だけを送る
const weekly = { ...base, recurrence: 'weekly' }
const everyOther = { ...weekly, recurrence_rule: 'weeks:2:3' }
assert.deepEqual(schedulePatchOf(base, base, { ...base, due_date: `${year}-03-25` }), {})
assert.deepEqual(schedulePatchOf(base, { ...base, due_date: `${year}-03-25` }, { ...base, due_date: `${year}-03-25` }), {})
assert.deepEqual(schedulePatchOf(base, weekly, weekly), {})
// 「毎週」を選んだあとに、ほかの人が「2週ごと」にしたら、送ってぶつかりを知らせる。「2週ごと」を選んだあとに「なし」にされたときも同じ
assert.deepEqual(schedulePatchOf(base, weekly, everyOther), { recurrence: 'weekly', recurrence_rule: null, expected_values: { recurrence: null, recurrence_rule: null } })
assert.deepEqual(schedulePatchOf(weekly, everyOther, base), { recurrence: 'weekly', recurrence_rule: 'weeks:2:3', expected_values: { recurrence: 'weekly', recurrence_rule: null } })

// 複製はサブ担当・サブタスク・チェック項目を写し、途中で失敗したら足りない分を返す
const { addChildren, duplicateTask } = load('duplicateTask.ts')
const step = (subtask_id, title) => ({ subtask_id, title, done: 1 })
const users = [{ id: 'a', is_active: 1 }, { id: 'b', is_active: 0 }]
const source = { id: 'src', title: '元', recurrence: 'weekly', co_assignees: [{ user_id: 'a' }, { user_id: 'b' }] }
async function duplicate(todo, steps, fail) {
  const calls = []
  let saved = []
  const api = {
    stepsGet: async () => steps,
    todoCreate: async (data) => { calls.push(['todo', data.co_assignee_ids, data.recurrence]); return { id: 'new', title: data.title } },
    subtaskCreate: async (id, data) => { if (fail === data.title) throw new Error('つながりません'); calls.push(['sub', data.title]); return { id: 'copy-' + data.title } },
    stepsEdit: async ({ sub, expected, action }) => { assert.equal(expected, JSON.stringify(saved)); calls.push(['step', sub, action.titles.length]); saved = [...saved, ...action.titles]; return saved }
  }
  const { created, failure } = await duplicateTask(api, todo, [{ id: '1', title: '子1' }, { id: '2', title: '子2' }], users)
  return { created, failure, calls }
}
async function main() {
  const steps = [step(null, '親の手順'), ...Array.from({ length: 201 }, (_, index) => step('2', '手順' + index))]
  const all = await duplicate(source, steps)
  assert.equal(all.failure, null)
  assert.deepEqual(all.calls, [['todo', ['a'], undefined], ['sub', '子1'], ['sub', '子2'], ['step', null, 1], ['step', 'copy-子2', 200], ['step', 'copy-子2', 1]])
  assert.deepEqual((await duplicate({ ...source, list_mode: 1 }, [step(null, '残った手順'), step('1', '手順')])).calls.at(-1), ['step', 'copy-子1', 1])
  const partial = await duplicate(source, steps, '子2')
  assert.equal(partial.created.id, 'new')
  assert.equal(partial.failure, 'サブタスクは2件のうち1件、チェック項目は202件のうち0件しか作れませんでした。つながりません')

  // テンプレートも同じ部品で子を足す。全部できた分は、足りない分の文に入れない
  const added = []
  const api = {
    subtaskCreate: async (id, data) => { added.push([id, data]); return { id: 'sub' + added.length } },
    stepsEdit: async ({ sub, action }) => { if (sub) throw new Error('つながりません'); added.push([sub, action.titles]); return action.titles }
  }
  const missing = await addChildren(api, { id: 'new', list_mode: 0 }, ['親1', '親2'], [{ title: '子', assignee_id: 'a', steps: ['子1'] }, { title: '手順なし' }])
  assert.deepEqual(added, [['new', { title: '子', assignee_id: 'a' }], ['new', { title: '手順なし' }], [null, ['親1', '親2']]])
  assert.equal(missing, 'チェック項目は3件のうち2件しか作れませんでした。つながりません')
  console.log('Detail edit patch checks passed: changed fields, original expectations, no-op, null and co-assignee normalization; dependency lag, saved schedule notices and task duplication')
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
