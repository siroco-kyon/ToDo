import { useCallback, useEffect, useRef, useState } from 'react'
import { useTextDraft, type TextDraft } from './useTextDraft'

/** 自動で保存するまでの、入力が止まってからの時間 */
const AUTOSAVE_DELAY_MS = 1500

export interface AutosaveText extends Omit<TextDraft, 'current'> {
  saving: boolean
  /** いまの内容の保存に失敗している。同じ内容は自動では送り直さない（書き直すか「再試行」で保存する） */
  failed: boolean
  /** すぐ保存する。保存するものがないときも true */
  save: () => Promise<boolean>
  /** 保存中に書き足した分も含めて、保存し終える。保存できなければ false */
  settle: () => Promise<boolean>
  hasUnsaved: () => boolean
}

/** 入力が止まって1.5秒たったら保存する欄（詳細の説明・メモ）。保存中も入力は止めない。write は失敗したら例外を投げる */
export function useAutosaveText(enabled: boolean, write: (draft: string, base: string) => Promise<void>): AutosaveText {
  const { draft, base, setDraft, load, commit, sync, current } = useTextDraft()
  const [saving, setSaving] = useState(false)
  const [failedDraft, setFailedDraft] = useState<string | null>(null)
  const writeRef = useRef(write)
  writeRef.current = write
  const pendingRef = useRef<Promise<boolean> | null>(null)

  const hasUnsaved = useCallback((): boolean => {
    const text = current()
    return text.draft !== text.base
  }, [current])

  const save = useCallback((): Promise<boolean> => {
    if (pendingRef.current) return pendingRef.current
    if (!hasUnsaved()) return Promise.resolve(true)
    const { draft: next, base: previous } = current()
    const run = async (): Promise<boolean> => {
      setSaving(true)
      try {
        await writeRef.current(next, previous)
        commit(next)
        setFailedDraft(null)
        return true
      } catch {
        setFailedDraft(next)
        return false
      } finally {
        pendingRef.current = null
        setSaving(false)
      }
    }
    pendingRef.current = run()
    return pendingRef.current
  }, [commit, current, hasUnsaved])

  const settle = useCallback(async (): Promise<boolean> => {
    while (hasUnsaved()) {
      if (!(await save())) return false
    }
    return true
  }, [hasUnsaved, save])

  useEffect(() => {
    if (!enabled || saving || draft === base || draft === failedDraft) return undefined
    const timer = window.setTimeout(() => { void save() }, AUTOSAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [base, draft, enabled, failedDraft, save, saving])

  // 失敗したあとに「編集」などほかの方法で保存できたら、失敗の表示を残さない
  const failed = failedDraft !== null && draft === failedDraft && draft !== base
  return { draft, base, saving, failed, setDraft, load, commit, sync, save, settle, hasUnsaved }
}
