import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from '@renderer/App'
import { ServerModeContext } from '@renderer/components/ReloadButton'
import { RootErrorBoundary } from '@renderer/components/RootErrorBoundary'
import type { Api } from '@preload'
import { api } from './lib/client'
import { WebUpdateNotice } from './WebUpdateNotice'
import { AuthGate } from './auth/AuthGate'
import { DesktopCompanion } from './desktop/DesktopCompanion'
import { DesktopUpdateNotice } from './desktop/DesktopUpdateNotice'
import { TimerWindow } from './desktop/TimerWindow'
import { ProgressWindow } from './desktop/ProgressWindow'
import { DesktopDownloadPage } from './download/DesktopDownloadPage'
import '@renderer/styles/gantt-neumorphic.css'

declare global {
  interface Window {
    api: Api
  }
}

// Install the HTTP/WebSocket-backed API before any component mounts, so the
// renderer's `window.api.*` calls behave exactly as they did over Electron IPC.
window.api = api

const desktopView = location.hash.split('?')[0]
const isTimerWindow = Boolean(window.desktop) && desktopView === '#hakobi-timer'
const isProgressWindow = Boolean(window.desktop) && desktopView === '#hakobi-progress'
const isDesktopMain = Boolean(window.desktop) && !isTimerWindow && !isProgressWindow && !location.hash
// Members open this page before they have the desktop app, so it needs no sign-in.
const isDownloadPage = /^\/download\/?$/.test(location.pathname)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ServerModeContext.Provider value={true}>
      <RootErrorBoundary>
        {isDownloadPage ? <DesktopDownloadPage /> : <AuthGate>
          {isTimerWindow ? <TimerWindow /> : isProgressWindow ? <ProgressWindow /> : <>
            {isDesktopMain && <>
              <DesktopCompanion />
              <DesktopUpdateNotice />
            </>}
            <App />
            <WebUpdateNotice />
          </>}
        </AuthGate>}
      </RootErrorBoundary>
    </ServerModeContext.Provider>
  </React.StrictMode>
)
