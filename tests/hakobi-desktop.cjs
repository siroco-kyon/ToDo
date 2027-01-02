const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { pathToFileURL } = require('node:url')
const { build } = require('esbuild')

const root = path.resolve(__dirname, '..')
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-desktop-test-'))
const instances = []

async function buildModules() {
  const result = await build({
    stdin: {
      contents: "export { DesktopController } from './desktop-controller'; export * from './desktop-config'; export { parseLaunchAction, parseLaunchRequest } from './windows-branding'; export { badgeLabel, badgePixels, glyphPixels } from './desktop-glyphs'",
      resolveDir: path.join(root, 'src/main'), loader: 'ts'
    }, platform: 'node', format: 'cjs', bundle: true, packages: 'external', write: false,
    plugins: [{
      name: 'native-test-boundary',
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }))
        builder.onResolve({ filter: /^@electron-toolkit\/utils$/ }, () => ({ path: 'toolkit', namespace: 'mock' }))
        builder.onResolve({ filter: /^\.\/(db|config)$/ }, (args) => {
          if (args.importer.endsWith(`${path.sep}icon.ts`)) return { path: args.path, namespace: 'mock' }
        })
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({
          contents: args.path === 'electron'
            ? 'module.exports = globalThis.__hakobiHarness.electron'
            : args.path === 'toolkit'
              ? 'export const is = { dev: false }'
              : args.path === './db'
                ? 'export function getSetting() { globalThis.__hakobiHarness.localDbCalls++; throw new Error("Local DB is unavailable in team mode") }; export const setSetting = getSetting'
                : 'export function getDataDir() { globalThis.__hakobiHarness.localDbCalls++; throw new Error("Local data directory is unavailable in team mode") }',
          loader: 'js'
        }))
      }
    }]
  })
  return result.outputFiles[0].text
}

function makeHarness(code, options = {}) {
  const userData = options.userData ?? fs.mkdtempSync(path.join(temporary, 'profile-'))
  if (options.saved) fs.writeFileSync(path.join(userData, 'hakobi-desktop.json'), JSON.stringify(options.saved))
  if (options.legacy) fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ dataDir: 'existing-personal-data' }))
  const harness = {
    userData, windows: [], sessions: new Map(), handlers: new Map(), requests: [], shortcuts: new Map(),
    external: [], trays: [], localDbCalls: 0, localStarts: 0, localReveals: 0, quits: 0, relaunches: 0,
    dialogs: [], dialogResponses: [], drafts: new Set(), deferredLoads: new Map(), timers: new Map(), nextTimer: 1, intervals: [], idleSeconds: 0,
    blockedShortcuts: new Set(), invalidShortcuts: new Set(), shortcutRegistrations: 0,
    notifications: [], notificationsSupported: true, badgeCounts: [], userTasks: [], jumpLists: [], removedJumpItems: [],
    loginItem: false, loginItemCalls: [], loginItemBlocked: false,
    workArea: options.workArea ?? { x: 0, y: 0, width: 1920, height: 1080 },
    response: options.health ?? { ok: true, desktopProtocol: 1, webReady: true }
  }

  class Contents extends EventEmitter {
    constructor() { super(); this.mainFrame = { url: 'about:blank' }; this.sent = []; this.loading = false }
    send(channel, value) { this.sent.push({ channel, value }) }
    setWindowOpenHandler(handler) { this.openHandler = handler }
    isLoadingMainFrame() { return this.loading }
    isCrashed() { return false }
    // 閉じる前に、画面に書きかけがあるかを聞かれる
    async executeJavaScript() { return harness.drafts.has(this) }
    reload() { this.reloads = (this.reloads ?? 0) + 1 }
  }
  class Window extends EventEmitter {
    static getAllWindows() { return harness.windows.filter((window) => !window.destroyed) }
    constructor(settings) {
      super(); this.settings = settings; this.webContents = new Contents(); this.destroyed = false
      this.visible = false; this.position = [0, 0]; this.size = [settings.width, settings.height]; this.loads = []
      this.minimumSize = [settings.minWidth ?? 0, settings.minHeight ?? 0]
      this.maximumSize = [settings.maxWidth ?? Infinity, settings.maxHeight ?? Infinity]
      harness.windows.push(this)
    }
    loadURL(url) {
      this.loads.push(url)
      this.webContents.mainFrame.url = url
      this.webContents.loading = true
      const remote = url.startsWith('http')
      if (remote && (typeof harness.failLoad === 'function' ? harness.failLoad(url) : harness.failLoad)) {
        this.webContents.loading = false
        return Promise.reject(new Error('load failed'))
      }
      const finish = () => {
        if (this.destroyed) return
        this.webContents.loading = false
        this.webContents.emit('did-finish-load')
        this.emit('ready-to-show')
      }
      if (remote && harness.deferRemoteLoad) {
        return new Promise((resolve, reject) => harness.deferredLoads.set(this, {
          finish: () => { harness.deferredLoads.delete(this); finish(); resolve() }, reject
        }))
      }
      queueMicrotask(finish)
      return Promise.resolve()
    }
    loadFile(file, { hash }) { return this.loadURL(`${pathToFileURL(file)}#${hash}`) }
    isDestroyed() { return this.destroyed }
    isMinimized() { return !!this.minimized }
    minimize() { this.minimized = true; this.visible = false }
    restore() { this.show(); this.focus() }
    show() { this.minimized = false; if (!this.visible) { this.visible = true; this.emit('show') } }
    showInactive() { this.show() }
    // Windows also shows a hidden window here, even one that has not painted yet.
    moveTop() { this.raised = (this.raised ?? 0) + 1; this.visible = true }
    hide() { this.visible = false }
    focus() { this.focused = true }
    isVisible() { return this.visible }
    isFocused() { return !!this.focused }
    flashFrame(flag) { this.flashing = flag }
    setOverlayIcon(image, description) { this.overlay = { image, description } }
    setThumbarButtons(buttons) { this.thumbar = buttons; return true }
    setAppDetails(details) { this.appDetails = details }
    destroy() {
      if (!this.destroyed) {
        this.destroyed = true; this.visible = false; this.emit('closed')
        harness.deferredLoads.get(this)?.reject(new Error('load aborted'))
        harness.deferredLoads.delete(this)
      }
    }
    close() {
      let prevented = false
      this.emit('close', { preventDefault() { prevented = true } })
      if (!prevented) this.destroy()
    }
    getPosition() { return this.position }
    setPosition(x, y) { this.position = [x, y] }
    getSize() { return this.size }
    setSize(width, height) {
      const next = [Math.min(this.maximumSize[0], Math.max(this.minimumSize[0], width)),
        Math.min(this.maximumSize[1], Math.max(this.minimumSize[1], height))]
      if (next[0] !== this.size[0] || next[1] !== this.size[1]) {
        this.size = next
        this.emit('resize')
        this.emit('resized')
      }
    }
    setMinimumSize(width, height) { this.minimumSize = [width, height] }
    getMinimumSize() { return this.minimumSize }
    setMaximumSize(width, height) { this.maximumSize = [width, height] }
    getMaximumSize() { return this.maximumSize }
    isResizable() { return this.settings.resizable !== false }
    getBounds() { return { x: this.position[0], y: this.position[1], width: this.size[0], height: this.size[1] } }
    setBounds(bounds) {
      if (bounds.x !== undefined || bounds.y !== undefined) this.setPosition(bounds.x ?? this.position[0], bounds.y ?? this.position[1])
      if (bounds.width !== undefined || bounds.height !== undefined) this.setSize(bounds.width ?? this.size[0], bounds.height ?? this.size[1])
    }
    setAlwaysOnTop(value) { this.onTop = value }
    // 最大化しているあいだは、getBounds が画面いっぱい、getNormalBounds が元の大きさを返す
    maximize() {
      this.maximized = true; this.normal = this.getBounds()
      const { workArea } = harness
      this.position = [workArea.x, workArea.y]; this.size = [workArea.width, workArea.height]
      this.show(); this.emit('resize'); this.emit('maximize')
    }
    isMaximized() { return !!this.maximized }
    isFullScreen() { return false }
    getNormalBounds() { return this.maximized ? this.normal : this.getBounds() }
  }
  class MockTray extends EventEmitter {
    constructor() { super(); harness.trays.push(this) }
    setToolTip(value) { this.tooltip = value }
    setContextMenu(value) { this.menu = value; this.menuUpdates = (this.menuUpdates ?? 0) + 1 }
    setImage(image) { this.image = image }
    destroy() { this.destroyed = true }
  }
  class MockNotification extends EventEmitter {
    static isSupported() { return harness.notificationsSupported }
    constructor(options) { super(); this.options = options; harness.notifications.push(this) }
    show() { this.shown = true }
  }
  harness.electron = {
    app: {
      getPath: () => userData, isQuitting: false, isPackaged: true, getAppPath: () => root, getVersion: () => '1.0.5',
      quit: () => harness.quits++, relaunch: (options) => { harness.relaunches++; harness.relaunchArgs = options?.args },
      setBadgeCount: (count) => { harness.badgeCounts.push(count); return true },
      setUserTasks: (tasks) => { harness.userTasks.push(tasks); return true },
      setJumpList: (categories) => { harness.jumpLists.push(categories); return 'ok' },
      getJumpListSettings: () => ({ minItems: 10, removedItems: harness.removedJumpItems }),
      setLoginItemSettings: (settings) => {
        harness.loginItemCalls.push(settings)
        if (!harness.loginItemBlocked) harness.loginItem = settings.openAtLogin
      },
      getLoginItemSettings: (query) => { harness.loginItemQuery = query; return { executableWillLaunchAtLogin: harness.loginItem } }
    },
    BrowserWindow: Window, Tray: MockTray, Notification: MockNotification,
    ipcMain: { handle: (channel, handler) => harness.handlers.set(channel, handler) },
    globalShortcut: {
      register: (key, callback) => {
        harness.shortcutRegistrations++
        if (harness.invalidShortcuts.has(key)) throw new Error('invalid accelerator')
        const normalize = (value) => value.toLowerCase().replaceAll('commandorcontrol', 'ctrl').replaceAll('control', 'ctrl').replaceAll(' ', '')
        if (harness.blockedShortcuts.has(key) || [...harness.shortcuts.keys()].some((registered) => normalize(registered) === normalize(key))) return false
        harness.shortcuts.set(key, callback)
        return true
      },
      unregisterAll: () => harness.shortcuts.clear()
    },
    nativeImage: {
      createFromBuffer: (buffer) => { assert.ok(buffer.length > 0); return { isEmpty: () => false, png: buffer } }
    },
    Menu: { buildFromTemplate: (template) => template },
    dialog: { showMessageBox: async (...args) => {
      harness.dialogs.push(args.at(-1))
      return { response: harness.dialogResponses.shift() ?? 1 }
    }, showMessageBoxSync: (options) => {
      harness.dialogs.push(options)
      return harness.dialogResponses.shift() ?? 0
    } },
    screen: {
      getPrimaryDisplay: () => ({ workArea: harness.workArea }),
      getDisplayNearestPoint: () => ({ workArea: harness.workArea }),
      getDisplayMatching: () => ({ workArea: harness.workArea })
    },
    powerMonitor: { getSystemIdleTime: () => harness.idleSeconds },
    shell: { openExternal: async (url) => harness.external.push(url) },
    session: { fromPartition: (partition) => {
      if (!harness.sessions.has(partition)) harness.sessions.set(partition, {
        setPermissionRequestHandler(callback) { this.permissionRequest = callback },
        setPermissionCheckHandler(callback) { this.permissionCheck = callback }
      })
      return harness.sessions.get(partition)
    } },
    net: { fetch: async (url, init) => {
      harness.requests.push({ url, init })
      const health = typeof harness.response === 'function' ? await harness.response() : harness.response
      if (health instanceof Error) throw health
      return { ok: true, status: 200, json: typeof health === 'function' ? health : async () => health }
    } }
  }
  const module = { exports: {} }
  class HarnessDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(options.clock()) }
    static now() { return options.clock() }
  }
  const context = vm.createContext({
    __hakobiHarness: harness, module, exports: module.exports, require, __dirname: path.join(root, 'out/main'),
    Buffer, URL, URLSearchParams, AbortController, console, Date: options.clock ? HarnessDate : Date,
    process: { env: {}, platform: options.platform, execPath: 'C:\\Program Files\\HAKOBI\\HAKOBI.exe', argv: options.argv ?? ['HAKOBI.exe'] },
    setTimeout: (callback, ms) => { const id = harness.nextTimer++; harness.timers.set(id, { callback, ms }); return id },
    clearTimeout: (id) => harness.timers.delete(id),
    setInterval: (callback, ms) => { harness.intervals.push({ callback, ms }); return harness.intervals.length }, clearInterval: () => {}
  })
  vm.runInContext(code, context, { filename: 'hakobi-test-bundle.cjs' })
  harness.api = module.exports
  harness.controller = new harness.api.DesktopController(() => harness.localStarts++, () => harness.localReveals++)
  harness.live = (hash = '') => harness.windows.find((window) => !window.destroyed && new URL(window.webContents.mainFrame.url).hash === hash)
  harness.event = (window) => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame })
  harness.invoke = (channel, window, ...args) => harness.handlers.get(channel)(harness.event(window), ...args)
  harness.readSaved = () => JSON.parse(fs.readFileSync(path.join(userData, 'hakobi-desktop.json'), 'utf8'))
  harness.fireInterval = (ms) => { for (const interval of harness.intervals) if (interval.ms === ms) interval.callback() }
  harness.fireTimeout = (ms) => {
    for (const [id, timeout] of [...harness.timers]) {
      if (timeout.ms === ms) { harness.timers.delete(id); timeout.callback() }
    }
  }
  instances.push(harness)
  return harness
}

