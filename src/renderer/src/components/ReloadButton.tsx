import React, { useState } from 'react'

export function ReloadButton({ style }: { style: React.CSSProperties }): React.JSX.Element {
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)

  async function reload() {
    setChecking(true)
    setFailed(false)
    try {
      if (location.protocol !== 'file:') {
        const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
        const status = response.ok && await response.json()
        if (!status?.ok || status.webReady === false) {
          setFailed(true)
          return
        }
      }
      location.reload()
    } catch {
      setFailed(true)
    } finally {
      setChecking(false)
    }
  }

  return <>
    <button style={style} disabled={checking} onClick={() => void reload()}>{checking ? '接続を確認中…' : '再読み込み'}</button>
    {failed && <span role="alert">サーバーに接続できません。しばらくしてから再試行してください。</span>}
  </>
}
