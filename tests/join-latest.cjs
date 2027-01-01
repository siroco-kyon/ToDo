const path = require('node:path')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')

// 読み直しが重なったとき、追い越された側も、いちばん新しい読み直しが終わるまで待つことを確かめる
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/renderer/src/lib/joinLatest.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node'
}).outputFiles[0].text
const loaded = { exports: {} }
new Function('module', 'exports', bundle)(loaded, loaded.exports)
const { joinLatest } = loaded.exports

const settle = () => new Promise((resolve) => setImmediate(resolve))
const latest = {}
const ended = []
const start = (name, patience) => {
  const load = {}
  const waiting = new Promise((resolve, reject) => Object.assign(load, { done: resolve, fail: reject }))
  joinLatest(latest, () => waiting, patience).then(() => ended.push(name), (error) => ended.push(`${name}: ${error.message}`))
  return load
}

async function main() {
  const [first, second] = [start('1'), start('2')]
  first.done()
  await settle()
  assert.deepEqual(ended, [], '新しい分が終わるまで待つ')
  const third = start('3')
  second.done()
  await settle()
  assert.deepEqual(ended, [], '待つあいだに始まった分も待つ')
  third.done()
  await settle()
  assert.deepEqual(ended.sort(), ['1', '2', '3'])

  ended.length = 0
  const [fourth, fifth] = [start('4'), start('5')]
  fourth.done()
  fifth.fail(new Error('つながりません'))
  await settle()
  assert.deepEqual(ended.sort(), ['4', '5: つながりません'], '失敗は、それを始めた側だけに返す')
  start('6').done()
  await settle()
  assert.equal(ended.at(-1), '6', '前の失敗は、次の読み直しに残らない')

  ended.length = 0
  const mine = start('7', 20)
  start('応答が遅い分')
  mine.done()
  await settle()
  assert.deepEqual(ended, [])
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(ended, ['7'], 'ほかの読み直しの応答が遅いときは、待つのをやめて先へ進む')
  console.log('join latest checks passed')
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