async function flush() { await new Promise((resolve) => setImmediate(resolve)) }

async function connect(harness, name = '開発チーム', url = 'http://team.local:4577') {
  harness.controller.start()
  const launcher = harness.live('#hakobi-launcher')
  await harness.invoke('hakobi-launcher:connect', launcher, { name, url })
  await flush()
  return harness.live()
}

async function testTimerSizing(code, profile) {
  const account = { userId: 'timer-size-user', taskId: null, taskTitle: '', startTime: null, online: true }
  async function open(harness) {
    harness.controller.start()
    await flush()
    const mainWindow = harness.live()
    await harness.invoke('hakobi:state', mainWindow, account)
    await flush()
    return { mainWindow, timer: harness.live('#hakobi-timer') }
  }
  const sizing = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: true } } })
  let { mainWindow, timer } = await open(sizing)
  assert.equal(sizing.readSaved().preferences.timerCompact, false, 'legacy preferences must start with the normal timer')
  assert.equal(timer.isResizable(), true, 'timer borders must allow manual resizing')
  assert.deepEqual(timer.getSize(), [360, 250])
  assert.deepEqual(timer.getMinimumSize(), [320, 240])
  assert.throws(() => sizing.invoke('hakobi:resize-timer', mainWindow, true), /不正/)
  for (const invalid of [undefined, null, 1, 'true', {}]) {
    assert.throws(() => sizing.invoke('hakobi:resize-timer', timer, invalid), /不正/)
  }
  timer.setSize(30, 20)
  assert.deepEqual(timer.getSize(), [320, 240], 'the mock must enforce Electron native minimum dimensions')
  timer.setSize(430, 290)
  await sizing.invoke('hakobi:resize-timer', timer, true)
  assert.deepEqual(timer.getSize(), [320, 150], 'compact must shrink below the normal minimum height')
  assert.deepEqual(timer.getMinimumSize(), [300, 150])
  assert.equal(sizing.readSaved().preferences.timerCompact, true)
  timer.setSize(345, 170)
  await sizing.invoke('hakobi:resize-timer', timer, false)
  assert.deepEqual(timer.getSize(), [430, 290], 'switching modes must restore the last manually resized normal dimensions')
  assert.deepEqual(timer.getMinimumSize(), [320, 240])
  await sizing.invoke('hakobi:resize-timer', timer, true)
  assert.deepEqual(timer.getSize(), [345, 170], 'switching back must restore independent compact dimensions')
  assert.deepEqual(sizing.readSaved().timerSizes, { normal: { width: 430, height: 290 }, compact: { width: 345, height: 170 } })
  timer.destroy()
  await sizing.invoke('hakobi:timer', mainWindow)
  await flush()
  timer = sizing.live('#hakobi-timer')
  assert.deepEqual(timer.getSize(), [345, 170], 'recreating the timer must preserve the chosen compact mode and size')
  sizing.controller.dispose()
  for (const window of sizing.windows) window.destroy()
  const restarted = makeHarness(code, { userData: sizing.userData })
  const restartedWindows = await open(restarted)
  assert.deepEqual(restartedWindows.timer.getSize(), [345, 170], 'restart must read the compact mode and its custom dimensions from disk')
  await restarted.invoke('hakobi:resize-timer', restartedWindows.timer, false)
  assert.deepEqual(restartedWindows.timer.getSize(), [430, 290], 'restart must preserve the independent normal dimensions')

  const corrupt = makeHarness(code, { saved: { mode: 'server', profile,
    preferences: { showTimer: true, timerCompact: true },
    timerSizes: { normal: { width: 'invalid', height: 250 }, compact: { width: -10, height: 0 } },
    timerPosition: { x: 100000000, y: -100000000 } } })
  const corruptWindows = await open(corrupt)
  assert.deepEqual(corruptWindows.timer.getSize(), [320, 150], 'invalid saved dimensions must fall back to usable defaults')
  assert.equal(corrupt.readSaved().profile.id, profile.id, 'invalid timer dimensions must not discard the group connection')
  const workArea = { x: -450, y: 100, width: 280, height: 180 }
  const smallDisplay = makeHarness(code, { workArea, saved: { mode: 'server', profile,
    preferences: { showTimer: true }, timerPosition: { x: -100000, y: 100000 },
    timerSizes: { normal: { width: 100000, height: 100000 }, compact: { width: 100000, height: 100000 } } } })
  const smallWindows = await open(smallDisplay)
  const assertFits = () => {
    const [width, height] = smallWindows.timer.getSize()
    const [x, y] = smallWindows.timer.getPosition()
    assert.ok(width <= workArea.width && height <= workArea.height, 'timer dimensions must fit a work area smaller than the usual minimum')
    assert.ok(x >= workArea.x && y >= workArea.y && x + width <= workArea.x + workArea.width && y + height <= workArea.y + workArea.height,
      'invalid saved positions and oversized dimensions must remain inside the selected display')
  }
  assertFits()
  await smallDisplay.invoke('hakobi:resize-timer', smallWindows.timer, true)
  assertFits()
  console.log('PASS timer geometry: compact shrink, native minima, manual resizing, independent saved sizes, restart, invalid IPC/config and small display bounds')
}

async function testMainWindowBounds(code, profile) {
  const SAVE_MS = 400
  const defaults = { width: 1200, height: 800, minWidth: 800, minHeight: 600 }
  const saved = (mainWindow) => ({ mode: 'server', profile, preferences: { showTimer: false }, mainWindow })
  async function open(options) {
    const harness = makeHarness(code, options)
    harness.controller.start()
    await flush()
    return { harness, window: harness.live() }
  }
  const boundsOf = (window) => plain(window.getBounds())
  const first = await open({ saved: saved(undefined) })
  assert.deepEqual(boundsOf(first.window), { x: 320, y: 110, width: 1280, height: 860 }, 'without a saved place the window opens in the middle')
  first.harness.fireTimeout(SAVE_MS)
  assert.equal(first.harness.readSaved().mainWindow, undefined, 'opening alone saves nothing')
  first.window.setBounds({ x: 100, y: 40, width: 1500, height: 900 })
  first.window.emit('move')
  first.harness.fireTimeout(SAVE_MS)
  const placed = { x: 100, y: 40, width: 1500, height: 900 }
  assert.deepEqual(first.harness.readSaved().mainWindow, { ...placed, maximized: false })
  // 最大化・最小化・トレイに隠したあいだの大きさは、元の大きさとして覚えない
  first.window.maximize()
  first.harness.fireTimeout(SAVE_MS)
  assert.deepEqual(first.harness.readSaved().mainWindow, { ...placed, maximized: true })
  first.window.minimized = true
  first.window.position = [-32000, -32000]; first.window.size = [160, 28]
  first.window.emit('move'); first.window.emit('resize')
  first.harness.fireTimeout(SAVE_MS)
  first.window.close()
  assert.deepEqual(first.harness.readSaved().mainWindow, { ...placed, maximized: true })
  first.harness.controller.dispose()

  const again = await open({ userData: first.harness.userData })
  assert.equal(again.window.isMaximized(), true, 'restart opens maximized again')
  assert.deepEqual(plain(again.window.getNormalBounds()), placed, 'and remembers the size to go back to')
  assert.equal(again.window.isVisible(), true)
  // 個人用の画面も同じ値から始める
  const local = makeHarness(code, { userData: first.harness.userData })
  const place = local.controller.mainWindowPlacement(defaults)
  assert.deepEqual(plain(place), { ...placed, minWidth: 800, minHeight: 600 })
  const personal = new local.electron.BrowserWindow(place)
  const show = local.controller.rememberMainWindow(personal, place)
  assert.equal(personal.isVisible(), false)
  show()
  assert.equal(personal.isMaximized() && personal.isVisible(), true)
  personal.maximized = false
  personal.setBounds({ x: 10, y: 20, width: 1000, height: 700 })
  personal.close()
  assert.deepEqual(local.readSaved().mainWindow, { x: 10, y: 20, width: 1000, height: 700, maximized: false }, 'closing saves the last place without waiting')
  assert.equal(local.readSaved().profile.id, profile.id)

  // トレイで待っているあいだは出さず、開いたときに最大化する
  const waiting = makeHarness(code, { saved: saved({ ...placed, maximized: true }) })
  waiting.controller.start(true)
  await flush()
  assert.equal(waiting.live().isVisible(), false)
  waiting.controller.reveal()
  assert.equal(waiting.live().isMaximized(), true)

  // 外した画面・小さくなった画面では、見える所に収める。端数の丸めだけの違いは覚え直さない
  const laptop = { x: 0, y: 0, width: 1280, height: 672 }
  const moved = await open({ workArea: laptop, saved: saved({ x: 2500, y: -900, width: 1900, height: 1040, maximized: false }) })
  const fitted = boundsOf(moved.window)
  assert.ok(fitted.x >= -8 && fitted.y >= 0 && fitted.x + fitted.width <= 1288 && fitted.y + fitted.height <= 680, JSON.stringify(fitted))
  moved.window.emit('move')
  moved.window.close()
  assert.equal(moved.harness.readSaved().mainWindow.x, 2500, 'the place on the unplugged display stays until the user moves the window')
  const tiny = await open({ workArea: { x: 0, y: 0, width: 780, height: 400 }, saved: saved(undefined) })
  assert.deepEqual(boundsOf(tiny.window), { x: 0, y: 0, width: 780, height: 400 })
  const snapped = await open({ saved: saved({ x: -7, y: 0, width: 974, height: 1087, maximized: false }) })
  assert.deepEqual(boundsOf(snapped.window), { x: -7, y: 0, width: 974, height: 1087 }, 'a window snapped to half of the screen keeps its invisible frame')
  // 拡大率の違う画面で、作った直後の大きさがずれても合わせ直す
  const scaled = makeHarness(code, { saved: saved({ ...placed, maximized: false }) })
  const target = scaled.controller.mainWindowPlacement(defaults)
  const drifting = new scaled.electron.BrowserWindow({ ...target, width: 1000, height: 600 })
  scaled.controller.rememberMainWindow(drifting, target)
  assert.deepEqual(boundsOf(drifting), placed)
  for (const broken of ['x', [], { x: 1 }, { x: null, y: 0, width: 900, height: 700 }, { x: 0, y: 0, width: -5, height: 700 }, { x: 1e300, y: 0, width: 900, height: 700 }]) {
    const { harness, window } = await open({ saved: saved(broken) })
    assert.deepEqual(boundsOf(window), { x: 320, y: 110, width: 1280, height: 860 }, 'invalid values are ignored')
    assert.equal(harness.readSaved().profile.id, profile.id)
  }
  console.log('PASS main window: size, position and maximized state survive restarts, shared with personal mode, kept on screen')
}

