import React, { useEffect, useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import type { ViewTab } from '../lib/viewTabs'

export interface MovedPlace {
  before: string
  now: string
  action?: { label: string; run: () => void }
}

interface Props {
  /** チームで使っている（サーバー版）か。報告タブの説明を変える */
  multiUser: boolean
  /** 上に並んでいるタブ */
  tabs: ViewTab[]
  /** 前の版から使っている人に見せる、場所が変わったもの */
  moved: MovedPlace[]
  onOpenReport: () => void
  onClose: () => void
}

const sectionTitleStyle: React.CSSProperties = { margin: '0 0 8px', fontSize: 'var(--font-control)', color: 'var(--slate-100)' }
const listStyle: React.CSSProperties = { margin: 0, display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 14px', fontSize: 'var(--font-note)', lineHeight: 1.6 }
const nameStyle: React.CSSProperties = { color: 'var(--slate-100)', fontWeight: 600 }
const textStyle: React.CSSProperties = { margin: 0, color: 'var(--slate-300)' }

// 使い方の案内。毎日することを3つの手順にまとめ、上部のタブの名前を一言で説明する。
// 前の版から使っている人には、場所が変わったものを先に見せる。
// 知らせから開けるほか、右上のメニュー・Ctrl+K からいつでも開ける
export function GettingStartedModal({ multiUser, tabs, moved, onOpenReport, onClose }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const steps: Array<{ title: string; body: string }> = [
    {
      title: '自分のタスクを見る',
      body: multiUser
        ? 'ガントや一覧のタスク名を押すと、詳しい内容が開きます。新しいタスクは左上の「＋ タスクを追加」から作れます。「自分だけ」を選ぶと自分と管理者だけに見え、チームの報告・集計から外れます。'
        : 'ガントや一覧のタスク名を押すと、詳しい内容が開きます。見つからないときは上の「移動・検索」（Ctrl+K）で探せます。新しいタスクは左上の「＋ タスクを追加」から作れます。'
    },
    {
      title: '進み具合を書く',
      body: 'タスクを開いて、進捗のバーを動かします（自動で保存され、100%にすると完了になります）。「✎ 進捗ログを書く」を押して、今日やったことを一言残します。間違えたときは、下に出る知らせの「元に戻す」で戻せます。'
    },
    {
      title: multiUser ? '定例の前に報告を確かめる' : '週の終わりに振り返る',
      body: multiUser
        ? '上の「報告」タブで、自分の報告が済んでいるかを確かめます。まだのタスクがあるときは黄色の知らせが、済んでいるときは緑の知らせが出ます。'
        : '上の「報告」タブで、期間中の進捗ログや変化をまとめて見られます。'
    }
  ]
  const changed = moved.length > 0
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--backdrop)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onMouseDown={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="getting-started-title"
        onMouseDown={(event) => event.stopPropagation()}
        style={{ width: `min(${changed ? 42 : 36}rem, calc(100vw - 32px))`, maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', background: 'var(--surface-overlay)', border: '1px solid var(--slate-700)', borderRadius: 12, padding: '20px 24px', boxShadow: 'var(--shadow-overlay)', display: 'flex', flexDirection: 'column', gap: 18 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <h2 id="getting-started-title" style={{ margin: 0, fontSize: 'var(--font-heading)', color: 'var(--slate-100)' }}>{changed ? '使い方' : 'はじめに: 毎日することは3つです'}</h2>
          <button onClick={onClose} aria-label="閉じる" title="閉じる（Esc）" style={{ ...plainButtonStyle, padding: 0, minWidth: '1.9rem', minHeight: '1.9rem', color: 'var(--slate-300)' }}>×</button>
        </div>

        {changed && (
          <section aria-labelledby="getting-started-moved">
            <h3 id="getting-started-moved" style={sectionTitleStyle}>場所が変わったもの</h3>
            <dl style={listStyle}>
              {moved.map((place) => (
                <React.Fragment key={place.before}>
                  <dt style={nameStyle}>{place.before}</dt>
                  <dd style={textStyle}>
                    {place.now}
                    {place.action && <button type="button" onClick={() => { place.action?.run(); onClose() }} style={{ ...plainButtonStyle, marginLeft: 8, padding: '2px 10px', fontSize: 'var(--font-note)' }}>{place.action.label}</button>}
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          </section>
        )}

        <section aria-label="毎日すること">
          {changed && <h3 style={{ ...sectionTitleStyle, marginBottom: 12 }}>毎日すること</h3>}
          <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {steps.map((step, index) => (
              <li key={step.title} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <span aria-hidden="true" style={{ flexShrink: 0, width: '1.7rem', height: '1.7rem', borderRadius: '50%', border: '1px solid var(--blue-600)', color: 'var(--blue-200)', fontSize: 'var(--font-control)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{index + 1}</span>
                <div>
                  <div style={{ fontSize: 'var(--font-control)', fontWeight: 700, color: 'var(--slate-100)' }}>{step.title}</div>
                  <div style={{ marginTop: 3, fontSize: 'var(--font-note)', color: 'var(--slate-300)', lineHeight: 1.7 }}>{step.body}</div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="getting-started-tabs" style={{ borderTop: '1px solid var(--slate-700)', paddingTop: 14 }}>
          <h3 id="getting-started-tabs" style={sectionTitleStyle}>上のタブの使いみち</h3>
          <dl style={listStyle}>
            {tabs.map((tab) => (
              <React.Fragment key={tab.key}>
                <dt style={nameStyle}>{tab.label}</dt>
                <dd style={textStyle}>{tab.description}</dd>
              </React.Fragment>
            ))}
          </dl>
        </section>

        {/* 低い窓で中身が入りきらないときも、閉じるボタンを下に残す */}
        <div style={{ position: 'sticky', bottom: -20, margin: '0 -24px -20px', padding: '12px 24px', borderTop: '1px solid var(--slate-700)', background: 'var(--surface-overlay)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>この案内は、右上のメニューの「使い方」からいつでも開けます</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button onClick={() => { onOpenReport(); onClose() }} style={plainButtonStyle}>報告タブを開く</button>
            <button onClick={onClose} style={mainButtonStyle()}>{changed ? '閉じる' : 'はじめる'}</button>
          </span>
        </div>
      </div>
    </div>
  )
}
