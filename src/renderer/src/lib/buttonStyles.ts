import type { CSSProperties } from 'react'

// ボタンの見た目は4つに分ける。塗りは画面に1つ（上の帯の「タスクを追加」。確認の小窓では決定ボタン）だけにして、次に押す所を見つけやすくする
const base: CSSProperties = {
  borderRadius: 7,
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 600,
  whiteSpace: 'nowrap'
}

/** 塗り。画面でいちばん使う操作 */
export const filledButtonStyle: CSSProperties = {
  ...base,
  padding: '7px 14px',
  background: 'var(--blue-600)',
  border: '1px solid var(--blue-600)',
  color: 'var(--on-fill-white)'
}

/** その画面・その欄の主な操作。薄い地と枠で示す */
export function mainButtonStyle(enabled = true): CSSProperties {
  return {
    ...base,
    padding: '6px 14px',
    background: enabled ? 'var(--blue-950)' : 'transparent',
    border: `1px solid ${enabled ? 'var(--blue-600)' : 'var(--slate-700)'}`,
    color: enabled ? 'var(--blue-100)' : 'var(--slate-500)',
    cursor: enabled ? 'pointer' : 'default'
  }
}

/** ふつうの操作 */
export const plainButtonStyle: CSSProperties = {
  ...base,
  padding: '6px 12px',
  background: 'transparent',
  border: '1px solid var(--slate-700)',
  color: 'var(--slate-200)'
}

/** 並んだ中から1つを選ぶ切り替え（日・週・月など）。選んだものは一段明るい面と太字にする */
export function segmentButtonStyle(active: boolean): CSSProperties {
  return {
    ...base,
    padding: '5px 11px',
    background: active ? 'var(--slate-700)' : 'transparent',
    border: '1px solid transparent',
    color: active ? 'var(--slate-100)' : 'var(--slate-400)',
    fontWeight: active ? 700 : 500
  }
}
