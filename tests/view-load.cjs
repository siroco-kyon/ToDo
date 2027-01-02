// サーバーが止まっているあいだに開いた画面が、つながったら再読み込みなしで出ること（Electron。DB は使わない）
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { build } = require('esbuild')

const root = path.resolve(__dirname, '..')
const temporary = fs.mkdtempSync(path.join(root, 'node_modules', '.view-load-test-'))

async function main() {
  // 画面ごとに分けた CSS は、読めなかったあとに読み直せない（カンバンと進捗が出なくなる）
  assert.match(fs.readFileSync(path.join(root, 'vite.web.config.ts'), 'utf8'), /cssCodeSplit: false/)
  fs.writeFileSync(path.join(temporary, 'shared.ts'), "export const text = '読めた画面'")
  for (const name of ['One', 'Two']) fs.writeFileSync(path.join(temporary, `${name}.tsx`), `import React from 'react'; import { text } from './shared'; export function ${name}() { return <p>{text}${name}</p> }`)
  const component = (file) => JSON.stringify(path.join(root, 'src/renderer/src', file))
  fs.writeFileSync(path.join(temporary, 'main.tsx'), `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { ViewBoundary } from ${component('components/ViewBoundary')}
    import { ServerModeContext } from ${component('components/ReloadButton')}
    import { RootErrorBoundary, useErrorNotices } from ${component('components/RootErrorBoundary')}
    import { lazyView } from ${component('lib/lazyView')}
    import { registerNoticeHost } from ${component('lib/notice')}
    import { useOffDays } from ${component('hooks/useOffDays')}
    window.changed = []
    window.api = { onDataChanged: (callback) => { window.changed.push(callback); return () => undefined }, companyDayList: async () => [] }
    function Holidays() { return <p>{useOffDays().names.get('2027-01-11') ?? '祝日はまだ'}</p> }
    window.holidays = () => root.render(<Holidays />)
    const views = { One: lazyView(() => import('./One'), (module) => module.One), Two: lazyView(() => import('./Two'), (module) => module.Two) }
    const root = createRoot(document.getElementById('root'))
    window.show = (name) => { const View = views[name]; root.render(<ServerModeContext.Provider value={true}><ViewBoundary key={name}><View /></ViewBoundary></ServerModeContext.Provider>) }
    window.notices = []
    registerNoticeHost((message) => window.notices.push(message))
    function Personal({ broken }) { useErrorNotices(); if (broken) throw new Error('broken view'); return <p>個人用の画面</p> }
    window.personal = (broken) => root.render(<RootErrorBoundary key={String(broken)}><Personal broken={broken} /></RootErrorBoundary>)
  `)
  await build({ entryPoints: [path.join(temporary, 'main.tsx')], outdir: path.join(temporary, 'assets'), bundle: true, splitting: true, format: 'esm', platform: 'browser', jsx: 'transform', define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent' })
  const runner = path.join(temporary, 'run.cjs')
  fs.writeFileSync(runner, `
    const { app, BrowserWindow } = require('electron')
    const assert = require('node:assert/strict'), fs = require('node:fs'), http = require('node:http'), path = require('node:path')
    const assets = path.join(__dirname, 'assets')
    let version = '/assets/main.js', loads = 0
    const server = http.createServer((request, response) => {
      const name = request.url.split('?')[0]
      if (name === '/api/health') return response.end(JSON.stringify({ ok: true, webReady: true, webVersion: version }))
      const file = path.join(assets, path.basename(name))
      if (name.startsWith('/assets/') && fs.existsSync(file)) { response.setHeader('Content-Type', 'text/javascript'); return response.end(fs.readFileSync(file)) }
      // 本物のサーバーと同じく、ないファイルにも画面の HTML を返す
      loads += name === '/' ? 1 : 0
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/assets/main.js"></script>')
    })
    const listen = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
    app.whenReady().then(async () => {
      const window = new BrowserWindow({ show: false })
      const js = (code) => window.webContents.executeJavaScript(code)
      const until = async (text) => {
        for (let i = 0; i < 160; i++) { if ((await js('document.body.innerText')).includes(text)) return; await new Promise((resolve) => setTimeout(resolve, 50)) }
        throw new Error(text + ' が出ない: ' + await js('document.body.innerText'))
      }
      await listen(0)
      const port = server.address().port
      await window.loadURL('http://127.0.0.1:' + port + '/')
      server.closeAllConnections(); await new Promise((resolve) => server.close(resolve))
      await js('window.holidays()')
      await until('祝日はまだ')
      await js('new Promise(resolve=>setTimeout(resolve,300))')
      await listen(port)
      await js('window.changed.forEach((callback)=>callback("todo"))')
      await until('成人の日')
      server.closeAllConnections(); await new Promise((resolve) => server.close(resolve))
      await js('window.show("One")')
      await until('サーバーにつながらないため')
      assert.equal((await js('document.body.innerText')).includes('更新されました'), false, 'つながらないだけなら、更新とは書かない')
      await listen(port)
      await until('読めた画面One')
      assert.equal(loads, 1, '画面全体は読み込み直さない（書きかけを消さない）')
      version = '/assets/new.js'
      for (const file of fs.readdirSync(assets)) if (file.startsWith('Two')) fs.unlinkSync(path.join(assets, file))
      await js('window.show("Two")')
      await until('アプリが更新されました')
      // 個人用: 1つの操作が失敗しても、画面は消さずに知らせる
      await js('window.personal(false)')
      await until('個人用の画面')
      await js('window.dispatchEvent(new ErrorEvent("error",{message:"ResizeObserver loop completed with undelivered notifications."}));Promise.reject(new Error("保存できませんでした"));void 0')
      await js('setTimeout(()=>{throw new TypeError("x is not a function")},0);new Promise(resolve=>setTimeout(resolve,100))')
      const notices = await js('window.notices')
      assert.equal(notices.length, 2, notices.join(' / '))
      assert.equal(notices[0], '保存できませんでした')
      assert.match(notices[1], /^処理の途中でエラーが起きました/, '英語のエラー文は出さない')
      assert.match(await js('document.body.innerText'), /個人用の画面/)
      // 画面を描けないときだけ、読み直すボタンのある表示に替える
      await js('window.personal(true)')
      await until('この画面を表示できませんでした')
      assert.equal(await js('[...document.querySelectorAll("button")].map(b=>b.textContent).join()'), '再読み込み')
      console.log('view-load passed')
      app.exit(0)
    }).catch((error) => { console.error(error.stack || error); app.exit(1) })
  `)
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  const result = spawnSync(require('electron'), [runner], { cwd: root, env: environment, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  assert.ok(result.status === 0 && result.stdout.includes('view-load passed'), result.stdout + result.stderr)
  console.log('view-load tests passed')
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => fs.rmSync(temporary, { recursive: true, force: true }))
