import React, { useRef, useState } from 'react'
import type { PublicUser } from '../types'
import type { Tweet } from '../../../../server/src/shared/tweets'
import { useStoredDrafts } from '../hooks/useStoredDrafts'
import { mainButtonStyle } from '../lib/buttonStyles'
import { MentionTextarea } from './MentionTextarea'

interface Props {
  avatar: React.ReactNode
  /** 「@」の候補 */
  users: PublicUser[]
  /** 書きかけを覚えておくキー（人ごと） */
  draftKey: string
  onPosted: (tweet: Tweet) => void
  onError: (message: string) => void
}

/** 進捗タブのいちばん上の、つぶやく欄。タスクを選ばずに書ける。ふだんは1行で、選ぶと広がる */
export function TweetComposer({ avatar, users, draftKey, onPosted, onError }: Props): React.JSX.Element {
  const [drafts, setDrafts] = useStoredDrafts(draftKey)
  const draft = drafts.body ?? ''
  // いちど選んだら、投稿するまで広げておく。フォーカスが外れたときに縮めると、押そうとした下の行がずれてクリックが届かない
  const [opened, setOpened] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const canSend = Boolean(draft.trim()) && !sending
  const open = opened || Boolean(draft)

  const send = async (): Promise<void> => {
    if (!draft.trim() || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    const root = rootRef.current
    const sentFromHere = root?.contains(document.activeElement)
    try {
      const tweet = await window.api.tweetCreate(draft)
      setDrafts((previous) => previous.body === draft ? {} : previous)
      // 「つぶやく」をキーボードで押すと、投稿のあとにボタンが消える。続けて書けるように入力欄へ戻す（別の所へ移っていたら動かさない）
      if (sentFromHere && (document.activeElement === document.body || root?.contains(document.activeElement))) root?.querySelector('textarea')?.focus()
      setOpened(false)
      onPosted(tweet)
    } catch (error) {
      // 書いた文は残っているので、もう一度「つぶやく」を押せる
      onError(error instanceof Error ? error.message : 'つぶやきを投稿できませんでした')
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <div ref={rootRef} style={{ display: 'flex', gap: 12, padding: '12px 16px', borderBottom: '1px solid var(--slate-800)', background: 'var(--slate-900)' }}>
      {avatar}
      <div style={{ flex: 1, minWidth: 0 }}>
        <MentionTextarea
          value={draft}
          onValueChange={(body) => setDrafts(body ? { body } : {})}
          users={users}
          // 送信中も入力欄にフォーカスを残す（disabled にすると、続けて書けなくなる）
          readOnly={sending}
          onFocus={() => setOpened(true)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              void send()
            }
          }}
          aria-label="つぶやき"
          placeholder="いま思ったことをつぶやく"
          rows={open ? 3 : 1}
          style={textareaStyle}
        />
        {open && (
          <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>報告には入りません</span>
            {/* マウスで押したときは、フォーカスを入力欄に残す */}
            <button onMouseDown={(event) => event.preventDefault()} onClick={() => void send()} disabled={!canSend} title="Ctrl+Enter でも投稿できます" style={mainButtonStyle(canSend)}>
              {sending ? '投稿中…' : 'つぶやく'}
            </button>
          </div>
        )}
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
