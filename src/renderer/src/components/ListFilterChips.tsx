import React from 'react'

// タスク一覧の絞り込み（担当・カテゴリ・検索）が、ガントやカンバンなどにも効いていることを知らせる小さな表示。
// 1行を取らないよう、各画面の見出しの横に置く。× でその条件だけ外せる。
// 担当は、タスク一覧を閉じていても変えられるよう、ここでも選べる（一覧の「一覧の担当」と同じ設定）。

export interface ListFilterChip {
  key: string
  label: string
  clear: () => void
}

export interface AssigneeFilterOption {
  value: string
  label: string
  /** 見出しの横に出すときの短い名前。なければ label を使う（欄の幅は、いちばん長い選択肢で決まるため） */
  shortLabel?: string
}

/** 担当の絞り込み。value が '__all__' のときは絞り込んでいない */
export interface AssigneeFilter {
  value: string
  options: AssigneeFilterOption[]
  onChange: (value: string) => void
}

export function ListFilterChips({ chips, assignee }: { chips: ListFilterChip[]; assignee?: AssigneeFilter }): React.JSX.Element | null {
  if (chips.length === 0 && !assignee) return null
  const assigneeActive = assignee != null && assignee.value !== '__all__'
  const activeCount = chips.length + (assigneeActive ? 1 : 0)
  return (
    <span
      role="group"
      aria-label="絞り込み"
      title="この絞り込みは、一覧・ガント・カンバン・計画で共通です"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}
    >
      {assignee ? (
        <select
          aria-label="担当で絞り込む"
          value={assignee.value}
          onChange={(event) => assignee.onChange(event.target.value)}
          style={assigneeActive ? chipStyle : { ...chipStyle, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-300)' }}
        >
          {assignee.options.map((option) => <option key={option.value} value={option.value}>担当: {option.shortLabel ?? option.label}</option>)}
        </select>
      ) : (
        <span style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', whiteSpace: 'nowrap' }}>絞り込み中</span>
      )}
      {chips.map((chip) => (
        <button key={chip.key} onClick={chip.clear} title={`${chip.label} の絞り込みを解除`} aria-label={`${chip.label} の絞り込みを解除`} style={chipStyle}>
          {chip.label} <span aria-hidden="true">×</span>
        </button>
      ))}
      {activeCount > 1 && (
        <button onClick={() => { chips.forEach((chip) => chip.clear()); assignee?.onChange('__all__') }} style={clearAllStyle}>すべて解除</button>
      )}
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
  fontSize: '0.68rem',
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
  fontSize: '0.68rem',
  whiteSpace: 'nowrap'
}
