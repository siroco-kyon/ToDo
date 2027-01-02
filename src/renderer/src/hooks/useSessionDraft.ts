import { useUnloadGuard } from './useUnloadGuard'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { newSendId } from '../lib/sendOnce'

interface SavedDraft {
  text: string
  base: string
  discussion: boolean
  requestId?: string
}

type DraftKind = 'note' | 'comment' | 'tweet' | 'tweet-reply' | 'report' | 'memo'

// 編集前の本文を含むので、ウィンドウを閉じたあとまで残さない。ストレージを使えない場合も画面の移動には耐える。
const fallback = new Map<string, string | null>()
const changes = new EventTarget()

function read(key: string): string | null {
  if (fallback.has(key)) return fallback.get(key) ?? null
  try { return window.sessionStorage.getItem(key) } catch { return null }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key)
    else window.sessionStorage.setItem(key, value)
    fallback.delete(key)
  } catch {
    fallback.set(key, value)
  }
  changes.dispatchEvent(new Event(key))
}

function parse(value: string | null): SavedDraft | null {
  if (!value) return null
  try {
    const item = JSON.parse(value)
    return typeof item?.text === 'string' && typeof item.base === 'string' && typeof item.discussion === 'boolean' ? item : null
  } catch { return null }
}

const draftKey = (userId: string | null, kind: DraftKind, id: string): string => 'hakobi-edit:' + JSON.stringify([userId, kind, id])

/** この人の書きかけが残っているか。空の文と、直す前と同じ文は数えない */
function hasSessionDraft(userId: string | null): boolean {
  const prefix = 'hakobi-edit:' + JSON.stringify([userId]).slice(0, -1) + ','
  let stored: string[] = []
  try { stored = Object.keys(window.sessionStorage) } catch { /* 使えないときは fallback だけを見る */ }
  return [...new Set([...stored, ...fallback.keys()])].some((key) => {
    const draft = key.startsWith(prefix) ? parse(read(key)) : null
    return draft !== null && draft.text.trim() !== '' && (draft.text !== draft.base || draft.discussion)
  })
}

/** ほかのタブへ移って残した書きかけは、読み直しでは消えないが、終了や接続し直しで窓を作り直すと消える。その前だけ引き止める */
export function useSessionDraftCheck(userId: string | null): void {
  useEffect(() => {
    const onCheck = (event: Event): void => { if (hasSessionDraft(userId)) event.preventDefault() }
    window.addEventListener('hakobi-check-drafts', onCheck)
    return () => window.removeEventListener('hakobi-check-drafts', onCheck)
  }, [userId])
}

/** 投稿は、つぶやきと進捗ログの間で移しても ID が同じ。書いている途中に移されても続けられるよう、同じキーにそろえる */
const FAMILY: Partial<Record<DraftKind, DraftKind>> = { tweet: 'note', 'tweet-reply': 'comment' }
const BEFORE: Partial<Record<DraftKind, DraftKind>> = { note: 'tweet', comment: 'tweet-reply' }

/** 共有PCで別の人へ渡さず、同じウィンドウの詳細と報告では書きかけを共有する。 */
export function useSessionDraft(userId: string | null, kind: DraftKind, id: string, original = '') {
  const family = FAMILY[kind] ?? kind
  const key = draftKey(userId, family, id)
  // そろえる前の版が残した、つぶやきの書きかけ
  const oldKind = BEFORE[family]
  const oldKey = oldKind && draftKey(userId, oldKind, id)
  const readSaved = (): string | null => read(key) ?? (oldKey ? read(oldKey) : null)
  const subscribe = useCallback((listener: () => void) => {
    changes.addEventListener(key, listener)
    return () => changes.removeEventListener(key, listener)
  }, [key])
  const raw = useSyncExternalStore(subscribe, readSaved)
  const saved = parse(raw)
  const text = saved?.text ?? original
  const base = text === original ? original : saved?.base ?? original
  const discussion = saved?.discussion ?? false
  useUnloadGuard(() => text !== original || discussion)
  const save = (value: string | null): void => {
    if (oldKey && read(oldKey) !== null) write(oldKey, null)
    write(key, value)
  }
  const change = (next: string, flag = discussion, from = base): void => {
    const clean = next === original && !flag
    // 文を書き直すまでは同じ番号で再試行する（「要相談」だけを変えても、届いていた1件と同じ報告）
    const requestId = !clean && kind === 'report' ? (next === text && saved?.requestId) || newSendId() : undefined
    save(clean ? null : JSON.stringify({ text: next, base: from, discussion: flag, requestId }))
  }
  // 保存を待つ間に別の欄から書き直した場合、古い応答で消さない
  const clear = (): void => { if (readSaved() === raw) save(null) }
  return {
    text, base, discussion, change, clear, requestId: saved?.requestId,
    dirty: text !== original || discussion,
    conflict: base !== original && text !== original,
    acceptBase: () => change(text, discussion, original)
  }
}
