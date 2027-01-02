import { app, BrowserWindow, dialog, type WebContents } from 'electron'

/** ログアウトや終了で一部の窓だけ先に閉じてしまわないよう、閉じる前に全窓を調べる。 */
export async function hasDraft(windows: BrowserWindow[], except?: WebContents): Promise<boolean> {
  const results = await Promise.all(windows.map(async window => {
    if (window.isDestroyed() || window.webContents === except || window.webContents.isCrashed()) return false
    const contents = window.webContents
    let timeout: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        contents.executeJavaScript("!window.dispatchEvent(new Event('hakobi-check-drafts', { cancelable: true }))"),
        new Promise<boolean>(resolve => { timeout = setTimeout(() => resolve(!window.isDestroyed()), 3000) })
      ])
    } catch {
      return !window.isDestroyed()
    } finally {
      clearTimeout(timeout)
    }
  }))
  return results.some(Boolean)
}

const QUIT = { detail: '入力中の変更を破棄して終了しますか？', button: '破棄して終了' }
const CLOSE = { detail: 'この画面で入力中の変更を破棄しますか？', button: '変更を破棄' }

function confirmDiscard({ detail, button }: typeof QUIT): boolean {
  return dialog.showMessageBoxSync({
    type: 'warning', title: 'HAKOBI', message: '未保存の変更があります', detail,
    buttons: ['入力を続ける', button], defaultId: 0, cancelId: 0
  }) === 1
}

/** 接続し直すと開いている画面を作り直すので、先に書きかけを調べて聞く。続けてよければ true */
export async function confirmReconnect(windows: BrowserWindow[]): Promise<boolean> {
  return !await hasDraft(windows) || confirmDiscard({ detail: '接続し直すと、入力中の変更は失われます。変更を破棄して接続しますか？', button: '破棄して接続' })
}

let checking = false
let approved = false
let discardApproved = false

export function guardWindow(window: BrowserWindow): void {
  window.webContents.on('will-prevent-unload', event => {
    // このイベントでは preventDefault が、画面側の引き止めを取り消す。
    if (discardApproved || confirmDiscard(app.isQuitting ? QUIT : CLOSE)) event.preventDefault()
    else {
      approved = false
      app.isQuitting = false
    }
  })
}

/**
 * 書きかけを調べて聞いてから終了する。before は、終了すると決まってから行う（入力を続けるなら何も変えない）。
 * 終了しなかったら false
 */
export async function confirmQuit(before?: () => void): Promise<boolean> {
  if (checking) return false
  checking = true
  try {
    const dirty = await hasDraft(BrowserWindow.getAllWindows())
    if (dirty && !confirmDiscard(QUIT)) return false
    before?.()
    discardApproved = dirty
    approved = true
  } finally {
    checking = false
  }
  app.quit()
  return true
}

export function guardQuit(event: Electron.Event): void {
  if (approved) {
    app.isQuitting = true
    return
  }
  if (!BrowserWindow.getAllWindows().length) return
  event.preventDefault()
  void confirmQuit()
}
