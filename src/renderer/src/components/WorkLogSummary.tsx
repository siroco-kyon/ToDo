import React, { useState, useEffect, useCallback, useRef } from 'react'
import type { Todo, WorkLogSummaryRow } from '../types'
import { useTodayKey } from '../hooks/useTodayKey'
import { dataInk } from '../lib/theme'
import { WorkLogEditor, type ShowLogToast } from './WorkLogEditor'
import { workLogRange } from '../lib/workLog'
import { ViewHeader } from './ViewHeader'

interface Props {
  showToast: ShowLogToast
  /** タブの中の画面の切り替え（上の段のいちばん左に出す） */
  viewSwitch?: React.ReactNode
  hiddenTodoIds?: Set<string>
  /** 記録を移す先の候補 */
  tasks: Todo[]
}

interface TaskGroup {
  todo_id: string
  title: string
  category_name: string | null
  category_color: string | null
  total_seconds: number
  entries: WorkLogSummaryRow[]
}

const DAY_OPTIONS = [
  { label: '今日', value: 1 },
  { label: '3日', value: 3 },
  { label: '7日', value: 7 },
  { label: '14日', value: 14 },
  { label: '30日', value: 30 }
]

const WEEK_DAYS = ['日', '月', '火', '水', '木', '金', '土']
const NO_HIDDEN_TODOS = new Set<string>()

