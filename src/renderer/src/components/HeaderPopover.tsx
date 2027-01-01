import '../styles/view-header.css'
import React, { useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LineIcon } from './LineIcon'

interface Props {
  /** ほかのボタンからも開けるようにするときの、枠の ID（popovertarget に渡す） */
  id?: string
  /** ボタンに出す内容 */
  label: React.ReactNode
  /** 読み上げの名前（ボタンと枠で共通） */
  name: string
  title?: string
  /** 絞り込みなどが効いているときは、ボタンに色を付ける */
  active?: boolean
  /** 枠をボタンのどちらの端にそろえるか */
  align?: 'start' | 'end'
  /** 枠の幅（rem） */
  width?: number
  /** ▾ を出さない（アイコンだけのボタンで使う） */
  bare?: boolean
  /** 表の行から開く場合は、行のボタンの見た目と Tab 順を使う */
  buttonClassName?: string
  tabIndex?: number
  disabled?: boolean
  children: (close: () => void, trigger: HTMLButtonElement | null) => React.ReactNode
}

/**
 * 画面の上の段のボタンから開く小さな枠。枠の外を押すか Esc で閉じ、閉じたらボタンへフォーカスを戻す。
 * ブラウザの popover を使うので、いちばん上に重なり、スクロールする枠の端で切れない
 */
export function HeaderPopover({ id, label, name, title, active = false, align = 'start', width = 17, bare = false, buttonClassName, tabIndex, disabled, children }: Props): React.JSX.Element {
  const generatedId = useId()
  const panelId = id ?? generatedId
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  /** ボタンを押し始めたときに開いていたか。押し終わるとブラウザが先に枠を閉じるので、続くクリックで開き直さないために覚える */
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    // 開く直前に中身を描き、位置を決める（空の枠が一瞬見えないように）
    const beforeToggle = (event: Event): void => {
      if ((event as ToggleEvent).newState !== 'open') return
      flushSync(() => setOpen(true))
      placePanel(buttonRef.current, panel, width, align)
    }
    const afterToggle = (event: Event): void => {
      if ((event as ToggleEvent).newState === 'closed') setOpen(false)
      // 押せるものがなければ、枠そのものにフォーカスを置く（Esc で閉じられるように）
      else (panel.querySelector<HTMLElement>('[data-first-focus]') ?? panel.querySelector<HTMLElement>(':is(button, input, select):not(:disabled)') ?? panel).focus()
    }
    panel.addEventListener('beforetoggle', beforeToggle)
    panel.addEventListener('toggle', afterToggle)
    return () => {
      panel.removeEventListener('beforetoggle', beforeToggle)
      panel.removeEventListener('toggle', afterToggle)
    }
  }, [align, width])

  // 開いているあいだに窓の大きさが変わる・後ろがスクロールするときは、ボタンについていく
  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    const follow = (event: Event): void => {
      if (event.target instanceof Node && panel.contains(event.target)) return
      placePanel(buttonRef.current, panel, width, align)
    }
    // フォーカスが枠の外へ移ったら閉じる。枠はいちばん上に重なるので、残すと Ctrl+K などの小窓や、
    // Tab で移った先の部品を隠してしまう
    const leave = (event: FocusEvent): void => {
      const target = event.target as Node
      if (!panel.contains(target) && !buttonRef.current?.contains(target) && panel.matches(':popover-open')) panel.hidePopover()
    }
    window.addEventListener('resize', follow)
    window.addEventListener('scroll', follow, true)
    document.addEventListener('focusin', leave)
    return () => {
      window.removeEventListener('resize', follow)
      window.removeEventListener('scroll', follow, true)
      document.removeEventListener('focusin', leave)
    }
  }, [align, open, width])

  const close = (): void => { if (panelRef.current?.matches(':popover-open')) panelRef.current.hidePopover() }
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName ?? 'hakobi-head-button'}
        tabIndex={tabIndex}
        disabled={disabled}
        data-active={active || undefined}
        data-icon={bare || undefined}
        aria-label={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        title={title}
        // popovertarget で開くと、枠の中の日付の欄から Tab で枠の外へ飛ぶ（Chromium 122）。自分で開けば、ふつうの順に進む
        onPointerDown={() => { wasOpenRef.current = panelRef.current?.matches(':popover-open') ?? false }}
        onClick={(event) => {
          if (event.detail === 0 || !wasOpenRef.current) panelRef.current?.togglePopover()
          wasOpenRef.current = false
        }}
      >
        {label}{!bare && <LineIcon name="down" size="0.75rem" />}
      </button>
      <div
        ref={panelRef}
        id={panelId}
        role="dialog"
        aria-label={name}
        className="hakobi-head-popover"
        // 余白を押したときに、フォーカスが枠の外（本文全体）へ移らないようにする
        tabIndex={-1}
        {...{ popover: 'auto' }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
          // 枠だけを閉じる（後ろの右のパネルなどは閉じない）
          event.preventDefault()
          event.stopPropagation()
          close()
          buttonRef.current?.focus({ preventScroll: true })
        }}
      >
        {open && children(close, buttonRef.current)}
      </div>
    </>
  )
}

/** 枠の中で、押すと続きを出す見出し。枠（popover）の中の <details> は、Tab で中の欄へ進めないので使わない */
export function HeaderDisclosure({ summary, children }: { summary: React.ReactNode; children: (close: () => void) => React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" className="hakobi-head-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        <LineIcon name="down" size="0.75rem" />{summary}
      </button>
      {open && children(() => setOpen(false))}
    </div>
  )
}

function placePanel(button: HTMLElement | null, panel: HTMLElement, widthRem: number, align: 'start' | 'end'): void {
  if (!button) return
  const rect = button.getBoundingClientRect()
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const width = Math.min(widthRem * rem, window.innerWidth - 16)
  const left = align === 'end' ? rect.right - width : rect.left
  // 詳細やスクロールした設定の下端からも使う。上に開くときは絞って高さが変わっても下端を固定する
  const below = window.innerHeight - rect.bottom - 12
  const above = rect.top - 12
  const up = below < Math.min(18 * rem, window.innerHeight * 0.4) && above > below
  const available = Math.max(0, Math.min(up ? above : below, window.innerHeight - 16))
  panel.style.width = `${width}px`
  panel.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`
  panel.style.top = up ? 'auto' : Math.max(8, rect.bottom + 4) + 'px'
  panel.style.bottom = up ? Math.max(8, window.innerHeight - rect.top + 4) + 'px' : 'auto'
  panel.style.maxHeight = available + 'px'
  panel.style.setProperty('--picker-height', available + 'px')
}
