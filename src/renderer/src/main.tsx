import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { HakobiLauncher } from './components/HakobiLauncher'
import { RootErrorBoundary, useErrorNotices } from './components/RootErrorBoundary'
import type { Api } from '../../preload/index'
import './styles/gantt-neumorphic.css'

declare global {
  interface Window {
    api: Api
  }
}

function Root(): React.JSX.Element {
  useErrorNotices()
  return window.location.hash === '#hakobi-launcher' ? <HakobiLauncher /> : <App />
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <Root />
    </RootErrorBoundary>
  </React.StrictMode>
)
