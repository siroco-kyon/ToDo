import { useUnloadGuard } from './useUnloadGuard'
import React, { useEffect, useState } from 'react'
import { announceProgressDraftChanges, subscribeProgressDraftChanges } from '../lib/legacyProgressDrafts'

/** いま端末に残っている書きかけ */
export function readStoredDrafts(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
  } catch { return {} }
}

/** この文が端末に残っているか。残っていれば、再読み込みやログアウトで失われないので引き止めない */
export function isDraftStored(key: string, text: string): boolean {
  try { return window.localStorage.getItem(key) === text } catch { return false }
}

/** つぶやきの書きかけのキー（進捗タブと、デスクトップ版のすぐ書く画面で共通） */
export const tweetDraftKey = (userId?: string | null): string => `progress-timeline-tweet-draft${userId ? `:${userId}` : ''}`

// 進捗・報告・詳細の返信は、同じ利用者と同じ返信先なら続きを書ける
export function replyStorageKey(userId: string | null): string {
  return 'progress-timeline-comment-drafts' + (userId ? ':' + userId : '')
}

export function replyDraftKey(noteId: string, parentId: string | null): string {
  return parentId ? 'reply:' + parentId : 'note:' + noteId
}

export function changeReplyDraft(previous: Record<string, string>, key: string, text: string, sent?: string): Record<string, string> {
  if (sent !== undefined && previous[key] !== sent) return previous
  const next = { ...previous }
  if (text) next[key] = text
  else delete next[key]
  return next
}

/**
 * 書きかけの文を localStorage に覚えておく（別の画面へ移っても残す）。key は人ごとに分ける。
 * 直すときは、画面の状態ではなく保存した文を書き換える。送信中に別の画面へ移っても送り終えた文が残らず、
 * 2つの窓で開いていても、相手が書いた文を古い文で上書きしない
 */
export function useStoredDrafts(key: string): [Record<string, string>, React.Dispatch<React.SetStateAction<Record<string, string>>>] {
  const [state, setState] = useState(() => ({ key, values: readStoredDrafts(key) }))
  useEffect(() => { setState((value) => value.key === key ? value : { key, values: readStoredDrafts(key) }) }, [key])
  useEffect(() => subscribeProgressDraftChanges(key, () => setState({ key, values: readStoredDrafts(key) })), [key])
  // 端末に残せた文は続きを書けるので引き止めない。残せなかった（容量不足など）ときだけ引き止める
  useUnloadGuard(() => {
    const written = Object.entries(state.values).filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
    if (!written.length) return false
    const stored = readStoredDrafts(state.key)
    return written.some(([id, value]) => stored[id] !== value)
  })
  const update: React.Dispatch<React.SetStateAction<Record<string, string>>> = (value) => {
    const values = typeof value === 'function' ? value(readStoredDrafts(key)) : value
    setState({ key, values })
    try {
      window.localStorage.setItem(key, JSON.stringify(values))
      announceProgressDraftChanges([key])
    } catch { /* 覚えられなくても、書き続けられる */ }
  }
  return [state.key === key ? state.values : {}, update]
}
