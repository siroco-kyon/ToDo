import React, { useRef } from 'react'
import type { MeetingRecord, MeetingTask } from '../../../../server/src/shared/meetings'
import { plainButtonStyle } from '../lib/buttonStyles'
import type { MeetingChange, MeetingChangeSummary } from '../lib/meetingChanges'
import { useTodayKey } from '../hooks/useTodayKey'
import { NearCompanyDays } from './NearCompanyDays'
import { MeetingTaskRow, MeetingTaskTitle, meetingDetailStyle, meetingRowStyle } from './MeetingTaskRow'

interface Props {
  /** 読み込むまでは null */
  summary: MeetingChangeSummary | null
  failed: boolean
  onRetry: () => void
  /** 前回の宿題。個人用では出さない */
  homework?: { tasks: MeetingTask[]; previous: MeetingRecord | null; onOpenPrevious: () => void }
  /** 絞り込みで出していない件数 */
  hiddenCount: number
  onShowHidden: () => void
  /** 「ほか N件を出す」を押した列の見出し */
  openedColumns: string[]
  onOpenColumn: (title: string) => void
  onCopy: () => void
  onOpenTodo: (id: string) => void
}

/** 長い列は、ここまでにして残りを畳む（最初の画面で全体を見渡せるように） */
const VISIBLE_ROWS = 8

/** 定例の最初の画面。前回の宿題と、前回から変わったことを1画面で見せる */
export function MeetingStartPage({ summary, failed, onRetry, homework, hiddenCount, onShowHidden, openedColumns, onOpenColumn, onCopy, onOpenTodo }: Props): React.JSX.Element {
  const today = useTodayKey()
  const columns = homework ? 5 : 4
  const column = (title: string): { title: string; open: boolean; onOpen: () => void } => ({ title, open: openedColumns.includes(title), onOpen: () => onOpenColumn(title) })
  const change = (row: MeetingChange): React.JSX.Element => (
    <li key={row.key} style={meetingRowStyle}>
      <MeetingTaskTitle title={row.title} onOpen={() => onOpenTodo(row.todoId)} />
      {row.detail && <div style={{ ...meetingDetailStyle, color: 'var(--slate-300)', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{row.detail}</div>}
      {row.meta && <div style={meetingDetailStyle}>{row.meta}</div>}
      {row.linked.length > 0 && (
        <details style={meetingDetailStyle}>
          <summary style={{ cursor: 'pointer' }}>連動して動いた {row.linked.length}件</summary>
          <ul style={{ margin: 0, padding: '2px 0 2px 14px' }}>
            {row.linked.map((item) => <li key={item.todoId} style={{ listStyle: 'none' }}><MeetingTaskTitle title={item.title} onOpen={() => onOpenTodo(item.todoId)} />　{item.detail}</li>)}
          </ul>
        </details>
      )}
    </li>
  )
  const previousNote = homework?.previous?.notes.find((note) => note.member_id === '*')?.body.trim()
  return (
    <div className="hakobi-meeting-start">
      <NearCompanyDays from={today} today={today} style={{ marginBottom: 12 }} />
      <div className="hakobi-meeting-columns" style={{ '--columns': `repeat(${columns}, minmax(0, 1fr))`, '--narrow-columns': `repeat(${columns - 1}, minmax(0, 1fr))`, '--last-column': columns - 1 } as React.CSSProperties}>
        {homework && (
          <Column {...column('前回の宿題')} rows={homework.tasks.map((task) => <MeetingTaskRow key={task.todo_id} task={task} onOpen={onOpenTodo} />)} empty={homework.previous ? '前回決まったタスクはありません' : '終えた定例の記録がまだありません。次の定例から、ここに宿題が出ます'}>
            {homework.previous && (
              <div style={{ ...meetingDetailStyle, marginTop: 10 }}>
                {previousNote && <div style={{ whiteSpace: 'pre-wrap', marginBottom: 6, display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>前回のメモ: {previousNote}</div>}
                <button type="button" onClick={homework.onOpenPrevious} style={linkStyle}>前回の記録を読む</button>
              </div>
            )}
          </Column>
        )}
        <Column {...column('決めたいこと')} loading={!summary} rows={summary?.discussions.map(change) ?? []} empty="「要相談」が付いた報告はありません" />
        <Column {...column('遅れているもの')} loading={!summary} rows={summary?.late.map(change) ?? []} empty="期限の超過も、進捗の遅れもありません" />
        <Column {...column('予定の変更')} loading={!summary} rows={summary?.moved.map(change) ?? []} empty="期限と開始日の変更はありません" />
        <Column {...column('完了')} loading={!summary} rows={summary?.done.map(change) ?? []} empty="完了したタスクはありません" />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 20, fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>
        {failed && <span role="alert" style={{ color: 'var(--red-300)' }}>前回からの変化を読み込めませんでした <button type="button" onClick={onRetry} style={{ ...plainButtonStyle, marginLeft: 6 }}>再試行</button></span>}
        {summary && <button type="button" onClick={onCopy} title="この画面の内容をコピーします。メールや Word には、見出しと箇条書きのまま貼れます" style={plainButtonStyle}>この内容をコピー</button>}
        {hiddenCount > 0 && <span>絞り込みで {hiddenCount}件を出していません <button type="button" onClick={onShowHidden} style={linkStyle}>すべて出す</button></span>}
      </div>
    </div>
  )
}

const linkStyle: React.CSSProperties = { padding: '2px 0', border: 'none', background: 'none', color: 'var(--blue-300)', font: 'inherit', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }

function Column({ title, open, onOpen, rows, empty, loading = false, children }: { title: string; open: boolean; onOpen: () => void; rows: React.JSX.Element[]; empty: string; loading?: boolean; children?: React.ReactNode }): React.JSX.Element {
  const listRef = useRef<HTMLUListElement>(null)
  const rest = open ? 0 : rows.length - VISIBLE_ROWS
  const showRest = (): void => {
    onOpen()
    // 押したボタンはなくなるので、続きの1件目へフォーカスを移す
    window.requestAnimationFrame(() => listRef.current?.children[VISIBLE_ROWS]?.querySelector('button')?.focus())
  }
  return (
    <section aria-label={title} style={{ minWidth: 0 }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 'var(--font-title)', fontWeight: 700, color: 'var(--slate-50)' }}>
        {title}{!loading && <span style={{ marginLeft: 8, color: 'var(--slate-400)', fontWeight: 500 }}>{rows.length}件</span>}
      </h2>
      {loading ? <div style={meetingDetailStyle}>読み込み中…</div>
        : rows.length === 0 ? <div style={meetingDetailStyle}>{empty}</div>
          : <ul ref={listRef} style={{ margin: 0, padding: 0 }}>{rest > 1 ? rows.slice(0, VISIBLE_ROWS) : rows}</ul>}
      {rest > 1 && <button type="button" onClick={showRest} style={{ ...linkStyle, marginTop: 8, fontSize: 'var(--font-note)' }}>ほか {rest}件を出す</button>}
      {children}
    </section>
  )
}
