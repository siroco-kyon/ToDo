// Real Electron smoke test: isolated server, userData, sandboxed preloads and rendered UI.
// Run after npm run build and npm run build:web. No live DB or Windows service is touched.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { pathToFileURL } = require('node:url')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')

const root = path.resolve(__dirname, '..')
const webDist = path.resolve(process.env.HAKOBI_TEST_WEB_DIST || process.argv[2] || path.join(root, 'dist-web'))
const modulesDir = path.join(root, 'node_modules')
const temporaryDir = fs.mkdtempSync(path.join(modulesDir, '.hakobi-electron-test-'))
const imageDir = path.join(modulesDir, '.hakobi-qa')
let server
let electron

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function freePort() {
  const probe = net.createServer()
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  return port
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const ended = new Promise((resolve) => child.once('exit', resolve))
  child.kill()
  await Promise.race([ended, delay(5000)])
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'The isolated test child did not exit')
}

async function main() {
  for (const builtFile of ['out/preload/desktop.js', 'out/preload/launcher.js', 'out/renderer/index.html']) {
    assert.ok(fs.existsSync(path.join(root, builtFile)), `Build first: missing ${builtFile}`)
  }
  assert.ok(fs.existsSync(path.join(webDist, 'index.html')), `Build the Web UI first: ${webDist}`)
  fs.mkdirSync(imageDir, { recursive: true })
  const envFile = path.join(temporaryDir, 'empty.env')
  fs.writeFileSync(envFile, '')
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  // A published installer, laid out exactly as npm run publish:desktop writes it.
  const desktopDist = path.join(temporaryDir, 'dist-desktop')
  fs.mkdirSync(desktopDist)
  const installer = crypto.randomBytes(256 * 1024)
  const installerName = 'HAKOBI-9.9.9-setup.exe'
  const installerSha512 = crypto.createHash('sha512').update(installer).digest('base64')
  fs.writeFileSync(path.join(desktopDist, installerName), installer)
  fs.writeFileSync(path.join(desktopDist, 'latest.yml'), [
    'version: 9.9.9', 'files:', `  - url: ${installerName}`, `    sha512: ${installerSha512}`, `    size: ${installer.length}`,
    `path: ${installerName}`, `sha512: ${installerSha512}`, "releaseDate: '2026-10-13T00:00:00.000Z'", ''
  ].join('\n'))
  const fixture = {
    root, temporaryDir, imageDir, origin,
    username: 'hakobi_smoke_admin', password: 'hakobi-smoke-only-test-password',
    taskTitle: 'HAKOBI動作確認のタスク', groupName: '動作確認チーム',
    release: { version: '9.9.9', size: installer.length, sha256: crypto.createHash('sha256').update(installer).digest('hex') }
  }
  const fixturePath = path.join(temporaryDir, 'fixture.json')
  fs.writeFileSync(fixturePath, JSON.stringify(fixture))
  let serverOutput = ''
  server = spawn(process.execPath, [
    '--import', pathToFileURL(path.join(root, 'server/node_modules/tsx/dist/loader.mjs')).href,
    path.join(root, 'server/src/index.ts')
  ], {
    cwd: path.join(root, 'server'), windowsHide: true,
    env: { ...process.env, TODO_ENV_FILE: envFile, PORT: String(port),
      TODO_DATA_DIR: path.join(temporaryDir, 'server-data'), TODO_WEB_DIST: webDist, TODO_DESKTOP_DIST: desktopDist,
      ADMIN_USERNAME: fixture.username, ADMIN_PASSWORD: fixture.password, SESSION_COOKIE: 'hakobi_smoke_session' }
  })
  server.stdout.on('data', (chunk) => { serverOutput += chunk })
  server.stderr.on('data', (chunk) => { serverOutput += chunk })
  const deadline = Date.now() + 20000
  let healthy = false
  while (Date.now() < deadline && server.exitCode === null) {
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) })
      const health = await response.json()
      if (response.ok && health.ok && health.webReady) { healthy = true; break }
    } catch { /* Wait for the isolated server to listen. */ }
    await delay(150)
  }
  assert.ok(healthy, `Isolated server did not start: ${serverOutput.replaceAll(fixture.password, '[test password]')}`)

  const runner = path.join(temporaryDir, 'run.cjs')
  fs.writeFileSync(runner, `
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, ipcMain, session, clipboard } = require('electron')
const fixture = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
app.setPath('userData', path.join(fixture.temporaryDir, 'user-data'))
app.commandLine.appendSwitch('disable-gpu')
app.on('window-all-closed', () => {})
const windows = []
const rendererErrors = []
const paintedFrames = new Map()
const states = []
// URLs the server UI asked to open in a new window; the real app sends these to the system browser.
const openedUrls = []
const commands = []
let preferences = { showTimer: true, alwaysOnTop: true, hideTaskTitle: false,
  timerCompact: false,
  globalShortcutFocus: 'CommandOrControl+Alt+T', globalShortcutQuickAdd: 'CommandOrControl+Alt+N',
  globalShortcutExport: 'CommandOrControl+Alt+E', globalShortcutProgress: 'CommandOrControl+Alt+P', showNotifications: true }
let foundAway = null
const context = () => ({ version: 1, serverVersion: 1, groupName: fixture.groupName, serverUrl: fixture.origin, preferences, away: foundAway })
ipcMain.handle('hakobi:context', context)
ipcMain.handle('hakobi:preferences', (_event, patch) => {
  preferences = { ...preferences, ...patch }
  windows.forEach((window) => { if (!window.isDestroyed()) window.webContents.send('hakobi:command', { type: 'preferences', preferences }) })
  return preferences
})
ipcMain.handle('hakobi:state', (_event, state) => { states.push(state) })
const osNotifications = []
const nativeErrors = []
ipcMain.handle('hakobi:notify', (_event, notification) => { osNotifications.push(notification) })
ipcMain.handle('hakobi:error', (_event, message) => { nativeErrors.push(message) })
ipcMain.handle('hakobi:answer-away', (event, from) => {
  commands.push({ action: 'answer-away', value: from })
  event.sender.send('hakobi:command', { type: 'away', away: null })
})
for (const action of ['main', 'timer', 'progress', 'gantt', 'report', 'connection', 'hide']) {
  ipcMain.handle('hakobi:' + action, (_event, value) => { commands.push({ action, value }) })
}
let failNextResize = false
ipcMain.handle('hakobi:resize-timer', (event, compact) => {
  commands.push({ action: 'resize-timer', value: compact })
  if (failNextResize) { failNextResize = false; throw new Error('Owned resize failure') }
  const target = BrowserWindow.fromWebContents(event.sender)
  resizeTimerViewport(target, compact ? 320 : 360, compact ? 150 : 250)
  preferences = { ...preferences, timerCompact: compact }
  windows.forEach((window) => { if (!window.isDestroyed()) window.webContents.send('hakobi:command', { type: 'preferences', preferences }) })
})
const launcherState = { mode: 'unset', profile: { id: 'smoke-group', name: fixture.groupName, url: fixture.origin },
  preferences, message: '', connecting: false, canCancel: false }
ipcMain.handle('hakobi-launcher:state', () => launcherState)
for (const action of ['connect', 'local', 'retry', 'cancel']) ipcMain.handle('hakobi-launcher:' + action, () => {})
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(check, label) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (check()) return
    await delay(100)
  }
  throw new Error(label + ': ' + JSON.stringify(states.at(-1)))
}
async function until(window, expression, label) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(expression)) return
    await delay(100)
  }
  const text = await window.webContents.executeJavaScript('document.body.innerText')
  throw new Error(label + ': ' + text.slice(0, 1500))
}
function createWindow(preload, partition, width, height) {
  const remoteSession = session.fromPartition(partition)
  // Keep the production denial policy, including sanitized clipboard writes.
  remoteSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  remoteSession.setPermissionCheckHandler(() => false)
  // Measure native frame/menu insets, then render an offscreen view at the actual content size.
  // This keeps the screenshot and control visibility checks honest for the product's outer sizes.
  const measuringWindow = new BrowserWindow({ show: false, width, height, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const [contentWidth, contentHeight] = measuringWindow.getContentSize()
  measuringWindow.destroy()
  const window = new BrowserWindow({ show: false, width: contentWidth, height: contentHeight, frame: false,
    webPreferences: { preload: path.join(fixture.root, 'out/preload', preload), partition,
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } })
  window.webContents.on('paint', (_event, _dirty, image) => {
    const png = image.toPNG()
    if (png.length) paintedFrames.set(window.id, png)
  })
  window.webContents.setFrameRate(10)
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3 && !message.includes('Electron Security Warning') && !message.includes('status of 401')) rendererErrors.push(message)
  })
  window.webContents.setWindowOpenHandler((details) => { openedUrls.push(details.url); return { action: 'deny' } })
  windows.push(window)
  return window
}
function resizeTimerViewport(window, width, height) {
  const measuringWindow = new BrowserWindow({ show: false, width, height, autoHideMenuBar: true })
  const size = measuringWindow.getContentSize()
  measuringWindow.destroy()
  window.setSize(...size)
}
async function capture(window, name) {
  await delay(150)
  window.webContents.invalidate()
  await delay(150)
  const image = paintedFrames.get(window.id)
  assert.ok(image?.length, 'Offscreen window did not produce a frame for ' + name)
  fs.writeFileSync(path.join(fixture.imageDir, name + '.png'), image)
}
async function run() {
  await app.whenReady()
  const launcher = createWindow('launcher.js', 'persist:hakobi-smoke-launcher', 800, 710)
  await launcher.loadFile(path.join(fixture.root, 'out/renderer/index.html'), { hash: 'hakobi-launcher' })
  await until(launcher, "Boolean(document.querySelector('#hakobi-server-url'))", 'Launcher did not render')
  const launcherIsolation = await launcher.webContents.executeJavaScript('({ api: typeof window.api, desktop: typeof window.desktop, launcher: typeof window.hakobiLauncher.getState, require: typeof require, process: typeof process })')
  assert.deepEqual(launcherIsolation, { api: 'undefined', desktop: 'undefined', launcher: 'function', require: 'undefined', process: 'undefined' })
  assert.equal(await launcher.webContents.executeJavaScript("document.querySelector('#hakobi-group-name').value"), fixture.groupName)
  await capture(launcher, 'launcher')

  const authPartition = 'persist:hakobi-smoke-auth-timeout'
  const authSession = session.fromPartition(authPartition)
  const heldAuth = []
  authSession.webRequest.onBeforeRequest({ urls: [fixture.origin + '/api/auth/me'] }, (_details, callback) => { heldAuth.push(callback) })
  const authWindow = createWindow('desktop.js', authPartition, 800, 710)
  await authWindow.loadURL(fixture.origin)
  await until(authWindow, "document.body.innerText.includes('再試行') && document.body.innerText.includes('接続先の設定')", 'Initial auth timeout never reached the recovery screen')
  assert.ok(heldAuth.length, 'The initial authentication request was not stalled')
  authSession.webRequest.onBeforeRequest(null)
  heldAuth.forEach((callback) => callback({ cancel: true }))
  await authWindow.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '再試行').click()")
  await until(authWindow, "Boolean(document.querySelector('input[autocomplete=username]'))", 'Authentication did not recover after retry')
  authWindow.destroy()

  const main = createWindow('desktop.js', 'persist:hakobi-smoke-group-a', 1200, 800)
  await main.loadURL(fixture.origin)
  await until(main, "Boolean(document.querySelector('input[autocomplete=username]'))", 'Login did not render')
  const isolation = await main.webContents.executeJavaScript('({ require: typeof require, process: typeof process, ipc: typeof window.ipcRenderer, launcher: typeof window.hakobiLauncher, context: typeof window.desktop.getContext, api: typeof window.api.todoGetAll })')
  assert.deepEqual(isolation, { require: 'undefined', process: 'undefined', ipc: 'undefined', launcher: 'undefined', context: 'function', api: 'function' })
  assert.equal((await main.webContents.executeJavaScript('window.desktop.getContext()')).groupName, fixture.groupName)
  const user = await main.webContents.executeJavaScript('(async () => { const response = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(' + JSON.stringify({ username: fixture.username, password: fixture.password }) + ') }); if (!response.ok) throw new Error("Fixture login failed"); return (await response.json()).user })()')
  await main.loadURL(fixture.origin)
  await until(main, "document.body.innerText.includes('ガント') && !document.querySelector('input[autocomplete=username]')", 'Authenticated main App did not render')
  const todo = await main.webContents.executeJavaScript('window.api.todoCreate(' + JSON.stringify({ title: fixture.taskTitle, assignee_id: user.id, status: 'active' }) + ')')
  const running = await main.webContents.executeJavaScript('window.api.timerStart(' + JSON.stringify(todo.id) + ')')
  assert.equal(running.todo_id, todo.id)
  await main.webContents.executeJavaScript('window.fixtureDateNow = Date.now; Date.now = () => window.fixtureDateNow() + 600000; void 0')
  main.webContents.send('hakobi:command', { type: 'navigate', todoId: todo.id })
  await until(main, "Boolean(document.querySelector('[aria-label=計測時間][data-running=true]'))", 'Main timer did not render')
  await until(main, "Number(document.querySelector('[aria-label=計測時間][data-running=true]').textContent.split(':').slice(-2)[0]) < 1", 'Main timer used the skewed PC clock')

  const timer = createWindow('desktop.js', 'persist:hakobi-smoke-group-a', 360, 250)
  await timer.loadURL(fixture.origin + '/#hakobi-timer')
  await until(timer, "document.querySelector('.task-title')?.textContent === " + JSON.stringify(fixture.taskTitle) + " && document.querySelector('.connection')?.textContent === '接続中'", 'Timer did not load shared session and running task')
  assert.match(await timer.webContents.executeJavaScript("document.querySelector('.elapsed').textContent"), /^\\d{2}:\\d{2}:\\d{2}$/)
  assert.equal(await timer.webContents.executeJavaScript("document.querySelector('.group').textContent"), fixture.groupName)
  assert.equal(await timer.webContents.executeJavaScript("document.querySelector('.primary-actions').getBoundingClientRect().bottom <= innerHeight"), true, 'Timer controls fall outside the window')
  await delay(1100)
  assert.ok(states.some((state) => state.userId === user.id && Math.abs(state.clockOffsetMs + 600000) < 2000), 'Tray state did not receive the server clock correction')
  await capture(timer, 'timer')
  const normalSize = timer.getSize()
  await timer.webContents.executeJavaScript("document.querySelector('button[aria-label=コンパクト表示]').click()")
  await until(timer, "Boolean(document.querySelector('.timer-window.compact'))", 'Compact timer failed')
  assert.ok(commands.some((command) => command.action === 'resize-timer' && command.value === true))
  assert.ok(timer.getSize()[1] < normalSize[1], 'Compact timer must have a smaller viewport')
  assert.equal(await timer.webContents.executeJavaScript("document.querySelector('.compact-task-title').textContent"), fixture.taskTitle)
  resizeTimerViewport(timer, 300, 150)
  await until(timer, "document.querySelector('.compact-row').getBoundingClientRect().bottom <= innerHeight && document.querySelector('[aria-label=展開]').getBoundingClientRect().right <= innerWidth", 'Compact task and controls do not fit the minimum native size')
  // 小さくしていても停止ボタンが見えて押せる
  await until(timer, "(() => { const button = document.querySelector('.compact-row button[aria-label=計測を停止]'); const rect = button?.getBoundingClientRect(); return Boolean(button) && !button.disabled && rect.right <= innerWidth && rect.bottom <= innerHeight })()", 'Compact timer has no usable stop button at the minimum native size')
  await capture(timer, 'timer-compact')
  await timer.webContents.executeJavaScript("window.desktop.setPreferences({hideTaskTitle:true})")
  await until(timer, "document.querySelector('.compact-task-title').textContent === '作業中のタスク'", 'Compact title ignored the privacy preference')
  await timer.webContents.executeJavaScript("window.desktop.setPreferences({hideTaskTitle:false})")
  await until(timer, "document.querySelector('.compact-task-title').textContent === " + JSON.stringify(fixture.taskTitle), 'Compact task title did not return')
  const timerReloaded = new Promise((resolve) => timer.webContents.once('did-finish-load', resolve))
  timer.reload()
  await timerReloaded
  await until(timer, "Boolean(document.querySelector('.timer-window.compact')) && document.querySelector('.compact-task-title').textContent === " + JSON.stringify(fixture.taskTitle), 'Compact mode did not survive reloading the UI')
  failNextResize = true
  await timer.webContents.executeJavaScript("document.querySelector('button[aria-label=展開]').click()")
  await until(timer, "Boolean(document.querySelector('.timer-window.compact')) && document.body.innerText.includes('表示サイズを変更できませんでした')", 'Resize failure did not preserve the compact mode or show recovery')
  await timer.webContents.executeJavaScript("document.querySelector('button[aria-label=展開]').click()")
  await until(timer, "Boolean(document.querySelector('.timer-window:not(.compact)'))", 'Timer did not recover after a resize failure')

  const member = { username: 'hakobi_smoke_member', password: 'hakobi-smoke-member-password', display_name: '動作確認メンバー' }
  await main.webContents.executeJavaScript('window.api.userCreate(' + JSON.stringify(member) + ')')
  const progress = createWindow('desktop.js', 'persist:hakobi-smoke-group-a', 520, 560)
  await progress.loadURL(fixture.origin + '/#hakobi-progress?todo=' + encodeURIComponent(todo.id))
  await until(progress, "document.querySelector('#quick-progress-task')?.value === " + JSON.stringify(todo.id) + " && document.querySelector('button.primary')?.disabled === true && document.body.innerText.includes('チームの進捗ログに投稿されます')", 'Progress form did not render')
  const firstBody = '@動作確認メンバーさん、進捗のクイック投稿を確認しました。'
  const setBody = async (value) => {
    // 再読み込みの確認が実際の入力と同じ条件で発生するよう、ユーザー操作として扱う。
    await progress.webContents.executeJavaScript('(() => { const textarea = document.querySelector("#quick-progress-body"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(textarea, ' + JSON.stringify(value) + '); textarea.dispatchEvent(new Event("input", { bubbles: true })); })()', true)
    await until(progress, "document.querySelector('button.primary').disabled === false", 'Progress input did not enable posting')
  }
  await setBody(firstBody)
  const draftKey = 'hakobi-progress-draft:' + user.id + ':' + todo.id
  assert.equal(await progress.webContents.executeJavaScript('JSON.parse(localStorage.getItem(' + JSON.stringify(draftKey) + ')).body'), firstBody)
  const secondTodo = await main.webContents.executeJavaScript('window.api.todoCreate(' + JSON.stringify({ title: '別タスクの下書き', assignee_id: user.id }) + ')')
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: secondTodo.id })
  await until(progress, "document.querySelector('#quick-progress-task')?.value === " + JSON.stringify(secondTodo.id), 'Reopening progress did not change to task B')
  // 矢印では一覧を開くだけ（1つ目で決まると、フォーカスが本文へ移って先のタスクを選べない）
  assert.deepEqual(await progress.webContents.executeJavaScript("(() => { const select = document.querySelector('#quick-progress-task'); let opened = 0; select.showPicker = () => { opened++ }; const stopped = !select.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); delete select.showPicker; return [stopped, opened, select.value] })()"), [true, 1, secondTodo.id])
  await setBody('Bだけの下書き')
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: todo.id })
  await until(progress, "document.querySelector('#quick-progress-task')?.value === " + JSON.stringify(todo.id) + " && document.querySelector('#quick-progress-body')?.value === " + JSON.stringify(firstBody), 'Returning to task A did not restore its own draft')
  let confirmedDraftReload = false
  progress.webContents.once('will-prevent-unload', event => {
    confirmedDraftReload = true
    event.preventDefault()
  })
  await new Promise((resolve) => { progress.webContents.once('did-finish-load', resolve); progress.reload() })
  await until(progress, "document.querySelector('#quick-progress-body')?.value === " + JSON.stringify(firstBody) + " && document.querySelector('button.primary')?.disabled === false", 'Progress draft did not survive reload')
  await until(progress, "document.querySelector('.hakobi-mention-layer [data-mention=recipient]')?.textContent === '@動作確認メンバー'", '下書きから復元した進捗でも敬称の手前まで宛先を色分けする')
  assert.equal(confirmedDraftReload, false, 'A progress draft stored on this PC must not ask before reloading')
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('.primary-actions').getBoundingClientRect().bottom <= innerHeight"), true, 'Progress footer controls fall outside the window')
  await capture(progress, 'progress')
  await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }))")
  await until(progress, "document.body.innerText.includes('進捗を投稿しました')", 'Ctrl+Enter did not post')
  const notes = await main.webContents.executeJavaScript('window.api.progressNoteGetByTodo(' + JSON.stringify(todo.id) + ')')
  assert.equal(notes.length, 1)
  assert.equal(notes[0].body, firstBody)
  assert.equal(await progress.webContents.executeJavaScript('localStorage.getItem(' + JSON.stringify(draftKey) + ')'), null)
  assert.equal((await main.webContents.executeJavaScript('window.api.timerGetRunning()')).todo_id, todo.id)

  // 宛先の候補が出たままの Ctrl+Enter は、投稿せずに宛先を決める
  await setBody('@動作')
  await until(progress, "document.querySelector('[role=option]')?.textContent.includes('動作確認メンバー')", 'The mention candidates did not open')
  await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }))")
  await until(progress, "document.querySelector('#quick-progress-body')?.value === '@動作確認メンバー '", 'Ctrl+Enter did not choose the mention')
  assert.equal((await main.webContents.executeJavaScript('window.api.progressNoteGetByTodo(' + JSON.stringify(todo.id) + ')')).length, 1, 'Ctrl+Enter posted before the mention was chosen')

  await setBody('作業を終えて、計測を停止します。')
  await progress.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '投稿して計測を停止').click()")
  await until(progress, "document.body.innerText.includes('進捗を投稿して計測を停止しました')", 'Post and stop did not finish')
  assert.equal(await main.webContents.executeJavaScript('window.api.timerGetRunning()'), null)
  assert.equal((await main.webContents.executeJavaScript('window.api.progressNoteGetByTodo(' + JSON.stringify(todo.id) + ')')).length, 2)

  // 同じ画面で「つぶやき」に切り替えると、タスクを選ばずに書ける。進捗の書きかけは残る
  await setBody('あとで送る進捗')
  const pressMode = (label) => progress.webContents.executeJavaScript("Array.from(document.querySelectorAll('[aria-label=書くもの] button')).find((button) => button.textContent === " + JSON.stringify(label) + ").click()")
  await pressMode('つぶやき')
  await until(progress, "document.activeElement?.id === 'quick-tweet-body' && !document.querySelector('#quick-progress-task')", 'The quick window did not switch to casual posts')
  await progress.webContents.executeJavaScript('(() => { const textarea = document.querySelector("#quick-tweet-body"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(textarea, "小さな画面からつぶやく"); textarea.dispatchEvent(new Event("input", { bubbles: true })) })()')
  await until(progress, "document.querySelector('button.primary').disabled === false", 'A casual post could not be sent')
  await capture(progress, 'tweet')
  // 書きかけのうちにタスクを指定して開かれても、つぶやきのまま。切り替えて戻ると、どちらも文の末尾から書ける
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: todo.id })
  await delay(150)
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('#quick-tweet-body')?.value"), '小さな画面からつぶやく', 'Opening the running task hid an unfinished casual post')
  // トレイやタイマーで「進捗を書く」「つぶやく」を選んだときは、書きかけがあってもその側を出す
  progress.webContents.send('hakobi:command', { type: 'progress-target', write: 'progress' })
  await until(progress, "document.activeElement?.id === 'quick-progress-body' && document.activeElement.value === 'あとで送る進捗'", 'Choosing progress did not leave an unfinished casual post')
  progress.webContents.send('hakobi:command', { type: 'progress-target', write: 'tweet' })
  await until(progress, "document.activeElement?.id === 'quick-tweet-body' && document.activeElement.value === '小さな画面からつぶやく'", 'Choosing a casual post did not open its draft')
  await pressMode('進捗')
  await until(progress, "document.activeElement?.id === 'quick-progress-body' && document.activeElement.selectionStart === 'あとで送る進捗'.length", 'The progress draft did not continue from its end')
  await pressMode('つぶやき')
  await until(progress, "document.activeElement?.id === 'quick-tweet-body' && document.activeElement.selectionStart === '小さな画面からつぶやく'.length", 'The casual post did not continue from its end')
  // 送信中は、結果を見ないまま切り替えたり閉じたりできない
  await progress.webContents.executeJavaScript("window.fixtureFetch = window.fetch; window.fetch = (input, options = {}) => String(input).includes('/tweets') && options.method === 'POST' ? new Promise((resolve) => { window.releaseTweet = () => resolve(window.fixtureFetch(input, options)) }) : window.fixtureFetch(input, options); undefined")
  await progress.webContents.executeJavaScript("document.querySelector('#quick-tweet-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }))")
  await until(progress, "document.querySelector('button[aria-label=閉じる]').disabled && Array.from(document.querySelectorAll('[aria-label=書くもの] button')).every((button) => button.disabled)", 'A casual post being sent could be left behind')
  await progress.webContents.executeJavaScript('window.fetch = window.fixtureFetch; window.releaseTweet(); undefined')
  await until(progress, "document.body.innerText.includes('つぶやきました') && document.querySelector('#quick-tweet-body').value === '' && document.activeElement?.id === 'quick-tweet-body'", 'The casual post was not sent')
  assert.deepEqual((await main.webContents.executeJavaScript('window.api.tweetGetTimeline("2000-01-01", "2099-12-31")')).map((tweet) => tweet.body), ['小さな画面からつぶやく'])
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: todo.id })
  await until(progress, "document.querySelector('#quick-progress-body')?.value === 'あとで送る進捗'", 'Opening a task did not return to its progress draft')
  await until(timer, "document.querySelector('.task-title')?.textContent === '計測していません'", 'Realtime timer stop did not reach the other window')
  await delay(100)
  assert.ok(states.some((state) => state.userId === user.id && state.taskId === todo.id && state.online === true), 'Desktop main did not publish the tray state')

  // The hidden main window feeds the tray and taskbar, and runs their timer commands on the server.
  await waitFor(() => typeof states.at(-1).unreadCount === 'number' && Array.isArray(states.at(-1).recentTasks), 'Desktop main did not publish unread count and recent tasks')
  const trayTodo = await main.webContents.executeJavaScript('window.api.todoCreate(' + JSON.stringify({ title: 'トレイから計測するタスク', assignee_id: user.id, status: 'active' }) + ')')
  await waitFor(() => states.at(-1).recentTasks.some((task) => task.id === trayTodo.id), 'An assigned task in progress was not offered in the tray')
  main.webContents.send('hakobi:command', { type: 'timer-start', todoId: trayTodo.id })
  await waitFor(() => states.at(-1).taskId === trayTodo.id, 'Tray timer start did not reach the server')
  assert.equal((await main.webContents.executeJavaScript('window.api.timerGetRunning()')).todo_id, trayTodo.id)
  await until(timer, "document.querySelector('.task-title')?.textContent === " + JSON.stringify('トレイから計測するタスク'), 'Tray timer start did not reach the timer window')
  assert.ok(!states.at(-1).recentTasks.some((task) => task.id === trayTodo.id), 'The running task must not be offered as a switch target')

  // トレイの「1時間止める」は、通知一覧の「止める」と同じ記録を使い、止めたことをすぐトレイに返す
  const pauseUntil = Date.now() + 3600000
  main.webContents.send('hakobi:command', { type: 'pause-popups', until: pauseUntil })
  await waitFor(() => states.at(-1).popupsPausedUntil === pauseUntil, 'Pausing pop-ups from the tray was not reported back')
  assert.equal(await main.webContents.executeJavaScript('localStorage.getItem(' + JSON.stringify('hakobi-popup-pause:' + user.id) + ')'), String(pauseUntil))
  main.webContents.send('hakobi:command', { type: 'pause-popups', until: null })
  await waitFor(() => states.at(-1).popupsPausedUntil === null, 'Resuming pop-ups from the tray was not reported back')

  // 計測中に操作がなかった時間は、タイマーの中で聞かれ、除くと from までが作業ログになる
  assert.ok(states.at(-1).features.includes('away'), 'The app must know that this Web UI can ask about time without input')
  await delay(2500)
  const beforeCut = await main.webContents.executeJavaScript('window.api.timerGetRunning()')
  const away = { from: Date.parse(beforeCut.start_time) + 1500, to: Date.now() }
  const pressAway = (label) => timer.webContents.executeJavaScript("Array.from(document.querySelectorAll('.away-question button')).find((button) => button.textContent.includes(" + JSON.stringify(label) + ")).click()")
  timer.webContents.send('hakobi:command', { type: 'away', away })
  await until(timer, "document.body.innerText.includes('は操作がありませんでした') && Array.from(document.querySelectorAll('.away-question button')).every((button) => !button.disabled && button.getBoundingClientRect().bottom <= innerHeight)", 'The question or its buttons did not fit the timer')
  await capture(timer, 'timer-away')
  await pressAway('この時間を除く')
  await waitFor(() => Math.abs(Date.parse(states.at(-1).startTime) - away.to) < 1000 && commands.some((command) => command.action === 'answer-away' && command.value === away.from), 'Taking the time out did not restart the timer at its end')
  await until(timer, "!document.querySelector('.away-question') && document.body.innerText.includes('から計測を続けています')", 'The timer did not return after the answer')
  assert.deepEqual((await main.webContents.executeJavaScript('window.api.worklogGetByTodo(' + JSON.stringify(trayTodo.id) + ')')).map((log) => log.duration_seconds), [1])
  await timer.webContents.executeJavaScript("window.desktop.resizeTimer(true)")
  resizeTimerViewport(timer, 300, 150)
  const kept = { from: Date.now(), to: Date.now() + 1000, closed: true }
  timer.webContents.send('hakobi:command', { type: 'away', away: kept })
  await until(timer, "document.querySelector('.compact .away-question')?.textContent.includes('HAKOBI 未起動') && Array.from(document.querySelectorAll('.away-question button')).every((button) => { const rect = button.getBoundingClientRect(); return rect.bottom <= innerHeight && rect.right <= innerWidth })", 'The question does not fit the smallest timer')
  await capture(timer, 'timer-away-compact')
  await pressAway('含める')
  await until(timer, "!document.querySelector('.away-question') && Boolean(document.querySelector('.compact-row'))", 'Keeping the time did not close the question')
  assert.equal(Date.parse(states.at(-1).startTime), Date.parse((await main.webContents.executeJavaScript('window.api.timerGetRunning()')).start_time), 'Keeping the time must not touch the timer')
  await timer.webContents.executeJavaScript("window.desktop.resizeTimer(false)")
  await until(timer, "Boolean(document.querySelector('.timer-window:not(.compact)'))", 'The timer did not return to its normal size')
  main.webContents.send('hakobi:command', { type: 'timer-stop' })
  await waitFor(() => states.at(-1).taskId === null, 'Tray timer stop did not reach the server')
  assert.equal(await main.webContents.executeJavaScript('window.api.timerGetRunning()'), null)
  await waitFor(() => states.at(-1).recentTasks[0]?.id === trayTodo.id, 'The task just timed did not become the first recent task')

  // 「除いて止める」は最後の質問にだけ出る。押したときにほかの空きが見つかったら、止めずに先に聞く
  main.webContents.send('hakobi:command', { type: 'timer-start', todoId: trayTodo.id })
  await waitFor(() => states.at(-1).taskId === trayTodo.id, 'The timer did not start again')
  const stopButton = "Array.from(document.querySelectorAll('.away-question button')).some((button) => button.textContent.includes('除いて止める') && !button.disabled)"
  const lastAway = { from: Date.now(), to: Date.now() + 1, more: false }
  timer.webContents.send('hakobi:command', { type: 'away', away: lastAway })
  await until(timer, stopButton, 'The last question did not offer to stop')
  foundAway = { ...lastAway, more: true }
  await pressAway('除いて止める')
  await until(timer, "document.querySelector('.away-question .error')?.textContent.includes('ほかにも操作がなかった時間があります')", 'Stopping did not wait for the other break')
  timer.webContents.send('hakobi:command', { type: 'away', away: foundAway })
  await until(timer, '!(' + stopButton + ')', 'Stopping was offered before the last question')
  assert.equal((await main.webContents.executeJavaScript('window.api.timerGetRunning()'))?.todo_id, trayTodo.id)
  foundAway = null
  timer.webContents.send('hakobi:command', { type: 'away', away: lastAway })
  await until(timer, stopButton, 'The last question did not offer to stop again')
  await pressAway('除いて止める')
  await until(timer, "document.body.innerText.includes('を除いて記録し、計測を止めました')", 'Stopping did not report the result')
  await waitFor(() => states.at(-1).taskId === null, 'Stopping from the question did not reach the server')
  const heldTodo = await main.webContents.executeJavaScript('window.api.todoCreate(' + JSON.stringify({ title: '保留中のタスク', assignee_id: user.id, status: 'on_hold' }) + ')')
  main.webContents.send('hakobi:command', { type: 'timer-start', todoId: heldTodo.id })
  await waitFor(() => nativeErrors.length > 0, 'A rejected tray timer start was not reported natively')
  assert.match(nativeErrors[0], /^計測を開始できませんでした。.*保留/)
  assert.equal(await main.webContents.executeJavaScript('window.api.timerGetRunning()'), null)

  // A teammate's change becomes one OS notification; opening it behaves like the in-app list.
  assert.equal(osNotifications.length, 0, 'Notifications that existed before the app started must not be replayed')
  const memberLogin = await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: member.username, password: member.password }) })
  assert.ok(memberLogin.ok, 'Member login failed')
  const memberCookie = memberLogin.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  const unreadBefore = states.at(-1).unreadCount
  const assigned = await fetch(fixture.origin + '/api/todos', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
    body: JSON.stringify({ title: '通知から開くタスク', assignee_id: user.id, status: 'active' }) })
  assert.ok(assigned.ok, 'Member could not assign a task')
  await waitFor(() => osNotifications.length > 0, 'A new team notification did not reach the OS')
  await delay(300)
  assert.equal(osNotifications.length, 1)
  assert.equal(osNotifications[0].title, '担当タスクが追加されました')
  assert.match(osNotifications[0].body, /通知から開くタスク.*動作確認メンバー/)
  assert.ok(osNotifications[0].notificationId)
  await waitFor(() => states.at(-1).unreadCount === unreadBefore + 1, 'The badge count did not include the new notification')
  main.webContents.send('hakobi:command', { type: 'open-notification', notificationId: osNotifications[0].notificationId })
  await until(main, "Array.from(document.querySelectorAll('h2')).some((heading) => heading.textContent === " + JSON.stringify('通知から開くタスク') + ")", 'Opening the OS notification did not show its task')
  await waitFor(() => states.at(-1).unreadCount === unreadBefore, 'Opening the OS notification did not mark it read')
  main.webContents.send('hakobi:command', { type: 'open-notification' })
  await until(main, "document.body.innerText.includes('すべて既読')", 'The tray could not open the notification list')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[role=dialog] button')).find((button) => button.textContent === '受け取り方').click()")
  await until(main, "document.querySelector('#notification-title')?.textContent === '通知の受け取り方'", 'The notification settings did not open')
  main.webContents.send('hakobi:command', { type: 'open-notification' })
  await until(main, "document.querySelector('#notification-title')?.textContent === '通知'", 'A pop-up must open the list even while the settings are shown')
  await main.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await until(main, "!document.body.innerText.includes('すべて既読')", 'The notification list did not close')
  assert.equal(osNotifications.length, 1, 'Reading a notification must not announce anything new')

  // 計測しているあいだは出さず、止めたら1つにまとめて出す。「一覧」にした種類はポップアップにしない
  const assign = (title) => fetch(fixture.origin + '/api/todos', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: memberCookie },
    body: JSON.stringify({ title, assignee_id: user.id, status: 'active' }) })
  await main.webContents.executeJavaScript('window.api.settingsSet("popupRules", JSON.stringify({ quietWhileTiming: true, hours: null }))')
  main.webContents.send('hakobi:command', { type: 'timer-start', todoId: trayTodo.id })
  await waitFor(() => states.at(-1).taskId === trayTodo.id, 'The timer did not start for the quiet check')
  await assign('計測中に届くタスクA')
  await assign('計測中に届くタスクB')
  await waitFor(() => states.at(-1).unreadCount === unreadBefore + 2, 'The badge must still count notifications while pop-ups are quiet')
  await delay(300)
  assert.equal(osNotifications.length, 1, 'Pop-ups must wait while the timer runs')
  main.webContents.send('hakobi:command', { type: 'timer-stop' })
  await waitFor(() => osNotifications.length === 2, 'Held notifications did not appear after the timer stopped')
  assert.equal(osNotifications[1].title, '止めているあいだに通知が2件ありました')
  // デスクトップ版は、メイン画面を見ているあいだのポップアップを捨てる。止めていた分は、ほかの画面へ移ってから出す
  await main.webContents.executeJavaScript('document.hasFocus = () => true; undefined')
  main.webContents.send('hakobi:command', { type: 'timer-start', todoId: trayTodo.id })
  await waitFor(() => states.at(-1).taskId === trayTodo.id, 'The timer did not restart for the focus check')
  await assign('計測中に届くタスクC')
  await assign('計測中に届くタスクD')
  await waitFor(() => states.at(-1).unreadCount === unreadBefore + 4, 'The badge must count the second pair')
  main.webContents.send('hakobi:command', { type: 'timer-stop' })
  await waitFor(() => states.at(-1).taskId === null, 'The timer did not stop for the focus check')
  await delay(500)
  assert.equal(osNotifications.length, 2, 'A held summary must not be spent while the main window is in front')
  await main.webContents.executeJavaScript("delete document.hasFocus; window.dispatchEvent(new Event('blur')); undefined")
  await waitFor(() => osNotifications.length === 3, 'The held summary did not appear after leaving the main window')
  assert.equal(osNotifications[2].title, '止めているあいだに通知が2件ありました')
  await main.webContents.executeJavaScript('window.api.notificationPreferenceSet("task_assigned", "list")')
  await assign('一覧にだけ出すタスク')
  await waitFor(() => states.at(-1).unreadCount === unreadBefore + 5, 'A list-only notification must still be counted')
  await delay(300)
  assert.equal(osNotifications.length, 3, 'A list-only kind must not pop up')

  const legacyKey = 'progress-note-draft:' + todo.id
  const recoveredKey = 'progress-note-draft:' + user.id + ':' + todo.id
  await main.webContents.executeJavaScript('localStorage.setItem(' + JSON.stringify(legacyKey) + ', "以前のWeb版で書いた未投稿の文章")')
  // 設定は上部バーのユーザー名のメニューの中にある
  await main.webContents.executeJavaScript("document.querySelector('[data-toolbar-menu=account]').click()")
  await until(main, "Boolean(document.querySelector('[role=menu] [role=menuitem]'))", 'The account menu did not open')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[role=menu] [role=menuitem]')).find((button) => button.textContent === '設定').click()")
  await until(main, "Boolean(document.querySelector('[role=dialog][aria-label=設定]'))", 'Settings did not open')
  assert.ok(await main.webContents.executeJavaScript("document.body.innerText.includes('通知をデスクトップに表示')"), 'The desktop notification setting is missing')
  await until(main, "document.body.innerText.includes('このPCのバージョン: 1.0.4 以前') && document.body.innerText.includes('新しいバージョン 9.9.9 を配布しています')", 'Settings did not compare the installed app with the published installer')
  // 配布の案内（管理者向け）は「チーム管理」、旧版の下書きは「データ」のタブにある
  // ショートカットのキーを待っているあいだの Esc は、変更をやめるだけで設定は閉じない
  await main.webContents.executeJavaScript("document.querySelector('[role=dialog][aria-label=設定] button[title=クリックして変更]').click()")
  await until(main, "document.activeElement?.matches('[role=dialog][aria-label=設定] input[readonly]')", 'The shortcut capture did not start')
  // 合成したイベントでは再描画が間に入らず、設定ごと閉じる不具合が出ないので、本物のキーを送る
  main.focus()
  main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await until(main, "!document.body.innerText.includes('キーを押してください…')", 'Escape did not cancel the shortcut capture')
  assert.equal(await main.webContents.executeJavaScript("Boolean(document.querySelector('[role=dialog][aria-label=設定]'))"), true, 'Escape during the shortcut capture closed the settings')
  await until(main, "Array.from(document.querySelectorAll('[role=dialog][aria-label=設定] [role=tab]')).some((tab) => tab.textContent === 'チーム管理')", 'Admins did not get the team management tab in settings')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[role=dialog][aria-label=設定] [role=tab]')).find((tab) => tab.textContent === 'チーム管理').click()")
  await until(main, "document.body.innerText.includes(" + JSON.stringify(fixture.origin + '/download') + ") && document.body.innerText.includes('このPC（サーバー）から開いているため')", 'Admins on the server PC must be told not to share its localhost URL')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[role=dialog][aria-label=設定] [role=tab]')).find((tab) => tab.textContent === 'データ').click()")
  await until(main, "Array.from(document.querySelectorAll('button')).some((button) => button.textContent === '旧版の下書きを確認・復元')", 'The data tab did not show the legacy draft recovery')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find((button) => button.textContent === '旧版の下書きを確認・復元').click()")
  await until(main, "document.querySelector('[aria-label=旧版の下書きを復元]')?.innerText.includes('下書きの内容を確認する')", 'Legacy draft recovery did not load')
  assert.equal(await main.webContents.executeJavaScript('localStorage.getItem(' + JSON.stringify(recoveredKey) + ')'), null, 'Opening recovery silently claimed an old draft')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[aria-label=旧版の下書きを復元] button')).find((button) => button.textContent.startsWith('下書きの内容を確認する')).click()")
  await until(main, "Boolean(document.querySelector('input[aria-label=タスク詳細の進捗を復元する]'))", 'Legacy draft list did not render')
  await capture(main, 'draft-recovery')
  await main.webContents.executeJavaScript("document.querySelector('input[aria-label=タスク詳細の進捗を復元する]').click()")
  assert.equal(await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[aria-label=旧版の下書きを復元] button')).find((button) => button.textContent.startsWith('選択した')).disabled"), true, 'Recovery did not require ownership confirmation')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[aria-label=旧版の下書きを復元] input[type=checkbox]')).find((input) => !input.getAttribute('aria-label')).click()")
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('[aria-label=旧版の下書きを復元] button')).find((button) => button.textContent.startsWith('選択した')).click()")
  await until(main, 'localStorage.getItem(' + JSON.stringify(recoveredKey) + ') === "以前のWeb版で書いた未投稿の文章" && localStorage.getItem(' + JSON.stringify(legacyKey) + ') === null', 'Selected legacy draft did not move to the current account')
  await main.webContents.executeJavaScript("document.querySelector('[aria-label=旧版の下書きを復元] button[aria-label=閉じる]').click()")
  await main.webContents.executeJavaScript("document.querySelector('[role=dialog][aria-label=設定] button[aria-label=設定を閉じる]').click()")

  const previousClipboard = { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF() }
  const previousImage = clipboard.readImage()
  if (!previousImage.isEmpty()) previousClipboard.image = previousImage
  try {
    main.webContents.focus()
    assert.equal(await main.webContents.executeJavaScript('Boolean(navigator.clipboard && isSecureContext)'), true)
    assert.equal(await main.webContents.executeJavaScript("navigator.clipboard.writeText('denied-probe').then(() => false, () => true)", true), true, 'Production clipboard permissions were not denied')
    const expectedMarkdown = await main.webContents.executeJavaScript("fetch('/api/markdown', { credentials: 'same-origin' }).then((response) => response.json()).then((data) => data.markdown)")
    const result = await main.webContents.executeJavaScript("window.api.markdownExport('clipboard')", true)
    assert.equal(result.success, true, result.message)
    await delay(150)
    assert.equal(clipboard.readText().replaceAll('\\r\\n', '\\n'), expectedMarkdown, 'Clipboard fallback did not write the actual Markdown')
  } finally { clipboard.write(previousClipboard) }

  // A frozen request rejected after task deletion must keep the original text visible.
  const deletedDraft = { body: '削除されたタスクの文章を回復', attempt: { requestId: 'fixture-deleted-request-20261009', expectedUserId: user.id,
    todoId: secondTodo.id, body: '削除されたタスクの文章を回復', stopTimer: false, expectedStartTime: null } }
  const deletedKey = 'hakobi-progress-draft:' + user.id + ':' + secondTodo.id
  await progress.webContents.executeJavaScript('localStorage.setItem(' + JSON.stringify(deletedKey) + ',' + JSON.stringify(JSON.stringify(deletedDraft)) + ')')
  await main.webContents.executeJavaScript('window.api.todoDelete(' + JSON.stringify(secondTodo.id) + ')')
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: secondTodo.id })
  await until(progress, "document.querySelector('#quick-progress-body')?.value === " + JSON.stringify(deletedDraft.body), 'Deleted task draft could not be recovered')
  await progress.webContents.executeJavaScript("document.querySelector('button.primary').click()")
  await until(progress, "document.querySelector('button.primary')?.textContent !== '送信中…' && Boolean(document.querySelector('[role=alert]'))", 'Deleted task rejection did not release pending')
  await delay(300)
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-body').value"), deletedDraft.body, 'Rejected text disappeared')
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-task').value"), secondTodo.id, 'Deleted target silently changed')
  assert.ok(await progress.webContents.executeJavaScript('localStorage.getItem(' + JSON.stringify(deletedKey) + ')'))

  // Simulate a POST with no response, then a refresh that also never responds.
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: todo.id })
  await until(progress, "document.querySelector('#quick-progress-task')?.value === " + JSON.stringify(todo.id), 'Progress did not return to a valid target')
  await setBody('通信失敗しても残す文章')
  await progress.webContents.executeJavaScript("window.fixtureFetch = window.fetch; window.fetch = (input, options = {}) => { const url = String(input); if (url.includes('/desktop/quick-progress') || url.includes('/auth/me')) return new Promise((resolve, reject) => { if (options.signal?.aborted) reject(new DOMException('Aborted', 'AbortError')); else options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }); }); return window.fixtureFetch(input, options); }; void 0")
  await progress.webContents.executeJavaScript("document.querySelector('button.primary').click()")
  await delay(15500)
  assert.notEqual(await progress.webContents.executeJavaScript("document.querySelector('button.primary').textContent"), '送信中…', 'Refresh left submission locked after the POST timeout')
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('button[aria-label=閉じる]').disabled"), false)
  assert.equal(await progress.webContents.executeJavaScript('JSON.parse(localStorage.getItem(' + JSON.stringify(draftKey) + ')).attempt.body'), '通信失敗しても残す文章')
  progress.webContents.send('hakobi:command', { type: 'progress-target', todoId: secondTodo.id })
  await delay(150)
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-task').value"), todo.id, 'Unconfirmed send switched its target')
  await progress.webContents.executeJavaScript('window.fetch = window.fixtureFetch; window.dispatchEvent(new Event("focus"))')
  await until(progress, "document.querySelector('button.primary')?.disabled === false", 'Bounded refresh did not recover')
  assert.equal(await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-body').readOnly"), true)
  await progress.webContents.executeJavaScript("document.querySelector('#quick-progress-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))")
  await until(progress, "document.body.innerText.includes('進捗を投稿しました')", 'Frozen request could not be safely retried')
  assert.equal((await main.webContents.executeJavaScript('window.api.progressNoteGetByTodo(' + JSON.stringify(todo.id) + ')')).filter((note) => note.body === '通信失敗しても残す文章').length, 1)

  // The mocked context has no appVersion, like every app installed before 1.0.5.
  const notice = 'HAKOBI の新しいバージョン 9.9.9 があります'
  await until(main, 'document.body.innerText.includes(' + JSON.stringify(notice) + ')', 'The update notice did not appear in the desktop main window')
  assert.equal(await timer.webContents.executeJavaScript('document.body.innerText.includes(' + JSON.stringify(notice) + ')'), false, 'The timer window must not show the update notice')
  await capture(main, 'update-notice')
  const openedBefore = openedUrls.length
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('a')).find((link) => link.textContent.trim() === 'ダウンロードページを開く').click()")
  await waitFor(() => openedUrls.length > openedBefore, 'The update notice did not open the download page')
  assert.equal(openedUrls.at(-1), fixture.origin + '/download')
  await main.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find((button) => button.textContent.trim() === '後で').click()")
  await until(main, '!document.body.innerText.includes(' + JSON.stringify(notice) + ')', 'Dismissing the update notice did not hide it')
  await new Promise((resolve) => { main.webContents.once('did-finish-load', resolve); main.reload() })
  await until(main, "document.body.innerText.includes('ガント') && !document.querySelector('input[autocomplete=username]')", 'Main did not reload')
  await delay(1500)
  assert.equal(await main.webContents.executeJavaScript('document.body.innerText.includes(' + JSON.stringify(notice) + ')'), false, 'A dismissed version must stay hidden after reload')

  // A plain browser (no desktop bridge) gets the public download page and the login link.
  const browser = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { partition: 'persist:hakobi-smoke-browser', sandbox: true, contextIsolation: true, nodeIntegration: false } })
  windows.push(browser)
  await browser.loadURL(fixture.origin + '/download')
  await until(browser, "document.body.innerText.includes('ダウンロード（9.9.9）')", 'The public download page did not render')
  assert.ok(await browser.webContents.executeJavaScript('document.body.innerText.includes(' + JSON.stringify(fixture.release.sha256) + ')'), 'The download page must show the SHA-256')
  assert.ok(await browser.webContents.executeJavaScript("document.body.innerText.includes('安全でないダウンロードがブロックされました') && document.body.innerText.includes('Windows によって PC が保護されました')"), 'The download page must explain the browser and SmartScreen prompts')
  fs.writeFileSync(path.join(fixture.imageDir, 'download-page.png'), (await browser.webContents.capturePage()).toPNG())
  const downloaded = await browser.webContents.executeJavaScript("(async () => { const link = Array.from(document.querySelectorAll('a')).find((item) => item.textContent.includes('ダウンロード（9.9.9）')); const response = await fetch(link.href); const bytes = await response.arrayBuffer(); const digest = await crypto.subtle.digest('SHA-256', bytes); return { status: response.status, disposition: response.headers.get('content-disposition'), size: bytes.byteLength, sha256: Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('') } })()")
  assert.equal(downloaded.status, 200)
  assert.match(downloaded.disposition, /attachment; filename="HAKOBI-9\\.9\\.9-setup\\.exe"/)
  assert.equal(downloaded.size, fixture.release.size)
  assert.equal(downloaded.sha256, fixture.release.sha256, 'The downloaded installer must be the published file')
  await browser.loadURL(fixture.origin + '/')
  await until(browser, "document.body.innerText.includes('デスクトップ版（Windows）をダウンロード')", 'The browser login screen did not offer the desktop download')

  const groupB = createWindow('desktop.js', 'persist:hakobi-smoke-group-b', 520, 580)
  await groupB.loadURL(fixture.origin)
  await until(groupB, "Boolean(document.querySelector('input[autocomplete=username]'))", 'Group B unexpectedly inherited the login')
  await delay(1000)
  assert.equal(await groupB.webContents.executeJavaScript("document.body.innerText.includes('デスクトップ版（Windows）をダウンロード')"), false, 'The desktop app must not offer itself for download on its login screen')
  assert.equal((await session.fromPartition('persist:hakobi-smoke-group-b').cookies.get({ url: fixture.origin })).length, 0)
  assert.equal(await groupB.webContents.executeJavaScript("fetch('/api/auth/me', { credentials: 'same-origin' }).then((response) => response.status)"), 401)
  assert.ok((await session.fromPartition('persist:hakobi-smoke-group-a').cookies.get({ url: fixture.origin })).some((cookie) => cookie.name === 'hakobi_smoke_session'))
  assert.equal(rendererErrors.length, 0, rendererErrors.join('\\n'))
  console.log('HAKOBI Electron smoke passed: isolation, login, clock skew, progress targets, drafts, timeout/retry, deleted task and legacy recovery, clipboard, timer and realtime')
  windows.forEach((window) => { if (!window.isDestroyed()) window.destroy() })
  app.exit(0)
}
run().catch((error) => { console.error(error.stack || error.message); windows.forEach((window) => { if (!window.isDestroyed()) window.destroy() }); app.exit(1) })
`)
  const electronEnvironment = { ...process.env }
  delete electronEnvironment.ELECTRON_RUN_AS_NODE
  electron = spawn(require('electron'), [runner, fixturePath], {
    cwd: root, windowsHide: true, env: electronEnvironment, stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  electron.stdout.on('data', (chunk) => { output += chunk })
  electron.stderr.on('data', (chunk) => { output += chunk })
  const timeout = setTimeout(() => electron.kill(), 90000)
  const result = await new Promise((resolve, reject) => {
    electron.once('error', reject)
    electron.once('exit', (code, signal) => resolve({ code, signal }))
  })
  clearTimeout(timeout)
  const cleanOutput = output.replaceAll(fixture.password, '[test password]')
  process.stdout.write(cleanOutput)
  assert.equal(result.code, 0, `Electron smoke exited ${result.code ?? result.signal}`)
  assert.ok(cleanOutput.includes('HAKOBI Electron smoke passed:'), 'Electron exited before completing the smoke checks')
  console.log('Screenshots: node_modules/.hakobi-qa/{launcher,timer,timer-compact,progress,draft-recovery,update-notice,download-page}.png')
}

main().catch((error) => { console.error(error.message); process.exitCode = 1 }).finally(async () => {
  await stop(electron)
  await stop(server)
  // This test owns only the unique directory returned by mkdtemp below node_modules.
  assert.equal(path.dirname(path.resolve(temporaryDir)), path.resolve(modulesDir))
  assert.ok(path.basename(temporaryDir).startsWith('.hakobi-electron-test-'))
  fs.rmSync(temporaryDir, { recursive: true, force: true })
})
