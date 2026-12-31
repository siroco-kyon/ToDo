const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

// 上の段の絞り込み（担当・カテゴリ・状態）の計算を確かめる
function load(file) {
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const loaded = { exports: {} }
  new Function('module', 'exports', bundle)(loaded, loaded.exports)
  return loaded.exports
}

// ---- 担当（ガント・カンバン・タスク一覧で共通）
{
  const lib = load('assigneeFilter.ts')
  const task = (assignee_id, ...co) => ({ assignee_id, co_assignees: co.map((user_id) => ({ user_id })) })
  const ids = ['me', 'ito', 'sato']

  // 全員・1人・複数人・未割り当て。サブ担当だけのタスクも、その人のタスクとして出す
  assert.equal(lib.matchesAssigneeFilter(task(null), null), true)
  assert.equal(lib.matchesAssigneeFilter(task('me'), ['me']), true)
  assert.equal(lib.matchesAssigneeFilter(task('ito', 'me'), ['me']), true)
  assert.equal(lib.matchesAssigneeFilter(task('ito'), ['me']), false)
  assert.equal(lib.matchesAssigneeFilter(task('ito'), ['me', 'ito']), true)
  assert.equal(lib.matchesAssigneeFilter(task(null), ['me']), false)
  assert.equal(lib.matchesAssigneeFilter(task(null), ['me', lib.NO_ASSIGNEE]), true)
  assert.equal(lib.matchesAssigneeFilter(task(null, 'ito'), [lib.NO_ASSIGNEE]), false)
  assert.equal(lib.matchesAssigneeFilter({ assignee_id: null }, [lib.NO_ASSIGNEE]), true)

  // 自分が頼んだ: 自分が作って、ほかの人が主担当のもの。人と一緒に選べて、人の数には数えない
  const asked = lib.requestedBy('me')
  const made = (created_by, assignee_id, ...co) => ({ ...task(assignee_id, ...co), created_by })
  assert.deepEqual([made('me', 'ito'), made('me', 'ito', 'me'), made('me', 'me'), made('me', null), made('sato', 'ito'), task('ito')].map((item) => lib.matchesAssigneeFilter(item, [asked])), [true, true, false, false, false, false])
  assert.equal(lib.matchesAssigneeFilter(made('sato', 'me'), ['me', asked]), true)
  assert.deepEqual([[asked], ['me', asked], ['ito', 'sato', asked]].map((value) => lib.assigneeFilterLabel(value, () => '伊藤', 'me')), ['自分が頼んだ', '自分＋頼んだ', '伊藤ほか1人＋頼んだ'])
  assert.deepEqual(lib.parseAssigneeFilter(JSON.stringify([asked, lib.requestedBy('gone')]), ids, 'me'), [asked])
  assert.equal(lib.defaultAssigneeFor([asked], 'me'), 'me')

  // 加える・外す。最後の1人を外したら全員
  assert.deepEqual(lib.toggleAssignee(['me'], 'ito'), ['me', 'ito'])
  assert.deepEqual(lib.toggleAssignee(['me', 'ito'], 'me'), ['ito'])
  assert.equal(lib.toggleAssignee(['me'], 'me'), null)
  assert.deepEqual(lib.toggleAssignee(null, 'ito'), ['ito'])

  // 以前の覚え方（1人だけ）を引き継ぐ。いない人・壊れた値は「自分」
  const read = (value) => lib.parseAssigneeFilter(value, ids, 'me')
  assert.equal(read('__all__'), null)
  assert.deepEqual(read('__none__'), [''])
  assert.deepEqual(read('ito'), ['ito'])
  for (const value of [null, '', 'gone', '[', '[]', '["gone"]', '{"a":1}', '[1,null]']) assert.deepEqual(read(value), ['me'], String(value))
  assert.deepEqual(read('["ito","gone","ito",""]'), ['ito', ''])
  for (const value of [null, ['me'], ['ito', ''], ['']]) assert.deepEqual(read(lib.serializeAssigneeFilter(value)), value)

  // ボタンの名前
  const label = (value) => lib.assigneeFilterLabel(value, (id) => ({ ito: '伊藤 遥', sato: '佐藤' })[id], 'me')
  assert.deepEqual([null, ['me'], ['ito'], [''], ['ito', 'me'], ['ito', 'sato', '']].map(label), ['全員', '自分', '伊藤 遥', '未割り当て', '自分ほか1人', '伊藤 遥ほか2人'])

  // 新しいタスクの担当
  assert.deepEqual([null, ['me'], ['ito'], [''], ['ito', 'sato']].map((value) => lib.defaultAssigneeFor(value, 'me')), ['me', 'me', 'ito', null, 'me'])
  assert.equal(lib.defaultAssigneeFor(null, null), null)

  // いなくなった人を外す。だれも残らなければ全員。変わらなければ同じ配列のまま（保存や描き直しを起こさない）
  const kept = ['ito', '']
  assert.equal(lib.keepKnownAssignees(kept, ['ito']), kept)
  assert.deepEqual([lib.keepKnownAssignees(['ito', 'gone'], ['ito']), lib.keepKnownAssignees(['gone'], ['ito']), lib.keepKnownAssignees(null, [])], [['ito'], null, null])
}

