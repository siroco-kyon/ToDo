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

function confirmDiscard(quitting: boolean): boolean {
  return dialog.showMessageBoxSync({
    type: 'warning', title: 'HAKOBI', message: '未保存の変更があります',
    detail: quitting ? '入力中の変更を破棄して終了しますか？' : 'この画面で入力中の変更を破棄しますか？',
    buttons: ['入力を続ける', quitting ? '破棄して終了' : '変更を破棄'], defaultId: 0, cancelId: 0
  }) === 1
}

let checking = false
let approved = false
let discardApproved = false

export function guardWindow(window: BrowserWindow): void {
  window.webContents.on('will-prevent-unload', event => {
    // このイベントでは preventDefault が、画面側の引き止めを取り消す。
    if (discardApproved || confirmDiscard(app.isQuitting)) event.preventDefault()
    else {
      approved = false
      app.isQuitting = false
    }
  })
}

export function guardQuit(event: Electron.Event): void {
  if (approved) {
    app.isQuitting = true
    return
  }
  const windows = BrowserWindow.getAllWindows()
  if (!windows.length) return
  event.preventDefault()
  if (checking) return
  checking = true
  void hasDraft(windows).then(dirty => {
    checking = false
    if (dirty && !confirmDiscard(true)) return
    discardApproved = dirty
    approved = true
    app.quit()
  })
}
