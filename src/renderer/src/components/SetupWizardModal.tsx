import React, { useState, useEffect } from 'react'
import { plainButtonStyle } from '../lib/buttonStyles'

interface Props {
  onComplete: () => void
}

export function SetupWizardModal({ onComplete }: Props): React.JSX.Element {
  const [defaultDir, setDefaultDir] = useState('')
  const [selectedDir, setSelectedDir] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    window.api.appGetDefaultDataDir().then((dir) => {
      setDefaultDir(dir)
    })
  }, [])

  const handlePickDir = async (): Promise<void> => {
    const picked = await window.api.dataPickDir()
    if (!picked) return
    setSelectedDir(picked)
    setError('')
  }

  const handleComplete = async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      await window.api.appCompleteSetup(selectedDir)
    } catch {
      setError('この場所にはデータを保存できませんでした。書き込める別のフォルダを選んでから、もう一度「セットアップ完了」を押してください。')
      setLoading(false)
      return
    }
    onComplete()
  }

  const displayDir = selectedDir ?? defaultDir

  return (
    <div
      style={{
        position: 'fixed', inset: 0,
        background: 'linear-gradient(135deg, var(--c-0a0f1a) 0%, var(--c-0d1525) 100%)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 2000
      }}
    >
      <div style={{
        background: 'var(--surface-overlay)', borderRadius: 12, padding: 40, width: 520,
        boxShadow: 'var(--shadow-overlay)', border: '1px solid var(--slate-700)',
        display: 'flex', flexDirection: 'column', gap: 24
      }}>
        {/* ヘッダー */}
        <div>
          <div style={{ fontSize: 'var(--font-heading)', marginBottom: 8 }}>📋</div>
          <h1 style={{ fontSize: 'var(--font-heading)', color: 'var(--slate-200)', marginBottom: 6 }}>
            HAKOBIへようこそ
          </h1>
          <p style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', lineHeight: 1.6 }}>
            データベースの保存場所を選択してください。<br />
            後から設定で変更することもできます。
          </p>
        </div>

        {/* 保存場所選択 */}
        <div>
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            データ保存場所
          </div>

          <div style={{
            background: 'var(--slate-900)', border: `1px solid ${selectedDir ? 'var(--indigo-500)' : 'var(--slate-700)'}`,
            borderRadius: 8, padding: '10px 14px',
            fontSize: 'var(--font-note)', color: selectedDir ? 'var(--indigo-300)' : 'var(--slate-400)',
            fontFamily: 'monospace', wordBreak: 'break-all', marginBottom: 10,
            minHeight: 40, display: 'flex', alignItems: 'center'
          }}>
            {displayDir || '読み込み中…'}
          </div>

          {!selectedDir && (
            <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginBottom: 10 }}>
              ↑ デフォルトの保存場所（変更しない場合はこのまま）
            </p>
          )}

          <button
            onClick={handlePickDir}
            style={{ ...plainButtonStyle, padding: '8px 16px' }}
          >
            📁 別のフォルダを選択…
          </button>
          {error && <p role="alert" style={{ marginTop: 10, fontSize: 'var(--font-control)', color: 'var(--red-300)', lineHeight: 1.6 }}>{error}</p>}
        </div>

        {/* 完了ボタン */}
        <button
          onClick={handleComplete}
          disabled={loading}
          style={{
            padding: '12px 24px', background: loading ? 'var(--slate-700)' : 'var(--blue-600)',
            border: 'none', borderRadius: 10, color: loading ? 'var(--slate-500)' : 'var(--on-fill-white)',
            cursor: loading ? 'not-allowed' : 'pointer', fontSize: 'var(--font-title)',
            fontWeight: 'bold', transition: 'background 0.2s'
          }}
        >
          {loading ? '初期化中…' : 'セットアップ完了'}
        </button>
      </div>
    </div>
  )
}
