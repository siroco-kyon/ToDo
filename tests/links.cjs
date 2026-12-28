const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const path = require('node:path')
const result = buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/components/LinkedText.tsx')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false })
const componentModule = { exports: {} }
new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, componentModule, componentModule.exports)
const { LinkedText, TextLinks } = componentModule.exports
const parser = buildSync({ entryPoints: [path.join(__dirname, '../src/renderer/src/lib/links.ts')], bundle: true, platform: 'node', format: 'cjs', write: false })
const parserModule = { exports: {} }
new Function('module', 'exports', parser.outputFiles[0].text)(parserModule, parserModule.exports)
const { splitLinks } = parserModule.exports
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const urls = (text) => splitLinks(text).filter((part) => part.url).map((part) => part.url)
assert.deepEqual(urls('資料 https://example.com/a、返信 http://localhost:4577/path?q=1&x=2。'), ['https://example.com/a', 'http://localhost:4577/path?q=1&x=2'])
assert.deepEqual(urls('（https://example.com/a(b)）。'), ['https://example.com/a(b)'])
assert.deepEqual(urls('HTTPS://example.com/a\nhttps://社内.example/資料'), ['HTTPS://example.com/a', 'https://社内.example/資料'])
assert.deepEqual(urls('javascript:alert(1) file:///C:/test https:// https://?'), [])
for (const text of ['', 'URLなし\n本文', 'https://example.com/a). 後ろ', 'https://example.com/a。次の文章', '<script>alert(1)</script> https://example.com/']) {
  assert.equal(splitLinks(text).map((part) => part.text).join(''), text, 'text and punctuation must be preserved')
}
const paths = (text) => splitLinks(text).filter((part) => part.path).map((part) => part.path)
const R = String.raw
for (const [text, expected] of [
  [R`\\fs01\share\手順 を見る`, [R`\\fs01\share\手順`]],
  [R`資料は\\fs01\share\一覧.xlsxを見る。`, [R`\\fs01\share\一覧.xlsx`]],
  [R`（\\fs01\share\手順（改訂版））と、C:\Users\Public\log.txt。`, [R`\\fs01\share\手順（改訂版）`, R`C:\Users\Public\log.txt`]],
  [R`「d:\backup\2026」、D:\backup\2027\, E:\a).`, [R`d:\backup\2026`, 'D:\\backup\\2027\\', R`E:\a`]],
  [R`"C:\Program Files\一覧 1.xlsx"と“\\10.0.0.5\c$\月次 報告”`, [R`C:\Program Files\一覧 1.xlsx`, R`\\10.0.0.5\c$\月次 報告`]],
  // 空白入りは、囲んだ分まで。囲みが閉じていなければ空白で終える
  [R`\\fs01\share\月次 報告.xlsx`, [R`\\fs01\share\月次`]],
  [R`"C:\Program Files\a`, [R`C:\Program`]],
  [R`\\a\b.xlsxと\\c\d.xlsxとC:\e`, [R`\\a\b.xlsx`, R`\\c\d.xlsx`, R`C:\e`]],
  [R`\\fs01 C:\ \\ abc:\x file:///C:/test \n a\b \\\\server\\share ABC:\x`, []],
  ['C:\\a\nD:\\b', [R`C:\a`, R`D:\b`]]
]) {
  assert.deepEqual(paths(text), expected, text)
  assert.equal(splitLinks(text).map((part) => part.text).join(''), text)
}
assert.deepEqual(splitLinks(R`https://example.com/a \\fs\b`).map((part) => part.url ? 'url' : part.path ? 'path' : 'text'), ['url', 'text', 'path'])
assert.deepEqual(urls(R`https://example.com/?p=C:\temp`), [R`https://example.com/?p=C:\temp`])
const html = renderToStaticMarkup(React.createElement(LinkedText, { text: '<script>alert(1)</script> https://example.com/?a=1&b=2' }))
assert.ok(html.includes('target="_blank"'))
assert.ok(html.includes('rel="noopener noreferrer"'))
assert.ok(html.includes('&lt;script&gt;'))
assert.ok(!html.includes('<script>'))
const preview = renderToStaticMarkup(React.createElement(TextLinks, { text: 'https://example.com/ https://example.com/' }))
assert.equal((preview.match(/<a /g) || []).length, 1)
assert.equal(renderToStaticMarkup(React.createElement(TextLinks, { text: 'リンクなし' })), '')
const pathHtml = renderToStaticMarkup(React.createElement(LinkedText, { text: R`\\fs01\share\<b>` }))
assert.ok(pathHtml.includes('role="button"') && !pathHtml.includes('href') && !pathHtml.includes('<b>'), '場所はリンクとして開かず、コピーのボタンにする')
const many = renderToStaticMarkup(React.createElement(TextLinks, { text: Array.from({ length: 8 }, (_, i) => 'C:\\資料' + i).join('\n') }))
assert.equal((many.match(/role="button"/g) || []).length, 5)
assert.ok(many.includes('ほか3件を表示'))
console.log('URL parsing and safe link rendering checks passed')
