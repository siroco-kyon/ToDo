const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 左の一覧の開閉の覚え方（lib/paneVisibility.ts）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/paneVisibility.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} } }
vm.runInNewContext(bundle, sandbox)
const lib = sandbox.module.exports
const plain = (value) => JSON.parse(JSON.stringify(value))
const load = (stored) => plain(lib.loadPaneLayouts((key) => stored[key] ?? null))

const closed = { category: false, task: false }
const open = { category: true, task: true }
const allClosed = { normal: { gantt: closed, other: closed }, wide: { gantt: closed, other: closed } }

// 初めての端末は、どの画面・幅でも閉じて始め、知らせは出さない
assert.deepEqual(load({}), { layouts: allClosed, previous: null, hadTodayRail: false })

// 画面の幅の境目
assert.equal(lib.paneScreenFor(1599), 'normal')
assert.equal(lib.paneScreenFor(1600), 'wide')

// 以前の版から上げたときは閉じて始め、前の開閉を「前の表示に戻す」用に返す
const legacyOpen = { 'show-category-pane': 'true', 'show-task-pane': 'true', 'show-plan-rail': 'true' }
assert.deepEqual(load(legacyOpen), {
  layouts: allClosed,
  previous: { normal: { gantt: closed, other: open }, wide: { gantt: open, other: open } },
  hadTodayRail: false
}, 'ガントの開閉を覚えていなければ、広い画面だけ開いていた')
const legacyGantt = load({ ...legacyOpen, 'show-plan-rail': 'false', 'gantt-pane-visibility': JSON.stringify({ category: false, task: true, side: false }) })
assert.deepEqual(legacyGantt.previous.normal.gantt, { category: false, task: true })
assert.deepEqual(legacyGantt.previous.wide.gantt, { category: false, task: true })
assert.deepEqual(legacyGantt.previous.normal.other, { category: true, task: true })

// 以前からすべて閉じていた人には、知らせる必要がない
assert.equal(load({
  'show-category-pane': 'false', 'show-task-pane': 'false', 'show-plan-rail': 'false', 'gantt-pane-visibility': JSON.stringify(closed)
}).previous, null)

// 覚えたあとは、以前の版の設定を見ない。幅と画面ごとに別々に覚える
const remembered = { normal: { gantt: closed, other: { ...closed, task: true } }, wide: { gantt: open, other: closed } }
assert.deepEqual(load({ ...legacyOpen, [lib.PANE_LAYOUTS_STORAGE_KEY]: JSON.stringify(remembered) }), { layouts: remembered, previous: null, hadTodayRail: false })

// なくした「今日の予定」を開いていた人だけに知らせる。覚えた値からは外す
const withRail = load({ [lib.PANE_LAYOUTS_STORAGE_KEY]: JSON.stringify({ normal: { gantt: { ...closed, side: true }, other: closed } }) })
assert.deepEqual(withRail, { layouts: allClosed, previous: null, hadTodayRail: true })

// 一部が欠けた・壊れた保存でも開ける
assert.deepEqual(load({ [lib.PANE_LAYOUTS_STORAGE_KEY]: JSON.stringify({ normal: { other: { task: true, category: 'x' } } }) }).layouts, {
  ...allClosed, normal: { gantt: closed, other: { ...closed, task: true } }
})
assert.deepEqual(load({ [lib.PANE_LAYOUTS_STORAGE_KEY]: '{' }).layouts, allClosed)

console.log('pane-visibility: ok')
