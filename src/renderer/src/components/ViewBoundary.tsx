import { ReloadButton, ServerModeContext } from './ReloadButton'
import React, { Suspense, useEffect, useState } from 'react'
import { retryFailedViews } from '../lib/lazyView'
import { loadedWebVersion, readServerState } from '../lib/serverState'

interface State {
  error: Error | null
}

// サーバーが止まっているか、サーバーの画面が更新されて古いファイルがなくなると、分けて置いたファイルを読めない
function isChunkLoadError(error: Error): boolean {
  return /dynamically imported module|Importing a module script failed|Loading chunk|error loading dynamically/i.test(error.message)
}

interface BoundaryProps {
  children: React.ReactNode
  /** 小窓のときは、画面の下に浮かべて「閉じる」を出す（閉じると小窓ごと閉じる） */
  onDismiss?: () => void
}

// 1つの画面が表示できなくても、アプリ全体は止めない（上部のタブやタスク一覧はそのまま使える）
class ViewErrorBoundary extends React.Component<BoundaryProps, State> {
  static contextType = ServerModeContext
  declare context: React.ContextType<typeof ServerModeContext>
  state: State = { error: null }
  /** つながっているのに読み直しても失敗し続けるときに、止めるための回数 */
  retries = 0

  retry = (): void => {
    this.retries += 1
    retryFailedViews()
    this.setState({ error: null })
  }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('[view] 画面を表示できませんでした', error, errorInfo)
  }

  render(): React.ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    const { onDismiss } = this.props
    if (!isChunkLoadError(error)) return <Failure problem="broken" onDismiss={onDismiss} />
    if (!this.context) return <Failure problem="updated" onDismiss={onDismiss} />
    return <LoadFailure canRetry={this.retries < MAX_RETRIES} onRetry={this.retry} onDismiss={onDismiss} />
  }
}

const MAX_RETRIES = 2
const RECHECK_MS = 3000
type Problem = 'offline' | 'updated' | 'broken'

const MESSAGES: Record<Problem, [string, string]> = {
  offline: ['サーバーにつながらないため、この画面を表示できません', 'つながったら、自動で表示します。'],
  updated: ['アプリが更新されました', '新しい版を読み込むため、再読み込みしてください。'],
  broken: ['この画面を表示できませんでした', '再読み込みすると直ることがあります。']
}

/** チーム用で画面のファイルを読めなかったとき。サーバーを確かめ、つながっていて版が同じなら読み直す */
function LoadFailure({ canRetry, onRetry, onDismiss }: { canRetry: boolean; onRetry: () => void; onDismiss?: () => void }): React.JSX.Element {
  const [problem, setProblem] = useState<Problem | null>(null)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async (): Promise<void> => {
      const state = await readServerState()
      if (disposed) return
      if (!state.ready) {
        setProblem('offline')
        timer = setTimeout(() => void check(), RECHECK_MS)
      } else if (state.webVersion && loadedWebVersion?.startsWith('/assets/') && state.webVersion !== loadedWebVersion) {
        setProblem('updated')
      } else if (canRetry) {
        onRetry()
      } else {
        setProblem('broken')
      }
    }
    void check()
    return () => { disposed = true; clearTimeout(timer) }
  }, [canRetry, onRetry])
  if (problem) return <Failure problem={problem} onDismiss={onDismiss} />
  return onDismiss ? <></> : <ViewLoading />
}

function Failure({ problem, onDismiss }: { problem: Problem; onDismiss?: () => void }): React.JSX.Element {
  const [title, detail] = MESSAGES[problem]
  const placement: React.CSSProperties = onDismiss
    ? { position: 'fixed', left: '50%', bottom: 24, transform: 'translateX(-50%)', zIndex: 1200, width: 'min(440px, calc(100vw - 32px))', boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)' }
    : { margin: 24 }
  return (
    <div role="alert" style={{ ...placement, padding: 16, border: '1px solid var(--amber-700)', borderRadius: 10, background: 'var(--c-1c1408)', color: 'var(--amber-200)', fontSize: 'var(--font-control)', lineHeight: 1.6, boxSizing: 'border-box' }}>
      <strong>{title}</strong>
      <div style={{ marginTop: 4, color: 'var(--amber-300)' }}>{detail}</div>
      {(problem !== 'offline' || onDismiss) && <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
        {problem !== 'offline' && <ReloadButton
          style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--amber-700)', background: 'var(--amber-900)', color: 'var(--white)', cursor: 'pointer', fontSize: 'var(--font-note)' }}
        />}
        {onDismiss && (
          <button
            onClick={onDismiss}
            style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--slate-600)', background: 'transparent', color: 'var(--slate-200)', cursor: 'pointer', fontSize: 'var(--font-note)' }}
          >
            閉じる
          </button>
        )}
      </div>}
    </div>
  )
}

export function ViewLoading(): React.JSX.Element {
  return <div aria-busy="true" style={{ padding: 24, color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>読み込み中…</div>
}

/**
 * 分けて読み込む画面（React.lazy）を包む。読み込み中は fallback を出し、読み込めないときは理由を知らせる（つながらないだけなら、つながったら自動で出す）。
 * 画面を切り替えたら key を変えて、前の画面のエラーを持ち越さない
 */
export function ViewBoundary({ children, fallback = <ViewLoading />, onDismiss }: {
  children: React.ReactNode
  fallback?: React.ReactNode
  onDismiss?: () => void
}): React.JSX.Element {
  return (
    <ViewErrorBoundary onDismiss={onDismiss}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ViewErrorBoundary>
  )
}
