import { useCallback, useRef } from 'react'
import type { MouseEvent, RefObject } from 'react'

/** onMouseDown に付ける。マウスで押しても、フォーカスは書いている欄に残る */
export const keepTyping = (event: MouseEvent): void => event.preventDefault()

/**
 * 送信ボタンをキーで押したときは、ボタンが無効になる前に入力欄へ戻す。
 * 通信のあとで動かすと、待つ間に移った先からフォーカスを奪ってしまう。
 */
export function useComposerFocus<T extends HTMLTextAreaElement | HTMLInputElement = HTMLTextAreaElement>(): {
  boxRef: RefObject<HTMLDivElement>
  inputRef: RefObject<T>
  focusForSend: () => void
} {
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<T>(null)
  const focusForSend = useCallback(() => {
    if (boxRef.current?.contains(document.activeElement)) inputRef.current?.focus({ preventScroll: true })
  }, [])
  return { boxRef, inputRef, focusForSend }
}
