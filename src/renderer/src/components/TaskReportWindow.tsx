import React, { useCallback, useEffect, useState } from 'react'
import { copyMarkdownToClipboard } from '../lib/clipboard'
import type { Todo } from '../types'
import { readTaskReportSnapshot, taskReportSnapshotKey, type TaskReportSnapshot } from '../lib/taskReportSnapshot'
import {
  formatDateTime,
  groupPerTaskReportByCategory,
  perTaskReportToMarkdown,
  TaskReportCard
} from './ProgressReportModal'

export function TaskReportWindow({ userId, todos }: { userId: string | null; todos: Todo[] }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<TaskReportSnapshot | null>(() => readTaskReportSnapshot(userId))
  const [showOnlyActiveTasks, setShowOnlyActiveTasks] = useState(() => snapshot?.showOnlyActiveTasks ?? false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const handler = (e: StorageEvent): void => {
      if (e.key !== taskReportSnapshotKey(userId)) return
      const next = readTaskReportSnapshot(userId)
      setSnapshot(next)
      if (next) setShowOnlyActiveTasks(next.showOnlyActiveTasks)
    }
    window.addEventListener('storage', handler)
    return () => window.removeEventListener('storage', handler)
  }, [userId])

  const reportableIds = new Set(todos.filter((todo) => !todo.is_personal && !todo.legacy_excluded).map((todo) => todo.id))
  const rows = snapshot?.rows.filter((row) => reportableIds.has(row.todo.id) && (!showOnlyActiveTasks || row.notes.length > 0)) ?? []

  const handleCopyMarkdown = useCallback(async (): Promise<void> => {
    try {
      const latest = await window.api.todoGetAll()
      const allowed = new Set(latest.filter((todo) => !todo.is_personal && !todo.legacy_excluded).map((todo) => todo.id))
      await copyMarkdownToClipboard(perTaskReportToMarkdown(rows.filter((row) => allowed.has(row.todo.id)), userId !== null))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // クリップボード権限がない環境（一部のブラウザプレビュー等）では静かに失敗させる
    }
  }, [rows, userId])

  if (!snapshot) {
    return (
      <div style={emptyStateStyle}>
        <p>表示するレポートがありません。</p>
        <p style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>
          メインウィンドウの進捗レポートで「集計する」を実行してから「別ウィンドウで開く」を押してください。
        </p>
      </div>
    )
  }

  return (
    <div style={{ height: '100vh', overflowY: 'auto', background: 'var(--slate-900)', color: 'var(--slate-200)' }}>
      <div style={{ maxWidth: 1000, margin: '0 auto', padding: '32px 28px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1 style={{ fontSize: 'var(--font-heading)', margin: 0 }}>📊 タスク別レポート</h1>
            <p style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)', margin: '6px 0 0' }}>
              期間 {snapshot.from} 〜 {snapshot.to} ・ 生成: {formatDateTime(snapshot.generatedAt)}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-note)', color: 'var(--slate-400)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showOnlyActiveTasks}
                onChange={(e) => setShowOnlyActiveTasks(e.target.checked)}
                style={{ accentColor: 'var(--indigo-500)' }}
              />
              活動があったタスクのみ表示
            </label>
            <button onClick={() => void handleCopyMarkdown()} style={copyBtn}>
              {copied ? '✅ コピーしました' : '📋 Markdownをコピー'}
            </button>
          </div>
        </div>

        {rows.length === 0 ? (
          <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>
            {showOnlyActiveTasks ? 'この期間に進捗記録があるタスクがありません。' : '表示するタスクがありません。'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
            {groupPerTaskReportByCategory(rows).map((group) => (
              <div key={group.category_name ?? '未分類'} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {group.category_color && (
                    <span style={{ width: 10, height: 10, borderRadius: '50%', background: group.category_color, flexShrink: 0 }} />
                  )}
                  <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)', fontWeight: 700 }}>{group.category_name}</span>
                </div>
                {group.rows.map((row) => (
                  <TaskReportCard key={row.todo.id} row={row} team={userId !== null} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const copyBtn: React.CSSProperties = {
  padding: '8px 16px', background: 'var(--slate-700)', border: 'none',
  borderRadius: 8, color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-control)',
  fontWeight: 'bold', whiteSpace: 'nowrap'
}

const emptyStateStyle: React.CSSProperties = {
  minHeight: '100vh', background: 'var(--slate-900)', color: 'var(--slate-400)',
  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
  gap: 8, fontSize: 'var(--font-title)', textAlign: 'center', padding: 24
}
