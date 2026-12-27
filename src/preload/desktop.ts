import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopBridge, DesktopCommand } from '../shared/desktop'

/** 失敗の文は、Electron が頭に付ける「Error invoking remote method '…': Error: 」を外して画面に渡す */
const invoke = (channel: string, ...args: unknown[]): Promise<any> => ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  throw new Error(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''))
})

const bridge: DesktopBridge = {
  getContext: () => invoke('hakobi:context'),
  setPreferences: (patch) => invoke('hakobi:preferences', patch),
  openMain: (todoId) => invoke('hakobi:main', todoId),
  openTimer: () => invoke('hakobi:timer'),
  openQuickProgress: (todoId) => invoke('hakobi:progress', todoId),
  openGantt: () => invoke('hakobi:gantt'),
  openReport: () => invoke('hakobi:report'),
  openConnectionSettings: () => invoke('hakobi:connection'),
  hideWindow: () => invoke('hakobi:hide'),
  resizeTimer: (compact) => invoke('hakobi:resize-timer', compact),
  otherWindowHasDraft: () => invoke('hakobi:other-draft'),
  publishState: (state) => invoke('hakobi:state', state),
  notify: (notification) => invoke('hakobi:notify', notification),
  showError: (message) => invoke('hakobi:error', message),
  answerAway: (from) => invoke('hakobi:answer-away', from),
  onCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: DesktopCommand): void => listener(command)
    ipcRenderer.on('hakobi:command', handler)
    return () => ipcRenderer.removeListener('hakobi:command', handler)
  }
}
contextBridge.exposeInMainWorld('desktop', bridge)
