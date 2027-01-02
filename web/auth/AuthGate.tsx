import React, { useCallback, useEffect, useRef, useState } from 'react'
import { api, bindSession } from '../lib/client'
import { fetchMe, type CurrentUser } from './session'
import { LoginScreen } from './LoginScreen'
import { UserProvider } from './UserContext'
import { startServerClockSync } from '@renderer/lib/serverClock'
import { filledButtonStyle } from '@renderer/lib/buttonStyles'

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'anon' }
  | { kind: 'authed'; user: CurrentUser }

export function AuthGate({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const active = useRef(false)
  const revision = useRef(0)
  const requestController = useRef<AbortController | null>(null)

  const check = useCallback(async () => {
    const current = ++revision.current
    requestController.current?.abort()
    const controller = new AbortController()
    requestController.current = controller
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, 10000)
    let onAbort: (() => void) | undefined
    setPhase({ kind: 'loading' })
    try {
      const user = await Promise.race([
        fetchMe(controller.signal),
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new Error(timedOut ? 'サーバーからの応答を確認できませんでした。接続を確認して再試行してください' : '読み込みを中止しました'))
          controller.signal.addEventListener('abort', onAbort, { once: true })
        })
      ])
      if (active.current && current === revision.current) setPhase(user ? { kind: 'authed', user } : { kind: 'anon' })
    } catch (err) {
      if (active.current && current === revision.current) {
        const message = timedOut
          ? 'サーバーからの応答を確認できませんでした。接続を確認して再試行してください'
          : err instanceof Error && /[ぁ-んァ-ヶ一-龠]/.test(err.message)
            ? err.message
            : 'サーバーに接続できません。ネットワークと接続先を確認して再試行してください'
        setPhase({ kind: 'error', message })
      }
    } finally {
      clearTimeout(timeout)
      if (onAbort) controller.signal.removeEventListener('abort', onAbort)
      if (requestController.current === controller) requestController.current = null
    }
  }, [])

  useEffect(() => {
    active.current = true
    void check()
    return () => {
      active.current = false
      revision.current++
      requestController.current?.abort()
    }
  }, [check])

  useEffect(() => startServerClockSync(), [])

  useEffect(() => {
    if (phase.kind === 'anon' && window.desktop && !location.hash) {
      void window.desktop.publishState({ userId: null, taskId: null, taskTitle: '', startTime: null, online: false })
    }
  }, [phase.kind])

  // PC の起動時に始めたデスクトップ版は、画面を出さずに待っていて「再試行」を押せないので、間をおいて確かめ直す
  useEffect(() => {
    if (phase.kind !== 'error' || !window.desktop) return undefined
    const retry = setTimeout(() => void check(), 60000)
    return () => clearTimeout(retry)
  }, [check, phase.kind])

  if (phase.kind === 'loading') {
    return <Splash>読み込み中…</Splash>
  }

  if (phase.kind === 'error') {
    return (
      <Splash>
        <div style={{ color: 'var(--red-200)', marginBottom: 16 }}>{phase.message}</div>
        <button onClick={() => void check()} style={retryButton}>
          再試行
        </button>
        {window.desktop && <button onClick={() => void window.desktop?.openConnectionSettings()} style={retryButton}>接続先の設定</button>}
      </Splash>
    )
  }

  if (phase.kind === 'anon') {
    return <LoginScreen onSuccess={(user) => setPhase({ kind: 'authed', user })} />
  }

  return (
    <Session user={phase.user} onLogout={() => setPhase({ kind: 'anon' })}>
      {children}
    </Session>
  )
}

function Splash({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--slate-900)',
        color: 'var(--slate-400)',
        fontSize: 'var(--font-title)',
        gap: 8
      }}
    >
      {children}
    </div>
  )
}

const retryButton: React.CSSProperties = {
  padding: '9px 18px',
  borderRadius: 10,
  border: '1px solid var(--slate-700)',
  background: 'var(--slate-800)',
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
  cursor: 'pointer'
}

function Session({ user, onLogout, children }: { user: CurrentUser; onLogout: () => void; children: React.ReactNode }) {
  const [expired, setExpired] = useState(false)
  const [account, setAccount] = useState(user)
  const signedOut = useRef(onLogout)
  signedOut.current = onLogout
  React.useLayoutEffect(() => bindSession({
    userId: account.id, expired: () => setExpired(true), signedOut: () => signedOut.current()
  }, account !== user), [account, user])

  const resume = (next: CurrentUser) => {
    if (next.id !== user.id) return
    setAccount(next)
    setExpired(false)
  }
  return (
    <UserProvider user={account} logout={api.authLogout}>
      {children}
      {expired && <SessionDialog account={account} resume={resume} />}
    </UserProvider>
  )
}

// 右下のタイマーの窓には、ログインの入力欄が収まらない
const smallWindow = Boolean(window.desktop) && location.hash.startsWith('#hakobi-timer')
const smallDialog: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 10, padding: 14, borderRadius: 12,
  border: '1px solid var(--slate-700)', background: 'var(--surface-overlay)', color: 'var(--slate-200)', fontSize: 'var(--font-note)'
}

function SessionDialog({ account, resume }: { account: CurrentUser; resume: (user: CurrentUser) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  React.useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input[type=password]')?.focus()
    // 別のタブ、またはデスクトップの別窓で同じ人がログインしたときも復帰する。
    let controller: AbortController | undefined
    const check = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      void fetchMe(current.signal).then((next) => {
        if (!current.signal.aborted && next?.id === account.id) resume(next)
      }).catch(() => {})
    }
    window.addEventListener('focus', check)
    const timer = setInterval(check, 10000)
    return () => {
      controller?.abort()
      clearInterval(timer)
      window.removeEventListener('focus', check)
      dialog.close()
    }
  }, [account, resume])
  return (
    <dialog ref={ref} aria-label="再ログイン" onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => e.stopPropagation()}
      style={{ margin: 'auto', padding: 0, border: 0, background: 'transparent', borderRadius: 18 }}>
      {smallWindow ? <div style={smallDialog}>
        <span>ログインが切れました</span>
        {/* メイン画面でログインすると、上の check がこの窓も復帰させる */}
        <button autoFocus onClick={() => void window.desktop?.openMain()} style={{ ...filledButtonStyle, padding: '6px 12px', whiteSpace: 'nowrap' }}>メイン画面でログイン</button>
      </div> : <LoginScreen resume={account} onSuccess={resume} />}
    </dialog>
  )
}
