import React, { useEffect, useRef, useState } from 'react'
import { plainButtonStyle } from '../lib/buttonStyles'
import { confirmAction } from '../lib/confirm'
import type { LocalBackupInfo } from '../types'

const FIRST_ROWS = 5

interface Props {
  /** 保存先を変えたら読み直す */
  dataDir: string
  onShowToast: (message: string, type?: 'success' | 'error') => void
}

/** 設定の「バックアップ」（個人用だけ）。自動で取った控えの一覧と、そこから戻す操作 */
export function LocalBackupSettings({ dataDir, onShowToast }: Props): React.JSX.Element {
  const [info, setInfo] = useState<LocalBackupInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [restoring, setRestoring] = useState<string | null>(null)
  const restoringRef = useRef(false)

  useEffect(() => {
    let disposed = false
    void window.api.dataBackupInfo()
      .then((next) => { if (!disposed) { setInfo(next); setError(null) } })
      .catch((reason) => { if (!disposed) setError(messageOf(reason, 'バックアップの状態を読み込めませんでした')) })
    return () => { disposed = true }
  }, [dataDir])

  const restore = async (name: string, label: string): Promise<void> => {
    if (restoringRef.current) return
    restoringRef.current = true
    try {
      const running = await window.api.timerGetRunning().catch(() => null)
      const ok = await confirmAction(
        `${label}の状態に戻しますか？\nそれよりあとの変更は消えますが、今のデータも控えに残すので、戻し直せます。${running ? '計測中のタイマーは止まります。' : ''}アプリを開き直します。`,
        { confirmLabel: '戻して開き直す', danger: true }
      )
      if (!ok) return
      setRestoring(name)
      await window.api.dataBackupRestore(name)
    } catch (reason) {
      onShowToast(messageOf(reason, '戻せませんでした'), 'error')
    } finally {
      restoringRef.current = false
      setRestoring(null)
    }
  }

  const openFolder = async (): Promise<void> => {
    try { await window.api.dataBackupOpenFolder() }
    catch (reason) { onShowToast(messageOf(reason, 'フォルダを開けませんでした'), 'error') }
  }

  // PC の時計が先に進んでいた日の分は、最後に取れた日時としては出さない
  const latest = info?.files.find((file) => file.kind === 'daily' && Date.parse(file.takenAt) < Date.now() + 24 * 60 * 60 * 1000)
  const rows = info ? (showAll ? info.files : info.files.slice(0, FIRST_ROWS)) : []
  const rest = (info?.files.length ?? 0) - rows.length

  return (
    <section>
      <h3 style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)', fontWeight: 700 }}>バックアップ</h3>
      <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', margin: '6px 0 12px', lineHeight: 1.6 }}>
        1日1回、自動で控えを取り、新しい{info?.keep ?? 14}日分を残します。<br />
        データと同じディスクに置くので、ディスクの故障には備えられません。大事なデータは、このフォルダを別の場所にも写してください。
      </p>
      {info ? <>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div style={pathBox}>{info.directory}</div>
          <button type="button" onClick={() => void openFolder()} disabled={info.files.length === 0} style={plainButtonStyle}>フォルダを開く</button>
        </div>
        {info.failure && (
          <p role="alert" style={{ fontSize: 'var(--font-note)', color: 'var(--red-300)', margin: '10px 0 0', lineHeight: 1.6 }}>
            {dateLabel(info.failure.at)}のバックアップを取れませんでした。{info.failure.reason}
          </p>
        )}
        <p style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', margin: '12px 0 4px' }}>
          {latest ? `最後に取れた日時: ${dateLabel(latest.takenAt)}` : '自動のバックアップは、まだありません。'}
        </p>
        {rows.length > 0 && (
          <ul aria-label="バックアップの一覧" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {rows.map((file) => {
              const label = dateLabel(file.takenAt)
              return (
                <li key={file.name} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0', fontSize: 'var(--font-note)', color: 'var(--slate-200)' }}>
                  <span style={{ minWidth: '10.5rem', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{label}</span>
                  <span style={{ width: '4.5rem', textAlign: 'right', color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums' }}>{sizeLabel(file.bytes)}</span>
                  <span style={{ flex: 1, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{file.kind === 'before_restore' ? '戻す前のデータ' : ''}</span>
                  <button type="button" disabled={restoring !== null} aria-label={`${label}${file.kind === 'before_restore' ? '（戻す前のデータ）' : ''}の時点に戻す`}
                    onClick={() => void restore(file.name, label)} style={{ ...plainButtonStyle, padding: '3px 9px', fontSize: 'var(--font-caption)' }}>
                    {restoring === file.name ? '戻しています…' : 'この時点に戻す'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {rest > 0 && <button type="button" onClick={() => setShowAll(true)} style={{ ...plainButtonStyle, marginTop: 6, padding: '3px 9px', fontSize: 'var(--font-caption)' }}>ほか {rest}件を表示</button>}
      </> : <p style={{ fontSize: 'var(--font-note)', color: error ? 'var(--red-300)' : 'var(--slate-400)' }}>{error ?? '読み込み中…'}</p>}
    </section>
  )
}

/** 「1月2日 10:31」。今年でなければ年も、時刻が分からなければ日付だけ */
function dateLabel(takenAt: string): string {
  const timed = takenAt.length > 10
  const date = new Date(timed ? takenAt : `${takenAt}T00:00:00`)
  const year = date.getFullYear() === new Date().getFullYear() ? '' : `${date.getFullYear()}年`
  return `${year}${date.getMonth() + 1}月${date.getDate()}日${timed ? ` ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}` : ''}`
}

function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

const pathBox: React.CSSProperties = {
  flex: 1, minWidth: 0, background: 'var(--slate-900)', border: '1px solid var(--slate-800)', borderRadius: 5,
  padding: '6px 10px', fontSize: 'var(--font-caption)', color: 'var(--slate-400)',
  fontFamily: 'monospace', userSelect: 'all', wordBreak: 'break-all'
}