// ---- カテゴリ（空文字は「カテゴリなし」）
{
  const lib = load('categoryFilter.ts')
  const read = (stored, old = null) => lib.readCategoryFilter(stored, old, ['a', 'b'])
  assert.deepEqual(read(null), [])
  assert.deepEqual(read('["b","","gone","b"]'), ['b', ''])
  // まだ覚えていなければ、以前のガントだけの絞り込みを引き継ぐ。「すべて」を覚えていれば引き継がない
  const old = JSON.stringify({ zoom: 'detail', selectedCategoryKeys: ['__uncategorized__', 'a', 'gone'] })
  assert.deepEqual(read(null, old), ['', 'a'])
  assert.deepEqual(read('[]', old), [])
  for (const broken of ['{', '1', 'null', '{"a":1}']) assert.deepEqual([read(broken), read(null, broken)], [[], []])
  const kept = ['a', '']
  assert.equal(lib.keepKnownCategories(kept, ['a']), kept)
  assert.deepEqual(lib.keepKnownCategories(kept, []), [''])
}

// ---- 状態（ガントだけ）
{
  const lib = load('ganttStates.ts')
  const open = ['not_started', 'active', 'on_hold'], all = [...open, 'done']

  // 以前の覚え方（1つだけ）を引き継ぐ。読めない値は未完了
  assert.deepEqual([undefined, 'active', 'on_hold', 'done', 'all', 'x'].map((legacy) => lib.readGanttStates(undefined, legacy)), [open, open, ['on_hold'], ['done'], all, open])
  assert.deepEqual(lib.readGanttStates(['done', 'active', 'x'], 'all'), ['active', 'done'])
  for (const broken of [[], ['x'], 'done', null, {}]) assert.deepEqual(lib.readGanttStates(broken), open)

  // 加える・外す。最後の1つを外したら未完了に戻る
  assert.deepEqual(lib.toggleGanttState(open, 'done'), all)
  assert.deepEqual(lib.toggleGanttState(all, 'active'), ['not_started', 'on_hold', 'done'])
  assert.deepEqual(lib.toggleGanttState(['on_hold'], 'on_hold'), open)

  assert.deepEqual([open, all, ['on_hold'], ['done', 'active']].map(lib.ganttStatesLabel), [null, '完了も表示', '保留中', '進行中・完了'])

  // 行の出し方。以前の「未完了・保留中・完了・すべて」と同じになること
  const rows = (states) => ['not_started', 'active', 'on_hold', 'done', 'archived'].map((status) => lib.ganttRowFor(status, states))
  assert.deepEqual(rows(open), ['full', 'full', 'full', 'subtasks', 'full'])
  assert.deepEqual(rows(all), ['full', 'full', 'full', 'full', 'full'])
  assert.deepEqual(rows(['done']), ['subtasks', 'subtasks', 'subtasks', 'full', 'subtasks'])
  assert.deepEqual(rows(['on_hold']), ['none', 'none', 'full', 'none', 'none'])
  assert.deepEqual(rows(['active']), ['none', 'full', 'none', 'none', 'none'])

  const subTasks = (states) => [false, true].map((done) => lib.showsGanttSubTask(done, states))
  assert.deepEqual([open, all, ['done'], ['on_hold'], ['active']].map(subTasks), [[true, false], [true, true], [false, true], [true, true], [true, false]])
}

