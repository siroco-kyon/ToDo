import React from 'react'
import { dataInk } from '../lib/theme'

export interface AttentionRowView {
  title: string
  assignee: { name: string; color: string | null } | null
  /** 「2日超過」「要相談」など、確かめたい理由 */
  reasons: string[]
  due: string
  dueColor: string | undefined
  progress: string
  progressDelta: string | null
  progressDeltaColor: string
  /** 最新の進捗ログ（要相談のタスクでは相談の文）の1行目 */
  latest: { text: string; meta: string } | null
}

/** 報告タブの1行表示。行を押すと、その場で全文のカードを開く */
export function ReportAttentionRow({ todoId, view, open, narrow, onToggle, onSelect, children }: {
  todoId: string
  view: AttentionRowView
  open: boolean
  /** 幅が狭いときは、確かめたい理由と最新の進捗ログを2段目に送る */
  narrow: boolean
  onToggle: () => void
  onSelect: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  // 理由は、この表示でいちばん見たいものなので切らない（題名と進捗ログのほうを縮める）
  const reasons = view.reasons.length > 0 && <span style={reasonStyle}>{view.reasons.map((reason, index) => <React.Fragment key={reason}>{index > 0 && '・'}<span style={reason.endsWith('日超過') ? overdueReasonStyle : undefined}>{reason}</span></React.Fragment>)}</span>
  const latest = view.latest
    ? <><span style={ellipsisStyle} title={view.latest.text}>{view.latest.text}</span><span style={{ ...metaStyle, flexShrink: 0 }}>{view.latest.meta}</span></>
    : <span style={metaStyle}><span aria-hidden="true">—</span><span className="hakobi-visually-hidden">この期間の進捗ログなし</span></span>
  return (
    <article aria-label={view.title} style={{ borderBottom: '1px solid var(--gray-800)' }}>
      <div
        className="hakobi-report-row"
        // 行のどこを押しても開閉する（タスク名とボタンはそれぞれの動きを優先する）。キーボードでは左端のボタンを使う
        onClick={(event) => { if (!(event.target as HTMLElement).closest('button')) onToggle() }}
        style={{
          display: 'grid', alignItems: 'center', columnGap: 12, minHeight: 40, padding: '4px 10px 4px 4px', cursor: 'pointer',
          gridTemplateColumns: `26px ${narrow ? 'minmax(0, 1fr)' : 'minmax(0, min(34rem, 32%))'} ${view.assignee ? '7.5rem ' : ''}7.5rem 9.5rem${narrow ? '' : ' minmax(0, 1fr)'}`
        }}
      >
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${view.title}の報告を${open ? '閉じる' : '開く'}`} style={toggleStyle}>
          <span aria-hidden="true" style={{ display: 'inline-block', transform: open ? 'rotate(90deg)' : 'none' }}>▸</span>
        </button>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button type="button" data-open-task={todoId} onClick={onSelect} title={`${view.title}（詳細を開く）`} style={titleStyle}>{view.title}</button>
          {!narrow && reasons}
        </span>
        {view.assignee && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: view.assignee.color ?? 'var(--slate-600)', flexShrink: 0 }} />
            <span style={{ ...ellipsisStyle, color: view.assignee.color ? dataInk(view.assignee.color) : undefined }}>{view.assignee.name}</span>
          </span>
        )}
        <span style={{ fontSize: 'var(--font-note)', color: view.dueColor || 'var(--slate-400)', whiteSpace: 'nowrap' }}>{view.due}</span>
        <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          {view.progress}{view.progressDelta && <span style={{ marginLeft: 6, color: view.progressDeltaColor }}>{view.progressDelta}</span>}
        </span>
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, fontSize: 'var(--font-note)', color: 'var(--slate-300)', ...(narrow ? { gridColumn: '2 / -1', paddingBottom: 4 } : {}) }}>{narrow && reasons}{latest}</span>
      </div>
      {open && <div style={{ padding: '4px 0 14px 26px' }}>{children}</div>}
    </article>
  )
}

const ellipsisStyle: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const metaStyle: React.CSSProperties = { fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', whiteSpace: 'nowrap' }
const reasonStyle: React.CSSProperties = { flexShrink: 0, maxWidth: '65%', fontSize: 'var(--font-caption)', color: 'var(--amber-200)', lineHeight: 1.4 }
// 期限を過ぎたのは赤、遅れ・報告なしは黄（期限の列・ガント・メンバーと同じ）
const overdueReasonStyle: React.CSSProperties = { color: 'var(--red-300)', fontWeight: 700 }
const toggleStyle: React.CSSProperties = { width: 26, height: 26, border: 'none', background: 'transparent', color: 'var(--slate-400)', cursor: 'pointer', fontSize: 'var(--font-control)', borderRadius: 6 }
const titleStyle: React.CSSProperties = {
  ...ellipsisStyle, border: 'none', background: 'transparent', padding: '2px 0', color: 'var(--slate-100)', cursor: 'pointer',
  fontSize: 'var(--font-control)', fontWeight: 600, textAlign: 'left'
}
