import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import type { ConnectionProfile, DesktopPreferences } from '../shared/desktop'
import { acceleratorProblem, normalizeAccelerator } from '../shared/accelerator'
import { normalizeTimerSize } from './timer-sizing'
import type { TimerSizes } from './timer-sizing'
import { normalizeMainWindow } from './main-window-bounds'
import type { MainWindowState } from './main-window-bounds'

export const DEFAULT_PREFERENCES: DesktopPreferences = {
  showTimer: true,
  timerCompact: false,
  alwaysOnTop: true,
  hideTaskTitle: false,
  globalShortcutFocus: 'CommandOrControl+Alt+T',
  globalShortcutQuickAdd: 'CommandOrControl+Alt+N',
  globalShortcutExport: 'CommandOrControl+Alt+E',
  globalShortcutProgress: 'CommandOrControl+Alt+P',
  showNotifications: true,
  notificationSound: true,
  idleMinutes: 15
}

export interface DesktopConfig {
  mode: 'local' | 'server' | 'unset'
  profile: ConnectionProfile | null
  preferences: DesktopPreferences
  timerPosition?: { x: number; y: number }
  timerSizes?: TimerSizes
  /** メイン画面の大きさ・位置・最大化。個人用とチーム用で同じ値を使う */
  mainWindow?: MainWindowState
}

/** The group is an origin; credentials, paths and query strings are never stored. */
export function normalizeServerUrl(input: string): string {
  let url: URL
  try { url = new URL(input.trim()) } catch { throw new Error('接続先は http:// または https:// から始まるURLを入力してください。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    throw new Error('接続先は http://サーバー名:ポート の形式で入力してください。')
  }
  return url.origin
}

export function makeProfile(name: string, input: string): ConnectionProfile {
  const url = normalizeServerUrl(input)
  const label = name.trim()
  if (!label || label.length > 80) throw new Error('グループ名は1〜80文字で入力してください。')
  return { id: createHash('sha256').update(url).digest('hex').slice(0, 24), name: label, url }
}

/** saved: 保存済みの設定を読むとき。前の版で選べたキーが1つあるだけで、接続先まで読めなくならないようにする */
export function validatePreferences(patch: Partial<DesktopPreferences>, saved = false): Partial<DesktopPreferences> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('設定が不正です。')
  const result: Partial<DesktopPreferences> = {}
  for (const key of ['showTimer', 'timerCompact', 'alwaysOnTop', 'hideTaskTitle', 'showNotifications', 'notificationSound', 'launchAtLogin'] as const) {
    if (key in patch) {
      if (typeof patch[key] !== 'boolean') throw new Error('設定が不正です。')
      result[key] = patch[key]
    }
  }
  if ('idleMinutes' in patch) {
    const value = patch.idleMinutes
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 240) throw new Error('設定が不正です。')
    result.idleMinutes = value
  }
  for (const key of ['globalShortcutFocus', 'globalShortcutQuickAdd', 'globalShortcutExport', 'globalShortcutProgress'] as const) {
    if (key in patch) {
      const value = patch[key]
      if (typeof value !== 'string' || value.length > 100) {
        if (saved) continue
        throw new Error('ショートカットの形式が不正です。')
      }
      const problem = value && !saved ? acceleratorProblem(value) : null
      if (problem) throw new Error(problem)
      result[key] = normalizeAccelerator(value)
    }
  }
  return result
}

function configPath(): string { return path.join(app.getPath('userData'), 'hakobi-desktop.json') }

export function readDesktopConfig(): DesktopConfig {
  const fallback: DesktopConfig = {
    mode: fs.existsSync(path.join(app.getPath('userData'), 'config.json')) ? 'local' : 'unset',
    profile: null,
    preferences: { ...DEFAULT_PREFERENCES }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as DesktopConfig
    const profile = parsed.profile ? makeProfile(parsed.profile.name, parsed.profile.url) : null
    const mode = parsed.mode === 'server' && profile ? 'server' : parsed.mode === 'local' ? 'local' : fallback.mode
    const preferences = { ...DEFAULT_PREFERENCES, ...validatePreferences(parsed.preferences ?? {}, true) }
    const p = parsed.timerPosition
    const timerPosition = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.round(p.x), y: Math.round(p.y) } : undefined
    const timerSizes = {
      normal: normalizeTimerSize(false, parsed.timerSizes?.normal),
      compact: normalizeTimerSize(true, parsed.timerSizes?.compact)
    }
    return { mode, profile, preferences, timerPosition, timerSizes, mainWindow: normalizeMainWindow(parsed.mainWindow) }
  } catch { return fallback }
}

export function writeDesktopConfig(config: DesktopConfig): void {
  fs.mkdirSync(app.getPath('userData'), { recursive: true })
  const file = configPath()
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 })
  fs.renameSync(temporary, file)
}
