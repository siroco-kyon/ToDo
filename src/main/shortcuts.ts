import { globalShortcut, BrowserWindow, dialog } from 'electron'
import { getSetting, setSetting } from './db'
import { acceleratorProblem, normalizeAccelerator } from '../shared/accelerator'

type ShortcutKey = 'globalShortcutQuickAdd' | 'globalShortcutExport' | 'globalShortcutFocus'

const SHORTCUTS: Record<ShortcutKey, { label: string; fallback: string; run: (window: BrowserWindow) => void }> = {
  globalShortcutQuickAdd: { label: 'クイック追加モーダル', fallback: 'CommandOrControl+Alt+N', run: (window) => {
    window.show()
    window.focus()
    window.webContents.send('shortcut:quickAdd')
  } },
  globalShortcutExport: { label: 'Markdownコピー', fallback: 'CommandOrControl+Alt+E', run: (window) => {
    window.show()
    window.focus()
    window.webContents.send('shortcut:export')
  } },
  globalShortcutFocus: { label: 'アプリを最前面に表示', fallback: 'CommandOrControl+Alt+T', run: (window) => {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  } }
}

let _mainWindow: BrowserWindow | null = null
const active = new Map<ShortcutKey, string>()

/** 登録できたら true。使えないキーでは Electron が例外を出すので、ほかのキーの登録を止めないように受け止める */
function register(key: ShortcutKey, accelerator: string): boolean {
  try {
    if (!globalShortcut.register(accelerator, () => { if (_mainWindow) SHORTCUTS[key].run(_mainWindow) })) return false
  } catch { return false }
  active.set(key, accelerator)
  return true
}

/** 登録できなかったものを、画面に出す文で返す */
function doRegister(): string[] {
  const failed: string[] = []
  for (const key of Object.keys(SHORTCUTS) as ShortcutKey[]) {
    let accelerator = SHORTCUTS[key].fallback
    try { accelerator = normalizeAccelerator(getSetting(key) ?? accelerator) } catch { /* DB未初期化時はデフォルト値を使用 */ }
    if (!register(key, accelerator)) failed.push(`「${SHORTCUTS[key].label}」（${accelerator.replace('CommandOrControl', 'Ctrl')}）`)
  }
  return failed
}

export function registerShortcuts(mainWindow: BrowserWindow): void {
  _mainWindow = mainWindow
  const failed = doRegister()
  if (!failed.length) return
  mainWindow.once('ready-to-show', () => {
    if (mainWindow.isDestroyed()) return
    void dialog.showMessageBox(mainWindow, {
      type: 'warning', title: 'HAKOBI — ショートカット設定', message: '使えないショートカットがあります',
      detail: `${failed.join('\n')}\nほかのアプリが同じキーを使っているか、キーの形式が正しくありません。設定の「キーボードショートカット」で、別のキーに変えてください。`, buttons: ['閉じる']
    }).catch(console.error)
  })
}

export function reregisterShortcuts(): void {
  if (!_mainWindow) return
  unregisterShortcuts()
  doRegister()
}

export function isShortcutSetting(key: string): key is ShortcutKey {
  return Object.hasOwn(SHORTCUTS, key)
}

/** 新しいキーを登録できたときだけ保存する。できなければ前のキーに戻して、理由を投げる */
export function changeShortcut(key: ShortcutKey, value: string): void {
  const accelerator = normalizeAccelerator(value)
  const problem = acceleratorProblem(accelerator)
  if (problem) throw new Error(problem)
  const previous = active.get(key)
  if (previous !== accelerator) {
    if (previous) globalShortcut.unregister(previous)
    active.delete(key)
    if (!register(key, accelerator)) {
      if (previous) register(key, previous)
      throw new Error('このキーは、ほかのアプリかほかの操作で使われているため登録できません。別のキーを押してください')
    }
  }
  try { setSetting(key, accelerator) } catch (error) {
    globalShortcut.unregister(accelerator)
    active.delete(key)
    if (previous) register(key, previous)
    throw error
  }
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll()
  active.clear()
}
