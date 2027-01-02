import React, { useLayoutEffect, useRef, useState } from 'react'
import type { PublicUser } from '../types'
import { useSessionDraft } from '../hooks/useSessionDraft'
import { mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { confirmAction } from '../lib/confirm'
import { MentionTextarea } from './MentionTextarea'

export function DiscardDraft({ onDiscard, disabled }: { onDiscard: () => void; disabled: boolean }): React.JSX.Element {
  return (
    <button type="button" disabled={disabled} style={{ ...plainButtonStyle, marginRight: 'auto' }} onClick={async () => {
      if (await confirmAction('この書きかけを破棄しますか？', { confirmLabel: '破棄する', cancelLabel: '書き続ける', danger: true })) onDiscard()
    }}>破棄</button>
  )
}

export function DraftConflict({ original, onAccept }: { original: string; onAccept: () => void }): React.JSX.Element {
  return (
    <div role="alert" style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)' }}>
      元の文が更新されました。現在の文を確認してください。
      <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '8em', overflow: 'auto', marginBlock: 6 }}>{original || '（空欄）'}</div>
      <button type="button" style={plainButtonStyle} onClick={onAccept}>書きかけの文で編集を続ける</button>
    </div>
  )
}

/** 詳細・進捗・報告で共通の本文編集。閉じたときは残し、保存できたときだけ片付ける。 */
export function ProgressEditor({ userId, kind, id, original, users, label, onSave, onClose }: {
  userId: string | null
  kind: 'note' | 'comment' | 'tweet' | 'tweet-reply'
  id: string
  original: string
  users: PublicUser[]
  label: string
  onSave: (text: string) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const draft = useSessionDraft(userId, kind, id, original)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  // 続きを書き足せるように、文の終わりから始める（そのままだと、打った文が先頭に入る）
  const textRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const field = textRef.current
    if (!field) return
    field.setSelectionRange(field.value.length, field.value.length)
    field.scrollTop = field.scrollHeight
  }, [])
  const ready = !saving && !draft.conflict && !!draft.text.trim() && draft.text.trim() !== original
  const save = async (): Promise<void> => {
    if (!ready || pending.current) return
    pending.current = true
    // 押した「保存」は送るあいだ押せなくなる。フォーカスを欄に残し、ほかの人が消した投稿でも、書いた文ごと残るようにする（useWritingHold）
    textRef.current?.focus({ preventScroll: true })
    setSaving(true)
    try {
      if (await onSave(draft.text.trim())) {
        draft.clear()
        onClose()
      }
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  return (
    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {draft.conflict && <DraftConflict original={original} onAccept={draft.acceptBase} />}
      <MentionTextarea
        ref={textRef}
        aria-label={label}
        autoFocus
        rows={3}
        value={draft.text}
        users={users} userId={userId}
        readOnly={saving}
        onValueChange={draft.change}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            void save()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }
        }}
        style={{ resize: 'vertical', minHeight: 76, padding: 8, border: '1px solid var(--slate-700)', borderRadius: 7, background: 'var(--slate-900)', color: 'var(--slate-100)', fontSize: 'var(--font-note)', lineHeight: 1.55 }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        {draft.dirty && <DiscardDraft disabled={saving} onDiscard={() => { draft.clear(); onClose() }} />}
        <button type="button" onClick={onClose} disabled={saving} style={plainButtonStyle}>閉じる</button>
        <button type="button" onClick={() => void save()} disabled={!ready} style={mainButtonStyle(ready)}>{saving ? '保存中…' : '保存'}</button>
      </div>
    </div>
  )
}