const labels = (tray) => tray.menu.map((item) => item.label)
const menuItem = (tray, label) => tray.menu.find((item) => item.label === label)
// Objects created inside the VM have another realm's prototypes, so compare their JSON shape.
const plain = (value) => JSON.parse(JSON.stringify(value))
const commandsOf = (window) => plain(window.webContents.sent.filter((entry) => entry.channel === 'hakobi:command').map((entry) => entry.value))
const signedInState = { userId: 'user-1', taskId: null, taskTitle: '', startTime: null, online: true }

async function signIn(harness, state = {}) {
  harness.controller.start()
  await flush()
  const mainWindow = harness.live()
  await harness.invoke('hakobi:state', mainWindow, { ...signedInState, ...state })
  await flush()
  return mainWindow
}

async function testNativeIntegration(code, profile) {
  const saved = { mode: 'server', profile, preferences: { showTimer: false } }
  const recentTasks = [{ id: 'task-a', title: '設計 & レビュー' }, { id: 'task-b', title: '見積もり' }]

  const mac = makeHarness(code, { platform: 'darwin', saved })
  const macMain = await signIn(mac, { recentTasks, unreadCount: 2 })
  let tray = mac.trays[0]
  assert.ok(labels(tray).includes('計測を開始する'))
  assert.ok(labels(tray).includes('　設計 & レビュー'), 'only Windows menus need the mnemonic escape')
  assert.ok(!labels(tray).includes('計測を停止'))
  assert.ok(labels(tray).includes('通知を見る（未読 2件）'))
  assert.match(tray.tooltip, /未読の通知 2件/)
  const dot = tray.image
  assert.ok(dot, 'unread notifications must mark the tray icon')
  assert.deepEqual(mac.badgeCounts, [2])
  menuItem(tray, '　見積もり').click()
  assert.deepEqual(commandsOf(macMain).at(-1), { type: 'timer-start', todoId: 'task-b' })
  macMain.hide()
  menuItem(tray, '通知を見る（未読 2件）').click()
  await flush()
  assert.equal(macMain.visible, true)
  assert.deepEqual(commandsOf(macMain).at(-1), { type: 'open-notification' })
  const toggle = menuItem(tray, 'デスクトップに通知を表示')
  assert.equal(toggle.type, 'checkbox')
  assert.equal(toggle.checked, true)
  toggle.click()
  assert.equal(mac.readSaved().preferences.showNotifications, false)
  assert.equal(menuItem(mac.trays[0], 'デスクトップに通知を表示').checked, false)
  menuItem(mac.trays[0], 'デスクトップに通知を表示').click()

  await mac.invoke('hakobi:state', macMain, { ...signedInState, taskId: 'task-c', taskTitle: '実装', startTime: new Date().toISOString(), recentTasks, unreadCount: 0 })
  tray = mac.trays[0]
  assert.ok(labels(tray).includes('別のタスクに切り替える'))
  menuItem(tray, '計測を停止').click()
  assert.deepEqual(commandsOf(macMain).at(-1), { type: 'timer-stop' })
  assert.ok(labels(tray).includes('通知を見る'))
  assert.notEqual(tray.image, dot, 'reading every notification must restore the plain tray icon')
  assert.deepEqual(mac.badgeCounts, [2, 0])
  assert.doesNotMatch(tray.tooltip, /未読/)

  for (const invalid of [{ popupsPausedUntil: '15:30' }, { popupsPausedUntil: Infinity }, { recentTasks: 'task-a' }, { recentTasks: [{ id: '', title: 'x' }] }, { recentTasks: [{ id: 'a\nb', title: 'x' }] },
    { recentTasks: [{ id: 'a', title: 1 }] }, { recentTasks: [null] }, { recentTasks: Array.from({ length: 21 }, (_, index) => ({ id: `t${index}`, title: 'x' })) },
    { unreadCount: -1 }, { unreadCount: 1.5 }, { unreadCount: '3' }]) {
    assert.throws(() => mac.invoke('hakobi:state', macMain, { ...signedInState, ...invalid }), /不正/)
  }
  await mac.invoke('hakobi:state', macMain, { ...signedInState, unreadCount: 0,
    recentTasks: Array.from({ length: 7 }, (_, index) => ({ id: `t${index}`, title: `タスク${index}`, extra: 'dropped' })) })
  assert.equal(mac.trays[0].menu.filter((item) => item.label?.startsWith('　')).length, 5, 'a newer Web UI sending more tasks is trimmed, not refused')
  await mac.invoke('hakobi:state', macMain, signedInState)
  assert.ok(['計測を開始する', '通知を見る', 'デスクトップに通知を表示'].every((label) => !labels(mac.trays[0]).includes(label)),
    'an older Web UI without these fields keeps the previous menu')

  const notifier = makeHarness(code, { saved })
  const notifierMain = await signIn(notifier, { recentTasks: [], unreadCount: 1 })
  const valid = { notificationId: 'note-1', title: '進捗に返信がありました', body: '「設計」の進捗に返信がありました（山田）' }
  await notifier.invoke('hakobi:notify', notifierMain, valid)
  assert.equal(notifier.notifications.length, 1)
  const toast = notifier.notifications[0]
  assert.equal(toast.shown, true)
  assert.equal(toast.options.title, valid.title)
  assert.equal(toast.options.body, valid.body)
  assert.equal(toast.options.silent, false)
  assert.equal(notifierMain.flashing, true, 'a visible but unfocused main window draws attention')
  notifierMain.emit('focus')
  assert.equal(notifierMain.flashing, false)
  notifierMain.hide()
  toast.emit('click')
  await flush()
  assert.equal(notifierMain.visible, true, 'clicking a notification opens the main window')
  assert.deepEqual(commandsOf(notifierMain).at(-1), { type: 'open-notification', notificationId: 'note-1' })
  notifierMain.focused = true
  await notifier.invoke('hakobi:notify', notifierMain, { ...valid, notificationId: 'note-2' })
  assert.equal(notifier.notifications.length, 1, 'the in-app bell is enough while the main window has focus')
  notifierMain.focused = false
  for (const invalid of [null, { title: '', body: '' }, { title: ' ', body: 'x' }, { title: 'x'.repeat(201), body: '' }, { title: 'x', body: 1 },
    { title: 'x', body: 'y'.repeat(1001) }, { title: 'x', body: 'y', notificationId: 'a\nb' }, { title: 'x', body: 'y', notificationId: '' }]) {
    assert.throws(() => notifier.invoke('hakobi:notify', notifierMain, invalid), /不正/)
  }
  await notifier.invoke('hakobi:timer', notifierMain)
  await flush()
  const notifierTimer = notifier.live('#hakobi-timer')
  await notifier.invoke('hakobi:notify', notifierTimer, valid)
  await notifier.invoke('hakobi:error', notifierTimer, '別の画面からのエラー')
  assert.equal(notifier.notifications.length, 1, 'only the main window publishes notifications')
  assert.equal(notifier.dialogs.length, 0)
  await notifier.invoke('hakobi:error', notifierMain, '計測を開始できませんでした。保留中のタスクです')
  assert.equal(notifier.dialogs.at(-1).message, '計測を開始できませんでした。保留中のタスクです')
  assert.throws(() => notifier.invoke('hakobi:error', notifierMain, ''), /不正/)
  assert.throws(() => notifier.invoke('hakobi:error', notifierMain, 'x'.repeat(501)), /不正/)
  await notifier.invoke('hakobi:preferences', notifierMain, { showNotifications: false })
  await notifier.invoke('hakobi:notify', notifierMain, { ...valid, notificationId: 'note-3' })
  assert.equal(notifier.notifications.length, 1, 'the PC setting turns OS notifications off')
  await notifier.invoke('hakobi:preferences', notifierMain, { showNotifications: true })
  notifier.notificationsSupported = false
  await notifier.invoke('hakobi:notify', notifierMain, { ...valid, notificationId: 'note-4' })
  assert.equal(notifier.notifications.length, 1)
  notifier.notificationsSupported = true
  await notifier.invoke('hakobi:preferences', notifierMain, { notificationSound: false })
  await notifier.invoke('hakobi:notify', notifierMain, { ...valid, notificationId: 'note-5' })
  assert.equal(notifier.notifications.at(-1).options.silent, true, 'the PC setting mutes OS notifications')
  assert.equal(notifier.notifications.length, 2)
  notifier.controller.showConnectionSettings()
  await notifier.invoke('hakobi-launcher:connect', notifier.live('#hakobi-launcher'), { name: '営業チーム', url: 'http://team.local:4578' })
  await flush()
  const nextGroupMain = notifier.live()
  toast.emit('click')
  await flush()
  assert.ok(!commandsOf(nextGroupMain).some((command) => command.type === 'open-notification'), 'a previous group notification must not open an ID on the new server')
  await notifier.invoke('hakobi:notify', nextGroupMain, valid)
  assert.equal(notifier.notifications.length, 2, 'notifications wait for the new group sign-in')

  const burst = makeHarness(code, { saved })
  const burstMain = await signIn(burst, { unreadCount: 0 })
  for (let index = 0; index < 8; index++) await burst.invoke('hakobi:notify', burstMain, { ...valid, notificationId: `burst-${index}` })
  assert.equal(burst.notifications.length, 5, 'a misbehaving page cannot flood the desktop')

  const win = makeHarness(code, { platform: 'win32', saved })
  const winMain = await signIn(win, { recentTasks, unreadCount: 3 })
  // タスクバーのアイコンの右クリック（ジャンプリスト）は、トレイのメニューと同じ操作を出す
  const jumpTasks = () => plain(win.jumpLists.at(-1)).find((category) => category.type === 'tasks').items
  const jumpTimer = () => plain(win.jumpLists.at(-1)).find((category) => category.name === '計測')?.items ?? []
  assert.deepEqual(jumpTasks().map((item) => item.args), ['--hakobi-action=main', '--hakobi-action=notifications', '--hakobi-action=quick-add',
    '--hakobi-action=progress', '--hakobi-action=timer', '--hakobi-action=connection', '--hakobi-action=quit'])
  assert.ok(jumpTasks().every((item) => item.program === 'C:\\Program Files\\HAKOBI\\HAKOBI.exe' && item.title && item.description))
  assert.equal(jumpTasks()[1].title, '通知を見る（未読 3件）')
  assert.deepEqual(jumpTimer().map((item) => item.args), ['--hakobi-action=timer-start --hakobi-task=task-a', '--hakobi-action=timer-start --hakobi-task=task-b'])
  assert.equal(jumpTimer()[0].title, '計測開始: 設計 & レビュー')
  const jumpListCount = win.jumpLists.length
  await win.invoke('hakobi:state', winMain, { ...signedInState, recentTasks, unreadCount: 3 })
  assert.equal(win.jumpLists.length, jumpListCount, 'an unchanged jump list is not rebuilt')
  assert.equal(winMain.overlay.description, '未読の通知 3件')
  assert.ok(winMain.overlay.image)
  assert.deepEqual(win.badgeCounts, [], 'Windows uses the taskbar overlay instead of a dock badge')
  assert.ok(labels(win.trays[0]).includes('　設計 && レビュー'), 'Windows menus must not turn & into a mnemonic')
  assert.deepEqual(plain(winMain.thumbar.map((button) => button.tooltip)), ['「設計 & レビュー」の計測を開始', '進捗をすぐ書く', 'タスクを追加'])
  winMain.thumbar[0].click()
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'timer-start', todoId: 'task-a' })
  winMain.thumbar[2].click()
  await flush()
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'quick-add' })
  winMain.thumbar[1].click()
  await flush()
  const winProgress = win.live('#hakobi-progress?write=progress')
  assert.ok(winProgress)
  assert.equal(winProgress.overlay.description, '未読の通知 3件', 'a newly shown window gets the current badge')
  await win.invoke('hakobi:state', winMain, { ...signedInState, taskId: 'task-c', taskTitle: '実装', startTime: new Date().toISOString(), recentTasks, unreadCount: 12 })
  assert.equal(winMain.thumbar[0].tooltip, '計測を停止')
  assert.deepEqual(jumpTimer().map((item) => item.title), ['計測を停止（実装）', '切り替え: 設計 & レビュー', '切り替え: 見積もり'])
  win.controller.runLaunchAction('timer-stop')
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'timer-stop' }, 'the jump list stops the timer')
  win.controller.runLaunchAction({ action: 'timer-start', todoId: 'task-b' })
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'timer-start', todoId: 'task-b' }, 'the jump list switches to a recent task')
  win.controller.runLaunchAction('notifications')
  await flush()
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'open-notification' })
  win.controller.runLaunchAction('connection')
  await flush()
  assert.ok(win.live('#hakobi-launcher'), 'the jump list opens the connection settings')
  const quitsBefore = win.quits
  win.controller.runLaunchAction('quit')
  assert.equal(win.quits, quitsBefore + 1, 'the jump list quits HAKOBI like the tray menu')
  winMain.thumbar[0].click()
  assert.deepEqual(commandsOf(winMain).at(-1), { type: 'timer-stop' })
  assert.equal(winProgress.overlay.description, '未読の通知 12件')
  await win.invoke('hakobi:preferences', winMain, { hideTaskTitle: true })
  await win.invoke('hakobi:state', winMain, { ...signedInState, recentTasks, unreadCount: 12 })
  assert.equal(winMain.thumbar[0].tooltip, '直前のタスクで計測を開始', 'the taskbar tooltip respects the hidden task title setting')
  await win.invoke('hakobi:state', winMain, { ...signedInState, taskId: 'task-c', taskTitle: '実装', startTime: new Date().toISOString(), recentTasks, unreadCount: 12 })
  assert.equal(jumpTimer()[0].title, '計測を停止（作業中）', 'the running task title stays hidden in the jump list')
  // ユーザーが消した項目は出し直さない（出し直すと Windows が「計測」の欄ごと出さなくなる）
  win.removedJumpItems.push({ type: 'task', args: '--hakobi-action=timer-start --hakobi-task=task-a', title: '切り替え: 設計 & レビュー' })
  await win.invoke('hakobi:state', winMain, { ...signedInState, recentTasks, unreadCount: 12 })
  assert.deepEqual(jumpTimer().map((item) => item.args), ['--hakobi-action=timer-start --hakobi-task=task-b'], 'a shortcut the user removed is not re-added')
  win.removedJumpItems.length = 0
  await win.invoke('hakobi:state', winMain, { ...signedInState, taskId: 'task-c', taskTitle: '実装', startTime: new Date().toISOString(), recentTasks, unreadCount: 12 })
  assert.deepEqual(jumpTimer().map((item) => item.args), ['--hakobi-action=timer-stop', '--hakobi-action=timer-start --hakobi-task=task-b'], 'a removed shortcut stays removed for this run')
  await win.invoke('hakobi:state', winMain, { ...signedInState, recentTasks, unreadCount: 12 })
  await win.invoke('hakobi:state', winMain, { ...signedInState, recentTasks: [], unreadCount: 0 })
  assert.deepEqual(plain(winMain.thumbar[0].flags), ['disabled'])
  assert.deepEqual(plain(winMain.overlay), { image: null, description: '' })
  await win.invoke('hakobi:state', winMain, signedInState)
  assert.deepEqual(plain(winMain.thumbar), [], 'an older Web UI cannot run taskbar timer commands')

  const launching = makeHarness(code, { platform: 'win32', saved })
  launching.controller.start()
  launching.controller.runLaunchAction('progress')
  await flush()
  const launchMain = launching.live()
  const launchedProgress = () => launching.windows.find((window) => !window.destroyed && window.webContents.mainFrame.url.includes('#hakobi-progress'))
  assert.equal(launchedProgress(), undefined, 'the action waits for sign-in')
  await launching.invoke('hakobi:state', launchMain, signedInState)
  await flush()
  assert.ok(launchedProgress(), 'a jump list action that started the app runs after sign-in')
  launchedProgress().destroy()
  await launching.invoke('hakobi:state', launchMain, { ...signedInState, online: false })
  assert.equal(launchedProgress(), undefined, 'a launch action runs once')
  launching.controller.runLaunchAction('quick-add')
  await flush()
  assert.deepEqual(commandsOf(launchMain).at(-1), { type: 'quick-add' })
  launching.controller.runLaunchAction('timer')
  await flush()
  assert.ok(launching.live('#hakobi-timer'))
  assert.equal(launching.readSaved().preferences.showTimer, true)

  const personal = makeHarness(code, { platform: 'win32', legacy: true })
  personal.controller.start()
  assert.deepEqual(plain(personal.jumpLists), [null], 'personal mode clears the team jump list')
  personal.controller.runLaunchAction('quick-add')
  assert.equal(personal.localReveals, 1)

  const { parseLaunchAction, badgeLabel, badgePixels, glyphPixels } = win.api
  assert.equal(parseLaunchAction(['C:\\HAKOBI\\HAKOBI.exe', '--hakobi-action=quick-add']), 'quick-add')
  const { parseLaunchRequest } = win.api
  assert.deepEqual(plain(parseLaunchRequest(['--hakobi-action=timer-start', '--hakobi-task=task-1a2b'])), { action: 'timer-start', todoId: 'task-1a2b' })
  assert.equal(parseLaunchRequest(['--hakobi-action=timer-start']), null, 'starting a timer needs a task')
  assert.equal(parseLaunchRequest(['--hakobi-action=timer-start', '--hakobi-task=../../etc']), null, 'a task id must be a plain id')
  assert.deepEqual(plain(parseLaunchRequest(['--hakobi-action=quit'])), { action: 'quit' })
  for (const argv of [['--hakobi-action=toString'], ['--hakobi-action=__proto__'], ['--hakobi-action=delete-all'], ['--hakobi-action'], []]) {
    assert.equal(parseLaunchAction(argv), null, `unexpected action accepted: ${argv}`)
  }
  assert.deepEqual([1, 9, 10, 250].map(badgeLabel), ['1', '9', '9+', '9+'])
  const pixel = (rgba, x, y) => Array.from(rgba.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4))
  assert.deepEqual(pixel(badgePixels(1), 16, 16), [255, 255, 255, 255], 'the digit is drawn in white')
  assert.deepEqual(pixel(badgePixels(1), 11, 16), [220, 38, 38, 255], 'around the digit is the red badge')
  assert.equal(pixel(badgePixels(1), 0, 0)[3], 0)
  assert.notDeepEqual(badgePixels(3), badgePixels(4))
  for (const glyph of ['start', 'stop', 'progress', 'add']) assert.equal(pixel(glyphPixels(glyph), 0, 0)[3], 0, `${glyph} needs transparent corners`)
  assert.deepEqual(pixel(glyphPixels('stop'), 16, 16), [255, 255, 255, 255])
  console.log('PASS native integration: tray timer switching, unread badge, OS notifications, taskbar buttons, jump list and launch actions')
}

