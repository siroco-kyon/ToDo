import React, { useEffect } from 'react'
import { showNotice } from '../lib/notice'
import { Failure } from './ViewBoundary'

/** 画面全体を描けなかったときの表示（個人用・チーム用の入口で共通）。画面ごとの失敗は、先に ViewBoundary が受ける */
export class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('画面を表示できませんでした', error, info)
  }

  render(): React.ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div style={{ height: '100vh', overflow: 'auto' }}>
        <Failure problem="broken" />
        <details style={{ margin: 24, fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
          <summary style={{ cursor: 'pointer' }}>エラーの内容</summary>
          <pre style={{ marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{error.stack ?? error.message}</pre>
        </details>
      </div>
    )
  }
}

/**
 * 個人用: 受け止めていない失敗を知らせる。1つの操作が失敗しただけなら、画面はそのまま使えるようにする。
 * チーム用では、つながらないあいだの裏の読み直しまで知らせてしまうので使わない
 */
export function useErrorNotices(): void {
  useEffect(() => {
    const notify = (error: unknown): void => {
      const known = error instanceof Error && /[ぁ-んァ-ヶ一-龠]/.test(error.message)
      showNotice(known ? error.message : '処理の途中でエラーが起きました。画面が変わらないときは、もう一度お試しください', 'error')
    }
    // 大きさの見張り（ResizeObserver）が続きを次の描画に回しただけのときも error が届く。そのときは event.error がない
    const onError = (event: ErrorEvent): void => { if (event.error) notify(event.error) }
    const onRejection = (event: PromiseRejectionEvent): void => notify(event.reason)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])
}
