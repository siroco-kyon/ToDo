import { useCallback, useRef, useState } from 'react'

export interface TextDraft {
  draft: string
  /** 保存済みの内容。保存のときに「変更前」として送る */
  base: string
  setDraft: (value: string) => void
  /** 欄を開いたときに、中身をまるごと入れ替える */
  load: (value: string) => void
  /** この内容で保存できた。欄の書きかけには触らない */
  commit: (value: string) => void
  /** 読み直した内容を取り込む。書きかけがあるときと、自分の保存より前の古い内容が届いたときは、欄を入れ替えない */
  sync: (value: string) => void
  /** 描き直す前でも、いま欄にある文と保存済みの内容を返す */
  current: () => { draft: string; base: string }
}

/** 複数の人が書き換える文の欄。画面の読み直しと入力や保存が重なっても、書いている文を消さない */
export function useTextDraft(): TextDraft {
  const [draft, setDraftState] = useState('')
  const [base, setBaseState] = useState('')
  // state は描き直すまで古いままなので、打った直後・保存した直後にも比べられるように同じ内容を持つ
  const currentRef = useRef({ draft: '', base: '' })
  // 自分の保存で置き換えた内容。保存より前に始まった読み直しが遅れて届いても、ほかの人の変更と取り違えない
  const replacedRef = useRef(new Set<string>())

  const setDraft = useCallback((value: string): void => {
    currentRef.current.draft = value
    setDraftState(value)
  }, [])
  const setBase = useCallback((value: string): void => {
    currentRef.current.base = value
    setBaseState(value)
  }, [])

  const load = useCallback((value: string): void => {
    replacedRef.current.clear()
    setDraft(value)
    setBase(value)
  }, [setBase, setDraft])

  const commit = useCallback((value: string): void => {
    replacedRef.current.add(currentRef.current.base)
    replacedRef.current.delete(value)
    setBase(value)
  }, [setBase])

  const sync = useCallback((value: string): void => {
    const { draft: written, base: saved } = currentRef.current
    if (value !== saved && replacedRef.current.has(value)) return
    // 保存できたのに応答が届かなかったときは、書いた文と同じ内容が読み直しで届く。保存済みとして扱う
    if (value !== written && written !== saved) return
    load(value)
  }, [load])

  const current = useCallback(() => ({ ...currentRef.current }), [])

  return { draft, base, setDraft, load, commit, sync, current }
}