// The tray and the jump list open either side of the quick-write window, and the tray pauses OS notifications.
async function testQuickWrites(code, profile) {
  const harness = makeHarness(code, { platform: 'win32', saved: { mode: 'server', profile, preferences: { showTimer: false } } })
  const state = { taskId: 'task-1', taskTitle: '設計', startTime: new Date().toISOString(), recentTasks: [], unreadCount: 0, features: ['away', 'pause-popups', 'tweet'] }
  const mainWindow = await signIn(harness, state)
  const tray = harness.trays[0]
  const quick = () => harness.windows.find((window) => !window.destroyed && window.webContents.mainFrame.url.includes('#hakobi-progress'))
  const target = () => { const { type, ...rest } = commandsOf(quick()).filter((command) => command.type === 'progress-target').at(-1); return rest }
  menuItem(tray, 'つぶやく').click()
  await flush()
  assert.equal(new URL(quick().webContents.mainFrame.url).hash, '#hakobi-progress?write=tweet')
  harness.shortcuts.get('CommandOrControl+Alt+P')()
  assert.deepEqual(target(), { todoId: 'task-1' }, 'the shortcut leaves the choice of side to the window')
  menuItem(tray, '進捗をすぐ書く').click()
  assert.deepEqual(target(), { todoId: 'task-1', write: 'progress' })
  harness.controller.runLaunchAction('tweet')
  assert.deepEqual(target(), { write: 'tweet' })
  await harness.invoke('hakobi:progress', mainWindow, 'task-9')
  assert.deepEqual(target(), { todoId: 'task-9', write: 'progress' }, 'the timer opens the progress side of its task')
  const jumpArgs = () => plain(harness.jumpLists.at(-1)).find((category) => category.type === 'tasks').items.map((item) => item.args)
  assert.ok(jumpArgs().includes('--hakobi-action=tweet'))
  assert.deepEqual(plain(harness.api.parseLaunchRequest(['--hakobi-action=tweet'])), { action: 'tweet' })

  const before = Date.now()
  menuItem(tray, 'ポップアップを1時間止める').click()
  const pause = commandsOf(mainWindow).at(-1)
  assert.equal(pause.type, 'pause-popups')
  assert.ok(pause.until >= before + 3600000 && pause.until <= Date.now() + 3600000)
  await harness.invoke('hakobi:state', mainWindow, { ...signedInState, ...state, popupsPausedUntil: new Date(2026, 11, 25, 15, 5).getTime() })
  menuItem(tray, 'ポップアップを再開する（15:05まで停止中）').click()
  assert.deepEqual(commandsOf(mainWindow).at(-1), { type: 'pause-popups', until: null })
  await harness.invoke('hakobi:state', mainWindow, { ...signedInState, ...state, popupsPausedUntil: null })
  assert.ok(labels(tray).includes('ポップアップを1時間止める'), 'the menu follows the end of the pause')
  await harness.invoke('hakobi:preferences', mainWindow, { showNotifications: false })
  assert.ok(!labels(tray).some((label) => label?.startsWith('ポップアップ')), 'there is nothing to pause while OS notifications are off')
  await harness.invoke('hakobi:preferences', mainWindow, { showNotifications: true })
  await harness.invoke('hakobi:state', mainWindow, { ...signedInState, ...state, features: ['away'] })
  assert.ok(!labels(tray).some((label) => label === 'つぶやく' || label?.startsWith('ポップアップ')), 'an older Web UI cannot do either')
  assert.ok(!jumpArgs().includes('--hakobi-action=tweet'))
  console.log('PASS quick writes: both sides from the tray, the jump list, the timer and the shortcut; pause and resume of OS notifications')
}

