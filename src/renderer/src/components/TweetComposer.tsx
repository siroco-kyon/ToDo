import React, { useRef, useState } from 'react'
import type { PublicUser } from '../types'
import type { Tweet } from '../../../../server/src/shared/tweets'
import { keepTyping, useComposerFocus } from '../hooks/useComposerFocus'
import { useStoredDrafts } from '../hooks/useStoredDrafts'
import { mainButtonStyle } from '../lib/buttonStyles'
import { MentionTextarea } from './MentionTextarea'

/** 送っている印。投稿欄を切り替えると TweetComposer は消えるので、外で持つ（戻ったときに、送信中の文をもう一度送れてしまう） */
export interface SendLock {
  sending: boolean
  /** もう送っていれば false */
  begin: () => boolean
  end: () => void
}

export function useSendLock(): SendLock {
  const [sending, setSending] = useState(false)
  const ref = useRef(false)
  return {
    sending,
    begin: () => {
      if (ref.current) return false
      setSending(ref.current = true)
      return true
    },
    end: () => setSending(ref.current = false)
  }
}

interface Props {
  userId: string | null
  users: PublicUser[]
  /** 書きかけを覚えておくキー（人ごと） */
  draftKey: string
  lock: SendLock
  onPosted: (tweet: Tweet) => void
  onError: (message: string) => void
}

/** 進捗タブの投稿欄の「つぶやき」の側。タスクを選ばずに書ける */
export function TweetComposer({ users, userId, draftKey, lock, onPosted, onError }: Props): React.JSX.Element {
  const [drafts, setDrafts] = useStoredDrafts(draftKey)
  const draft = drafts.body ?? ''
  const { sending } = lock
  const { boxRef, inputRef, focusForSend } = useComposerFocus()
  const canSend = Boolean(draft.trim()) && !sending

  const send = async (): Promise<void> => {
    if (!draft.trim() || !lock.begin()) return
    focusForSend()
    try {
      const tweet = await window.api.tweetCreate(draft)
      setDrafts((previous) => previous.body === draft ? {} : previous)
      onPosted(tweet)
    } catch (error) {
      // 書いた文は残っているので、もう一度「つぶやく」を押せる
      onError(error instanceof Error ? error.message : 'つぶやきを投稿できませんでした')
    } finally {
      lock.end()
    }
  }

  return (
    <div ref={boxRef}>
      <MentionTextarea
        ref={inputRef}
        value={draft}
        onValueChange={(body) => setDrafts(body ? { body } : {})}
        users={users} userId={userId}
        // 送信中も入力欄にフォーカスを残す（失敗したときに、そのまま書き直せるように）
        readOnly={sending}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            void send()
          }
        }}
        aria-label="つぶやき"
        placeholder="いま思ったことをつぶやく"
        rows={3}
        style={textareaStyle}
      />
      <div style={{ marginTop: 6, display: 'flex', justifyContent: 'flex-end' }}>
        <button onMouseDown={keepTyping} onClick={() => void send()} disabled={!canSend} title="Ctrl+Enter でも投稿できます" style={mainButtonStyle(canSend)}>
          {sending ? '投稿中…' : 'つぶやく'}
        </button>
      </div>
    </div>
  )
}

const textareaStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '9px 11px',
  border: '1px solid var(--slate-700)',
  borderRadius: 8,
  background: 'var(--c-0b1220)',
  color: 'var(--slate-200)',
  fontSize: 'var(--font-title)',
  lineHeight: 1.55,
  resize: 'vertical',
  outline: 'none'
}
