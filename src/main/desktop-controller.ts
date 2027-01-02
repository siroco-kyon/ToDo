import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, screen, session, shell, Tray } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'path'
import { confirmQuit, confirmReconnect, hasDraft } from './unload'
import { is } from '@electron-toolkit/utils'
import { activityStore, AWAY_CHECK_MS, AwayWatch } from './away'
import { generateDefaultIconBuffer } from './icon'
import { makeProfile, readDesktopConfig, validatePreferences, writeDesktopConfig } from './desktop-config'
import { launchesAtLogin, setLaunchAtLogin } from './login-item'
import { applyWindowsJumpList, applyWindowsTaskbarBranding } from './windows-branding'
import type { LaunchAction, LaunchRequest } from './windows-branding'
import { thumbarImage, unreadBadgeImage, unreadTrayImage } from './desktop-glyphs'
import { MAX_TIMER_SIZE, normalizeTimerSize, timerGeometry } from './timer-sizing'
import { mainWindowPlacement, rememberMainWindow } from './main-window-bounds'
import type { MainWindowDefaults, WindowBounds } from './main-window-bounds'
import { DESKTOP_RECENT_TASK_LIMIT } from '../shared/desktop'
import type { DesktopAway, DesktopCommand, DesktopContext, DesktopNotification, DesktopPreferences, DesktopState, DesktopTaskShortcut, LauncherState, QuickWriteMode } from '../shared/desktop'

type WindowKind = 'main' | 'timer' | 'progress' | 'gantt' | 'report'
type ShortcutAction = 'globalShortcutFocus' | 'globalShortcutQuickAdd' | 'globalShortcutExport' | 'globalShortcutProgress'
/** すぐ書く小さな画面を開くときの行き先。write がなければ、いま書いている側のまま開く */
interface QuickWrite { todoId?: string; write?: QuickWriteMode }
interface RemoteShortcut { action: ShortcutAction; key: string; label: string; callback: () => void }
const REMOTE_LOAD_TIMEOUT_MS = 30000
const LOGIN_RETRY_MS = 60000
const POPUP_PAUSE_MS = 60 * 60 * 1000
const UNREACHABLE = 'サーバーに接続できません。LAN接続、URL、サーバーの起動状態を確認してください。'
const KEPT_INPUT = '入力中の画面があるので、接続先はそのままです。'
const WINDOW_LABELS: Record<WindowKind, string> = { main: 'メイン画面', timer: 'タイマー', progress: '進捗入力画面', gantt: 'ガントチャート', report: 'タスク別レポート' }
const EMPTY_STATE: DesktopState = { userId: null, taskId: null, taskTitle: '', startTime: null, online: false }
const NOTIFICATION_BURST = { limit: 5, windowMs: 10000 }
const defaultIcon = (): Electron.NativeImage => nativeImage.createFromBuffer(generateDefaultIconBuffer())
const clockTime = (time: number): string => {
  const date = new Date(time)
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
}
// Windows menus treat a single & as a keyboard mnemonic, which would hide it in task titles.
const menuLabel = (value: string, max = 60): string => {
  const label = value.length > max ? `${value.slice(0, max - 1)}…` : value
  return process.platform === 'win32' ? label.replace(/&/g, '&&') : label
}

/** Owns the remote shell. It never calls the local SQLite API. */
export class DesktopController {
  private config = readDesktopConfig()
  private launcher: BrowserWindow | null = null
  private windows = new Map<WindowKind, BrowserWindow>()
  private tray: Tray | null = null
  private state: DesktopState = { ...EMPTY_STATE }
  private serverVersion = 0
  private connecting = false
  private message = ''
  private openedLocal = false
  private shuttingDown = false
  private connectGeneration = 0
  private startedAtLogin = false
  /** PC の起動時に始まり、利用者がまだ画面を開いていない。このあいだはメイン画面も接続画面も出さず、トレイで待つ */
  private quiet = false
  private retryTimeout: NodeJS.Timeout | null = null
  private trayTick: NodeJS.Timeout | null = null
  private windowStatus = new WeakMap<BrowserWindow, 'loading' | 'ready' | 'failed'>()
  private loadTimeouts = new Map<BrowserWindow, NodeJS.Timeout>()
  private pendingQuickWrites = new WeakMap<BrowserWindow, QuickWrite>()
  private activeShortcuts: RemoteShortcut[] = []
  private timerGeometrySaveTimeout: NodeJS.Timeout | null = null
  // Electron drops click handlers of notifications that are garbage collected.
  private shownNotifications = new Set<Notification>()
  private notificationTimes: number[] = []
  private appliedBadge = 0
  private pendingLaunchAction: LaunchRequest | null = null
  private away = new AwayWatch(activityStore)
  private awayTick: NodeJS.Timeout | null = null
  /** 右下のタイマーに出している質問 */
  private askedAway: DesktopAway | null = null

  constructor(private readonly startLocal: () => boolean, private readonly revealLocal: () => void) {
    this.registerBridge()
  }

  /** atLogin: PC の起動時に Windows が始めたとき */
  start(atLogin = false): void {
    if (this.config.mode === 'local') {
      this.openedLocal = true
      applyWindowsJumpList(false)
      this.startLocal()
      return
    }
    // 動いていなかった時間の終わりが分かるように、つながる前から見ておく
    this.checkAway()
    this.awayTick = setInterval(() => this.checkAway(), AWAY_CHECK_MS)
    if (atLogin && this.config.mode === 'server' && this.config.profile) {
      this.startedAtLogin = true
      this.waitInTray()
      return
    }
    this.showConnectionSettings()
    if (this.config.mode === 'server' && this.config.profile) void this.connect(this.config.profile)
  }

  /** 画面を出さずに、つながるまで1分ごとに試す（PC を起動した直後は、LAN がまだ使えないことが多い） */
  private waitInTray(): void {
    this.quiet = true
    this.createRemoteTray()
    if (this.config.profile) void this.connect(this.config.profile)
  }

  private retryInTray(): void {
    if (!this.quiet || this.shuttingDown) return
    this.updateTray()
    this.retryTimeout = setTimeout(() => this.waitInTray(), LOGIN_RETRY_MS)
  }

  /** 利用者が画面を開いたので、ここからは普段どおりに出す */
  private stopWaiting(): void {
    this.quiet = false
    if (this.retryTimeout) clearTimeout(this.retryTimeout)
    this.retryTimeout = null
  }

  /** メイン画面を出す場所。前の大きさと位置を、いまある画面に収まるように直して返す */
  mainWindowPlacement(defaults: MainWindowDefaults): MainWindowDefaults & WindowBounds {
    const saved = this.config.mainWindow
    return mainWindowPlacement(saved, (saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay()).workArea, defaults)
  }

  /** メイン画面の大きさ・位置・最大化を覚える（個人用の画面も使う）。返す関数で画面を出す */
  rememberMainWindow(window: BrowserWindow, placement: WindowBounds): () => void {
    return rememberMainWindow(window, placement, this.config.mainWindow, (state) => {
      this.config.mainWindow = state
      try { writeDesktopConfig(this.config) }
      catch (error) { console.error('[HAKOBI] メイン画面の大きさと位置を保存できませんでした', error) }
    })
  }