// Starting with Windows: no window appears until the user opens one, and the connection is retried from the tray.
async function testLoginStart(code, profile) {
  const saved = { mode: 'server', profile, preferences: { showTimer: true } }
  const start = async (options) => {
    const harness = makeHarness(code, { platform: 'win32', saved, ...options })
    harness.controller.start(true)
    await flush()
    return harness
  }
  const ready = { ok: true, desktopProtocol: 1, webReady: true }
  const signedOut = { userId: null, taskId: null, taskTitle: '', startTime: null, online: false }

  const quiet = await start()
  assert.deepEqual(quiet.windows.map((window) => window.visible), [false], 'only the main window is loaded, without appearing')
  await quiet.invoke('hakobi:state', quiet.live(), { ...signedInState, unreadCount: 0, recentTasks: [] })
  await flush()
  assert.equal(quiet.live().visible, false)
  assert.equal(quiet.live('#hakobi-timer').visible, true, 'the timer window has its own setting')
  assert.ok(labels(quiet.trays[0]).includes('タイマー停止中'))
  quiet.trays[0].emit('click')
  assert.equal(quiet.live().visible, true)
  quiet.live().webContents.emit('render-process-gone')
  await flush()
  assert.equal(quiet.live('#hakobi-launcher').visible, true, 'after the user has opened HAKOBI, a failure is shown as usual')

  // The usual morning after turning the PC off with the timer running: only the question appears.
  const now = Date.now()
  const lastInput = now - 14 * 3600000
  const morning = makeHarness(code, { platform: 'win32', clock: () => now, saved: { ...saved, preferences: { showTimer: false } } })
  fs.writeFileSync(path.join(morning.userData, 'hakobi-activity.json'), JSON.stringify({ userId: 'user-1', lastInput }))
  morning.controller.start(true)
  await flush()
  await morning.invoke('hakobi:state', morning.live(), { ...signedInState, taskId: 'task-1', taskTitle: '設計',
    startTime: new Date(lastInput - 3600000).toISOString(), features: ['away'] })
  morning.fireInterval(15000)
  await flush()
  assert.equal(morning.live().visible, false)
  assert.equal(morning.live('#hakobi-timer').visible, true)
  assert.equal(plain(morning.invoke('hakobi:context', morning.live('#hakobi-timer'))).away.from, lastInput)

  const waiting = await start({ health: new Error('net::ERR_INTERNET_DISCONNECTED') })
  assert.equal(waiting.windows.length, 0)
  assert.match(waiting.trays[0].tooltip, /サーバーにつながるのを待っています$/)
  assert.ok(!labels(waiting.trays[0]).includes('追加機能にはサーバーの更新が必要です'))
  waiting.fireTimeout(60000)
  await flush()
  assert.equal(waiting.requests.length, 2)
  waiting.response = ready
  waiting.failLoad = true
  waiting.fireTimeout(60000)
  await flush()
  assert.equal(waiting.windows.filter((window) => !window.destroyed).length, 0, 'a page that cannot be loaded is retried, too')
  waiting.failLoad = false
  waiting.fireTimeout(60000)
  await flush()
  assert.equal(waiting.live().visible, false)
  assert.equal(waiting.trays.length, 1)
  await waiting.invoke('hakobi:state', waiting.live(), signedOut)
  assert.equal(waiting.live().visible, true, 'an expired sign-in shows the login page, because nothing arrives without it')

  const opened = await start({ health: new Error('net::ERR_CONNECTION_REFUSED') })
  opened.trays[0].emit('click')
  await flush()
  const launcher = opened.live('#hakobi-launcher')
  assert.equal(launcher.visible, true)
  assert.equal(opened.requests.length, 2, 'opening the tray tries again at once')
  assert.match(opened.invoke('hakobi-launcher:state', launcher).message, /サーバーに接続できません/)
  opened.fireTimeout(60000)
  await flush()
  assert.equal(opened.requests.length, 2, 'the open connection screen leaves retrying to the user')
  launcher.close()
  await flush()
  assert.equal(opened.quits, 0, 'closing the connection screen goes back to waiting')
  opened.response = ready
  opened.fireTimeout(60000)
  await flush()
  assert.equal(opened.live().visible, false)
  opened.controller.reveal()
  assert.equal(opened.live().visible, true)

  const manual = makeHarness(code, { platform: 'win32', saved, health: new Error('offline') })
  manual.controller.start()
  await flush()
  manual.live('#hakobi-launcher').close()
  assert.equal(manual.quits, 1, 'a normal start still ends with its connection screen')
  assert.equal(manual.trays.length, 0)
  const personal = makeHarness(code, { platform: 'win32', legacy: true })
  personal.controller.start(true)
  assert.equal(personal.localStarts, 1)

  // Choosing the personal mode while waiting: no team tray stays behind, and the setting it cannot show is turned off.
  const switched = await start({ health: new Error('offline'), argv: ['HAKOBI.exe', '--hakobi-login', '--hakobi-action=timer-stop', '--other'] })
  switched.loginItem = true
  switched.trays[0].emit('click')
  await flush()
  await switched.invoke('hakobi-launcher:local', switched.live('#hakobi-launcher'))
  assert.equal(switched.loginItem, false)
  assert.equal(switched.relaunches, 1)
  assert.equal(switched.localStarts, 0)
  assert.deepEqual(plain(switched.relaunchArgs), ['--other'], 'the next start shows its window and repeats no jump list action')
  const blocked = await start({ health: new Error('offline') })
  Object.assign(blocked, { loginItem: true, loginItemBlocked: true })
  blocked.trays[0].emit('click')
  await flush()
  await blocked.invoke('hakobi-launcher:local', blocked.live('#hakobi-launcher'))
  assert.equal(blocked.relaunches, 1, 'a setting that cannot be changed does not stop the switch')

  // Windows keeps the setting, and Task Manager can change it too.
  const settings = makeHarness(code, { platform: 'win32', saved })
  const mainWindow = await signIn(settings)
  const current = () => plain(settings.invoke('hakobi:context', mainWindow)).preferences.launchAtLogin
  assert.equal(current(), false)
  assert.equal(plain(await settings.invoke('hakobi:preferences', mainWindow, { launchAtLogin: true })).launchAtLogin, true)
  // Without the quotes, Electron reads "C:\\Program" and takes any other app in that folder for HAKOBI.
  const entry = { path: '"C:\\Program Files\\HAKOBI\\HAKOBI.exe"', args: ['--hakobi-login'] }
  assert.deepEqual(plain(settings.loginItemCalls), [{ openAtLogin: true, ...entry }])
  assert.deepEqual(plain(settings.loginItemQuery), entry)
  assert.equal(commandsOf(mainWindow).at(-1).preferences.launchAtLogin, true)
  await settings.invoke('hakobi:preferences', mainWindow, { alwaysOnTop: false })
  assert.equal(settings.loginItemCalls.length, 1)
  assert.equal('launchAtLogin' in settings.readSaved().preferences, false)
  settings.loginItem = false
  assert.equal(current(), false)
  settings.loginItemBlocked = true
  assert.throws(() => settings.invoke('hakobi:preferences', mainWindow, { launchAtLogin: true }), /スタートアップ/)
  assert.throws(() => settings.invoke('hakobi:preferences', mainWindow, { launchAtLogin: 'yes' }), /不正/)
  const mac = makeHarness(code, { platform: 'darwin', saved })
  const macMain = await signIn(mac)
  assert.equal(plain(mac.invoke('hakobi:context', macMain)).preferences.launchAtLogin, undefined)
  assert.throws(() => mac.invoke('hakobi:preferences', macMain, { launchAtLogin: true }), /変えられません/)
  assert.deepEqual(mac.loginItemCalls, [])
  console.log('PASS login start: hidden windows, retries from the tray, expired sign-in, connection screen, and the Windows setting')
}

