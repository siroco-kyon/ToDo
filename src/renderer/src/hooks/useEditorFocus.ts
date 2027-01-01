import { useEffect, useRef } from 'react'

/** その場で開く編集の欄で、開いたら最初の欄へ、閉じたら開いたボタンへフォーカスを移す。open に ID を渡すと、閉じずに別の行へ替わったときも、その欄へ移す */
export function useEditorFocus(open: boolean | string | null): {
  inputRef: React.RefObject<HTMLInputElement>
  buttonRef: React.RefObject<HTMLButtonElement>
} {
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open) inputRef.current?.focus()
    else if (wasOpen.current) {
      // ほかの欄やボタンを押して閉じたときは、そちらに残す
      const active = document.activeElement
      if (!active || active === document.body || active.hasAttribute('data-focus-region')) buttonRef.current?.focus({ preventScroll: true })
    }
    wasOpen.current = Boolean(open)
  }, [open])
  return { inputRef, buttonRef }
}
