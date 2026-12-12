import React, { useEffect, useMemo, useState } from 'react'
import type { Todo } from '../types'
import { toDateKey } from '../lib/dueDate'
import { serverNow } from '../lib/serverClock'
import { copyTextToClipboard } from '../lib/clipboard'
import { meetingChanges, readCheckpoint, type MeetingSnapshot } from '../lib/meetingChanges'

const action: React.CSSProperties = {
  background: 'var(--slate-800)', color: 'var(--slate-200)', border: '1px solid var(--slate-600)',
  borderRadius: 7, padding: '6px 10px', cursor: 'pointer', fontSize: 'var(--font-control)'
}

export function MeetingChanges({ storageKey, visible, from, to }: {
  storageKey: string
  visible: Todo[]
  from: string
  to: string
}): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<MeetingSnapshot | null>(null)
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [finished, setFinished] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // 開いた瞬間を上限に固定する。会議中の更新は次回の範囲に入る。
  useEffect(() => {
    let active = true
    const through = Math.min(Math.floor(serverNow()), new Date(to + 'T23:59:59.999').getTime())
    const since = readCheckpoint(storageKey) ?? { through: new Date(from + 'T00:00:00').getTime(), seen: [] }
    setFailed(false)
    if (since.through > through) { setNotice('前回の確認以降を含む期間を選んでください。'); return }
    Promise.all([
      window.api.todoGetAll(),
      window.api.todoChangeGetByRange(toDateKey(new Date(since.through)), toDateKey(new Date(through))),
      window.api.progressNoteGetOpenDiscussions()
    ]).then(([todos, changes, discussions]) => {
      if (active) setSnapshot({ todos: todos.filter(todo => !todo.is_personal && !todo.legacy_excluded), changes, discussions, since, through })
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [storageKey, from, to, attempt])
  const summary = useMemo(() => snapshot && meetingChanges(snapshot, visible), [snapshot, visible])
  if (!snapshot || !summary) return (
    <div style={{ padding: 12 }} role="status">
      {failed ? <>前回からの変更を取得できませんでした。<button style={action} onClick={() => setAttempt(n => n + 1)}>再試行</button></> : notice || '前回からの変更を確認中…'}
    </div>
  )
  const format = (time: number): string => new Date(time).toLocaleString('ja-JP')
  const label = format(snapshot.since.through) + ' 〜 ' + format(snapshot.through)
  const finish = (): void => {
    try {
      const current = readCheckpoint(storageKey)
      if (current && current.through >= snapshot.through) {
        setNotice('別の画面で確認済みです。定例モードを開き直してください。')
        return
      }
      window.localStorage.setItem(storageKey, JSON.stringify(summary.checkpoint))
      setFinished(true)
      setNotice('この端末に確認時点を保存しました。会議中の変更は次回に表示します。')
    } catch { setNotice('確認時点を保存できませんでした。') }
  }
  const copy = async (): Promise<void> => {
    const text = summary.sections.map(({ title, lines }) =>
      '## ' + title + '\n' + (lines.length ? lines.map(line => '- ' + line).join('\n') : 'なし')
    ).join('\n\n')
    try { await copyTextToClipboard(label + '\n\n' + text); setNotice('差分をコピーしました。') }
    catch { setNotice('コピーできませんでした。') }
  }
  return (
    <details open style={{ flexShrink: 0, maxHeight: '40vh', overflowY: 'auto', padding: '10px 20px', background: 'var(--slate-900)', borderBottom: '1px solid var(--slate-700)', color: 'var(--slate-200)' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 700 }}>前回から　<span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{label}</span></summary>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 16, margin: '12px 0' }}>
        {summary.sections.map(({ title, lines }) => (
          <section key={title} style={{ minWidth: 0 }}>
            <strong>{title}（{lines.length}件）</strong>
            {lines.map((line, index) => <div key={index} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: 6, fontSize: 'var(--font-control)' }}>{line}</div>)}
          </section>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button style={action} onClick={() => void copy()}>差分をコピー</button>
        <button style={{ ...action, opacity: finished ? 0.6 : 1 }} disabled={finished} onClick={finish}>{finished ? '確認済み' : '今回の確認を終える'}</button>
        <span role="status" style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>{notice || '初回は報告期間を使用。未解決の相談は前回以前も表示します。'}</span>
      </div>
    </details>
  )
}