// Time without input while the timer runs: asked once the user is back, in the timer window only.
async function testAway(code, profile) {
  const minute = 60000
  let now = Date.parse('2026-12-24T04:00:00.000Z')
  const saved = (preferences) => ({ mode: 'server', profile, preferences })
  const running = (extra) => ({ taskId: 'task-1', taskTitle: '設計', startTime: new Date(now).toISOString(), features: ['away'], ...extra })
  const open = async (preferences, state, options) => {
    const harness = makeHarness(code, { clock: () => now, saved: saved(preferences), ...options })
    const mainWindow = await signIn(harness, state)
    const publish = async (value) => { await harness.invoke('hakobi:state', mainWindow, { ...signedInState, ...value }); await flush() }
    // The user works until now, leaves for the given minutes, and comes back.
    const leave = async (minutes) => {
      harness.idleSeconds = 0
      harness.fireInterval(15000)
      now += minutes * minute
      harness.idleSeconds = minutes * 60
      harness.fireInterval(15000)
      assert.equal(harness.asked(), harness.askedBefore, 'nothing is asked while nobody is at the PC')
      now += 20000
      harness.idleSeconds = 5
      harness.fireInterval(15000)
      await flush()
    }
    // The app checks every 15 seconds; ten-minute steps are enough to see that the user is at the PC.
    const work = (minutes) => { for (let done = 0; done < minutes; done += 10) { now += 10 * minute; harness.fireInterval(15000) } }
    harness.asked = () => harness.live('#hakobi-timer') && commandsOf(harness.live('#hakobi-timer')).filter((command) => command.type === 'away').length
    const remember = async (minutes) => { harness.askedBefore = harness.asked(); await leave(minutes) }
    return { harness, mainWindow, publish, work, leave: remember }
  }

  const awayOf = (harness, window = harness.live('#hakobi-timer')) => plain(harness.invoke('hakobi:context', window)).away

  const started = now
  const first = await open({ showTimer: false }, running())
  assert.equal(first.harness.live('#hakobi-timer'), undefined)
  first.work(30)
  await first.leave(10)
  assert.equal(first.harness.live('#hakobi-timer'), undefined, 'a short break is not asked about')
  const leftAt = now
  await first.leave(40)
  let timer = first.harness.live('#hakobi-timer')
  assert.ok(timer?.visible, 'the question opens the timer window even when the timer is normally hidden')
  assert.equal(timer.focused, undefined, 'the question must not take the keyboard from the window in use')
  assert.equal(timer.raised, 1)
  const question = plain(first.harness.invoke('hakobi:context', timer)).away
  assert.deepEqual(question, { from: leftAt, to: leftAt + 40 * minute + 15000, more: false })
  await first.harness.invoke('hakobi:preferences', first.mainWindow, { alwaysOnTop: false })
  assert.equal(timer.visible, true, 'changing another preference must not hide an open question')
  // Reloading the main window publishes no timer until it has loaded.
  await first.publish(running({ taskId: null, startTime: null }))
  assert.equal(plain(first.harness.invoke('hakobi:context', timer)).away, null)
  await first.publish(running({ startTime: new Date(started).toISOString() }))
  assert.deepEqual(plain(first.harness.invoke('hakobi:context', timer)).away, question, 'the question comes back with the same timer')
  assert.equal(timer.visible, true)
  assert.throws(() => first.harness.invoke('hakobi:answer-away', first.mainWindow, question.from), /不正/)
  assert.throws(() => first.harness.invoke('hakobi:answer-away', timer, 'x'), /不正/)
  await first.harness.invoke('hakobi:answer-away', timer, question.from)
  assert.deepEqual(commandsOf(timer).at(-1), { type: 'away', away: null })
  assert.equal(timer.visible, false, 'the timer window goes back to hidden after the answer')
  assert.equal(plain(first.harness.invoke('hakobi:context', timer)).away, null)

  // Two breaks without an answer are asked about one at a time.
  timer.minimize()
  await first.leave(20)
  assert.equal(timer.visible, true, 'the question also brings back a minimized timer')
  assert.equal(timer.focused, undefined, 'bringing it back must not take the keyboard either')
  const queued = awayOf(first.harness)
  assert.equal(queued.more, false)
  first.harness.idleSeconds = 0
  first.harness.fireInterval(15000)
  now += 25 * minute
  first.harness.idleSeconds = 5
  assert.deepEqual(awayOf(first.harness), { ...queued, more: true }, 'a break is found when the window asks, without waiting for the next check')
  assert.deepEqual(commandsOf(timer).at(-1), { type: 'away', away: { ...queued, more: true } }, 'the window learns that stopping has to wait')
  await first.harness.invoke('hakobi:answer-away', timer, queued.from)
  const second = commandsOf(timer).at(-1).away
  assert.ok(second.from >= queued.to, 'the later break follows the answered one')
  assert.equal(second.more, false)
  assert.equal(timer.visible, true)
  // Taking the first break out restarts the timer at its end, which keeps the later question valid.
  await first.publish(running({ startTime: new Date(second.from).toISOString() }))
  assert.equal(plain(first.harness.invoke('hakobi:context', timer)).away.from, second.from)
  await first.publish(running({ taskId: 'task-2', startTime: new Date(now).toISOString() }))
  assert.equal(plain(first.harness.invoke('hakobi:context', timer)).away, null, 'switching the task withdraws the question')
  assert.equal(timer.visible, false)

  // A timer started elsewhere during the break was not running when the user left.
  await first.publish(running({ taskId: null, startTime: null }))
  const beforeRemoteStart = commandsOf(timer).length
  now += 60 * minute
  await first.publish(running({ startTime: new Date(now).toISOString() }))
  now += 10 * minute
  first.harness.idleSeconds = 0
  first.harness.fireInterval(15000)
  assert.equal(commandsOf(timer).slice(beforeRemoteStart).some((command) => command.type === 'away'), false)

  // Reloading the main window (after a server update) also renews a timer window left open.
  first.mainWindow.webContents.emit('did-finish-load')
  assert.equal(timer.webContents.reloads, 1)

  // A question found while the timer window is still loading must not show an empty window.
  const loading = await open({ showTimer: false }, running())
  loading.harness.deferRemoteLoad = true
  await loading.leave(30)
  const loadingTimer = loading.harness.live('#hakobi-timer')
  assert.equal(loadingTimer.visible, false)
  loading.mainWindow.webContents.emit('did-finish-load')
  assert.equal(loadingTimer.webContents.reloads, undefined, 'a timer window that is loading is already new')
  loading.harness.deferredLoads.get(loadingTimer).finish()
  assert.equal(loadingTimer.visible, true)
  assert.equal(loadingTimer.raised, 1)

  // A timer window that could not load is rebuilt, and still shows the question.
  const broken = await open({ showTimer: false }, running())
  broken.harness.failLoad = (url) => url.includes('#hakobi-timer')
  await broken.leave(30)
  assert.equal(broken.harness.live('#hakobi-timer').visible, false)
  broken.harness.failLoad = false
  await broken.leave(20)
  await flush()
  assert.equal(broken.harness.live('#hakobi-timer').visible, true)
  assert.equal(awayOf(broken.harness).more, true)

  // Work done while signed out is not a break. A break taken while signed out still is.
  const resigned = await open({ showTimer: true }, running())
  const kept = running()
  resigned.harness.fireInterval(15000)
  const signOut = () => resigned.publish({ userId: null, taskId: null, taskTitle: '', startTime: null, online: false, features: undefined })
  await signOut()
  resigned.harness.idleSeconds = 5
  for (let i = 0; i < 6; i++) { now += 10 * minute; resigned.harness.fireInterval(15000) }
  await resigned.publish(kept)
  resigned.harness.fireInterval(15000)
  const askedNow = () => plain(resigned.harness.invoke('hakobi:context', resigned.harness.live('#hakobi-timer'))).away
  assert.equal(askedNow(), null, 'using the PC while signed out is not time without input')
  await signOut()
  const signedOutAt = now - 5000
  now += 45 * minute
  resigned.harness.fireInterval(15000)
  await resigned.publish(kept)
  assert.deepEqual(askedNow(), { from: signedOutAt, to: now - 5000, more: false })
  await signOut()
  await resigned.publish({ ...kept, userId: 'user-2' })
  resigned.harness.fireInterval(15000)
  assert.equal(askedNow(), null, 'the next person is not asked about a break of the previous one')

  // Hiding the window counts as an answer; the clock difference to the server is taken into account.
  const shown = await open({ showTimer: true }, running({ startTime: new Date(now + 300000).toISOString(), clockOffsetMs: 300000 }))
  timer = shown.harness.live('#hakobi-timer')
  await shown.publish(running({ startTime: new Date(now + 300000).toISOString(), clockOffsetMs: 300000, online: false }))
  await shown.leave(30)
  assert.equal(shown.harness.asked(), 0, 'the answer is saved on the server, so the question waits for the connection')
  await shown.publish(running({ startTime: new Date(now + 300000 - 30 * minute - 20000).toISOString(), clockOffsetMs: 300000, online: true }))
  assert.equal(shown.harness.asked(), 1)
  await shown.harness.invoke('hakobi:hide', timer)
  assert.equal(shown.harness.readSaved().preferences.showTimer, false)
  assert.deepEqual(commandsOf(timer).filter((command) => command.type === 'away').at(-1), { type: 'away', away: null })
  await shown.harness.invoke('hakobi:timer', shown.mainWindow)
  assert.equal(plain(shown.harness.invoke('hakobi:context', timer)).away, null, 'a dismissed question does not come back')
  // Asking for the timer raises it even without "always on top"; other settings leave the stacking order alone.
  const raised = timer.raised
  await shown.harness.invoke('hakobi:preferences', shown.mainWindow, { hideTaskTitle: true })
  assert.equal(timer.raised, raised)
  await shown.harness.invoke('hakobi:timer', shown.mainWindow)
  assert.equal(timer.raised, raised + 1)
  // Hiding answers only the question on screen, and nothing that has not been asked yet.
  await shown.leave(20)
  await shown.leave(25)
  const hidden = awayOf(shown.harness)
  await shown.harness.invoke('hakobi:hide', timer)
  const following = awayOf(shown.harness)
  assert.ok(following.from >= hidden.to)
  assert.equal(timer.visible, true)
  await shown.harness.invoke('hakobi:hide', timer)
  assert.equal(awayOf(shown.harness), null)
  assert.equal(timer.visible, false)
  await shown.harness.invoke('hakobi:timer', shown.mainWindow)
  const connection = (online) => shown.publish(running({ startTime: new Date(started + 300000).toISOString(), clockOffsetMs: 300000, online }))
  await connection(false)
  await shown.leave(30)
  assert.equal(awayOf(shown.harness), null)
  await shown.harness.invoke('hakobi:hide', timer)
  await connection(true)
  assert.ok(awayOf(shown.harness), 'a break found while offline is asked about once connected, even if the timer was hidden before that')
  assert.equal(timer.visible, true)

  // Forgotten overnight: the PC was shut down, and the next start continues from the last input saved on disk.
  const evening = await open({ showTimer: true }, running())
  evening.harness.fireInterval(15000)
  const lastInput = now
  now += 14 * 60 * minute
  const morning = makeHarness(code, { clock: () => now, userData: evening.harness.userData })
  await signIn(morning, running({ startTime: new Date(lastInput - minute).toISOString() }))
  morning.fireInterval(15000)
  await flush()
  assert.deepEqual(plain(morning.invoke('hakobi:context', morning.live('#hakobi-timer'))).away, { from: lastInput, to: now, closed: true, more: false },
    'the app cannot tell whether the PC was used while it was not running')
  const activityFile = path.join(evening.harness.userData, 'hakobi-activity.json')
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(activityFile, 'utf8'))).sort(), ['lastInput', 'userId'], 'only the last input time is kept')
  await morning.invoke('hakobi:preferences', morning.live(), { idleMinutes: 0 })
  assert.equal(plain(morning.invoke('hakobi:context', morning.live('#hakobi-timer'))).away, null)
  assert.equal(fs.existsSync(activityFile), false, 'turning the question off also removes the saved time')
  now += 60 * minute
  morning.fireInterval(15000)
  assert.equal(fs.existsSync(activityFile), false)
  await morning.invoke('hakobi:preferences', morning.live(), { idleMinutes: 30 })
  morning.fireInterval(15000)
  assert.equal(plain(morning.invoke('hakobi:context', morning.live('#hakobi-timer'))).away, null, 'time before turning it on is not asked about')
  for (const invalid of [-1, 1.5, 241, '15', null]) assert.throws(() => morning.invoke('hakobi:preferences', morning.live(), { idleMinutes: invalid }), /不正/)

  // Switching the task right before turning the PC off: the saved time must not stay before the start of the new timer.
  const switched = await open({ showTimer: true }, running())
  switched.harness.fireInterval(15000)
  now += 20000
  await switched.publish(running({ taskId: 'task-2' }))
  now += 15000
  switched.harness.idleSeconds = 5
  switched.harness.fireInterval(15000)
  const switchedActivity = path.join(switched.harness.userData, 'hakobi-activity.json')
  const lastTouch = now - 5000
  assert.equal(JSON.parse(fs.readFileSync(switchedActivity, 'utf8')).lastInput, lastTouch)

  // The server is unreachable at the next start. The time without the app ends at that start, not when the connection comes back.
  now += 12 * 60 * minute
  const unplugged = makeHarness(code, { clock: () => now, userData: switched.harness.userData, health: new Error('offline') })
  unplugged.controller.start()
  await flush()
  const launchedAt = now
  for (let i = 0; i < 9; i++) { now += 10 * minute; unplugged.fireInterval(15000) }
  unplugged.response = { ok: true, desktopProtocol: 2, webReady: true }
  await unplugged.invoke('hakobi-launcher:retry', unplugged.live('#hakobi-launcher'))
  await flush()
  await unplugged.invoke('hakobi:state', unplugged.live(), { ...signedInState, ...running({ taskId: 'task-2', startTime: new Date(lastTouch - 10000).toISOString() }) })
  await flush()
  unplugged.fireInterval(15000)
  await flush()
  assert.deepEqual(awayOf(unplugged), { from: lastTouch, to: launchedAt, closed: true, more: false })

  // An older Web UI cannot show the question, so nothing is asked or saved.
  const olderWeb = await open({ showTimer: true }, running({ features: undefined, startTime: new Date(started).toISOString() }))
  await olderWeb.leave(50)
  assert.equal(olderWeb.harness.asked(), 0)
  assert.equal(fs.existsSync(path.join(olderWeb.harness.userData, 'hakobi-activity.json')), false)
  assert.throws(() => olderWeb.harness.invoke('hakobi:state', olderWeb.mainWindow, { ...signedInState, features: [1] }), /不正/)
  console.log('PASS away: asked once back, without focus, one at a time; clock offset, offline, overnight, task switch, off switch and older Web UIs')
}

