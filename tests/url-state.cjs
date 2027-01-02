const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 画面と開いているタスクを URL に出す計算（lib/urlState.ts）を確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/urlState.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const sandbox = { module: { exports: {} }, URL, URLSearchParams }
vm.runInNewContext(bundle, sandbox)
const lib = sandbox.module.exports
const plain = (value) => JSON.parse(JSON.stringify(value))

// 読む
assert.deepEqual(plain(lib.parseUrlState('?view=report&task=abc-123')), { view: 'report', taskId: 'abc-123' })
assert.deepEqual(plain(lib.parseUrlState('')), { view: null, taskId: null })
assert.deepEqual(plain(lib.parseUrlState('?view=unknown&task=a/b')), { view: null, taskId: null }, '知らない画面・形のおかしい ID は無視')
assert.deepEqual(plain(lib.parseUrlState('?task=0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0')), { view: null, taskId: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' })

// 書く（ほかのパラメーターは残す）
assert.equal(lib.buildUrlSearch('', { view: 'gantt', taskId: null }), '?view=gantt')
assert.equal(lib.buildUrlSearch('?view=gantt&task=x&lang=ja', { view: 'detail', taskId: 'y' }), '?lang=ja&view=detail&task=y')
assert.equal(lib.buildUrlSearch('?view=gantt', { view: null, taskId: null }), '')

// タスクのリンク
assert.equal(lib.taskLinkFor('http://192.168.0.10:4577', '/', 'abc'), 'http://192.168.0.10:4577/?view=detail&task=abc')

// リンクからタスクを読む（taskLinkFor と対）。この接続先の、同じ形のものだけ
const ORIGIN = 'http://192.168.0.10:4577'
const ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'
const idOf = (url, pathname = '/') => lib.taskIdFromLink(url, ORIGIN, pathname)
assert.equal(idOf(lib.taskLinkFor(ORIGIN, '/', ID)), ID)
assert.equal(idOf(lib.taskLinkFor(ORIGIN, '/todo/', ID), '/todo/'), ID)
assert.equal(idOf(`HTTP://192.168.0.10:4577/?view=detail&task=${ID}`), ID, '大文字で書いても同じ接続先')
for (const url of [
  `http://192.168.0.11:4577/?view=detail&task=${ID}`, `http://192.168.0.10/?view=detail&task=${ID}`, `https://192.168.0.10:4577/?view=detail&task=${ID}`,
  `${ORIGIN}/todo/?view=detail&task=${ID}`, `${ORIGIN}/download?view=detail&task=${ID}`, `http://user@192.168.0.10:4577/?view=detail&task=${ID}`,
  `${ORIGIN}/?view=gantt&task=${ID}`, `${ORIGIN}/?task=${ID}`, `${ORIGIN}/?view=detail`, `${ORIGIN}/?view=detail&task=`,
  `${ORIGIN}/?view=detail&task=${ID}&lang=ja`, `${ORIGIN}/?view=detail&task=${ID}&task=x`, `${ORIGIN}/?view=detail&task=${ID}#gantt-only`, `${ORIGIN}/?view=detail&task=${ID}#`,
  `${ORIGIN}/?view=detail&task=a/b`, `${ORIGIN}/?view=detail&task=${'a'.repeat(81)}`, `${ORIGIN}/?view=detail&task=${ID}を見て`, `${ORIGIN}/`, 'http://', ''
]) assert.equal(idOf(url), null, url)

console.log('url-state: ok')
