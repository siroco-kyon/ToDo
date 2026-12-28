import React, { useState } from 'react'
import { readServerState } from '../lib/serverState'

// 個人用も開発中は HTTP で表示する。チーム用の Web エントリだけが true を渡す。
export const ServerModeContext = React.createContext(false)

export function ReloadButton({ style }: { style: React.CSSProperties }): React.JSX.Element {
  const serverMode = React.useContext(ServerModeContext)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)

  async function reload() {
    setChecking(true)
    setFailed(false)
    try {
      if (serverMode && !(await readServerState()).ready) {
        setFailed(true)
        return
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
