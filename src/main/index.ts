import { app, BrowserWindow, dialog, shell } from 'electron'
import fs from 'fs'
import { guardQuit, guardWindow } from './unload'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { openLocalData } from './local-data'
import { runArchiveCleanupSafely } from './archive'
import { prepareRestore, runDailyBackup, takeRestoreNotice } from './local-backup'
import { registerIpcHandlers } from './ipc'
import { createTray, destroyTray, updateTrayIcon } from './tray'
import { registerShortcuts, unregisterShortcuts } from './shortcuts'
import { loadAppIcon } from './icon'
import { isFirstLaunch } from './config'
import { startDueNotifications } from './notifications'
import { DesktopController } from './desktop-controller'
import { LOGIN_ARGUMENT } from './login-item'
import { parseLaunchRequest, WINDOWS_APP_ID } from './windows-branding'

let mainWindow: BrowserWindow | null = null
let ganttWindow: BrowserWindow | null = null
let taskReportWindow: BrowserWindow | null = null
let desktopController: DesktopController | null = null
/** 個人用のデータを開けた（または、これから初めて設定する）。案内を出しているあいだや終了のときは画面を作らない */
let localReady = false
/** バックアップから戻しているあいだ。窓を閉じてデータを入れ替えるので、画面を作らない */
let restoring = false
const DEV_USER_DATA_DIR = join(app.getPath('appData'), 'ToDo-dev')
const DEV_RENDERER_RETRY_LIMIT = 20
const DEV_RENDERER_RETRY_DELAY_MS = 500
const windowRetryState = new WeakMap<BrowserWindow, { hash: string; attempts: number; timer: NodeJS.Timeout | null }>()
const DEV_LOG_PATH = join(process.cwd(), 'dev-main.log')

function debugLog(...args: unknown[]): void {
  if (is.dev) {
    console.log('[main]', ...args)
    try {
      fs.appendFileSync(DEV_LOG_PATH, `[${new Date().toISOString()}] ${args.map((arg) => {
        if (typeof arg === 'string') return arg
        try {
          return JSON.stringify(arg)
        } catch {
          return String(arg)
        }
      }).join(' ')}\n`)
    } catch {
      // ignore logging failures in dev diagnostics
    }
  }
}

if (is.dev) {
  app.setPath('userData', DEV_USER_DATA_DIR)
} else {
  // Product-name changes must not hide existing ToDo data or preferences.
  const candidates = ['ToDo', 'todo-app'].map((name) => join(app.getPath('appData'), name))
  const existing = candidates.find((dir) => fs.existsSync(join(dir, 'config.json')) || fs.existsSync(join(dir, 'hakobi-desktop.json')))
  app.setPath('userData', existing ?? candidates[0])
}
app.setName('HAKOBI')

const gotSingleInstanceLock = app.requestSingleInstanceLock()

function loadRendererWindow(targetWindow: BrowserWindow, hash = ''): void {
  debugLog('loadRendererWindow', { hash, rendererUrl: process.env['ELECTRON_RENDERER_URL'] ?? null })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const rendererUrl = new URL(process.env['ELECTRON_RENDERER_URL'])
    rendererUrl.hash = hash
    void targetWindow.loadURL(rendererUrl.toString()).catch((error) => {
      console.error(`[window:${hash || 'main'}] loadURL failed:`, error)
      scheduleRendererRetry(targetWindow)
    })
    return
  }

  if (hash) {
    void targetWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash }).catch((error) => {
      console.error(`[window:${hash}] loadFile failed:`, error)
    })
    return
  }

  void targetWindow.loadFile(join(__dirname, '../renderer/index.html')).catch((error) => {
    console.error('[window:main] loadFile failed:', error)
  })
}

function scheduleRendererRetry(targetWindow: BrowserWindow): void {
  if (!is.dev || !process.env['ELECTRON_RENDERER_URL'] || targetWindow.isDestroyed()) return

  const retryState = windowRetryState.get(targetWindow)
  if (!retryState || retryState.timer || retryState.attempts >= DEV_RENDERER_RETRY_LIMIT) return

  retryState.attempts += 1
  retryState.timer = setTimeout(() => {
    retryState.timer = null
    if (targetWindow.isDestroyed()) return
    loadRendererWindow(targetWindow, retryState.hash)
  }, DEV_RENDERER_RETRY_DELAY_MS)
}

