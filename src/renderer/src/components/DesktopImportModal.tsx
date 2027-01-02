import React, { useEffect, useState, useRef } from 'react'
import { useBackdropClose } from '../hooks/useBackdropClose'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { DesktopImportResult, PublicUser } from '../types'

interface Props {
  users: PublicUser[]
  onClose: () => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
}

// デスクトップ版の todo.db をアップロードしてサーバー版に取り込む管理者用モーダル。
// まずドライランで件数を確認してから本実行する流れを想定している。
export function DesktopImportModal({ users, onClose, onShowToast }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const backdrop = useBackdropClose(onClose)
  const [file, setFile] = useState<File | null>(null)
  const [targetUserId, setTargetUserId] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DesktopImportResult | null>(null)

  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const runImport = async (dryRun: boolean): Promise<void> => {
    if (!file) {
      onShowToast('todo.db ファイルを選択してください', 'error')
      return
    }
    if (!targetUserId) {
      onShowToast('取り込み先のメンバーを選択してください', 'error')
      return
    }
    setBusy(true)
    try {
      const data = await file.arrayBuffer()
      const imported = await window.api.adminImportDesktopDb(data, targetUserId, dryRun)
      setResult(imported)
      onShowToast(dryRun ? 'ドライランが完了しました（まだ書き込んでいません）' : '取り込みが完了しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '取り込みに失敗しました', 'error')
    } finally {
      setBusy(false)
    }
  }

  const activeUsers = users.filter((user) => user.is_active === 1)
  const left = result?.notImported
  const leftBehind = left
    ? [['つぶやき', left.tweets], ['あとで知らせる', left.reminders], ['休業日・行事', left.companyDays]].filter(([, count]) => count).map(([label, count]) => `${label} ${count}件`)
    : []

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'var(--backdrop)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100
      }}
      {...backdrop}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="デスクトップDBの取り込み" style={{
        background: 'var(--surface-overlay)', borderRadius: 12, padding: 28, width: 560,
        maxHeight: '88vh', overflowY: 'auto',
        boxShadow: 'var(--shadow-overlay)', border: '1px solid var(--slate-700)',
        display: 'flex', flexDirection: 'column', gap: 18
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: 'var(--font-title)', color: 'var(--slate-200)', margin: 0 }}>💾 デスクトップDBの取り込み</h2>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-subtle)', cursor: 'pointer', fontSize: 'var(--font-heading)', padding: '2px 6px' }}>×</button>
        </div>

        <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)', lineHeight: 1.6 }}>
          デスクトップ版（1人用）の <code style={{ color: 'var(--slate-300)' }}>todo.db</code> を、担当者を指定してこのサーバーに取り込みます。
          <strong style={{ color: 'var(--slate-200)' }}>デスクトップ版（個人用）を終了してから選んでください</strong>（開いたままだと、最近の変更が入りません）。
          同じファイルを再度取り込んでも二重登録はされません。取り込み済みのタスクは、あとで変えた内容では更新しません。まず「ドライラン」で件数を確認してから実行するのがおすすめです。
          進捗・返信・リアクション・変更履歴の投稿者も、指定したメンバーとして引き継ぎます。
        </div>

        <div>
          <label style={labelStyle}>todo.db ファイル</label>
          <input
            type="file"
            accept=".db,.sqlite,.sqlite3"
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setResult(null) }}
            style={{ ...inputStyle, padding: 8 }}
          />
          {file && <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{file.name}（{Math.max(1, Math.round(file.size / 1024))} KB）</div>}
        </div>

        <div>
          <label style={labelStyle}>取り込み先メンバー（タスクの担当者になります）</label>
          <select value={targetUserId} onChange={(event) => { setTargetUserId(event.target.value); setResult(null) }} style={inputStyle}>
            <option value="">選択してください</option>
            {activeUsers.map((user) => (
              <option key={user.id} value={user.id}>{user.display_name}（{user.username}）</option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={() => void runImport(true)} disabled={busy} style={btn('var(--slate-700)', 'var(--slate-300)')}>
            {busy ? '処理中...' : 'ドライラン（確認のみ）'}
          </button>
          <button onClick={() => void runImport(false)} disabled={busy} style={btn('var(--blue-600)', 'var(--on-fill-white)')}>
            {busy ? '処理中...' : '取り込みを実行'}
          </button>
        </div>

        {result && (
          <div style={{ background: 'var(--slate-900)', borderRadius: 10, padding: 14, border: '1px solid var(--slate-700)' }}>
            <div style={{ fontSize: 'var(--font-note)', fontWeight: 700, color: result.dryRun ? 'var(--amber-400)' : 'var(--green-400)', marginBottom: 8 }}>
              {result.dryRun ? 'ドライラン結果（未保存）' : '取り込み完了'}
            </div>
            <table style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)', borderCollapse: 'collapse' }}>
              <tbody>
                <ResultRow label="カテゴリ" value={result.categories} note="（新規追加分のみ）" />
                <ResultRow label="タスク" value={result.todos} />
                <ResultRow label="サブタスク" value={result.subTasks} />
                <ResultRow label="依存関係" value={result.dependencies} />
                <ResultRow label="作業ログ" value={result.workLogs} />
                <ResultRow label="予定（レール）" value={result.planItems} />
                <ResultRow label="進捗ログ" value={result.progressNotes ?? 0} />
                <ResultRow label="コメント・返信" value={result.progressComments ?? 0} />
                <ResultRow label="リアクション" value={result.progressReactions ?? 0} />
                <ResultRow label="タスクの変更履歴" value={result.todoChanges ?? 0} />
                <ResultRow label="サブタスクの変更履歴" value={result.subTaskChanges ?? 0} />
                {result.skippedOrphans > 0 && <ResultRow label="スキップ" value={result.skippedOrphans} note="（参照先が無い、先行・後続が循環する、または不正なデータ）" />}
              </tbody>
            </table>
            {leftBehind.length > 0 && (
              <p style={{ margin: '10px 0 0', fontSize: 'var(--font-caption)', color: 'var(--amber-400)', lineHeight: 1.6 }}>
                取り込まないもの：{leftBehind.join('、')}。つぶやきは自分だけの場所に書いた文なので、チームには入れません。ほかは、このサーバーで設定し直してください。
              </p>
            )}
            {!!result.categoryConflicts?.length && (
              <p role="alert" style={{ margin: '10px 0 0', fontSize: 'var(--font-caption)', color: 'var(--amber-400)' }}>
                次の同名カテゴリは集計除外の設定が異なるため、サーバー側の設定を維持します：{result.categoryConflicts.join('、')}
              </p>
            )}
            {result.dryRun && (
              <div style={{ marginTop: 8, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
                問題なければ「取り込みを実行」を押してください。
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function ResultRow({ label, value, note }: { label: string; value: number; note?: string }): React.JSX.Element {
  return (
    <tr>
      <td style={{ padding: '2px 16px 2px 0', color: 'var(--slate-400)' }}>{label}</td>
      <td style={{ padding: '2px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{value} 件</td>
      <td style={{ padding: '2px 0 2px 8px', color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>{note ?? ''}</td>
    </tr>
  )
}

const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 'var(--font-caption)', color: 'var(--slate-400)', marginBottom: 6
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', background: 'var(--slate-900)', border: '1px solid var(--slate-700)',
  borderRadius: 7, color: 'var(--slate-200)', fontSize: 'var(--font-control)', outline: 'none', boxSizing: 'border-box'
}

function btn(background: string, color: string): React.CSSProperties {
  return {
    padding: '8px 16px', background, border: 'none', borderRadius: 8,
    color, cursor: 'pointer', fontSize: 'var(--font-note)', fontWeight: 'bold', whiteSpace: 'nowrap'
  }
}
