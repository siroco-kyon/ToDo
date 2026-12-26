import React from 'react'
import type { CreateSubTaskInput } from '../types'
import { confirmAction } from '../lib/confirm'

interface Props {
  failures: CreateSubTaskInput[]
  onRestore: (input: CreateSubTaskInput) => boolean
  onDismiss: (input: CreateSubTaskInput) => void
}

const action: React.CSSProperties = {
  color: 'var(--blue-300)', background: 'transparent', border: 0, cursor: 'pointer', fontSize: 'var(--font-note)'
}

export function FailedAdds({ failures, onRestore, onDismiss }: Props): React.JSX.Element | null {
  const first = failures[0]
  if (!first) return null
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--font-note)' }}>
      <span role="alert" title={first.title} style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        未確認 {failures.length}件　{first.title}
      </span>
      <button type="button" style={action} onClick={() => { if (onRestore(first)) onDismiss(first) }}>入力欄に戻す</button>
      <button type="button" style={action} aria-label="この下書きを破棄" onClick={async () => {
        if (await confirmAction('この下書きを破棄しますか？', { confirmLabel: '破棄', danger: true })) onDismiss(first)
      }}>×</button>
    </div>
  )
}
