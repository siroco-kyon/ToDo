import { useCallback, useEffect, useRef, useState } from 'react'
import { useTextDraft, type TextDraft } from './useTextDraft'

/** 自動で保存するまでの、入力が止まってからの時間 */
const AUTOSAVE_DELAY_MS = 1500

export interface AutosaveText extends Omit<TextDraft, 'current'> {
  saving: boolean
  /** いまの内容の保存に失敗している。サーバーにつながり直したときに1回だけ送り直す（ほかは、書き直すか「再試行」で保存する） */
  failed: boolean
  /** すぐ保存する。保存するものがないときも true */
  save: () => Promise<boolean>
  /** 保存中に書き足した分も含めて、保存し終える。保存できなければ false */
  settle: () => Promise<boolean>
  hasUnsaved: () => boolean
  discard: () => void
  /** 競合した相手の文。空の文も選択肢に含む */
  theirs: string | null
  resolve: (value: string) => void
}

/** 入力が止まって1.5秒たったら保存する欄（詳細の説明・メモ）。保存中も入力は止めない。write は競合時に相手の文を返し、それ以外の失敗は例外を投げる */
export function useAutosaveText(enabled: boolean, write: (draft: string, base: string) => Promise<string | void>): AutosaveText {
  const { draft, base, setDraft, load: loadDraft, commit: commitDraft, sync, current } = useTextDraft()
  const generation = useRef(0)
  const [theirs, setTheirs] = useState<string | null>(null)
  const conflict = useRef<string | null>(null)
  const showConflict = useCallback((value: string | null) => {
    conflict.current = value
    setTheirs(value)
  }, [])
  const commit = useCallback((value: string) => {
    showConflict(null)
    commitDraft(value)
  }, [commitDraft, showConflict])
  const [saving, setSaving] = useState(false)
  const [failedDraft, setFailedDraft] = useState<string | null>(null)
  const writeRef = useRef(write)
  writeRef.current = write
  const pendingRef = useRef<Promise<boolean> | null>(null)

  const load = useCallback((value: string) => {
    generation.current++
    showConflict(null)
    setFailedDraft(null)
    loadDraft(value)
  }, [loadDraft, showConflict])
  // 送信済みの処理だけは終わらせる。待機していた settle から次の文を送らない。
  const discard = useCallback(() => load(current().base), [current, load])
  useEffect(() => () => { generation.current++ }, [])

  const hasUnsaved = useCallback((): boolean => {
    const text = current()
    return conflict.current !== null || text.draft !== text.base
  }, [current])

  const save = useCallback((): Promise<boolean> => {
    if (pendingRef.current) return pendingRef.current
    if (conflict.current !== null) return Promise.resolve(false)
    if (!hasUnsaved()) return Promise.resolve(true)
    const token = generation.current
    const { draft: next, base: previous } = current()
    const run = async (): Promise<boolean> => {
      setSaving(true)
      try {
        const remote = await writeRef.current(next, previous)
        if (generation.current !== token) return false
        if (typeof remote === 'string' && remote !== next) {
          showConflict(remote)
          return false
        }
        commit(next)
        setFailedDraft(null)
        return true
      } catch {
        if (generation.current === token) setFailedDraft(next)
        return false
      } finally {
        pendingRef.current = null
        setSaving(false)
      }
    }
    pendingRef.current = run()
    return pendingRef.current
  }, [commit, current, hasUnsaved, showConflict])

  const resolve = useCallback((value: string) => {
    const remote = conflict.current
    if (remote === null) return
    commit(remote)
    setFailedDraft(null)
    setDraft(value)
    if (value !== remote) void save()
  }, [commit, save, setDraft])

  const settle = useCallback(async (): Promise<boolean> => {
    const token = generation.current
    while (pendingRef.current || hasUnsaved()) {
      if (generation.current !== token || !(await save())) return false
    }
    return true
  }, [hasUnsaved, save])

  useEffect(() => {
    if (!enabled || saving || theirs !== null || draft === base || draft === failedDraft) return undefined
    const timer = window.setTimeout(() => { void save() }, AUTOSAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [base, draft, enabled, failedDraft, save, saving, theirs])

  // サーバーが止まっていて保存できなかった文は、つながり直したら1回だけ送り直す。送っている途中でつながったときは、その結果を待つ
  const failedRef = useRef(failedDraft)
  failedRef.current = failedDraft
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  useEffect(() => window.api.onConnectionChange((connected) => {
    if (!connected) return
    void (async () => {
      const token = generation.current
      const inFlight = pendingRef.current
      const lost = inFlight ? !(await inFlight) : failedRef.current !== null && failedRef.current === current().draft
      if (lost && enabledRef.current && generation.current === token && hasUnsaved()) void save()
    })()
  }), [current, hasUnsaved, save])

  // 失敗したあとに「編集」などほかの方法で保存できたら、失敗の表示を残さない
  const failed = failedDraft !== null && draft === failedDraft && draft !== base
  return { draft, base, saving, failed, setDraft, load, commit, sync, save, settle, hasUnsaved, discard, theirs, resolve }
}