async function main() {
  const code = await buildModules()
  const config = makeHarness(code).api
  assert.equal(config.normalizeServerUrl('  HTTP://Team.Example:80/  '), 'http://team.example')
  assert.equal(config.normalizeServerUrl('https://[::1]:8443/'), 'https://[::1]:8443')
  for (const value of ['team.local:4577', 'file:///C:/data', 'ftp://host', 'javascript:alert(1)',
    'http://user:password@host', 'http://host/app', 'http://host?group=a', 'http://host#group', '']) {
    assert.throws(() => config.normalizeServerUrl(value), `unsafe address accepted: ${value}`)
  }
  const profile = config.makeProfile(' チームA ', 'http://team.local:4577/')
  assert.equal(profile.name, 'チームA')
  assert.equal(profile.id, config.makeProfile('別の表示名', 'http://TEAM.local:4577').id)
  assert.notEqual(profile.id, config.makeProfile('チームB', 'http://team.local:4578').id)
  assert.throws(() => config.makeProfile('', 'http://host'))
  assert.throws(() => config.validatePreferences({ alwaysOnTop: 'true' }))
  assert.throws(() => config.validatePreferences({ timerCompact: 'true' }))
  assert.throws(() => config.validatePreferences({ globalShortcutFocus: 'Ctrl+$()' }))

  const personal = makeHarness(code, { legacy: true })
  personal.controller.start()
  assert.equal(personal.localStarts, 1, 'an existing personal installation should open its original mode')
  assert.equal(personal.windows.length, 0)
  assert.equal(personal.requests.length, 0)

  await testTimerSizing(code, profile)
  await testMainWindowBounds(code, profile)
  await testNativeIntegration(code, profile)
  await testAway(code, profile)
  await testQuickWrites(code, profile)
  await testLoginStart(code, profile)

  const saved = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: true } } })
  saved.controller.start()
  await flush()
  const mainWindow = saved.live()
  assert.ok(mainWindow, 'a saved group should auto-connect')
  assert.equal(saved.requests[0].url, 'http://team.local:4577/api/health')
  assert.equal(saved.requests[0].init.redirect, 'error')
  assert.equal(saved.localStarts, 0)
  assert.equal(saved.localDbCalls, 0, 'team mode must not read or initialize the local SQLite database')
  assert.equal(mainWindow.settings.webPreferences.nodeIntegration, false)
  assert.equal(mainWindow.settings.webPreferences.contextIsolation, true)
  assert.equal(mainWindow.settings.webPreferences.sandbox, true)
  assert.equal(mainWindow.settings.webPreferences.webSecurity, true)
  assert.ok(mainWindow.settings.webPreferences.preload.endsWith('desktop.js'))
  assert.ok(!mainWindow.settings.webPreferences.preload.endsWith('index.js'))

  const event = saved.event(mainWindow)
  const contextHandler = saved.handlers.get('hakobi:context')
  assert.equal(contextHandler(event).serverVersion, 1)
  assert.equal(contextHandler(event).appVersion, '1.0.5', 'the server-hosted UI compares this with the installer the server offers')
  assert.throws(() => contextHandler({ ...event, senderFrame: { url: event.senderFrame.url } }), /許可/)
  assert.throws(() => contextHandler({ sender: {}, senderFrame: {} }), /許可/)
  const goodUrl = event.senderFrame.url
  event.senderFrame.url = 'http://untrusted.local/'
  assert.throws(() => contextHandler(event), /許可/)
  event.senderFrame.url = goodUrl
  assert.throws(() => saved.invoke('hakobi-launcher:local', mainWindow), /許可/)

  let externalBlocked = false
  mainWindow.webContents.emit('will-navigate', { preventDefault() { externalBlocked = true } }, 'https://external.example/')
  assert.equal(externalBlocked, true)
  assert.deepEqual(saved.external, ['https://external.example/'])
  mainWindow.webContents.openHandler({ url: 'javascript:alert(1)' })
  assert.equal(saved.external.length, 1)
  let internalBlocked = false
  mainWindow.webContents.emit('will-navigate', { preventDefault() { internalBlocked = true } }, `${profile.url}/`)
  assert.equal(internalBlocked, false)

  await saved.invoke('hakobi:state', mainWindow, {
    userId: 'user-1', taskId: 'task-1', taskTitle: '設計をまとめる', startTime: new Date().toISOString(), online: true
  })
  const timer = saved.live('#hakobi-timer')
  assert.ok(timer)
  assert.equal(timer.settings.webPreferences.partition, mainWindow.settings.webPreferences.partition)
  assert.equal(saved.sessions.get(timer.settings.webPreferences.partition).permissionCheck(), false)
  let permissionGranted = true
  saved.sessions.get(timer.settings.webPreferences.partition).permissionRequest(null, 'camera', (value) => { permissionGranted = value })
  assert.equal(permissionGranted, false)
  await saved.invoke('hakobi:progress', mainWindow, 'task-1')
  const progressWindow = saved.live('#hakobi-progress?todo=task-1&write=progress')
  assert.ok(progressWindow)
  await saved.invoke('hakobi:progress', mainWindow, 'task-2')
  assert.equal(progressWindow.loads.length, 1, 'reopening progress must preserve the document and its in-flight submission')
  assert.equal(progressWindow.webContents.sent.at(-1).value.type, 'progress-target')
  assert.equal(progressWindow.webContents.sent.at(-1).value.todoId, 'task-2')
  assert.throws(() => saved.invoke('hakobi:resize-timer', mainWindow, true), /不正/)
  await saved.invoke('hakobi:resize-timer', timer, true)
  assert.deepEqual(timer.size, [320, 150])
  assert.throws(() => saved.invoke('hakobi:state', mainWindow, { online: true }), /不正/)
  const clockState = { userId: 'user-1', taskId: 'task-1', taskTitle: '設計をまとめる', startTime: new Date(Date.now() + 3540000).toISOString(), online: true, clockOffsetMs: 3600000 }
  await saved.invoke('hakobi:state', mainWindow, clockState)
  assert.match(saved.trays[0].tooltip, /0:01:0[01]/, 'tray time must use the same server clock correction as the mini window')
  const menuUpdates = saved.trays[0].menuUpdates
  await saved.invoke('hakobi:state', mainWindow, { ...clockState, clockOffsetMs: 3600500 })
  assert.equal(saved.trays[0].menuUpdates, menuUpdates, 'clock correction should update the tooltip without rebuilding the menu')
  for (const invalidOffset of [Infinity, NaN, '1000', Number.MAX_VALUE]) {
    assert.throws(() => saved.invoke('hakobi:state', mainWindow, { ...clockState, clockOffsetMs: invalidOffset }), /不正/)
  }
  await saved.invoke('hakobi:state', mainWindow, { ...clockState, startTime: new Date(Date.now() - 10000).toISOString(), clockOffsetMs: undefined })
  assert.match(saved.trays[0].tooltip, /0:00:1[01]/, 'clients without a clock correction remain supported')

  const legacyFile = path.join(saved.userData, 'config.json')
  fs.writeFileSync(legacyFile, '{"dataDir":"personal-data"}')
  await saved.invoke('hakobi:preferences', mainWindow, { hideTaskTitle: true, alwaysOnTop: false, serverTheme: 'ignore' })
  assert.equal(saved.readSaved().preferences.hideTaskTitle, true)
  assert.equal(saved.readSaved().preferences.alwaysOnTop, false)
  assert.equal(saved.readSaved().preferences.serverTheme, undefined)
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), '{"dataDir":"personal-data"}')
  assert.equal(saved.requests.length, 1, 'native preferences must not be written to the server')
  assert.throws(() => saved.invoke('hakobi:preferences', mainWindow, { showTimer: 1 }))

  const originalPreferences = saved.readSaved().preferences
  const originalShortcuts = new Map(saved.shortcuts)
  const registrationsBeforeTheme = saved.shortcutRegistrations
  await saved.invoke('hakobi:preferences', mainWindow, { hideTaskTitle: false })
  assert.equal(saved.shortcutRegistrations, registrationsBeforeTheme, 'unrelated native settings must not unregister working shortcuts')
  await saved.invoke('hakobi:preferences', mainWindow, { hideTaskTitle: originalPreferences.hideTaskTitle })
  saved.blockedShortcuts.add('Ctrl+Alt+Q')
  assert.throws(() => saved.invoke('hakobi:preferences', mainWindow, { globalShortcutProgress: 'Ctrl+Alt+Q', hideTaskTitle: false }), /進捗をすぐ書く.*登録できません/)
  assert.equal(saved.readSaved().preferences.globalShortcutProgress, originalPreferences.globalShortcutProgress)
  assert.equal(saved.readSaved().preferences.hideTaskTitle, originalPreferences.hideTaskTitle, 'a failed key change rolls back the whole settings patch')
  assert.deepEqual([...saved.shortcuts.keys()], [...originalShortcuts.keys()])
  for (const [key, callback] of originalShortcuts) assert.equal(saved.shortcuts.get(key), callback, 'old shortcut callbacks must be restored')
  assert.match(saved.dialogs.at(-1).message, /登録できません/)
  assert.match(saved.dialogs.at(-1).detail, /設定は変更していません/)
  saved.invalidShortcuts.add('Ctrl+Alt+Insert')
  assert.throws(() => saved.invoke('hakobi:preferences', mainWindow, { globalShortcutFocus: 'Ctrl+Alt+Insert' }), /登録できません/)
  for (const key of ['A', 'Shift+A', 'Bogus', 'Ctrl+Alt+Process', 'Ctrl+Alt+@']) assert.throws(() => saved.invoke('hakobi:preferences', mainWindow, { globalShortcutFocus: key }), /組み合わせてください|使えません/, key)
  assert.deepEqual([...saved.shortcuts.keys()], [...originalShortcuts.keys()])
  assert.throws(() => saved.invoke('hakobi:preferences', mainWindow, { globalShortcutProgress: 'Ctrl+Alt+T' }), /重複/)
  assert.deepEqual([...saved.shortcuts.keys()], [...originalShortcuts.keys()])
  saved.blockedShortcuts.clear()
  await saved.invoke('hakobi:preferences', mainWindow, { globalShortcutProgress: 'Ctrl+Alt+Q' })
  assert.equal(saved.readSaved().preferences.globalShortcutProgress, 'Ctrl+Alt+Q')
  assert.ok(saved.shortcuts.has('Ctrl+Alt+Q'))
  assert.ok(!saved.shortcuts.has(originalPreferences.globalShortcutProgress))
  await saved.invoke('hakobi:preferences', mainWindow, { globalShortcutProgress: '' })
  assert.ok(!saved.shortcuts.has('Ctrl+Alt+Q'), 'empty keys intentionally disable a shortcut')
  await saved.invoke('hakobi:preferences', mainWindow, { globalShortcutProgress: originalPreferences.globalShortcutProgress })

  saved.controller.showConnectionSettings()
  const launcher = saved.live('#hakobi-launcher')
  const previous = saved.windows.filter((window) => !window.destroyed && window !== launcher)
  saved.response = new Error('another group is offline')
  await saved.invoke('hakobi-launcher:connect', launcher, { name: '営業チーム', url: 'http://team.local:4578' })
  assert.ok(previous.every((window) => !window.destroyed), 'a failed connection change must preserve the current group windows')
  assert.equal(saved.readSaved().profile.id, profile.id)
  saved.response = { ok: true, desktopProtocol: 1, webReady: true }
  await saved.invoke('hakobi-launcher:connect', launcher, { name: '営業チーム', url: 'http://team.local:4578' })
  await flush()
  const nextMain = saved.live()
  assert.ok(previous.every((window) => window.destroyed), 'changing groups must destroy every previous group window')
  assert.notEqual(nextMain.settings.webPreferences.partition, mainWindow.settings.webPreferences.partition)
  assert.throws(() => saved.invoke('hakobi:context', mainWindow), /許可/)
  assert.equal(saved.live('#hakobi-timer'), undefined, 'the new group must wait for its own authenticated user')
  assert.equal(saved.readSaved().preferences.hideTaskTitle, true, 'PC preferences should survive a group change')
  assert.equal(saved.localDbCalls, 0)

  const oldServer = makeHarness(code, { health: { ok: true } })
  const oldMain = await connect(oldServer)
  assert.ok(oldMain, 'the existing Web UI should remain usable against an older server')
  assert.equal(oldServer.invoke('hakobi:context', oldMain).serverVersion, 0)
  await oldServer.invoke('hakobi:state', oldMain, { userId: 'user-1', taskId: null, taskTitle: '', startTime: null, online: true })
  await oldServer.invoke('hakobi:timer', oldMain)
  await oldServer.invoke('hakobi:progress', oldMain)
  assert.equal(oldServer.live('#hakobi-timer'), undefined)
  assert.ok(oldServer.trays[0].menu.some((item) => item.label === '追加機能にはサーバーの更新が必要です'))

  const unbuilt = makeHarness(code, { health: { ok: true, desktopProtocol: 1, webReady: false } })
  assert.equal(await connect(unbuilt), undefined)
  assert.match(unbuilt.invoke('hakobi-launcher:state', unbuilt.live('#hakobi-launcher')).message, /build:web/)
  assert.equal(fs.existsSync(path.join(unbuilt.userData, 'hakobi-desktop.json')), false)

  const unavailable = makeHarness(code, { health: new Error('LAN unavailable') })
  assert.equal(await connect(unavailable), undefined)
  const failedState = unavailable.invoke('hakobi-launcher:state', unavailable.live('#hakobi-launcher'))
  assert.equal(failedState.connecting, false)
  assert.match(failedState.message, /サーバーに接続できません。LAN接続/, 'the reason must say what to check instead of an error code')
  for (const body of [async () => { throw new SyntaxError("Unexpected token '<'") }, async () => null]) {
    const another = makeHarness(code, { health: () => body })
    assert.equal(await connect(another), undefined)
    assert.match(another.invoke('hakobi-launcher:state', another.live('#hakobi-launcher')).message, /HAKOBIのサーバーではありません/)
  }
  let breakOff
  const stalled = makeHarness(code, { health: () => () => new Promise((_resolve, reject) => { breakOff = reject }) })
  const connecting = connect(stalled)
  await flush()
  stalled.fireTimeout(12000)
  breakOff(new Error('The operation was aborted'))
  assert.equal(await connecting, undefined)
  assert.match(stalled.invoke('hakobi-launcher:state', stalled.live('#hakobi-launcher')).message, /サーバーに接続できません。LAN接続/)
  assert.equal(unavailable.localStarts, 0)

  const missingPage = makeHarness(code)
  missingPage.failLoad = true
  assert.equal(await connect(missingPage), undefined)
  assert.match(missingPage.invoke('hakobi-launcher:state', missingPage.live('#hakobi-launcher')).message, /画面|ビルド/)

  const loadingProgress = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: false } } })
  const loadingProgressMain = await connect(loadingProgress)
  await loadingProgress.invoke('hakobi:state', loadingProgressMain, { userId: 'user-1', taskId: null, taskTitle: '', startTime: null, online: true })
  loadingProgress.deferRemoteLoad = true
  await loadingProgress.invoke('hakobi:progress', loadingProgressMain, 'task-a')
  const pendingProgress = loadingProgress.live('#hakobi-progress?todo=task-a&write=progress')
  await loadingProgress.invoke('hakobi:progress', loadingProgressMain, 'task-b')
  await loadingProgress.invoke('hakobi:progress', loadingProgressMain, 'task-c')
  assert.equal(pendingProgress.webContents.sent.length, 0, 'a target must wait until the bridge listener can exist')
  loadingProgress.deferredLoads.get(pendingProgress).finish()
  await flush()
  const targetCommands = pendingProgress.webContents.sent.filter((entry) => entry.value.type === 'progress-target')
  assert.equal(targetCommands.length, 1)
  assert.equal(targetCommands[0].value.todoId, 'task-c', 'only the latest target requested during startup should be delivered')

  const auxiliary = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: false } } })
  const auxiliaryMain = await connect(auxiliary)
  await auxiliary.invoke('hakobi:state', auxiliaryMain, { userId: 'user-1', taskId: null, taskTitle: '', startTime: null, online: true })
  for (const [channel, hash, todoId] of [['hakobi:timer', '#hakobi-timer'], ['hakobi:gantt', '#gantt-only'], ['hakobi:report', '#task-report-only'], ['hakobi:progress', '#hakobi-progress', 'retry-task']]) {
    auxiliary.failLoad = (url) => new URL(url).hash.split('?')[0] === hash
    await auxiliary.invoke(channel, auxiliaryMain, ...(todoId ? [todoId] : []))
    await flush()
    const failed = auxiliary.live(hash + (todoId ? `?todo=${todoId}&write=progress` : ''))
    assert.ok(failed)
    assert.equal(failed.visible, false, 'a failed auxiliary page must not remain visible as a blank window')
    assert.match(auxiliary.dialogs.at(-1).message, /開けません/)
    auxiliary.failLoad = false
    await auxiliary.invoke(channel, auxiliaryMain, ...(todoId ? [todoId] : []))
    await flush()
    const recovered = auxiliary.live(hash + (todoId ? `?todo=${todoId}&write=progress` : ''))
    assert.ok(failed.destroyed)
    assert.notEqual(recovered, failed)
    assert.equal(recovered.visible, true, 'reopening an auxiliary page must perform a new successful load')
  }
  const recoveredTimer = auxiliary.live('#hakobi-timer')
  recoveredTimer.webContents.emit('render-process-gone')
  assert.equal(recoveredTimer.visible, false)
  await auxiliary.invoke('hakobi:timer', auxiliaryMain)
  await flush()
  assert.ok(recoveredTimer.destroyed, 'a crashed auxiliary renderer must also be replaceable')

  const initialCrash = makeHarness(code)
  initialCrash.deferRemoteLoad = true
  const crashingMain = await connect(initialCrash)
  assert.equal(initialCrash.invoke('hakobi-launcher:state', initialCrash.live('#hakobi-launcher')).connecting, true)
  crashingMain.webContents.emit('render-process-gone')
  const crashState = initialCrash.invoke('hakobi-launcher:state', initialCrash.live('#hakobi-launcher'))
  assert.equal(crashState.connecting, false, 'a renderer crash before ready-to-show must unlock the connection form')
  assert.equal(crashState.canCancel, false)
  assert.match(crashState.message, /停止|再接続/)
  assert.ok(crashingMain.destroyed)
  initialCrash.deferRemoteLoad = false
  await initialCrash.invoke('hakobi-launcher:retry', initialCrash.live('#hakobi-launcher'))
  await flush()
  assert.ok(initialCrash.live(), 'retry after the initial crash must create a fresh main window')

  const stalledPage = makeHarness(code)
  stalledPage.deferRemoteLoad = true
  const stalledMain = await connect(stalledPage)
  stalledPage.fireTimeout(30000)
  const stalledState = stalledPage.invoke('hakobi-launcher:state', stalledPage.live('#hakobi-launcher'))
  assert.equal(stalledState.connecting, false, 'health success must not permit an indefinitely stalled page')
  assert.match(stalledState.message, /時間がかかっています/)
  assert.ok(stalledMain.destroyed)
  stalledPage.deferRemoteLoad = false
  await stalledPage.invoke('hakobi-launcher:retry', stalledPage.live('#hakobi-launcher'))
  await flush()
  assert.ok(stalledPage.live())

  const startupConflict = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: false } } })
  startupConflict.blockedShortcuts.add('CommandOrControl+Alt+P')
  const startupConflictMain = await connect(startupConflict)
  assert.ok(startupConflictMain, 'an unavailable shortcut must not prevent the main UI from connecting')
  assert.match(startupConflict.dialogs.at(-1).message, /ショートカット.*登録できません/)
  assert.equal(startupConflict.shortcuts.size, 3, 'one occupied startup key must not disable other available shortcuts')
  assert.ok(startupConflict.shortcuts.has('CommandOrControl+Alt+T'))
  await startupConflict.invoke('hakobi:preferences', startupConflictMain, { alwaysOnTop: false })
  assert.equal(startupConflict.readSaved().preferences.alwaysOnTop, false, 'unrelated settings should remain usable after a startup conflict')
  await startupConflict.invoke('hakobi:preferences', startupConflictMain, { globalShortcutFocus: 'CommandOrControl+Alt+ArrowUp' })
  assert.ok(startupConflict.shortcuts.has('CommandOrControl+Alt+Up'), 'an arrow key gets the name Electron accepts, and another occupied key does not stop the change')
  // 起動時に取れなかったのと同じキーを押し直したら、登録を試す
  const retrySameKey = () => startupConflict.invoke('hakobi:preferences', startupConflictMain, { globalShortcutProgress: 'CommandOrControl+Alt+P' })
  assert.throws(retrySameKey, /進捗をすぐ書く.*登録できません/)
  startupConflict.blockedShortcuts.clear()
  await retrySameKey()
  assert.ok(startupConflict.shortcuts.has('CommandOrControl+Alt+P'), 'the same key is registered once it is free')
  await startupConflict.invoke('hakobi:preferences', startupConflictMain, { globalShortcutProgress: 'Ctrl+Alt+Q' })
  assert.equal(startupConflict.shortcuts.size, 4)

  // 前の版で保存したキーは、読み替えて使い、1つおかしくても接続先や残りのキーをなくさない
  const oldKeys = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: false,
    globalShortcutFocus: 'A', globalShortcutQuickAdd: 'CommandOrControl+Alt+ArrowDown', globalShortcutExport: 'Ctrl+Alt+Process' } } })
  oldKeys.invalidShortcuts.add('Ctrl+Alt+Process')
  assert.ok(await connect(oldKeys))
  assert.deepEqual([...oldKeys.shortcuts.keys()], ['A', 'CommandOrControl+Alt+Down', 'CommandOrControl+Alt+P'])

  // 書きかけがあるまま接続し直す・切り替えるときは先に聞き、入力を続けるなら何も変えない
  const other = { name: '営業チーム', url: 'http://team.local:4578' }
  const writing = makeHarness(code, { saved: { mode: 'server', profile, preferences: { showTimer: false } } })
  const writingMain = await connect(writing)
  writing.drafts.add(writingMain.webContents)
  writing.controller.showConnectionSettings()
  writing.dialogResponses.push(0)
  await writing.invoke('hakobi-launcher:connect', writing.live('#hakobi-launcher'), other)
  assert.equal(writing.dialogs.at(-1).message, '未保存の変更があります')
  assert.equal(writingMain.destroyed, false)
  assert.equal(writing.readSaved().profile.url, 'http://team.local:4577')
  writing.dialogResponses.push(0)
  await writing.invoke('hakobi-launcher:local', writing.live('#hakobi-launcher'))
  assert.deepEqual([writing.readSaved().mode, writing.relaunches, writing.quits], ['server', 0, 0])
  writing.dialogResponses.push(1)
  await writing.invoke('hakobi-launcher:connect', writing.live('#hakobi-launcher'), other)
  assert.ok(writingMain.destroyed)
  assert.equal(writing.readSaved().profile.url, other.url)

  const leaving = makeHarness(code, { saved: { mode: 'local', profile: null, preferences: {} } })
  leaving.controller.start()
  const personalWindow = new leaving.electron.BrowserWindow({ width: 800, height: 600 })
  leaving.drafts.add(personalWindow.webContents)
  leaving.controller.showConnectionSettings()
  await flush()
  leaving.dialogResponses.push(0)
  await leaving.invoke('hakobi-launcher:connect', leaving.live('#hakobi-launcher'), other)
  assert.deepEqual([leaving.readSaved().mode, leaving.relaunches, leaving.quits], ['local', 0, 0], 'choosing to keep writing leaves the personal mode as it was')
  leaving.dialogResponses.push(1)
  await leaving.invoke('hakobi-launcher:connect', leaving.live('#hakobi-launcher'), other)
  assert.deepEqual([leaving.readSaved().mode, leaving.relaunches, leaving.quits], ['server', 1, 1])

  await saved.invoke('hakobi:state', nextMain, {
    userId: 'user-2', taskId: null, taskTitle: '', startTime: null, online: true
  })
  await saved.invoke('hakobi:gantt', nextMain)
  await saved.invoke('hakobi:report', nextMain)
  await saved.invoke('hakobi:progress', nextMain)
  const authenticatedWindows = saved.windows.filter((window) => !window.destroyed && window !== nextMain)
  assert.ok(authenticatedWindows.length >= 4)
  await saved.invoke('hakobi:state', nextMain, { userId: null, taskId: null, taskTitle: '', startTime: null, online: true })
  assert.ok(authenticatedWindows.every((window) => window.destroyed), 'logout must close native windows containing the previous account data')

  const interrupted = makeHarness(code)
  let completeHealth
  interrupted.response = () => new Promise((resolve) => { completeHealth = resolve })
  interrupted.controller.start()
  const interruptedLauncher = interrupted.live('#hakobi-launcher')
  const pending = interrupted.invoke('hakobi-launcher:connect', interruptedLauncher, { name: 'チーム', url: 'http://team.local:4577' })
  await flush()
  interrupted.controller.dispose()
  completeHealth({ ok: true, desktopProtocol: 1 })
  await pending
  assert.equal(interrupted.live(), undefined, 'quitting during health check must not open a stale remote window')
  assert.equal(fs.existsSync(path.join(interrupted.userData, 'hakobi-desktop.json')), false)

  console.log('HAKOBI desktop checks passed: profiles, origin isolation, native preferences, auto-connect, fallback, and lifecycle')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  for (const instance of instances) instance.controller.dispose()
  // Only remove the unique directory created by this test.
  if (temporary.startsWith(`${os.tmpdir()}${path.sep}hakobi-desktop-test-`)) fs.rmSync(temporary, { recursive: true, force: true })
})