  reveal(): void {
    if (this.openedLocal) this.revealLocal()
    else if (this.windows.has('main')) this.openMain()
    else {
      const waiting = this.quiet
      this.showConnectionSettings()
      // 次に試すのを待たずに、つなぎ直す
      if (waiting && this.config.profile) void this.connect(this.config.profile)
    }
  }

  /** Runs a taskbar jump list action, waiting for sign-in when the app was started by it. */
  runLaunchAction(request: LaunchAction | LaunchRequest): void {
    const { action, todoId } = typeof request === 'string' ? { action: request, todoId: undefined } : request
    // 終了と接続先の変更は、サインインを待たずにすぐ行う（トレイのメニューと同じ）
    if (action === 'quit') {
      app.quit()
      return
    }
    if (this.openedLocal) {
      this.revealLocal()
      return
    }
    if (action === 'connection') {
      this.showConnectionSettings()
      return
    }
    if (!this.windows.has('main') || !this.state.userId) {
      this.pendingLaunchAction = { action, todoId }
      this.reveal()
      return
    }
    this.pendingLaunchAction = null
    if (action === 'main') this.openMain()
    else if (action === 'notifications') this.openMainWith({ type: 'open-notification' })
    else if (action === 'quick-add') this.openMainWith({ type: 'quick-add' })
    else if (action === 'timer-stop') { if (this.timerControls() && this.state.taskId) this.sendCommand({ type: 'timer-stop' }) }
    else if (action === 'timer-start') { if (this.timerControls() && todoId && this.validId(todoId)) this.sendCommand({ type: 'timer-start', todoId }) }
    else if (this.serverVersion < 1) this.openMain()
    else if (action === 'progress' || action === 'tweet') this.openQuickWrite(action)
    else this.updatePreferences({ showTimer: true })
  }

  showConnectionSettings(): void {
    this.stopWaiting()
    if (this.launcher && !this.launcher.isDestroyed()) {
      this.launcher.show()
      this.launcher.focus()
      this.pushLauncherState()
      return
    }
    // 前に開いたときの「入力中」は、もう当てはまらないことがある
    if (this.message === KEPT_INPUT) this.message = ''
    this.launcher = new BrowserWindow({
      width: 800, height: 710, minWidth: 540, minHeight: 560,
      show: false, autoHideMenuBar: true, title: 'HAKOBI — 接続設定', icon: defaultIcon(),
      backgroundColor: '#0f172a',
      webPreferences: { preload: join(__dirname, '../preload/launcher.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
    })
    applyWindowsTaskbarBranding(this.launcher)
    const target = this.launcher
    // The shared HTML title must not replace the native window's purpose.
    target.on('page-title-updated', (event) => event.preventDefault())
    target.once('ready-to-show', () => target.show())
    target.on('closed', () => {
      if (this.launcher === target) this.launcher = null
      if (this.openedLocal || this.windows.has('main') || this.shuttingDown) return
      // PC の起動時に始めたときは、接続画面を閉じてもトレイで待ち続ける
      if (this.startedAtLogin) this.waitInTray()
      else app.quit()
    })
    target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    target.webContents.on('will-navigate', (event) => event.preventDefault())
    const rendererUrl = process.env['ELECTRON_RENDERER_URL']
    if (is.dev && rendererUrl) {
      const url = new URL(rendererUrl)
      url.hash = 'hakobi-launcher'
      void target.loadURL(url.toString())
    } else {
      void target.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'hakobi-launcher' })
    }
  }

  dispose(): void {
    this.flushTimerGeometry()
    this.shuttingDown = true
    this.connectGeneration++
    if (this.retryTimeout) clearTimeout(this.retryTimeout)
    if (this.trayTick) clearInterval(this.trayTick)
    if (this.awayTick) clearInterval(this.awayTick)
    for (const timeout of this.loadTimeouts.values()) clearTimeout(timeout)
    this.loadTimeouts.clear()
    this.tray?.destroy()
    this.tray = null
    this.shownNotifications.clear()
    globalShortcut.unregisterAll()
  }

  private launcherState(): LauncherState {
    return { mode: this.config.mode, profile: this.config.profile, preferences: this.config.preferences,
      message: this.message, connecting: this.connecting, canCancel: this.openedLocal || this.windows.has('main') }
  }

  private pushLauncherState(): void {
    if (this.launcher && !this.launcher.isDestroyed()) this.launcher.webContents.send('hakobi-launcher:state-changed', this.launcherState())
  }

  private async connect(input: { name: string; url: string }): Promise<void> {
    if (this.connecting) return
    const generation = ++this.connectGeneration
    this.connecting = true
    this.message = 'サーバーに接続しています…'
    this.pushLauncherState()
    let loadingRemote = false
    try {
      const profile = makeProfile(input.name, input.url)
      const abort = new AbortController()
      const timeout = setTimeout(() => abort.abort(), 12000)
      let health: { ok?: boolean; desktopProtocol?: number; webReady?: boolean }
      try {
        // つながらないときの理由は英語（net::ERR_… や JSON の読み取りの失敗）なので、確かめることを書いた文に替える
        const response = await net.fetch(`${profile.url}/api/health`, { signal: abort.signal, redirect: 'error', cache: 'no-store' })
          .catch(() => { throw new Error(UNREACHABLE) })
        if (!response.ok) throw new Error(`サーバーからエラーが返されました（${response.status}）。`)
        health = await response.json().catch(() => { if (abort.signal.aborted) throw new Error(UNREACHABLE) }) as typeof health
        if (health?.ok !== true) throw new Error('HAKOBIのサーバーではありません。URLとポートを確認してください。')
        if (health.webReady === false) throw new Error('サーバーの画面が準備されていません。管理者に npm run build:web の実行を依頼してください。')
      } finally { clearTimeout(timeout) }
      if (generation !== this.connectGeneration || this.shuttingDown) return
      const adopt = (): void => {
        const sameProfile = this.config.mode === 'server' && this.config.profile?.id === profile.id
        this.flushTimerGeometry()
        const next = { ...this.config, mode: 'server' as const, profile, timerPosition: sameProfile ? this.config.timerPosition : undefined }
        writeDesktopConfig(next)
        this.config = next
      }
      // 接続先の変更も画面の作り直しも、入力を続けると答えたら何も変えない
      if (this.openedLocal) {
        if (!await this.restart(adopt)) this.message = KEPT_INPUT
        return
      }
      if (!await confirmReconnect([...this.windows.values()])) {
        this.message = KEPT_INPUT
        return
      }
      if (generation !== this.connectGeneration || this.shuttingDown) return
      this.serverVersion = Number.isInteger(health.desktopProtocol) ? health.desktopProtocol! : 0
      adopt()
      this.closeRemoteWindows(false)
      this.state = { ...EMPTY_STATE }
      loadingRemote = true
      this.createRemoteWindow('main')
      this.createRemoteTray()
      this.updateJumpList()
      try { this.registerRemoteShortcuts(this.config.preferences, true) } catch { /* The native dialog explains the unavailable shortcut. */ }
      this.message = '画面を読み込んでいます…'
    } catch (error) {
      this.message = error instanceof Error ? error.message : 'サーバーに接続できません。'
    } finally {
      if (generation === this.connectGeneration) {
        if (!loadingRemote) {
          this.connecting = false
          this.retryInTray()
        }
        this.pushLauncherState()
      }
    }
  }

