import React, { useSyncExternalStore } from 'react'
import { currentWebVersion, subscribeServerClock } from '@renderer/lib/serverClock'
import { ReloadButton } from '@renderer/components/ReloadButton'

const version = document.querySelector('script[type="module"][src]')?.getAttribute('src')

export function WebUpdateNotice(): React.JSX.Element | null {
  const latest = useSyncExternalStore(subscribeServerClock, currentWebVersion)
  if (!latest || !version || version === latest || !version.startsWith('/assets/')) return null
  return (
    <div role="status" style={{ position: 'fixed', bottom: 16, left: 16, zIndex: 1100, display: 'flex',
      alignItems: 'center', flexWrap: 'wrap', maxWidth: 'min(400px, 90vw)', gap: 10, padding: '8px 12px',
      fontSize: 'var(--font-control)', borderRadius: 10, border: '1px solid var(--blue-500)',
      background: 'var(--slate-900)', color: 'var(--slate-100)' }}>
      新しい版があります
      <ReloadButton style={{ cursor: 'pointer', fontSize: 'inherit', color: 'var(--blue-300)',
        background: 'transparent', border: 0, padding: 4 }} />
    </div>
  )
}
