import { scrollParentOf } from './reorder'

// 一覧の下の「追加」の欄（theme.css の .hakobi-add-bar）。一覧が長くても下まで送らずに足せるよう、画面の下の端に留まる

/** 足した行が、留まっている追加の欄の後ろに隠れないよう、欄のすぐ上まで送る */
export function revealAboveAddBar(row: Element | null | undefined, bar: Element | null | undefined): void {
  const box = scrollParentOf(row ?? null)
  if (!row || !bar || !box) return
  const { top, bottom } = row.getBoundingClientRect()
  const hiddenBelow = bottom + 4 - bar.getBoundingClientRect().top
  const hiddenAbove = box.getBoundingClientRect().top + 8 - top
  if (hiddenBelow > 0) box.scrollTop += hiddenBelow
  else if (hiddenAbove > 0) box.scrollTop -= hiddenAbove
}

/** 離れた所から追加の欄へ移る。足した行が並ぶ一覧の終わりと、欄が一緒に見える位置まで送る */
export function goToAddBar(input: HTMLElement | null): void {
  const area = input?.closest<HTMLElement>('.hakobi-add-area')
  if (!input || !area) return
  const box = scrollParentOf(area)
  const long = box !== null && area.offsetHeight > box.clientHeight * 0.6
  input.focus({ preventScroll: true })
  requestAnimationFrame(() => {
    if (!box || document.activeElement !== input) return
    const rect = area.getBoundingClientRect()
    const offset = long ? rect.bottom - box.getBoundingClientRect().bottom
      : rect.top - box.getBoundingClientRect().top - (box.clientHeight - rect.height) / 2
    box.scrollTop += offset
  })
}

/** 外のボタンを押す途中で欄を畳むと、押したボタンが移動してクリックが届かない。 */
export function collapseOnBlur(event: React.FocusEvent<HTMLFormElement>, close: () => void): void {
  const form = event.currentTarget
  if (form.contains(event.relatedTarget)) return
  const finish = (): void => {
    window.removeEventListener('pointerup', finish, true)
    window.removeEventListener('pointercancel', finish, true)
    window.removeEventListener('blur', finish)
    window.setTimeout(() => {
      if (form.isConnected && !form.contains(document.activeElement)) close()
    }, 0)
  }
  if (document.querySelector(':active:not(html, body)')) {
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    window.addEventListener('blur', finish)
  } else finish()
}
