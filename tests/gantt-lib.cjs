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

console.log('gantt lib checks passed')
