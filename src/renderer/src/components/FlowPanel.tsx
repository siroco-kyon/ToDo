import React, { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export function FlowPanel({
  title,
  close,
  children,
  wide = false
}: {
  title: string
  close: () => void
  children: React.ReactNode
  wide?: boolean
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  // 外れる前に閉じる（外れたあとに閉じると、開いたボタンへフォーカスが戻らない）
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    // showModal は先頭の「閉じる」へフォーカスを移す（autoFocus は効かない）。書く欄のある小窓は data-first-focus の欄から始める
    node.querySelector<HTMLElement>('[data-first-focus]')?.focus({ preventScroll: true })
    return () => node.close()
  }, [])
  return createPortal(
    <dialog
      className="hakobi-flow"
      ref={dialog}
      style={{ width: wide ? 'min(820px,95vw)' : 'min(480px,95vw)' }}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        // 小窓の中で開いた小窓の Esc を、外側の小窓に届けない（外側の close が確認をまた開く）
        e.stopPropagation()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <strong style={{ flex: 1 }}>{title}</strong>
        <button type="button" onClick={close}>
          閉じる
        </button>
      </header>
      {children}
    </dialog>,
    document.body
  )
}
