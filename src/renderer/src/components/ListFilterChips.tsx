import React from 'react'

/** 効いている絞り込み。× でその条件だけ外せる */
export interface ListFilterChip {
  key: string
  label: string
  clear: () => void
}

// 担当の絞り込みを自分で持つ報告タブでも、一覧のカテゴリと検索は効いていることを見出しの横で知らせる
export function ListFilterChips({ chips }: { chips: ListFilterChip[] }): React.JSX.Element {
  return (
    <span
      role="group"
      aria-label="絞り込み"
      title="この絞り込みは、一覧・ガント・カンバンと共通です"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}
    >
      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', whiteSpace: 'nowrap' }}>絞り込み中</span>
      {chips.map((chip) => (
        <button key={chip.key} type="button" onClick={chip.clear} title={`${chip.label} の絞り込みを解除`} aria-label={`${chip.label} の絞り込みを解除`} style={chipStyle}>
          {chip.label} <span aria-hidden="true">×</span>
        </button>
      ))}
      {chips.length > 1 && <button type="button" onClick={() => chips.forEach((chip) => chip.clear())} style={clearAllStyle}>すべて解除</button>}
    </span>
  )
}

const chipStyle: React.CSSProperties = {
  minHeight: 26,
  maxWidth: 220,
  padding: '1px 7px',
  borderRadius: 999,
  border: '1px solid var(--indigo-600)',
  background: 'var(--indigo-950)',
  color: 'var(--indigo-200)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

const clearAllStyle: React.CSSProperties = {
  minHeight: 26,
  padding: '1px 7px',
  borderRadius: 999,
  border: '1px solid var(--slate-700)',
  background: 'transparent',
  color: 'var(--slate-400)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  whiteSpace: 'nowrap'
}
