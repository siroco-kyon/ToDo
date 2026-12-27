export interface DesktopPreferences {
  showTimer: boolean
  timerCompact: boolean
  alwaysOnTop: boolean
  hideTaskTitle: boolean
  globalShortcutFocus: string
  globalShortcutQuickAdd: string
  globalShortcutExport: string
  globalShortcutProgress: string
  /** Show team notifications as OS notifications. */
  showNotifications: boolean
  /** OS notifications make their sound. */
  notificationSound: boolean
  /** Ask about time without input this long (minutes) while the timer runs. 0 never asks. */
  idleMinutes: number
  /** Start with Windows and wait in the tray. Windows keeps the value, so it is missing where it cannot be set. */
  launchAtLogin?: boolean
}

export interface ConnectionProfile {
  id: string
  name: string
  url: string
}

export interface DesktopContext {
  version: number
  serverVersion: number
  groupName: string
  serverUrl: string
  preferences: DesktopPreferences
  /** Installed app version (app.getVersion()). Apps before 1.0.5 omit it, which the server-hosted UI treats as 1.0.4 or older. */
  appVersion?: string
  /** The question the timer window is showing. Apps before 1.0.6 omit it. */
  away?: DesktopAway | null
}

/** Time without input on this PC while the timer ran. Both ends use this PC's clock, in milliseconds. */
export interface DesktopAway {
  from: number
  to: number
  /** The app was not running, so whether the PC was in use is unknown. */
  closed?: boolean
  /** Another break waits for an answer, so stopping the timer now would record it as work. */
  more?: boolean
}

export interface DesktopState {
  userId: string | null
  taskId: string | null
  taskTitle: string
  startTime: string | null
  online: boolean
  /** Server time minus this computer's time, supplied by the authenticated Web UI. */
  clockOffsetMs?: number
  /** Tasks the tray and taskbar offer for starting or switching the timer. Older Web UIs omit it. */
  recentTasks?: DesktopTaskShortcut[]
  /** Unread team notifications for the tray and taskbar badge. Older Web UIs omit it. */
  unreadCount?: number
  /** What the hosted UI and its server can handle ('away', 'pause-popups', 'tweet'). Older Web UIs omit it, so the app does not offer it. */
  features?: string[]
  /** OS notifications are paused until this time on this PC's clock, in milliseconds. */
  popupsPausedUntil?: number | null
}

export const DESKTOP_RECENT_TASK_LIMIT = 5

export interface DesktopTaskShortcut {
  id: string
  title: string
}

export interface DesktopNotification {
  /** Clicking opens this server notification as the in-app list does; without it the list itself opens. */
  notificationId?: string
  title: string
  body: string
}

/** The two sides of the quick-write window. */
export type QuickWriteMode = 'progress' | 'tweet'

export type DesktopCommand =
  | { type: 'quick-add' }
  | { type: 'export' }
  | { type: 'navigate'; todoId: string }
  /** Without write, the window was opened by its shortcut and keeps the side being written. */
  | { type: 'progress-target'; todoId?: string; write?: QuickWriteMode }
  | { type: 'preferences'; preferences: DesktopPreferences }
  | { type: 'open-notification'; notificationId?: string }
  | { type: 'timer-start'; todoId: string }
  | { type: 'timer-stop' }
  | { type: 'away'; away: DesktopAway | null }
  | { type: 'pause-popups'; until: number | null }

/** Only this narrow bridge is exposed to the server-hosted UI. */
export interface DesktopBridge {
  getContext(): Promise<DesktopContext>
  setPreferences(patch: Partial<DesktopPreferences>): Promise<DesktopPreferences>
  openMain(todoId?: string): Promise<void>
  openTimer(): Promise<void>
  openQuickProgress(todoId?: string): Promise<void>
  openGantt(): Promise<void>
  openReport(): Promise<void>
  openConnectionSettings(): Promise<void>
  hideWindow(): Promise<void>
  resizeTimer(compact: boolean): Promise<void>
  /** ほかの窓の入力も失われるログアウト前に確認する。 */
  otherWindowHasDraft?(): Promise<boolean>
  publishState(state: DesktopState): Promise<void>
  onCommand(listener: (command: DesktopCommand) => void): () => void
  // The Web UI is served by the team server, so it may run inside an older app without these.
  notify?(notification: DesktopNotification): Promise<void>
  showError?(message: string): Promise<void>
  /** Takes back the question whose time without input began at from. */
  answerAway?(from: number): Promise<void>
}

export interface LauncherState {
  mode: 'local' | 'server' | 'unset'
  profile: ConnectionProfile | null
  preferences: DesktopPreferences
  message: string
  connecting: boolean
  canCancel: boolean
}

/** This bridge is available only to the bundled connection screen. */
export interface LauncherBridge {
  getState(): Promise<LauncherState>
  connect(profile: { name: string; url: string }): Promise<void>
  useLocal(): Promise<void>
  retry(): Promise<void>
  cancel(): Promise<void>
  onState(listener: (state: LauncherState) => void): () => void
}

declare global {
  interface Window {
    desktop?: DesktopBridge
    hakobiLauncher?: LauncherBridge
  }
}
