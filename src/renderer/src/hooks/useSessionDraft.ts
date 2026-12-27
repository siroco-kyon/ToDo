import { useUnloadGuard } from './useUnloadGuard'
import { useCallback, useSyncExternalStore } from 'react'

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

/** 共有PCで別の人へ渡さず、同じウィンドウの詳細と報告では書きかけを共有する。 */
export function useSessionDraft(userId: string | null, kind: DraftKind, id: string, original = '') {
  const key = 'hakobi-edit:' + JSON.stringify([userId, kind, id])
  const subscribe = useCallback((listener: () => void) => {
    changes.addEventListener(key, listener)
    return () => changes.removeEventListener(key, listener)
  }, [key])
  const raw = useSyncExternalStore(subscribe, () => read(key))
  const saved = parse(raw)
  const text = saved?.text ?? original
  const base = text === original ? original : saved?.base ?? original
  const discussion = saved?.discussion ?? false
  useUnloadGuard(() => text !== original || discussion)
  const change = (next: string, flag = discussion, from = base): void => {
    const clean = next === original && !flag
    // LAN の HTTP でも使える送信番号。書き直すまでは同じ番号で再試行する
    const requestId = !clean && kind === 'report'
      ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
      : undefined
    write(key, clean ? null : JSON.stringify({ text: next, base: from, discussion: flag, requestId }))
  }
  // 保存を待つ間に別の欄から書き直した場合、古い応答で消さない
  const clear = (): void => { if (read(key) === raw) write(key, null) }
  return {
    text, base, discussion, change, clear, requestId: saved?.requestId,
    dirty: text !== original || discussion,
    conflict: base !== original && text !== original,
    acceptBase: () => change(text, discussion, original)
  }
}
