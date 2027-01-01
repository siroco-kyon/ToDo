import React, { useEffect, useRef, useState } from 'react'
import { isFocusLost } from '../lib/focusKeeper'

export interface ToastMessage {
  id: number
  message: string
  /** info は、操作の結果ではない案内（パネルを自動で畳んだことなど）。控えめな色で出す */
  type: 'success' | 'error' | 'info'
  actionLabel?: string
  onAction?: () => void
  /** もう1つの操作。2つあるときは、文の下に並べる */
  also?: { label: string; run: () => void }
  /** 同じ key の知らせは新しいもので置き換える */
  key?: string
  /** 何を変えようとしたか。失敗の知らせに付けると、同じものを変えられたときだけ片付ける（続けて保存した別の変更の成功では消さない） */
  about?: string
  /** 時間では消さず、押すか閉じるまで残す */
  stay?: boolean
  /** × か Esc で閉じたとき */
  onClose?: () => void
}

/** 知らせが重なると困る、操作中の部品（本文全体や小窓そのものにフォーカスがあるだけなら、下に出したままにする） */
const CONTROLS = 'input, textarea, select, button, a[href], [contenteditable="true"], [role="button"], [role="slider"], [role="combobox"]'

interface Props {
  toasts: ToastMessage[]
  onRemove: (id: number) => void
}

export function Toast({ toasts, onRemove }: Props): React.JSX.Element {
  // 知らせは右下に出す。右に詳細などのパネルが開いているときは、そのパネルの左に出す（変えた結果を確かめたい所を隠さないように）。
  // 操作中の部品（フォーカスのある進捗バーなど）、小窓の下のボタン、本文の下に留めたボタン（data-toast-avoid）が知らせの位置にあって隠れるときは、上に出す。
  // 上も小窓の「閉じる」などを隠すとき（文字を大きくしているときなど）は、左下に出す（小窓の「追加」は右下にある）
  const [place, setPlace] = useState<'bottom' | 'top' | 'left'>('bottom')
  const [rightOffset, setRightOffset] = useState(20)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (toasts.length === 0) return
    const update = (): void => {
      // 知らせを押そうとしている（マウスを乗せている・フォーカスがある）間は動かさない（「元に戻す」が1回で押せなかった）
      const active = document.activeElement
      if ((active instanceof HTMLElement && active.closest('[data-toast]')) || document.querySelector('[data-toast]:hover')) return
      // 右のパネルにタスクの詳細を開いているときは、パネルの左に出す
      const sidePanel = document.querySelector<HTMLElement>('#hakobi-side-panel')
      const sideWidth = sidePanel && sidePanel.getClientRects().length > 0 ? sidePanel.getBoundingClientRect().width : 0
      // パネルの左に出すと狭すぎる（知らせが 280px 入らない）ときは、これまでどおり右下に出す
      const offset = sideWidth > 0 && window.innerWidth - sideWidth - 40 >= 280 ? sideWidth + 20 : 20
      setRightOffset(offset)
      // 文の長さと文字の大きさで行数が変わるので、出ている知らせの大きさをそのまま使う
      const { width: toastsWidth, height: toastsHeight } = boxRef.current!.getBoundingClientRect()
      const toastTop = window.innerHeight - 20 - toastsHeight
      const toastRight = window.innerWidth - offset
      const toastLeft = toastRight - toastsWidth
      const covers = (element: Element): boolean => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.bottom > toastTop && rect.right > toastLeft && rect.left < toastRight
      }
      // 開いているメニュー・候補の一覧も隠さない（進捗ログの「⋯」のメニューなど）
      const popupCovered = Array.from(document.querySelectorAll('[role="menu"], [role="listbox"]')).some((element) => !element.closest('[data-toast]') && covers(element))
      // 小窓の下のボタン（「追加」など）も隠さない。画面いっぱいの小窓（定例モード）は、下がボタンの並びではないので見ない
      const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).filter((element) => element.checkVisibility()).at(-1)
      const dialogRect = dialog?.getBoundingClientRect()
      const footerCovered = dialog != null && dialogRect!.width < window.innerWidth
        && Array.from(dialog.querySelectorAll('button')).some((button) => {
          const { bottom } = button.getBoundingClientRect()
          return bottom > dialogRect!.bottom - 80 && bottom <= dialogRect!.bottom && covers(button)
        })
      // 本文の下に留めたボタン（まとめて報告の「n件を投稿」）も隠さない
      const barCovered = Array.from(document.querySelectorAll('[data-toast-avoid] button')).some(covers)
      // 上に出すと小窓の「閉じる」などを隠すときは、左下に出す
      const topBlocked = footerCovered && Array.from(dialog!.querySelectorAll('button')).some((button) => {
        const rect = button.getBoundingClientRect()
        return rect.width > 0 && rect.top < 72 + toastsHeight && rect.bottom > 72 && rect.right > toastLeft && rect.left < toastRight
      })
      const activeCovered = active instanceof HTMLElement && active.matches(CONTROLS) && !active.closest('[data-toast]') && covers(active)
      setPlace(topBlocked ? 'left' : popupCovered || footerCovered || barCovered || activeCovered ? 'top' : 'bottom')
    }
    update()
    // メニューが開いた・閉じたことは DOM の変化で拾う（知らせが出ているあいだだけ見る）。
    // 描き直しを待たずにすぐ確かめる（メニューを押す前に知らせが動いているように）
    let pending = false
    const observer = new MutationObserver(() => {
      if (pending) return
      pending = true
      queueMicrotask(() => { pending = false; update() })
    })
    observer.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('focusin', update)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', update)
      window.removeEventListener('resize', update)
    }
  }, [toasts.length])
  return (
    <div ref={boxRef} style={{
      position: 'fixed', ...(place === 'top' ? { top: 72 } : { bottom: 20 }), ...(place === 'left' ? { left: 20 } : { right: rightOffset }),
      display: 'flex', flexDirection: 'column', alignItems: place === 'left' ? 'flex-start' : 'flex-end', gap: 8, zIndex: 9999,
      pointerEvents: 'none'
    }} aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onRemove={onRemove} />
      ))}
    </div>
  )
}