function formatDate(isoStr: string): string {
  const d = new Date(isoStr)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate())

  if (target.getTime() === today.getTime()) return '今日'
  if (target.getTime() === yesterday.getTime()) return '昨日'
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEK_DAYS[d.getDay()]})`
}

function formatDuration(seconds: number): string {
  if (seconds > 0 && seconds < 60) return '1分未満'
  const minutes = Math.round(seconds / 60)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h > 0) return `${h}時間${m > 0 ? `${m}分` : ''}`
  return `${m}分`
}

function groupByTask(rows: WorkLogSummaryRow[]): TaskGroup[] {
  const map = new Map<string, TaskGroup>()
  for (const row of rows) {
    if (!map.has(row.todo_id)) {
      map.set(row.todo_id, {
        todo_id: row.todo_id,
        title: row.title,
        category_name: row.category_name,
        category_color: row.category_color,
        total_seconds: 0,
        entries: []
      })
    }
    const g = map.get(row.todo_id)!
    g.total_seconds += row.duration_seconds
    g.entries.push(row)
  }
  return [...map.values()].sort((a, b) => b.total_seconds - a.total_seconds)
}

export function WorkLogSummary({ showToast, viewSwitch, hiddenTodoIds = NO_HIDDEN_TODOS, tasks }: Props): React.JSX.Element {
  const [editing, setEditing] = useState<WorkLogSummaryRow | null>(null)
  const [days, setDays] = useState(7)
  const today = useTodayKey()
  const [result, setResult] = useState<{ days: number; rows: WorkLogSummaryRow[] } | null>(null)
  // 同じ期間の更新では一覧を外さず、公開範囲だけは新しい設定ですぐに絞り直す
  const groups = React.useMemo(() => groupByTask(result?.days === days
    ? result.rows.filter((row) => !hiddenTodoIds.has(row.todo_id)) : []), [result, days, hiddenTodoIds])
  const [error, setError] = useState<string | null>(null)
  const loading = !error && result?.days !== days
  const requestRef = useRef(0)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())

  const load = useCallback(async (d: number) => {
    const request = ++requestRef.current
    setError(null)
    try {
      const rows = await window.api.worklogGetSummary(d)
      if (request === requestRef.current) setResult({ days: d, rows })
    } catch (failure) {
      if (request === requestRef.current) setError(failure instanceof Error ? failure.message : '作業ログを読み込めませんでした')
    }
  }, [])

  useEffect(() => { void load(days); return () => { requestRef.current++ } }, [days, today, hiddenTodoIds, load])

  useEffect(() => window.api.onDataChanged((scope) => { if (scope === 'todo') void load(days) }), [days, load])

  const toggleExpand = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const totalSeconds = groups.reduce((s, g) => s + g.total_seconds, 0)

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {editing && <WorkLogEditor log={editing} title={editing.title} tasks={tasks} close={() => setEditing(null)} showToast={showToast} />}
      <ViewHeader name="作業時間">
        {viewSwitch}
        <span role="group" aria-label="集計期間" className="hakobi-head-segment">
          {DAY_OPTIONS.map((option) => (
            <button key={option.value} type="button" onClick={() => setDays(option.value)} aria-pressed={days === option.value} title={option.value === 1 ? '今日の作業時間を集計します' : `今日を含む${option.label}間を集計します`}>{option.label}</button>
          ))}
        </span>
        {!loading && !error && totalSeconds > 0 && (
          <span className="hakobi-head-text">合計 <b>{formatDuration(totalSeconds)}</b>・{groups.length}タスク</span>
        )}
      </ViewHeader>

      {/* コンテンツ */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px' }}>
        {error && <div role="alert" style={{ padding: 24, border: '1px solid var(--red-500)', borderRadius: 10, color: 'var(--slate-200)' }}>
          <p>作業ログを読み込めませんでした。</p><p style={{ marginTop: 6, fontSize: 'var(--font-control)' }}>{error}</p>
          <button onClick={() => void load(days)} style={{ marginTop: 12, padding: '8px 14px', borderRadius: 8, border: '1px solid var(--slate-600)', background: 'var(--slate-800)', color: 'var(--slate-100)', cursor: 'pointer' }}>再試行</button>
        </div>}
        {loading && (
          <div style={{ color: 'var(--text-subtle)', textAlign: 'center', padding: 24, fontSize: 'var(--font-control)' }}>
            読み込み中…
          </div>
        )}

        {!loading && !error && groups.length === 0 && (
          <div style={{ color: 'var(--text-subtle)', textAlign: 'center', padding: 32, fontSize: 'var(--font-control)' }}>
            この期間の作業ログはありません
            <p style={{ marginTop: 10, lineHeight: 1.7, fontSize: 'var(--font-note)' }}>タスクの詳細で「計測開始」を押し、作業後に「停止」すると記録されます。<br />過去の記録は上の期間を切り替えて確認できます。</p>
          </div>
        )}

        <div style={{ maxWidth: 960 }}>
        {groups.map((group) => {
          const expanded = expandedIds.has(group.todo_id)

          // エントリを日付ごとにグループ化（表示用）
          const byDate = new Map<string, WorkLogSummaryRow[]>()
          for (const entry of group.entries) {
            const dateKey = formatDate(entry.start_time)
            if (!byDate.has(dateKey)) byDate.set(dateKey, [])
            byDate.get(dateKey)!.push(entry)
          }

          return (
            <div
              key={group.todo_id}
              style={{
                borderBottom: '1px solid var(--gray-800)'
              }}
            >
              {/* タスクヘッダー */}
              <button
                onClick={() => toggleExpand(group.todo_id)}
                aria-expanded={expanded}
                style={{
                  width: '100%', padding: '8px 6px', background: 'none', border: 'none',
                  cursor: 'pointer', textAlign: 'left', display: 'flex',
                  alignItems: 'center', gap: 10
                }}
              >
                <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', flexShrink: 0 }}>
                  {expanded ? '▼' : '▶'}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)', fontWeight: 'bold', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {group.title}
                  </div>
                  {group.category_name && (
                    <span style={{
                      fontSize: 'var(--font-caption)', padding: '1px 6px', borderRadius: 99, marginTop: 3, display: 'inline-block',
                      background: `color-mix(in srgb, ${group.category_color ?? 'var(--indigo-500)'} 18.8%, transparent)`,
                      color: dataInk(group.category_color ?? 'var(--indigo-500)')
                    }}>
                      {group.category_name}
                    </span>
                  )}
                </div>
                {/* 合計時間バー */}
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontSize: 'var(--font-title)', color: 'var(--green-400)', fontWeight: 'bold' }}>
                    {formatDuration(group.total_seconds)}
                  </div>
                  <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
                    {group.entries.length}件
                  </div>
                </div>
              </button>

              {/* 展開: 日付ごとのエントリ */}
              {expanded && (
                <div style={{ paddingLeft: 14 }}>
                  {[...byDate.entries()].map(([dateLabel, entries]) => {
                    const dayTotal = entries.reduce((s, e) => s + e.duration_seconds, 0)
                    return (
                      <div key={dateLabel} style={{ padding: '8px 14px 6px' }}>
                        {/* 日付ヘッダー */}
                        <div style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          marginBottom: 4
                        }}>
                          <span style={{
                            fontSize: 'var(--font-caption)', color: 'var(--indigo-500)', fontWeight: 'bold',
                            background: 'color-mix(in srgb, var(--indigo-500) 8.2%, transparent)', padding: '2px 8px', borderRadius: 99
                          }}>
                            {dateLabel}
                          </span>
                          <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
                            {formatDuration(dayTotal)}
                          </span>
                        </div>
                        {/* ログエントリ */}
                        {entries.map((entry) => (
                          <div
                            key={entry.id}
                            style={{
                              display: 'flex', alignItems: 'center', gap: 8,
                              padding: '5px 6px', borderTop: '1px solid var(--gray-800)'
                            }}
                          >
                            <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)', fontFamily: 'monospace', flexShrink: 0 }}>
                              {workLogRange(entry, false)}
                            </span>
                            <span style={{ fontSize: 'var(--font-note)', color: 'var(--green-400)', flexShrink: 0 }}>
                              {formatDuration(entry.duration_seconds)}
                            </span>
                            <button type="button" className="flow-chip" onClick={() => setEditing(entry)}>直す</button>
                            {entry.note && (
                              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                — {entry.note}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
        </div>
      </div>
    </div>
  )
}
