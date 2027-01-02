const REGION = '[role="dialog"], [data-focus-region]'

/**
 * 操作していた部品が消えて、フォーカスの行き先が決まっていないか。
 * keepFocusInPlace が先に区分けへ移すので、body かどうかだけで見ると、元の場所へ戻す処理が働かない
 */
export function isFocusLost(): boolean {
  const active = document.activeElement
  return !active || active === document.body || active.hasAttribute('data-focus-region')
}

/**
 * フォーカスしていた部品が消えたり、保存のあいだだけ押せなくなったりしても、キーの位置をページの先頭（body）に落とさない。
 * - 押せなくなった部品（保存中の選択欄や入力欄など）は、また押せるようになったら同じ部品へ戻す。そのまま続けて選んだり書いたりできる
 * - 消えた部品（閉じた小窓、送り終えた返信の欄など）は、いた区分け（一覧・本文・右のパネル・小窓）へ戻す。次の Tab がそこから続く
 * 何もない所を押して外したときと、ほかの部品へ移ったあとは、戻さない
 */
export function keepFocusInPlace(fallback: () => HTMLElement | null): () => void {
  let last: HTMLElement | null = null
  let region: HTMLElement | null = null
  /** フォーカスしたまま押せなくなった部品 */
  let parked: HTMLElement | null = null

  const handleFocusIn = (event: FocusEvent): void => {
    if (!(event.target instanceof HTMLElement) || event.target === document.body) return
    parked = null
    last = event.target
    // 未完了のチェック項目などの確認は body 直下の dialog で開く。
    // 閉じたときに元の欄が保存中なら、確認を開いた小窓や区分けに戻す。
    region = event.target.closest<HTMLElement>(REGION) ?? (event.target.closest('dialog:modal') ? region : null)
  }
  // 部品が無効になったときのフォーカスの外れは、無効になったあとに届く
  const handleFocusOut = (event: FocusEvent): void => {
    parked = event.target instanceof HTMLElement && event.target.matches(':disabled') ? event.target : null
  }
  const handlePointerDown = (): void => { parked = null }

  const settle = (): void => {
    if (document.activeElement && document.activeElement !== document.body) return
    if (parked?.isConnected) {
      if (parked.matches(':disabled')) return
      const target = parked
      parked = null
      target.focus({ preventScroll: true })
      return
    }
    // 何もない所を押して外した（部品はまだある）ときは、そのままにする
    if (!last || last.isConnected) return
    last = null
    parked = null
    const target = region?.isConnected ? region : fallback()
    if (!target) return
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.focus({ preventScroll: true })
  }

  const observer = new MutationObserver(settle)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
  document.addEventListener('focusin', handleFocusIn)
  document.addEventListener('focusout', handleFocusOut)
  document.addEventListener('pointerdown', handlePointerDown, true)
  return () => {
    observer.disconnect()
    document.removeEventListener('focusin', handleFocusIn)
    document.removeEventListener('focusout', handleFocusOut)
    document.removeEventListener('pointerdown', handlePointerDown, true)
  }
}