function attachWindowDiagnostics(targetWindow: BrowserWindow, hash = ''): void {
  const retryState = { hash, attempts: 0, timer: null as NodeJS.Timeout | null }
  windowRetryState.set(targetWindow, retryState)

  targetWindow.webContents.on('did-finish-load', () => {
    debugLog('did-finish-load', { hash: hash || 'main' })
    retryState.attempts = 0
    if (retryState.timer) {
      clearTimeout(retryState.timer)
      retryState.timer = null
    }
  })

  targetWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return
    console.error(`[window:${hash || 'main'}] did-fail-load`, { errorCode, errorDescription, validatedURL })
    scheduleRendererRetry(targetWindow)
  })

  targetWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[window:${hash || 'main'}] render-process-gone`, details)
  })

  targetWindow.webContents.on('unresponsive', () => {
    console.error(`[window:${hash || 'main'}] renderer became unresponsive`)
  })

  targetWindow.webContents.on('did-start-loading', () => {
    debugLog('did-start-loading', { hash: hash || 'main' })
  })

  targetWindow.on('closed', () => {
    debugLog('window closed', { hash: hash || 'main' })
    if (retryState.timer) clearTimeout(retryState.timer)
    windowRetryState.delete(targetWindow)
  })
}

function attachExternalLinkGuard(targetWindow: BrowserWindow): void {
  targetWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
}

function createWindow(): void {
  debugLog('createWindow')
  const icon = loadAppIcon()
  const defaults = { width: 1200, height: 800, minWidth: 800, minHeight: 600 }
  const placement = desktopController?.mainWindowPlacement(defaults)

  mainWindow = new BrowserWindow({
    ...(placement ?? defaults),
    show: is.dev,
    autoHideMenuBar: true,
    title: 'HAKOBI',
    icon,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  const target = mainWindow
  const show = (placement && desktopController?.rememberMainWindow(target, placement)) ?? (() => target.show())

  mainWindow.on('ready-to-show', () => {
    debugLog('main ready-to-show')
    show()
  })

  mainWindow.on('closed', () => {
    debugLog('main closed')
    mainWindow = null
  })

  mainWindow.on('close', (event) => {
    if (!app.isQuitting && !is.dev) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  attachExternalLinkGuard(mainWindow)
  attachWindowDiagnostics(mainWindow)
  loadRendererWindow(mainWindow)
}

function openGanttWindow(): void {
  debugLog('openGanttWindow')
  if (ganttWindow && !ganttWindow.isDestroyed()) {
    if (is.dev) {
      loadRendererWindow(ganttWindow, 'gantt-only')
    }
    if (ganttWindow.isMinimized()) ganttWindow.restore()
    ganttWindow.show()
    ganttWindow.focus()
    return
  }

  const icon = loadAppIcon()

  ganttWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    show: is.dev,
    autoHideMenuBar: true,
    title: 'ガント - HAKOBI',
    icon,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // 画面の題名（HAKOBI）に替わると、タスクバーでメイン画面と見分けられない
  ganttWindow.on('page-title-updated', (event) => event.preventDefault())

  ganttWindow.on('ready-to-show', () => {
    debugLog('gantt ready-to-show')
    ganttWindow?.show()
  })

  ganttWindow.on('closed', () => {
    debugLog('gantt closed')
    ganttWindow = null
  })

  attachExternalLinkGuard(ganttWindow)
  attachWindowDiagnostics(ganttWindow, 'gantt-only')
  loadRendererWindow(ganttWindow, 'gantt-only')
}

function openTaskReportWindow(): void {
  debugLog('openTaskReportWindow')
  if (taskReportWindow && !taskReportWindow.isDestroyed()) {
    if (is.dev) {
      loadRendererWindow(taskReportWindow, 'task-report-only')
    }
    if (taskReportWindow.isMinimized()) taskReportWindow.restore()
    taskReportWindow.show()
    taskReportWindow.focus()
    return
  }

  const icon = loadAppIcon()

  taskReportWindow = new BrowserWindow({
    width: 1000,
    height: 960,
    minWidth: 720,
    minHeight: 560,
    show: is.dev,
    autoHideMenuBar: true,
    title: 'タスク別レポート',
    icon,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  taskReportWindow.on('ready-to-show', () => {
    debugLog('taskReport ready-to-show')
    taskReportWindow?.show()
  })

  taskReportWindow.on('closed', () => {
    debugLog('taskReport closed')
    taskReportWindow = null
  })

  attachExternalLinkGuard(taskReportWindow)
  attachWindowDiagnostics(taskReportWindow, 'task-report-only')
  loadRendererWindow(taskReportWindow, 'task-report-only')
}

/** バックアップから戻して、アプリを開き直す。書きかけがあって入力を続けるなら、何も変えずに false */
async function restoreBackup(name: unknown): Promise<boolean> {
  if (!desktopController) return false
  const restore = prepareRestore(name)
  try {
    return await desktopController.restart(() => {
      restore.keepCurrent()
      restoring = true
      localReady = false
      unregisterShortcuts()
      destroyTray()
      // 画面の自動保存が、古い画面の文を戻したデータに書かないよう、先に窓を閉じる
      // ここから先は窓がないので、何があっても開き直すところまで進める
      try {
        for (const window of BrowserWindow.getAllWindows()) window.destroy()
        const problem = restore.replace()
        if (problem) {
          dialog.showMessageBoxSync({
            type: 'error', title: 'HAKOBI — バックアップ', message: 'バックアップから戻せませんでした',
            detail: `${problem}\n\nアプリを開き直します。`, buttons: ['閉じる'], noLink: true
          })
        }
      } catch (error) { console.error('[HAKOBI] バックアップから戻す途中で失敗しました', error) }
    })
  } finally {
    if (!restoring) restore.cancel()
  }
}

/** メイン画面を前に出して、読み込みが済んでから移り先を伝える */
function navigateMainWindow(channel: 'navigation:openTodo' | 'navigation:openPlan', todoId?: string): void {
  const revealMainWindow = (): void => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    mainWindow.webContents.send(channel, todoId)
  }

  if (restoring) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    if (!mainWindow) return
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(revealMainWindow, 50)
    })
    return
  }

  if (mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(revealMainWindow, 50)
    })
    return
  }

  revealMainWindow()
}

const openTodoInMainWindow = (todoId: string): void => navigateMainWindow('navigation:openTodo', todoId)

const watchDueNotifications = (): void => startDueNotifications((todoIds) => {
  if (todoIds.length === 1) openTodoInMainWindow(todoIds[0])
  else navigateMainWindow('navigation:openPlan')
})

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    debugLog('second-instance')
    // もう動いているところへ PC の起動時の分が重なっても、画面を前に出さない
    if (argv.includes(LOGIN_ARGUMENT)) return
    if (desktopController) {
      // Taskbar jump list entries start a second instance carrying their action.
      const action = parseLaunchRequest(argv)
      if (action) desktopController.runLaunchAction(action)
      else desktopController.reveal()
      return
    }
    if (!mainWindow) {
      createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    try {
      fs.writeFileSync(DEV_LOG_PATH, '')
    } catch {
      // ignore logging failures in dev diagnostics
    }
    debugLog('app.whenReady')
    electronApp.setAppUserModelId(WINDOWS_APP_ID)

    app.on('browser-window-created', (_, window) => {
      debugLog('browser-window-created', { id: window.id })
      guardWindow(window)
      optimizer.watchWindowShortcuts(window)
    })

    desktopController = new DesktopController(() => {
      let cleanupWarning: string | null = null
      let restored: ReturnType<typeof takeRestoreNotice> = null
      if (!isFirstLaunch()) {
        if (!openLocalData()) {
          app.quit()
          return false
        }
        restored = takeRestoreNotice()
        // 保持期間の整理で消える分も残るように、整理より前に取る
        runDailyBackup()
        cleanupWarning = runArchiveCleanupSafely()
        watchDueNotifications()
      }
      localReady = true
      createWindow()
      if (mainWindow) {
        createTray(mainWindow, loadAppIcon(), () => desktopController?.showConnectionSettings())
        registerIpcHandlers(mainWindow, updateTrayIcon, openGanttWindow, openTodoInMainWindow, openTaskReportWindow, watchDueNotifications, restoreBackup)
        registerShortcuts(mainWindow)
        if (restored) {
          const { message, detail } = restored
          const target = mainWindow
          target.once('ready-to-show', () => {
            if (!target.isDestroyed()) void dialog.showMessageBox(target, { type: 'info', title: 'HAKOBI — バックアップ', message, detail, buttons: ['閉じる'] }).catch(console.error)
          })
        }
        if (cleanupWarning) {
          const warning = cleanupWarning
          const target = mainWindow
          target.once('ready-to-show', () => {
            if (!target.isDestroyed()) void dialog.showMessageBox(target, { type: 'warning', title: 'HAKOBI — データ保持期間', message: 'データの整理をスキップしました', detail: warning, buttons: ['閉じる'] }).catch(console.error)
          })
        }
      }
      return true
    }, () => {
      if (!localReady) return
      if (!mainWindow || mainWindow.isDestroyed()) createWindow()
      if (mainWindow?.isMinimized()) mainWindow.restore()
      mainWindow?.show()
      mainWindow?.focus()
    })
    desktopController.start(process.argv.includes(LOGIN_ARGUMENT))
    const launchAction = parseLaunchRequest(process.argv)
    if (launchAction) desktopController.runLaunchAction(launchAction)

    app.on('activate', () => {
      if (desktopController) {
        desktopController.reveal()
        return
      }
      if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow()
      } else {
        mainWindow?.show()
      }
    })
  })
}

app.on('before-quit', guardQuit)

app.on('will-quit', () => {
  debugLog('will-quit')
  desktopController?.dispose()
  unregisterShortcuts()
  destroyTray()
})

app.on('window-all-closed', () => {
  debugLog('window-all-closed')
  if (is.dev && !restoring) {
    app.quit()
  }
})

declare global {
  namespace Electron {
    interface App {
      isQuitting: boolean
    }
  }
}