  /** change は、書きかけを捨ててよいと決まってから行う。始め直さなかったら false */
  private restart(change: () => void): Promise<boolean> {
    return confirmQuit(() => {
      change()
      // PC の起動時の印を引き継ぐとメイン画面が出ず、ジャンプリストの指示を引き継ぐともう一度行ってしまう
      app.relaunch({ args: process.argv.slice(1).filter((argument) => !argument.startsWith('--hakobi-')) })
    })
  }

  private closeRemoteWindows(persistTimer = true): void {
    if (persistTimer) this.flushTimerGeometry()
    else {
      if (this.timerGeometrySaveTimeout) clearTimeout(this.timerGeometrySaveTimeout)
      this.timerGeometrySaveTimeout = null
    }
    for (const window of this.windows.values()) window.destroy()
    this.windows.clear()
  }

  private createRemoteWindow(kind: WindowKind, target: QuickWrite = {}): BrowserWindow {
    const existing = this.windows.get(kind)
    if (existing && !existing.isDestroyed() && this.windowStatus.get(existing) !== 'failed') {
      if (kind === 'progress' && (target.todoId || target.write)) {
        if (this.windowStatus.get(existing) === 'loading' || existing.webContents.isLoadingMainFrame()) {
          this.pendingQuickWrites.set(existing, target)
        } else existing.webContents.send('hakobi:command', { type: 'progress-target', ...target } satisfies DesktopCommand)
      }
      // 右下のタイマーは、いま入力している画面からフォーカスを奪わない（restore() は奪う。最小化からも showInactive() だけで戻る）
      if (kind === 'timer') existing.showInactive()
      else {
        if (existing.isMinimized()) existing.restore()
        existing.show()
        existing.focus()
      }
      return existing
    }
    if (existing && !existing.isDestroyed()) existing.destroy()
    const profile = this.config.profile!
    const partition = `persist:hakobi-${profile.id}`
    const groupSession = session.fromPartition(partition)
    groupSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    groupSession.setPermissionCheckHandler(() => false)
    const timerPosition = this.config.timerPosition
    const timerArea = (timerPosition ? screen.getDisplayNearestPoint(timerPosition) : screen.getPrimaryDisplay()).workArea
    const timerLayout = timerGeometry(this.config.preferences.timerCompact,
      this.config.timerSizes?.[this.config.preferences.timerCompact ? 'compact' : 'normal'], timerArea, { position: timerPosition })
    const sizes = {
      main: this.mainWindowPlacement({ width: 1280, height: 860, minWidth: 800, minHeight: 600 }),
      timer: { width: timerLayout.bounds.width, height: timerLayout.bounds.height,
        minWidth: timerLayout.minSize.width, minHeight: timerLayout.minSize.height },
      progress: { width: 520, height: 560, minWidth: 420, minHeight: 480 },
      gantt: { width: 1440, height: 920, minWidth: 980, minHeight: 640 },
      report: { width: 1000, height: 960, minWidth: 720, minHeight: 560 }
    } satisfies Record<WindowKind, MainWindowDefaults>
    const window = new BrowserWindow({ ...sizes[kind], show: false, autoHideMenuBar: true,
      title: `HAKOBI — ${profile.name}`, icon: defaultIcon(), backgroundColor: '#0f172a',
      alwaysOnTop: kind === 'timer' && this.config.preferences.alwaysOnTop,
      resizable: true, maximizable: kind !== 'timer',
      webPreferences: { partition, preload: join(__dirname, '../preload/desktop.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false }
    })
    applyWindowsTaskbarBranding(window)
    // Keep the chosen group visible even when the server changes document.title.
    window.on('page-title-updated', (event) => event.preventDefault())
    // Windows keeps overlays and thumbnail buttons per taskbar button, so apply them when it appears.
    window.on('show', () => {
      this.applyOverlay(window)
      // The taskbar button appears shortly after the first show, and an overlay set before it is lost.
      // (Electron re-applies thumbnail buttons itself, but not overlays.)
      if (process.platform === 'win32') setTimeout(() => this.applyOverlay(window), 1000)
      if (kind === 'main') this.updateThumbar()
    })
    let show = (): void => window.show()
    if (kind === 'main') {
      window.on('focus', () => window.flashFrame(false))
      show = this.rememberMainWindow(window, sizes.main)
    }
    this.windows.set(kind, window)
    this.windowStatus.set(window, 'loading')
    if (kind === 'timer') {
      window.setMaximumSize(MAX_TIMER_SIZE.width, MAX_TIMER_SIZE.height)
      window.setPosition(timerLayout.bounds.x, timerLayout.bounds.y)
    }
    window.on('close', (event) => {
      if (this.shuttingDown || app.isQuitting) return
      if (kind === 'main' || kind === 'timer' || kind === 'progress') {
        event.preventDefault()
        window.hide()
        if (kind === 'timer') this.hideTimer()
      }
    })
    window.on('closed', () => {
      this.clearLoadTimeout(window)
      if (this.windows.get(kind) === window) this.windows.delete(kind)
      if (kind === 'timer') this.askedAway = null
    })
    if (kind === 'timer') {
      window.on('moved', () => this.queueTimerGeometrySave(window))
      window.on('resize', () => this.queueTimerGeometrySave(window))
    }
    window.webContents.setWindowOpenHandler(({ url }) => {
      this.openExternal(url)
      return { action: 'deny' }
    })
    const guard = (event: Electron.Event, url: string): void => {
      if (!this.isGroupUrl(url)) { event.preventDefault(); this.openExternal(url) }
    }
    window.webContents.on('will-navigate', guard)
    window.webContents.on('will-redirect', guard)
    window.webContents.on('will-attach-webview', (event) => event.preventDefault())
    // loadURL の Promise は最初の読み込みだけ。Ctrl+R で失敗した窓も同じ URL に戻す。
    let recovery: AbortController | null = null
    const cancelRecovery = (): void => {
      recovery?.abort()
      recovery = null
      this.clearLoadTimeout(window)
    }
    window.on('closed', cancelRecovery)
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (recovery && mainFrame && !inPlace) cancelRecovery()
    })
    window.webContents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
      if (!mainFrame || code === -3 || this.shuttingDown || window.isDestroyed()) return
      // 補助窓を初めて開くときは、既存の失敗案内と手動の再試行を使う。
      if (kind !== 'main' && this.windowStatus.get(window) === 'loading') return
      cancelRecovery()
      const controller = new AbortController()
      recovery = controller
      const location = this.isGroupUrl(url) ? url : this.remoteUrl(kind, target)
      const retry = async (): Promise<void> => {
        const active = () => recovery === controller && !this.shuttingDown && !window.isDestroyed()
        if (!active()) return
        const attempt = new AbortController()
        const abort = () => attempt.abort()
        controller.signal.addEventListener('abort', abort)
        const deadline = setTimeout(abort, 5000)
        let ready = false
        try {
          const response = await net.fetch(profile.url + '/api/health', {
            cache: 'no-store', redirect: 'error', signal: attempt.signal
          })
          const status = response.ok && await response.json() as { ok?: boolean; webReady?: boolean }
          ready = Boolean(status && status.ok && status.webReady !== false)
        } catch {
          // サーバーが戻るまで同じ窓で待つ。
        } finally {
          controller.signal.removeEventListener('abort', abort)
          clearTimeout(deadline)
        }
        if (!active()) return
        if (ready) {
          cancelRecovery()
          void window.loadURL(location).catch(() => { /* 次の did-fail-load で再試行する */ })
        } else {
          this.loadTimeouts.set(window, setTimeout(retry, 3000))
        }
      }
      this.loadTimeouts.set(window, setTimeout(retry, 3000))
    })
    window.once('ready-to-show', () => {
      if (window.isDestroyed() || this.shuttingDown || this.windowStatus.get(window) === 'failed') return
      if (kind === 'timer') {
        if (this.config.preferences.showTimer || this.askedAway) {
          window.showInactive()
          window.moveTop()
        }
      }
      else if (kind !== 'main' || !this.quiet) show()
      if (kind === 'main') {
        this.connecting = false
        this.message = ''
        this.launcher?.destroy()
        this.launcher = null
      }
    })
    window.webContents.on('did-finish-load', () => {
      if (window.isDestroyed() || recovery || this.windowStatus.get(window) === 'failed') return
      this.clearLoadTimeout(window)
      this.windowStatus.set(window, 'ready')
      // メイン画面を読み直したら（サーバーの更新のあとなど）、開いたままのタイマーも同じ版の画面にそろえる
      const timer = this.windows.get('timer')
      if (kind === 'main' && timer && this.windowStatus.get(timer) === 'ready') timer.webContents.reload()
      const pending = this.pendingQuickWrites.get(window)
      if (pending) {
        this.pendingQuickWrites.delete(window)
        window.webContents.send('hakobi:command', { type: 'progress-target', ...pending } satisfies DesktopCommand)
      }
    })
    window.webContents.on('render-process-gone', () => {
      this.failRemoteWindow(kind, window, target, '画面の動作が停止しました。再接続してください。')
    })
    this.loadTimeouts.set(window, setTimeout(() => {
      this.failRemoteWindow(kind, window, target, '画面の読み込みに時間がかかっています。接続先とサーバーの状態を確認して再接続してください。')
    }, REMOTE_LOAD_TIMEOUT_MS))
    void window.loadURL(this.remoteUrl(kind, target)).catch((error) => {
      if (recovery || error?.errno === -3) return
      this.failRemoteWindow(kind, window, target, 'サーバーの画面を読み込めません。Web版をビルド済みか確認して再接続してください。')
    })
    return window
  }

  private clearLoadTimeout(window: BrowserWindow): void {
    const timeout = this.loadTimeouts.get(window)
    if (timeout) clearTimeout(timeout)
    this.loadTimeouts.delete(window)
  }

  private failRemoteWindow(kind: WindowKind, window: BrowserWindow, target: QuickWrite, message: string): void {
    if (this.shuttingDown || window.isDestroyed() || this.windows.get(kind) !== window || this.windowStatus.get(window) === 'failed') return
    this.clearLoadTimeout(window)
    this.windowStatus.set(window, 'failed')
    window.hide()
    if (kind === 'main') {
      this.connecting = false
      this.state = { ...EMPTY_STATE }
      this.message = message
      if (this.quiet) {
        this.closeRemoteWindows()
        this.retryInTray()
        return
      }
      // Keep a recovery screen open before destroying the last remote window.
      this.showConnectionSettings()
      this.closeRemoteWindows()
      this.updateTray()
      this.pushLauncherState()
      return
    }
    const generation = this.connectGeneration
    const options: Electron.MessageBoxOptions = {
      type: 'error', title: 'HAKOBI', message: `${WINDOW_LABELS[kind]}を開けませんでした`,
      detail: `${message}\n下書きはこのPCに残っています。画面を開き直すことでも再試行できます。`,
      buttons: ['再試行', '閉じる'], defaultId: 0, cancelId: 1
    }
    const main = this.windows.get('main')
    const result = main && !main.isDestroyed() ? dialog.showMessageBox(main, options) : dialog.showMessageBox(options)
    void result.then(({ response }) => {
      if (response === 0 && !this.shuttingDown && generation === this.connectGeneration && this.windows.get(kind) === window && this.windowStatus.get(window) === 'failed') {
        this.createRemoteWindow(kind, this.pendingQuickWrites.get(window) ?? target)
      }
    }).catch((error) => console.error('[HAKOBI] 読み込みエラーの案内を表示できませんでした', error))
  }

  private remoteUrl(kind: WindowKind, target: QuickWrite): string {
    const url = new URL(this.config.profile!.url)
    const hashes: Record<WindowKind, string> = { main: '', timer: 'hakobi-timer', progress: 'hakobi-progress', gantt: 'gantt-only', report: 'task-report-only' }
    const query = new URLSearchParams()
    if (kind === 'progress' && target.todoId) query.set('todo', target.todoId)
    if (kind === 'progress' && target.write) query.set('write', target.write)
    url.hash = hashes[kind] + (query.toString() ? `?${query}` : '')
    return url.toString()
  }

  private captureTimerGeometry(window = this.windows.get('timer')): void {
    if (!window || window.isDestroyed() || this.windows.get('timer') !== window) return
    const [width, height] = window.getSize()
    const compact = this.config.preferences.timerCompact
    const size = normalizeTimerSize(compact, { width, height })
    if (size) this.config.timerSizes = { ...this.config.timerSizes, [compact ? 'compact' : 'normal']: size }
    const [x, y] = window.getPosition()
    if (Number.isFinite(x) && Number.isFinite(y)) this.config.timerPosition = { x: Math.round(x), y: Math.round(y) }
  }

  private queueTimerGeometrySave(window: BrowserWindow): void {
    if (this.shuttingDown || this.windows.get('timer') !== window || window.isDestroyed()) return
    this.captureTimerGeometry(window)
    if (this.timerGeometrySaveTimeout) clearTimeout(this.timerGeometrySaveTimeout)
    this.timerGeometrySaveTimeout = setTimeout(() => this.flushTimerGeometry(), 250)
  }

  private flushTimerGeometry(persist = true): void {
    if (this.timerGeometrySaveTimeout) clearTimeout(this.timerGeometrySaveTimeout)
    this.timerGeometrySaveTimeout = null
    const timer = this.windows.get('timer')
    if (!timer || timer.isDestroyed()) return
    this.captureTimerGeometry(timer)
    if (persist) {
      try { writeDesktopConfig(this.config) }
      catch (error) { console.error('[HAKOBI] タイマーのサイズと位置を保存できませんでした', error) }
    }
  }

  private applyTimerGeometry(window: BrowserWindow): void {
    const [x, y] = window.getPosition()
    const [width, height] = window.getSize()
    const compact = this.config.preferences.timerCompact
    const layout = timerGeometry(compact, this.config.timerSizes?.[compact ? 'compact' : 'normal'],
      screen.getDisplayNearestPoint({ x, y }).workArea, { anchor: { x: x + width, y: y + height } })
    // Electron clamps setSize to the current minimum, so adjust it before changing modes.
    window.setMinimumSize(layout.minSize.width, layout.minSize.height)
    window.setMaximumSize(MAX_TIMER_SIZE.width, MAX_TIMER_SIZE.height)
    window.setBounds(layout.bounds)
  }

  private isGroupUrl(value: string): boolean {
    try { return new URL(value).origin === this.config.profile?.url } catch { return false }
  }

  private openExternal(url: string): void {
    try { if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url) } catch { /* Ignore unrecognized schemes. */ }
  }

  private openMain(todoId?: string): void {
    this.openMainWith(todoId ? { type: 'navigate', todoId } : null)
  }

  /** Opens the main window and delivers the command once its page can receive it. */
  private openMainWith(command: DesktopCommand | null): void {
    this.stopWaiting()
    const window = this.createRemoteWindow('main')
    if (command) {
      const deliver = (): void => this.sendCommand(command)
      if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', deliver)
      else deliver()
    }
  }

  /** Without write (the shortcut), the window keeps the side being written. */
  private openQuickWrite(write?: QuickWriteMode): void {
    this.createRemoteWindow('progress', { ...(write !== 'tweet' && this.state.taskId ? { todoId: this.state.taskId } : {}), ...(write ? { write } : {}) })
  }

  private sendCommand(command: DesktopCommand): void {
    const main = this.windows.get('main')
    if (main && !main.isDestroyed()) main.webContents.send('hakobi:command', command)
  }

  private unreadCount(): number {
    return this.state.userId ? this.state.unreadCount ?? 0 : 0
  }

  /** The Web UI is served by the team server, so it may be older than this app. */
  private supports(feature: string): boolean {
    return this.state.features?.includes(feature) ?? false
  }

  /** Only Web UIs that publish their task list can handle the native timer commands. */
  private timerControls(): boolean {
    return !!this.state.userId && this.serverVersion >= 1 && Array.isArray(this.state.recentTasks)
  }

  private showNotification(notification: DesktopNotification): void {
    const main = this.windows.get('main')
    if (!this.config.preferences.showNotifications || !Notification.isSupported()) return
    // The in-app bell already shows the change while the main window has focus.
    if (main && !main.isDestroyed() && main.isVisible() && main.isFocused()) return
    const now = Date.now()
    this.notificationTimes = this.notificationTimes.filter((time) => now - time < NOTIFICATION_BURST.windowMs)
    if (this.notificationTimes.length >= NOTIFICATION_BURST.limit) return
    this.notificationTimes.push(now)
    const generation = this.connectGeneration
    const toast = new Notification({ title: notification.title.slice(0, 120), body: notification.body.slice(0, 300), icon: defaultIcon(),
      silent: !this.config.preferences.notificationSound })
    const release = (): void => { this.shownNotifications.delete(toast) }
    toast.on('click', () => {
      release()
      if (this.shuttingDown || !this.config.profile) return
      // A notification from a previous group must not open an ID on the current server.
      if (generation !== this.connectGeneration) this.openMain()
      else this.openMainWith({ type: 'open-notification', notificationId: notification.notificationId })
    })
    toast.on('close', release)
    toast.on('failed', release)
    this.shownNotifications.add(toast)
    if (this.shownNotifications.size > 20) this.shownNotifications.delete(this.shownNotifications.values().next().value!)
    toast.show()
    if (main && !main.isDestroyed() && main.isVisible() && !main.isFocused()) main.flashFrame(true)
  }

  private applyOverlay(window: BrowserWindow): void {
    if (process.platform !== 'win32' || window.isDestroyed()) return
    const count = this.appliedBadge
    try { window.setOverlayIcon(count ? unreadBadgeImage(count) : null, count ? `未読の通知 ${count}件` : '') }
    catch (error) { console.error('[HAKOBI] 未読数のバッジを表示できませんでした', error) }
  }

  private applyUnreadBadge(): void {
    const count = this.unreadCount()
    if (count === this.appliedBadge) return
    this.appliedBadge = count
    this.tray?.setImage(count ? unreadTrayImage() : defaultIcon())
    if (process.platform === 'win32') for (const window of this.windows.values()) this.applyOverlay(window)
    else if (process.platform === 'darwin' || process.platform === 'linux') app.setBadgeCount(count)
  }

  private updateThumbar(): void {
    const main = this.windows.get('main')
    if (process.platform !== 'win32' || !main || main.isDestroyed() || !main.isVisible()) return
    const next = this.state.recentTasks?.[0]
    const nextLabel = next && !this.config.preferences.hideTaskTitle ? `「${next.title.slice(0, 40)}」の計測を開始` : '直前のタスクで計測を開始'
    const buttons: Electron.ThumbarButton[] = !this.timerControls() ? [] : [
      this.state.taskId
        ? { tooltip: '計測を停止', icon: thumbarImage('stop'), click: () => this.sendCommand({ type: 'timer-stop' }) }
        : { tooltip: next ? nextLabel : '計測できるタスクがありません', icon: thumbarImage('start'), flags: next ? ['enabled'] : ['disabled'],
          click: () => { if (next) this.sendCommand({ type: 'timer-start', todoId: next.id }) } },
      { tooltip: '進捗をすぐ書く', icon: thumbarImage('progress'), click: () => this.openQuickWrite('progress') },
      { tooltip: 'タスクを追加', icon: thumbarImage('add'), click: () => this.openMainWith({ type: 'quick-add' }) }
    ]
    try { main.setThumbarButtons(buttons) } catch (error) { console.error('[HAKOBI] タスクバーのボタンを更新できませんでした', error) }
  }

  /** 画面に渡す設定。PC の起動時に始めるかは Windows が覚えている */
  private preferences(): DesktopPreferences {
    return { ...this.config.preferences, launchAtLogin: launchesAtLogin() }
  }

  private updatePreferences(patch: Partial<DesktopPreferences>): DesktopPreferences {
    const { launchAtLogin, ...changes } = validatePreferences(patch)
    if (launchAtLogin !== undefined) setLaunchAtLogin(launchAtLogin)
    const previous = this.config.preferences
    const next = { ...previous, ...changes }
    this.flushTimerGeometry(false)
    // 前と同じキーでも、いま登録できていなければ登録し直す
    const requested = (['globalShortcutFocus', 'globalShortcutQuickAdd', 'globalShortcutExport', 'globalShortcutProgress'] as const).filter((key) =>
      key in changes && (previous[key] !== next[key] || (next[key] && !this.activeShortcuts.some((entry) => entry.action === key))))
    const shortcutsChanged = requested.length > 0
    if (shortcutsChanged) this.registerRemoteShortcuts(next, false, requested)
    try { writeDesktopConfig({ ...this.config, preferences: next }) }
    catch (error) {
      if (shortcutsChanged) this.registerRemoteShortcuts(previous)
      throw error
    }
    this.config.preferences = next
    const timer = this.windows.get('timer')
    if (timer && previous.timerCompact !== next.timerCompact) this.applyTimerGeometry(timer)
    timer?.setAlwaysOnTop(this.config.preferences.alwaysOnTop)
    if (!this.config.preferences.showTimer) { if (!this.askedAway) timer?.hide() }
    else if (this.state.userId && this.serverVersion >= 1) {
      if (patch.showTimer) this.raiseTimer()
      else this.createRemoteWindow('timer')
    }
    if (previous.idleMinutes > 0 && next.idleMinutes === 0) {
      this.away.reset()
      this.updateAway()
    }
    const preferences = this.preferences()
    for (const window of this.windows.values()) window.webContents.send('hakobi:command', { type: 'preferences', preferences })
    this.updateTray()
    return preferences
  }

  /** 答えずに隠した質問は「含める」と同じ扱いにして、あとからもう一度は聞かない */
  private hideTimer(): void {
    if (this.askedAway) this.away.answer(this.askedAway.from)
    this.updateAway()
    this.updatePreferences({ showTimer: false })
  }

  /** 右下のタイマーを、フォーカスは奪わずに、ほかの画面の前へ出す */
  private raiseTimer(): void {
    const timer = this.createRemoteWindow('timer')
    // moveTop() は隠れている窓も見せるので、読み込み中なら ready-to-show に任せる
    if (this.windowStatus.get(timer) === 'ready') timer.moveTop()
  }

  private checkAway(): void {
    if (this.openedLocal || this.config.preferences.idleMinutes <= 0) return
    this.away.check(Date.now(), powerMonitor.getSystemIdleTime(), this.config.preferences.idleMinutes)
    this.updateAway()
  }

  /** 離席の質問を右下のタイマーに出し、聞くことがなくなったら元の表示に戻す */
  private updateAway(): void {
    const next = this.away.question
    const asked = this.askedAway
    // 答えはサーバーに記録するので、新しい質問はつながってから出す
    const away = next && (this.state.online || next.from === asked?.from) ? next : null
    if (away?.from === asked?.from && away?.more === asked?.more) return
    const timer = this.windows.get('timer')
    if (timer && !timer.isDestroyed()) timer.webContents.send('hakobi:command', { type: 'away', away } satisfies DesktopCommand)
    if (away) this.raiseTimer()
    else if (!this.config.preferences.showTimer) timer?.hide()
    // 読み込めなかった窓を作り直すと closed で消えるので、最後に入れる
    this.askedAway = away
  }

  private registerRemoteShortcuts(prefs = this.config.preferences, allowPartial = false, requested: string[] = []): void {
    if (this.openedLocal || !this.config.profile) return
    const candidates: RemoteShortcut[] = [
      { action: 'globalShortcutFocus', key: prefs.globalShortcutFocus, label: 'メイン画面を開く', callback: () => this.openMain() },
      { action: 'globalShortcutQuickAdd', key: prefs.globalShortcutQuickAdd, label: 'タスクを追加', callback: () => { this.openMain(); this.sendCommand({ type: 'quick-add' }) } },
      { action: 'globalShortcutExport', key: prefs.globalShortcutExport, label: 'Markdownを書き出す', callback: () => { this.openMain(); this.sendCommand({ type: 'export' }) } },
      { action: 'globalShortcutProgress', key: prefs.globalShortcutProgress, label: '進捗をすぐ書く', callback: () => { if (this.state.userId && this.serverVersion >= 1) this.openQuickWrite() } }
    ]
    const entries = candidates.filter((entry) => entry.key)
    if (entries.length === this.activeShortcuts.length && entries.every((entry, index) => entry.action === this.activeShortcuts[index].action && entry.key === this.activeShortcuts[index].key)) return
    const previous = this.activeShortcuts
    globalShortcut.unregisterAll()
    let failed: RemoteShortcut | null = null
    const registered: RemoteShortcut[] = []
    const unavailable: RemoteShortcut[] = []
    try {
      for (const entry of entries) {
        failed = entry
        if (allowPartial) {
          try {
            if (globalShortcut.register(entry.key, entry.callback)) registered.push(entry)
            else unavailable.push(entry)
          } catch { unavailable.push(entry) }
        } else {
          // 変えていないキーがほかのアプリに取られていても、変えたキーの登録は止めない
          const changed = requested.includes(entry.action)
          if (changed && entries.some((other) => other !== entry && other.key === entry.key)) throw new Error('他の操作と重複しています。')
          let ok = false
          try { ok = globalShortcut.register(entry.key, entry.callback) } catch { /* 使えない形式のキー */ }
          if (ok) registered.push(entry)
          else if (changed) throw new Error('別のアプリで使われているか、他の操作と重複しています。')
        }
      }
      this.activeShortcuts = registered
      if (unavailable.length) { failed = unavailable[0]; throw new Error('起動時に一部のキーを登録できませんでした。') }
    } catch {
      const unrestored: string[] = []
      if (allowPartial) this.activeShortcuts = registered
      else {
        globalShortcut.unregisterAll()
        this.activeShortcuts = []
        for (const entry of previous) {
          try {
            if (globalShortcut.register(entry.key, entry.callback)) this.activeShortcuts.push(entry)
            else unrestored.push(entry.key)
          } catch { unrestored.push(entry.key) }
        }
      }
      const message = allowPartial
        ? unavailable.map((entry) => `「${entry.label}」のショートカット（${entry.key}）を登録できませんでした。`).join('\n')
        : `「${failed?.label ?? '操作'}」のショートカット（${failed?.key ?? ''}）を登録できませんでした。`
      const detail = `別のアプリで使われているか、キーの形式が正しくないか、他の操作と重複しています。設定は変更していません。${allowPartial ? '登録できたほかのキーは使用できます。' : ''}別のキーを選んでください。${unrestored.length ? `\n以前のキー（${unrestored.join('、')}）も復元できませんでした。設定画面で変更してください。` : ''}`
      const options: Electron.MessageBoxOptions = { type: 'warning', title: 'HAKOBI — ショートカット設定', message, detail, buttons: ['閉じる'] }
      const main = this.windows.get('main')
      const result = main && !main.isDestroyed() ? dialog.showMessageBox(main, options) : dialog.showMessageBox(options)
      void result.catch((error) => console.error('[HAKOBI] ショートカットの案内を表示できませんでした', error))
      throw new Error(`${message} ${detail}`)
    }
  }

  private createRemoteTray(): void {
    if (!this.tray) {
      this.tray = new Tray(defaultIcon())
      this.tray.on('click', () => this.reveal())
      this.trayTick = setInterval(() => this.updateTrayTooltip(), 1000)
    }
    this.updateTray()
  }

  private taskLabel(): string {
    if (!this.windows.has('main')) return 'サーバーにつながるのを待っています'
    return this.state.taskId ? this.config.preferences.hideTaskTitle ? '作業中' : this.state.taskTitle || '作業中' : 'タイマー停止中'
  }

  private updateTrayTooltip(): void {
    if (!this.tray) return
    const elapsed = this.state.startTime ? Math.max(0, Math.floor((Date.now() + (this.state.clockOffsetMs ?? 0) - Date.parse(this.state.startTime)) / 1000)) : 0
    const clock = `${Math.floor(elapsed / 3600)}:${String(Math.floor(elapsed / 60) % 60).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`
    const unread = this.unreadCount()
    // Windows truncates tray tooltips, so a long task title must not push out the clock or unread count.
    this.tray.setToolTip([`HAKOBI | ${this.config.profile?.name}`,
      `${this.taskLabel().slice(0, 40)}${this.state.taskId ? ` ${clock}` : ''}${this.state.online || !this.windows.has('main') ? '' : '（接続確認中）'}`,
      ...(unread ? [`未読の通知 ${unread}件`] : [])].join('\n').slice(0, 120))
  }

  private timerMenu(): Electron.MenuItemConstructorOptions[] {
    if (!this.timerControls()) return []
    const recent = this.state.recentTasks ?? []
    return [
      ...(this.state.taskId ? [{ label: '計測を停止', click: () => this.sendCommand({ type: 'timer-stop' }) }] : []),
      ...(recent.length ? [
        { type: 'separator' as const },
        { label: this.state.taskId ? '別のタスクに切り替える' : '計測を開始する', enabled: false },
        // Titles stay visible here even with hideTaskTitle: the menu opens only on request, to choose a task.
        ...recent.map((task) => ({ label: `　${menuLabel(task.title)}`, click: () => this.sendCommand({ type: 'timer-start', todoId: task.id }) }))
      ] : [])
    ]
  }

  private updateTray(): void {
    if (!this.tray) return
    this.updateTrayTooltip()
    this.applyUnreadBadge()
    const ready = !!this.state.userId && this.serverVersion >= 1
    // Older Web UIs publish no unread count and cannot open notifications on request.
    const notifications = !!this.state.userId && this.state.unreadCount !== undefined
    const unread = this.unreadCount()
    const pausedUntil = this.state.popupsPausedUntil
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: menuLabel(`HAKOBI — ${this.config.profile?.name}`), enabled: false },
      { label: menuLabel(this.taskLabel()), enabled: false },
      ...this.timerMenu(),
      { type: 'separator' },
      ...(notifications ? [{ label: unread ? `通知を見る（未読 ${unread}件）` : '通知を見る', click: () => this.openMainWith({ type: 'open-notification' }) }] : []),
      { label: 'メイン画面を開く', click: () => this.reveal() },
      { label: '右下タイマーを表示', enabled: ready, click: () => this.updatePreferences({ showTimer: true }) },
      { label: '進捗をすぐ書く', enabled: ready, click: () => this.openQuickWrite('progress') },
      ...(ready && this.supports('tweet') ? [{ label: 'つぶやく', click: () => this.openQuickWrite('tweet') }] : []),
      ...(notifications ? [{ label: 'デスクトップに通知を表示', type: 'checkbox' as const, checked: this.config.preferences.showNotifications,
        click: () => this.updatePreferences({ showNotifications: !this.config.preferences.showNotifications }) }] : []),
      ...(notifications && this.config.preferences.showNotifications && this.supports('pause-popups') ? [pausedUntil
        ? { label: `ポップアップを再開する（${clockTime(pausedUntil)}まで停止中）`, click: () => this.sendCommand({ type: 'pause-popups', until: null }) }
        : { label: 'ポップアップを1時間止める', click: () => this.sendCommand({ type: 'pause-popups', until: Date.now() + POPUP_PAUSE_MS }) }] : []),
      { label: '接続先を変更', click: () => this.showConnectionSettings() },
      ...(this.serverVersion < 1 && this.windows.has('main') ? [{ label: '追加機能にはサーバーの更新が必要です', enabled: false }] : []),
      { type: 'separator' },
      { label: 'HAKOBIを終了', click: () => app.quit() }
    ]))
    this.updateThumbar()
    this.updateJumpList()
  }

  /** タスクバーのアイコンの右クリック（ジャンプリスト）を、トレイのメニューと同じ内容にそろえる */
  private updateJumpList(): void {
    if (this.openedLocal || !this.config.profile) return
    const ready = !!this.state.userId && this.serverVersion >= 1
    applyWindowsJumpList({
      timerControls: this.timerControls(),
      runningLabel: this.state.taskId ? this.taskLabel() : null,
      // トレイのメニューと同じく、選ぶときに見るものなのでタスク名は出す
      recentTasks: (this.state.recentTasks ?? []).map((task) => ({ id: task.id, title: task.title })),
      unread: this.state.userId && this.state.unreadCount !== undefined ? this.unreadCount() : null,
      ready,
      tweet: this.supports('tweet')
    })
  }

  private assertRemote(event: IpcMainInvokeEvent): WindowKind {
    const entry = [...this.windows.entries()].find(([, window]) => window.webContents === event.sender)
    if (!entry || event.senderFrame !== event.sender.mainFrame || !this.isGroupUrl(event.senderFrame.url)) throw new Error('許可されていない画面です。')
    return entry[0]
  }

  private assertLauncher(event: IpcMainInvokeEvent): void {
    if (!this.launcher || this.launcher.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) throw new Error('許可されていない画面です。')
    const url = new URL(event.senderFrame.url)
    const dev = is.dev && process.env['ELECTRON_RENDERER_URL'] ? new URL(process.env['ELECTRON_RENDERER_URL']).origin : null
    if (!(url.protocol === 'file:' || url.origin === dev) || url.hash !== '#hakobi-launcher') throw new Error('許可されていない画面です。')
  }

  private validId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\r\n\0]/.test(value)
  }

  private registerBridge(): void {
    const remote = (channel: string, handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void => {
      ipcMain.handle(channel, (event, ...args) => { this.assertRemote(event); return handler(event, ...args) })
    }
    remote('hakobi:context', (): DesktopContext => {
      this.checkAway()
      return { version: 1, serverVersion: this.serverVersion,
        groupName: this.config.profile!.name, serverUrl: this.config.profile!.url, preferences: this.preferences(),
        appVersion: app.getVersion(), away: this.askedAway }
    })
    remote('hakobi:preferences', (_event, patch) => this.updatePreferences(patch))
    remote('hakobi:main', (_event, todoId) => { if (todoId !== undefined && !this.validId(todoId)) throw new Error('タスクが不正です。'); this.openMain(todoId) })
    remote('hakobi:timer', () => { if (this.serverVersion >= 1 && this.state.userId) this.updatePreferences({ showTimer: true }) })
    remote('hakobi:progress', (_event, todoId) => {
      if (todoId !== undefined && !this.validId(todoId)) throw new Error('タスクが不正です。')
      if (this.serverVersion < 1 || !this.state.userId) return
      // タスクを指定するのは、タイマーの「進捗を書く」だけ
      if (todoId) this.createRemoteWindow('progress', { todoId, write: 'progress' })
      else this.openQuickWrite()
    })
    remote('hakobi:gantt', () => { this.createRemoteWindow('gantt') })
    remote('hakobi:report', () => { this.createRemoteWindow('report') })
    remote('hakobi:other-draft', event => hasDraft([...this.windows.values()], event.sender))
    remote('hakobi:connection', () => this.showConnectionSettings())
    remote('hakobi:hide', (event) => {
      const kind = this.assertRemote(event)
      this.windows.get(kind)?.hide()
      if (kind === 'timer') this.hideTimer()
    })
    remote('hakobi:answer-away', (event, from) => {
      if (this.assertRemote(event) !== 'timer' || typeof from !== 'number') throw new Error('操作が不正です。')
      this.away.answer(from)
      this.updateAway()
    })
    remote('hakobi:resize-timer', (event, compact) => {
      if (this.assertRemote(event) !== 'timer' || typeof compact !== 'boolean') throw new Error('操作が不正です。')
      this.updatePreferences({ timerCompact: compact })
    })
    remote('hakobi:state', (event, state: DesktopState) => {
      if (this.assertRemote(event) !== 'main') return
      if (!state || typeof state.online !== 'boolean' || typeof state.taskTitle !== 'string' || state.taskTitle.length > 1000 ||
          (state.userId !== null && !this.validId(state.userId)) || (state.taskId !== null && !this.validId(state.taskId)) ||
          (state.clockOffsetMs !== undefined && (typeof state.clockOffsetMs !== 'number' || !Number.isFinite(state.clockOffsetMs) || !Number.isFinite(new Date(Date.now() + state.clockOffsetMs).getTime()))) ||
          (state.startTime !== null && (typeof state.startTime !== 'string' || !Number.isFinite(Date.parse(state.startTime)))) ||
          (state.recentTasks !== undefined && (!Array.isArray(state.recentTasks) || state.recentTasks.length > 20 ||
            !state.recentTasks.every((task) => task && this.validId(task.id) && typeof task.title === 'string' && task.title.length <= 1000))) ||
          (state.features !== undefined && (!Array.isArray(state.features) || state.features.length > 50 ||
            !state.features.every((feature) => typeof feature === 'string' && feature.length <= 50))) ||
          (state.popupsPausedUntil != null && !Number.isFinite(state.popupsPausedUntil)) ||
          (state.unreadCount !== undefined && (!Number.isSafeInteger(state.unreadCount) || state.unreadCount < 0))) throw new Error('状態が不正です。')
      // The server-hosted UI may be newer than this app, so a longer list is trimmed rather than refused.
      const recentTasks: DesktopTaskShortcut[] | undefined = state.recentTasks?.slice(0, DESKTOP_RECENT_TASK_LIMIT).map(({ id, title }) => ({ id, title }))
      const signedOut = this.state.userId && !state.userId
      const menuChanged = this.state.userId !== state.userId || this.state.taskId !== state.taskId || this.state.taskTitle !== state.taskTitle || this.state.startTime !== state.startTime || this.state.online !== state.online ||
        this.state.unreadCount !== state.unreadCount || this.state.popupsPausedUntil !== state.popupsPausedUntil ||
        JSON.stringify([this.state.recentTasks, this.state.features]) !== JSON.stringify([recentTasks, state.features])
      this.state = { userId: state.userId, taskId: state.taskId, taskTitle: state.taskTitle, startTime: state.startTime, online: state.online,
        clockOffsetMs: state.clockOffsetMs ?? 0, recentTasks, unreadCount: state.unreadCount, features: state.features,
        popupsPausedUntil: state.popupsPausedUntil }
      // ログインが切れていたら、待っていても通知は届かないので、ログイン画面を出す
      if (this.quiet && !state.userId) this.openMain()
      // 質問を出せない古い画面のときは、操作した時刻も残さない
      this.away.follow(this.supports('away') && state.userId && state.taskId && state.startTime
        ? { userId: state.userId, start: Date.parse(state.startTime) - (state.clockOffsetMs ?? 0) } : null)
      if (signedOut) {
        this.flushTimerGeometry()
        for (const kind of ['timer', 'progress', 'gantt', 'report'] as const) this.windows.get(kind)?.destroy()
      } else if (state.userId && this.config.preferences.showTimer && this.serverVersion >= 1 && !this.windows.has('timer')) {
        this.createRemoteWindow('timer')
      }
      this.updateAway()
      if (menuChanged) this.updateTray()
      else this.updateTrayTooltip()
      if (state.userId && this.pendingLaunchAction) {
        try { this.runLaunchAction(this.pendingLaunchAction) }
        catch (error) { console.error('[HAKOBI] タスクバーの操作を実行できませんでした', error) }
      }
    })
    remote('hakobi:notify', (event, notification: DesktopNotification) => {
      if (this.assertRemote(event) !== 'main' || !this.state.userId) return
      if (!notification || typeof notification.title !== 'string' || !notification.title.trim() || notification.title.length > 200 ||
          typeof notification.body !== 'string' || notification.body.length > 1000 ||
          (notification.notificationId !== undefined && !this.validId(notification.notificationId))) throw new Error('通知が不正です。')
      this.showNotification({ notificationId: notification.notificationId, title: notification.title, body: notification.body })
    })
    remote('hakobi:error', (event, message) => {
      if (this.assertRemote(event) !== 'main') return
      if (typeof message !== 'string' || !message.trim() || message.length > 500) throw new Error('メッセージが不正です。')
      const options: Electron.MessageBoxOptions = { type: 'error', title: 'HAKOBI', message, buttons: ['閉じる'] }
      const main = this.windows.get('main')
      // A sheet on a hidden window would never appear, so only attach to a visible main window.
      const result = main && !main.isDestroyed() && main.isVisible() ? dialog.showMessageBox(main, options) : dialog.showMessageBox(options)
      void result.catch((error) => console.error('[HAKOBI] エラーを表示できませんでした', error))
    })
    const launcher = (channel: string, handler: (...args: any[]) => unknown): void => {
      ipcMain.handle(channel, (event, ...args) => { this.assertLauncher(event); return handler(...args) })
    }
    launcher('hakobi-launcher:state', () => this.launcherState())
    launcher('hakobi-launcher:connect', (profile) => this.connect(profile))
    launcher('hakobi-launcher:retry', () => this.config.profile ? this.connect(this.config.profile) : undefined)
    launcher('hakobi-launcher:cancel', () => { if (this.launcherState().canCancel && !this.connecting) this.launcher?.close() })
    launcher('hakobi-launcher:local', async () => {
      if (this.connecting) return
      const previousMode = this.config.mode
      const adopt = (): void => {
        const next = { ...this.config, mode: 'local' as const }
        writeDesktopConfig(next)
        this.config = next
        // 個人用の設定には「PCの起動時に始める」がなく、残すと外せなくなる
        try { if (launchesAtLogin()) setLaunchAtLogin(false) } catch (error) { console.error('[HAKOBI] PCの起動時に始める設定を外せませんでした', error) }
      }
      // つながる前にトレイで待っていたときも始め直して、チーム用のトレイを残さない
      if (this.windows.size || this.tray || this.openedLocal) {
        if (await this.restart(adopt)) return
        this.message = KEPT_INPUT
        this.pushLauncherState()
      } else {
        adopt()
        this.openedLocal = true
        applyWindowsJumpList(false)
        // 個人用のデータを開けずに終わるときは、次もチームの接続画面から始められるようにする
        if (this.startLocal() === false && previousMode === 'server') {
          this.config.mode = previousMode
          writeDesktopConfig(this.config)
        }
        this.launcher?.destroy()
        this.launcher = null
      }
    })
  }
}
