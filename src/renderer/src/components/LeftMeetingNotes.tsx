import React, { useEffect, useState } from 'react'
import type { MeetingOverview } from '../../../../server/src/shared/meetings'
import { plainButtonStyle } from '../lib/buttonStyles'
import { copyTextToClipboard } from '../lib/clipboard'
import { confirmAction } from '../lib/confirm'
import { sendLeftNotes, type LostNotes } from '../lib/meetingNotes'

/**
 * 保存できずに残っていた定例のメモを送る（つながらないまま終わったときなど）。viewingId は、いま定例モードで見ている定例。
 * 記録が削除された・長すぎるなどで入れられなかった文があれば、コピーするか捨てるまで出しておく知らせを返す
 */
export function useLeftMeetingNotes(userId: string | null, overview: MeetingOverview | null, viewingId: string | null, onShowToast: (message: string, type?: 'success' | 'error') => void): React.ReactNode {
  const [lost, setLost] = useState<LostNotes | null>(null)
  useEffect(() => {
    if (!userId || !overview || lost) return
    let active = true
    void sendLeftNotes(userId, [overview.current?.id, viewingId]).then((result) => { if (active) setLost(result) })
    return () => { active = false }
  }, [lost, overview, userId, viewingId])
  if (!lost) return null
  const forget = (): void => {
    lost.forget()
    setLost(null)
  }
  const copy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(lost.text)
      onShowToast('メモをコピーしました')
      forget()
    } catch {
      onShowToast('クリップボードへのコピーに失敗しました', 'error')
    }
  }
  const discard = async (): Promise<void> => {
    if (await confirmAction('保存できなかったメモを捨てますか？\n元に戻せません。', { confirmLabel: '捨てる', danger: true })) forget()
  }
  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 20px', borderBottom: '1px solid var(--slate-700)', background: 'var(--slate-800)', color: 'var(--slate-100)', fontSize: 'var(--font-control)' }}>
      <span style={{ minWidth: 0 }}>
        定例のメモを保存できませんでした（{lost.reason}）
        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--slate-300)' }}>{lost.text}</span>
      </span>
      <button type="button" onClick={() => void copy()} style={{ ...plainButtonStyle, marginLeft: 'auto', flexShrink: 0 }}>メモをコピー</button>
      <button type="button" onClick={() => void discard()} style={{ ...plainButtonStyle, flexShrink: 0 }}>捨てる</button>
    </div>
  )
}
