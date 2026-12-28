const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

function load(file) {
  const bundle = buildSync({
    entryPoints: [path.join(__dirname, '../src/renderer/src/lib', file)],
    bundle: true, write: false, format: 'cjs', platform: 'node'
  }).outputFiles[0].text
  const target = { exports: {} }
  new Function('module', 'exports', bundle)(target, target.exports)
  return target.exports
}
const { viewTabs, tabOf, viewChoices, viewToOpen, parseStartView } = load('viewTabs.ts')
const { URL_VIEWS, parseUrlState, buildUrlSearch } = load('urlState.ts')
for (const team of [true, false]) {
  for (const classic of [false, true]) {
    const tabs = viewTabs(team, classic)
    assert.deepEqual(tabs.map(tab => tab.label), classic
      ? ['ガント', 'カンバン', ...(team ? ['チーム'] : []), '進捗', '報告', '計画', 'ToDo', '記録']
      : ['ガント', 'カンバン', '今日', '進捗', '報告'])
    assert.deepEqual(tabs.flatMap(tab => tab.views).sort(),
      URL_VIEWS.filter(view => !['detail', 'overview'].includes(view) && (team || view !== 'team')).sort())
    assert.equal(tabs.some(tab => /みんな|メンバー|誰/.test(tab.description)), team, '個人用にチームの言葉を出さない')
    assert.equal(tabOf(tabs, 'detail'), null)
    assert.equal(tabOf(tabs, 'overview'), null)
    // 前の並びには「予定」という名前のタブがない
    if (classic) assert.ok(tabs.every(tab => !tab.description.includes('「予定」')))
    assert.deepEqual(viewChoices(tabs, 'todo').map(item => item.label), classic ? [] : ['予定', 'ToDoリスト', '作業時間'])
    assert.deepEqual(viewChoices(tabs, 'report').map(item => item.label), team && !classic ? ['報告', 'メンバー'] : [])
    for (const tab of tabs) {
      assert.equal(viewToOpen(tab, {}), tab.views[0])
      assert.equal(viewToOpen(tab, { [tab.key]: 'detail' }), tab.views[0])
      for (const view of tab.views) {
        assert.equal(tabOf(tabs, view), tab)
        assert.equal(viewToOpen(tab, { [tab.key]: view }), view)
        const state = { view, taskId: 'sample-1' }
        assert.deepEqual(parseUrlState(buildUrlSearch('?keep=1', state)), state)
      }
    }
  }
}
for (const value of [null, 'today', 'team', '', 'unknown']) assert.equal(parseStartView(value), 'gantt')
assert.equal(parseStartView('plan'), 'plan')
assert.equal(parseUrlState('?view=today').view, null)
console.log('View tabs, classic mode, startup and deep links passed')
