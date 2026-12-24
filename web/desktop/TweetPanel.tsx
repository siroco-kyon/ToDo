import React, { useEffect, useRef, useState } from 'react'
import type { PublicUser } from '@renderer/types'
import { MentionTextarea } from '@renderer/components/MentionTextarea'
import { tweetDraftKey, useStoredDrafts } from '@renderer/hooks/useStoredDrafts'

interface TweetEntry {
  body: string
  setBody: (body: string) => void
  sending: boolean
  send: () => Promise<void>
  result: { text: string; failed: boolean } | null
}

/** つぶやきの書きかけと投稿。「進捗」に切り替えても結果の知らせが消えないように、窓の側で持つ。書きかけは進捗タブのつぶやく欄と同じものを使う */
export function useTweet(userId: string, connected: boolean): TweetEntry {
  const [drafts, setDrafts] = useStoredDrafts(tweetDraftKey(userId))
  const body = drafts.body ?? ''
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  // body は、結果を出したときの本文。進捗タブで書き換えられたら、前の結果は出さない
  const [result, setResult] = useState<{ text: string; failed: boolean; body: string } | null>(null)

  const send = async (): Promise<void> => {
    if (!body.trim() || !connected || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setResult(null)
    try {
      await window.api.tweetCreate(body)
      setDrafts((previous) => previous.body === body ? {} : previous)
      setResult({ text: 'つぶやきました', failed: false, body: '' })
    } catch (error) {
      setResult({ text: `${error instanceof Error ? error.message : 'つぶやきを投稿できませんでした'}（書いた文は残っています）`, failed: true, body })
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return {
    body,
    setBody: (value) => { setResult(null); setDrafts(value ? { body: value } : {}) },
    sending,
    send,
    result: result?.body === body ? result : null
  }
}

/** すぐ書く小さな画面の、つぶやく欄 */
export function TweetPanel({ tweet, userId, connected }: { tweet: TweetEntry; userId: string; connected: boolean }): React.JSX.Element {
  const [users, setUsers] = useState<PublicUser[]>([])
  const { body, sending, result } = tweet

  // 「@」の候補（自分を呼んでも通知は届かないので外す）。候補が出ないだけなので、読めなくても書ける
  useEffect(() => {
    if (!connected) return
    let disposed = false
    const load = (): void => {
      void window.api.userList().then((list) => { if (!disposed) setUsers(list.filter((user) => user.id !== userId)) }).catch(() => undefined)
    }
    load()
    const unsubscribe = window.api.onDataChanged((scope) => { if (scope === 'user') load() })
    return () => { disposed = true; unsubscribe() }
  }, [connected, userId])

  return <>
    <p className="hint">タスクを選ばずに書けます。進捗タブに出て、報告には入りません。</p>
    <label htmlFor="quick-tweet-body">つぶやき</label>
    <MentionTextarea
      id="quick-tweet-body"
      value={body}
      onValueChange={tweet.setBody}
      users={users}
      maxLength={10000}
      readOnly={sending}
      placeholder="いま思ったことをつぶやく"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          void tweet.send()
        }
      }}
    />
    <div className="submission-info"><span>下書きはこのPCに保存</span><span>Ctrl + Enter で投稿</span></div>
    <div className="primary-actions"><button className="primary" disabled={!body.trim() || !connected || sending} onMouseDown={(event) => event.preventDefault()} onClick={() => void tweet.send()}>{sending ? '投稿中…' : 'つぶやく'}</button></div>
    <div role={result?.failed ? 'alert' : 'status'} className={`message ${result?.failed ? 'error' : 'success'}`}>
      {result?.text ?? (connected ? '' : '再接続中です。下書きの編集は続けられます。')}
    </div>
  </>
}
