import React, { useEffect, useState } from 'react'
import { announceProgressDraftChanges, subscribeProgressDraftChanges } from '../lib/legacyProgressDrafts'

function readDrafts(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
  } catch { return {} }
}

/** つぶやきの書きかけのキー（進捗タブと、デスクトップ版のすぐ書く画面で共通） */
export const tweetDraftKey = (userId?: string | null): string => `progress-timeline-tweet-draft${userId ? `:${userId}` : ''}`

/**
 * 書きかけの文を localStorage に覚えておく（別の画面へ移っても残す）。key は人ごとに分ける。
 * 直すときは、画面の状態ではなく保存した文を書き換える。送信中に別の画面へ移っても送り終えた文が残らず、
 * 2つの窓で開いていても、相手が書いた文を古い文で上書きしない
 */
export function useStoredDrafts(key: string): [Record<string, string>, React.Dispatch<React.SetStateAction<Record<string, string>>>] {
  const [state, setState] = useState(() => ({ key, values: readDrafts(key) }))
  useEffect(() => { setState((value) => value.key === key ? value : { key, values: readDrafts(key) }) }, [key])
  useEffect(() => subscribeProgressDraftChanges(key, () => setState({ key, values: readDrafts(key) })), [key])
  const update: React.Dispatch<React.SetStateAction<Record<string, string>>> = (value) => {
    const values = typeof value === 'function' ? value(readDrafts(key)) : value
    setState({ key, values })
    try {
      window.localStorage.setItem(key, JSON.stringify(values))
      announceProgressDraftChanges([key])
    } catch { /* 覚えられなくても、書き続けられる */ }
  }
  return [state.key === key ? state.values : {}, update]
}