// ---- 名前を付けた条件。旧形式は今のカテゴリ・検索を維持し、新しく保存したものは未選択も復元する
{
  const { parseSavedGanttFilters, resolveGanttFilter, saveGanttFilter } = load('savedGanttFilters.ts')
  const current = { assignee: ['me', '', 'requested:me'], states: ['active'], flags: ['今週の残り'], categoryIds: ['talk', ''], query: '資料' }
  const other = { assignee: ['ito'], categoryIds: ['other'], query: '今の語' }
  const restore = (row, categories = ['talk', 'other']) => resolveGanttFilter(row, other, ['me', 'ito'], categories)
  const all = saveGanttFilter('  今週  ', current, true, true)
  const noSearch = saveGanttFilter('カテゴリのみ', current, true, false)
  const neither = saveGanttFilter('共通', { ...current, assignee: null }, false, false)
  assert.equal(all.name, '今週')
  assert.deepEqual(all.focus.people, ['me', '-', 'requested:me'])
  assert.deepEqual(restore(all), current)
  assert.equal(JSON.stringify(noSearch).includes('資料'), false)
  assert.deepEqual(restore(noSearch), { ...current, query: '' })
  assert.deepEqual(restore(neither), { ...current, assignee: null, categoryIds: [], query: '' })
  assert.deepEqual(restore(all, []).categoryIds, [''])
  assert.equal(restore({ ...all, focus: { ...all.focus, categoryIds: ['removed'] } }), null)
  const old = { name: '以前', focus: { people: ['removed'], states: ['done'], flags: [] } }
  assert.deepEqual(restore(old), { ...other, states: ['done'], flags: [] })
  assert.deepEqual(parseSavedGanttFilters('{'), [])
  assert.deepEqual(parseSavedGanttFilters(JSON.stringify([
    all, null, { name: '壊れた条件' }, { ...old, focus: { ...old.focus, people: [5] } },
    { ...old, focus: { ...old.focus, query: [] } }, old, noSearch
  ])), [all, old, noSearch])
}

// ---- 条件の件数。日程なしの親、日程がある子、ToDoリスト、表示設定、一覧の検索を合わせる
{
  const { makeGanttCounter } = load('savedGanttFilters.ts')
  const { groupSubTasks, makeTaskMatcher } = load('taskFilters.ts')
  const task = (id, props) => ({ id, title: '説明会', status: 'active', category_id: 'talk', assignee_id: 'ito', ...props })
  const visible = [
    task('a', { start_date: '2026-02-10', memo: '資料Ａ', co_assignees: [{ user_id: 'me', display_name: '山田' }] }),
    task('b', { title: '資料A', assignee_id: 'me' }),
    task('c', { status: 'done', assignee_id: 'me' }),
    task('d', { list_mode: 1 }),
    task('e', { due_date: '2026-02-20', status: 'archived' }),
    task('f', { due_date: '2026-02-21', status: 'done', category_id: null })
  ]
  const subTasksByTodo = groupSubTasks([
    { todo_id: 'c', title: '資料a', due_date: '2026-02-13', done: 0 },
    { todo_id: 'c', title: '準備', start_date: '2026-02-14', done: 0 },
    { todo_id: 'b', title: '片付け', start_date: '2026-02-15', done: 1 }
  ])
  const flagsById = new Map([['a', ['今週の残り', '要相談']], ['c', ['要相談']]])
  const view = { visible, subTasksByTodo, flagsById, showTodoLists: true, showArchived: false, showSubtasks: true, selectedTodoIds: [] }
  const count = makeGanttCounter(view)
  const open = { assignee: null, states: ['not_started', 'active', 'on_hold'], flags: [], categoryIds: [], query: '' }
  const search = { ...open, assignee: ['me'], categoryIds: ['talk'], query: '説明会　資料a' }
  assert.equal(count(open), 3) // a、c（子が2件あっても1行）、d
  assert.equal(count(search), 2)
  assert.equal(count({ ...search, flags: ['今週の残り', '要相談'] }), 1)
  assert.equal(count({ ...search, query: '山田' }), 1)
  assert.equal(count({ ...open, states: ['done'] }), 2) // b の子、f
  assert.equal(count({ ...open, states: ['done'], categoryIds: [''] }), 1)
  assert.equal(makeGanttCounter({ ...view, showSubtasks: false })(search), 1)
  assert.equal(makeGanttCounter({ ...view, showTodoLists: false })(open), 2)
  assert.equal(makeGanttCounter({ ...view, showArchived: true })(open), 4)
  assert.equal(makeGanttCounter({ ...view, selectedTodoIds: ['d'] })(search), 0)
  const match = makeTaskMatcher({ ...search, query: '' }, false, () => '')
  assert.equal(match(visible[3]), false)
  assert.equal(match(visible[3], true), true) // 報告は一覧の担当を使わない
  assert.equal(match(visible[5], true), false) // カテゴリは報告にも効く
}

console.log('list-filters: ok')
