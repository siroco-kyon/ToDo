// 色のトークンの組み合わせが読める濃さかを、theme.css の値から計算で確かめる（画面も DB も使わない）
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const css = fs.readFileSync(path.join(__dirname, '../src/renderer/src/styles/theme.css'), 'utf8').replace(/\r\n/g, '\n')
const block = (selector) => {
  const start = css.indexOf(`\n${selector} {\n`)
  assert.ok(start >= 0, `${selector} が theme.css にない`)
  return Object.fromEntries([...css.slice(start, css.indexOf('\n}', start)).matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]))
}
const dark = block(':root')
const light = { ...dark, ...block(':root[data-theme="light"]') }

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const surfaces = ['slate-900', 'gray-900', 'c-0b1220', 'c-0d1525', 'surface-overlay', 'gantt-heading']
const texts = ['slate-100', 'slate-200', 'slate-300', 'slate-400', 'text-subtle', 'blue-300', 'blue-400', 'red-300', 'red-400', 'amber-200', 'green-400', 'indigo-200']
const pairs = [
  ...surfaces.flatMap((surface) => texts.map((text) => [text, surface, 4.5])),
  // 選んでいる切り替えの面
  ...['slate-100', 'slate-200', 'slate-300'].map((text) => [text, 'slate-800', 4.5]),
  // 塗りの上の文字
  ...['blue-600', 'blue-700', 'red-600', 'indigo-600', 'indigo-700', 'emerald-700', 'green-700'].map((fill) => ['on-fill-white', fill, 4.5]),
  ['on-fill-blue-50', 'blue-600', 4.5],
  // メニュー・Ctrl+K で選んでいる行
  ...['slate-100', 'slate-200', 'slate-300', 'slate-400', 'red-300', 'blue-300'].map((text) => [text, 'surface-overlay-hover', 4.5]),
  ['blue-200', 'blue-950', 4.5],
  ['blue-100', 'blue-950', 4.5],
  // 文の中のタスク名の札
  ['blue-300', 'blue-950', 4.5],
  ['mention-ink', 'mention-bg', 4.5],
  ['mention-self-ink', 'mention-self-bg', 4.5],
  // 通知から開いた投稿の面
  ...['slate-200', 'slate-300', 'slate-400', 'text-subtle'].map((text) => [text, 'blue-950', 4.5]),
  // 入力欄の枠は、これより薄くしない
  ['slate-700', 'slate-900', 1.35],
  // スクロールバーのつまみ。溝は透明なので、地の色と比べる
  ['scrollbar-thumb', 'slate-900', 2.6]
]
const failures = []
for (const [theme, tokens] of [['dark', dark], ['light', light]]) {
  for (const [text, surface, minimum] of pairs) {
    assert.ok(tokens[text] && tokens[surface], `${text} / ${surface} が theme.css にない`)
    const ratio = contrast(tokens[text], tokens[surface])
    if (ratio < minimum) failures.push(`${theme}: ${text} × ${surface} = ${ratio.toFixed(2)}（${minimum} 以上が必要）`)
  }
}
// カードは地と見分けられる明るさにする（枠線だけに頼らない）
for (const [theme, tokens] of [['dark', dark], ['light', light]]) {
  const ratio = contrast(tokens['gray-900'], tokens['slate-900'])
  if (ratio < 1.08) failures.push(`${theme}: カードと地の差 = ${ratio.toFixed(2)}（1.08 以上が必要）`)
}
// 押せる所の色は1つ（以前の名前の --indigo-* も --blue-* と同じ値）
for (const [theme, tokens] of [['dark', dark], ['light', light]]) {
  for (const step of [100, 200, 300, 400, 500, 600, 700, 900, 950]) {
    if (tokens[`indigo-${step}`] !== tokens[`blue-${step}`]) failures.push(`${theme}: indigo-${step} が blue-${step} と違う`)
  }
}
const component = (file) => fs.readFileSync(path.join(__dirname, '../src/renderer/src/components', file), 'utf8').replace(/\r\n/g, '\n')
// 塗りの上の文字に --white を使うと、ライトで黒くなる
assert.match(component('flow.css'), /\.primary\),[^}]*color: var\(--on-fill-white\)/, '小窓の決定ボタンの文字')
assert.match(component('ProgressTimeline.tsx'), /color: inkOnData\(color\)/, '進捗タブの丸の頭文字')
assert.match(component('KanbanCard.tsx'), /color: 'var\(--slate-400\)'[^}]*\}\}>\{prog\}%/, 'カンバンの%')
// 白い文字を載せるボタンに 500 の塗りを使わない（ダークで 4.5:1 に届かない）
for (const file of fs.readdirSync(path.join(__dirname, '../src/renderer/src/components')).filter((name) => name.endsWith('.tsx'))) {
  const found = component(file).match(/(?:[bB]tn|[bB]tnStyle|buttonStyle)\('var\(--(?:indigo|blue)-500\)'|background: 'var\(--(?:indigo|blue)-500\)', border: 'none'/)
  if (found) failures.push(`${file}: ${found[0]} は blue-600 にする`)
}
// 担当者の丸の頭文字: 選べる色のどれでも、地の色に合わせて選んだ文字が読める
const { transformSync } = require('esbuild')
const themeModule = { exports: {} }
new Function('module', 'exports', transformSync(fs.readFileSync(path.join(__dirname, '../src/renderer/src/lib/theme.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code)(themeModule, themeModule.exports)
const palette = [...new Set(['../src/renderer/src/components/UserManagementModal.tsx', '../server/src/db/users.ts']
  .flatMap((file) => fs.readFileSync(path.join(__dirname, file), 'utf8').match(/#[0-9a-f]{6}/gi)))]
assert.ok(palette.length >= 10, '担当者の色の一覧が見つからない')
for (const color of palette) {
  const ink = /--([\w-]+)/.exec(themeModule.exports.inkOnData(color))[1]
  assert.equal(dark[ink], light[ink], `${ink} がテーマで変わる`)
  if (contrast(color, dark[ink]) < 3.5) failures.push(`担当者の色 ${color} × ${ink} = ${contrast(color, dark[ink]).toFixed(2)}（3.5 以上が必要）`)
}
assert.equal(themeModule.exports.inkOnData(null), 'var(--ink-on-data)')
assert.deepEqual(failures, [])
console.log('theme-contrast: ok')