function ToastItem({ toast, onRemove }: { toast: ToastMessage; onRemove: (id: number) => void }): React.JSX.Element {
  // マウスを乗せている・フォーカスがあるあいだは消さない（「元に戻す」を押す前に消えないように）
  const [held, setHeld] = useState(false)
  const quiet = toast.type === 'success' && !toast.actionLabel
  const neutral = quiet || toast.type === 'info'
  // キーボードで知らせに入る前にいた場所。押して知らせが消えたら、そこへ戻す（ページの先頭に飛ばないように）
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const removeAndReturn = (): void => {
    const target = returnFocusRef.current
    onRemove(toast.id)
    window.setTimeout(() => {
      // 知らせのボタンで開いた小窓などへ、もう移っていれば動かさない
      if (!isFocusLost()) return
      if (target && target.isConnected) target.focus({ preventScroll: true })
      else document.getElementById('hakobi-main')?.focus({ preventScroll: true })
    }, 0)
  }
  const close = (): void => { toast.onClose?.(); removeAndReturn() }
  const actionButton = (label: string, run: () => void): React.JSX.Element => (
    <button onClick={() => { run(); removeAndReturn() }} style={{ marginLeft: toast.also ? 0 : 12, flexShrink: 0, whiteSpace: 'nowrap', border: '1px solid currentColor', borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '3px 7px' }}>{label}</button>
  )
  useEffect(() => {
    if (held || toast.stay) return
    // 操作ボタン付きは押す時間が要るので長めに出す
    const timer = setTimeout(() => onRemove(toast.id), toast.type === 'error' ? 12000 : toast.actionLabel ? 12000 : 5000)
    return () => clearTimeout(timer)
  }, [held, toast.id, toast.actionLabel, toast.stay, toast.type, onRemove])

  return (
    <div
      data-toast
      role={toast.type === 'error' ? 'alert' : 'status'}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={(event) => {
        setHeld(true)
        const from = event.relatedTarget
        if (from instanceof HTMLElement && !event.currentTarget.contains(from)) returnFocusRef.current = from
      }}
      onBlur={() => setHeld(false)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
      style={{
      padding: quiet ? '4px 8px 4px 12px' : '10px 16px',
      // 文が折り返しても、「元に戻す」「×」は右に並べたままにする（× だけ次の行に落ちない）
      display: 'flex',
      alignItems: 'center',
      // 長い文は折り返す（横に長く伸びて、画面の中ほどのメニューやボタンを覆わないように）
      maxWidth: 'min(28rem, calc(100vw - 40px))',
      boxSizing: 'border-box',
      background: neutral ? 'var(--surface-overlay)' : toast.type === 'success' ? 'var(--green-800)' : 'var(--red-900)',
      border: `1px solid ${neutral ? 'var(--slate-600)' : toast.type === 'success' ? 'var(--green-400)' : 'var(--red-500)'}`,
      // 案内（info）は灰色の地なので、文字もテーマに合わせる（ライトでは濃い文字）
      borderRadius: 8, color: neutral ? 'var(--slate-100)' : 'var(--white)', fontSize: 'var(--font-control)',
      boxShadow: 'var(--shadow-overlay)',
      pointerEvents: 'auto', userSelect: 'none'
    }}>
      <span style={{ flex: '1 1 auto', minWidth: 0 }}>{toast.type === 'success' ? <span aria-hidden="true" style={{ color: quiet ? 'var(--green-400)' : undefined }}>✓ </span> : toast.type === 'info' ? 'ⓘ ' : '✗ '}{toast.message}
        {toast.also && toast.actionLabel && toast.onAction && (
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>{actionButton(toast.actionLabel, toast.onAction)}{actionButton(toast.also.label, toast.also.run)}</span>
        )}
      </span>
      {!toast.also && toast.actionLabel && toast.onAction && actionButton(toast.actionLabel, toast.onAction)}
      <button onClick={close} aria-label="この知らせを閉じる" style={{ marginLeft: 8, flexShrink: 0, minWidth: '1.75rem', minHeight: '1.75rem', border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 'var(--font-title)' }}>×</button>
    </div>
  )
}
