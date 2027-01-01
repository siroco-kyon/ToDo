import React, { useState } from 'react'
import type { BatchPreview, BatchRequest } from '../../../../server/src/shared/batch'
import type { Category, PublicUser, Todo } from '../types'
import { FlowPanel } from './FlowPanel'
import { shortRange } from '../lib/ganttNotice'
import { formatShortDate, toDateKey } from '../lib/dueDate'

export function BatchPanel({
  tasks,
  users,
  categories,
  close,
  finish
}: {
  tasks: Todo[]
  users: PublicUser[]
  categories: Category[]
  close: () => void
  finish: (result: BatchPreview, kind: BatchRequest['kind']) => void
}): React.JSX.Element {
  const [selected, setSelected] = useState<string[]>([])
  const [kind, setKind] = useState<BatchRequest['kind']>('shift')
  const [days, setDays] = useState('1')
  const [business, setBusiness] = useState(false)
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState<BatchPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ids = tasks.map((t) => t.id).filter((id) => selected.includes(id))
  async function run(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (ids.length !== selected.length) throw new Error('表示範囲が変わりました。選び直してください')
      const common = { ids, expected: preview?.signature, reason }
      const result = await window.api.batchTodos(
        kind === 'shift' ? { ...common, kind, days: Number(days), business } : { ...common, kind, value: value || null }
      )
      if (preview) finish(result, kind)
      else setPreview(result)
    } catch (e) {
      setPreview(undefined)
      setError(e instanceof Error ? e.message : '変更できませんでした')
    } finally {
      setBusy(false)
    }
  }
  const direct = preview?.changes.filter((row) => row.direct).length ?? 0
  const children = preview?.changes.filter((row) => row.child).length ?? 0
  const dates =
    kind === 'shift'
      ? (preview?.changes
          .flatMap((row) => [...row.before.split(' 〜 '), ...row.after.split(' 〜 ')])
          .filter((s) => s !== '未定')
          .sort() ?? [])
      : []
  // 日程の移動では、日付のないタスクはサーバーが対象から外す
  const undated = preview?.undated ?? 0
  const unchanged = preview ? ids.length - direct - undated : 0
  const text = (value: string): string => kind === 'shift' ? shortRange(value, toDateKey(new Date())) : value
  const time = (date: string): number => Date.parse(date + 'T00:00:00Z')
  const span = dates.length ? time(dates[dates.length - 1]) - time(dates[0]) + 86400000 : 1
  function bar(text: string, old: boolean): React.JSX.Element {
    const [start, end] = text.split(' 〜 ').filter((s) => s !== '未定')
    if (!start) return <></>
    return (
      <div
        style={{
          height: 7,
          boxSizing: 'border-box',
          borderRadius: 3,
          marginTop: 3,
          border: old ? '1px dashed var(--slate-400)' : 'none',
          marginLeft: (100 * (time(start) - time(dates[0]))) / span + '%',
          width: (100 * (time(end || start) - time(start) + 86400000)) / span + '%',
          minWidth: 3,
          background: old ? 'transparent' : 'var(--blue-500)'
        }}
      />
    )
  }
  return (
    <FlowPanel
      title={'一括変更　' + ids.length + '件選択中'}
      wide
      close={() => {
        if (!busy) close()
      }}
    >
      {error && <p role="alert">{error}</p>}
      <fieldset aria-busy={busy} disabled={busy}>
        {!preview ? (
          <>
            <div className="flow-row">
              <button onClick={() => setSelected(tasks.map((t) => t.id))}>表示中をすべて選択</button>
              <button onClick={() => setSelected([])}>選択解除</button>
            </div>
            <div style={{ maxHeight: '35vh', overflow: 'auto' }}>
              {tasks.map((t) => (
                <label key={t.id} className="flow-item">
                  <input
                    type="checkbox"
                    checked={ids.includes(t.id)}
                    onChange={(e) => setSelected(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
                  />
                  {t.title}{' '}
                  <small>
                    {t.assignee_name}　{t.due_date && formatShortDate(t.due_date)}
                  </small>
                </label>
              ))}
            </div>
            <div className="flow-row">
              <select
                aria-label="変更する項目"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as typeof kind)
                  setValue('')
                }}
              >
                <option value="shift">日程を移動</option>
                <option value="category">カテゴリ変更</option>
                {!!users.length && <option value="assign">担当変更</option>}
              </select>
              {kind === 'shift' ? (
                <>
                  <input
                    aria-label="移動日数"
                    type="number"
                    min={-365}
                    max={365}
                    style={{ width: 78 }}
                    value={days}
                    onClick={(e) => e.currentTarget.select()}
                    onChange={(e) => setDays(e.target.value)}
                  />
                  日（負の値で前倒し）
                  <label>
                    <input type="checkbox" checked={business} onChange={(e) => setBusiness(e.target.checked)} />
                    営業日で数える
                  </label>
                </>
              ) : (
                <select aria-label="変更先" value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="">未設定にする</option>
                  {kind === 'assign'
                    ? users
                        .filter((u) => u.is_active)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.display_name}
                          </option>
                        ))
                    : categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                </select>
              )}
            </div>
            {kind === 'shift' && (
              <p>
                開始日（なければ期限）を基準に期間を保ちます。営業日は土日祝と休業日を除きます。先行・後続の制約を優先し、日付のあるサブタスクも動かします。
              </p>
            )}
            <button disabled={!ids.length || ids.length > 200} className="primary" onClick={() => void run()}>
              {busy ? '確認中…' : '変更を確認'}
            </button>
            　最大200件
          </>
        ) : (
          <>
            <strong>
              直接変更 {direct}件　連動 {preview.changes.length - direct - children}件　サブタスク {children}件
            </strong>
            {undated > 0 && <p>日付のない{undated}件は対象外です。</p>}
            {unchanged > 0 && <p>選択中の{unchanged}件は変更がありません。</p>}
            {dates.length > 0 && (
              <p>
                点線は変更前、青は変更後　／　変更後の最終日{' '}
                {text(preview.changes
                  .flatMap((row) => row.after.split(' 〜 '))
                  .filter((s) => s !== '未定')
                  .sort()
                  .pop() ?? '')}
              </p>
            )}
            <div style={{ maxHeight: '42vh', overflow: 'auto' }}>
              {preview.changes.map((row) => (
                <div key={row.id} className="flow-item">
                  <b>
                    {row.child ? '子　' : row.direct ? '' : '連動　'}
                    {row.title}
                  </b>
                  <span style={{ marginLeft: '1em' }}>{[row.who, `${text(row.before)} → ${text(row.after)}`].filter(Boolean).join('　')}</span>
                  {dates.length > 0 && (
                    <>
                      {bar(row.before, true)}
                      {bar(row.after, false)}
                    </>
                  )}
                </div>
              ))}
            </div>
            <textarea
              rows={2}
              maxLength={300}
              aria-label="変更理由"
              placeholder="変更履歴に残す理由（任意）"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="flow-row">
              <button onClick={() => setPreview(undefined)}>選び直す</button>
              <button className="primary" disabled={!preview.changes.length} onClick={() => void run()}>
                {busy ? '反映中…' : preview.changes.length + '件に反映'}
              </button>
            </div>
          </>
        )}
      </fieldset>
    </FlowPanel>
  )
}
