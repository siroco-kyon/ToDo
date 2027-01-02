const DIALOG = 'dialog[open], [aria-modal="true"]'

/** 確認・返信・通知などの小窓が開いているか（開いているあいだは、後ろの画面のフォーカスやキー操作を動かさない） */
export const isDialogOpen = (): boolean => document.querySelector(DIALOG) !== null

/** 画面全体を占める定例モードと、いつも後ろに出る通知の枠（data-below-palette）は数えず、上に重ねると隠れたり後ろを動かしたりする小窓が開いているか。except は数えない小窓 */
export const isDialogBlocking = (except = ':not(*)'): boolean => Array.from(document.querySelectorAll(DIALOG))
  .some((dialog) => dialog.checkVisibility() && !dialog.matches(`[data-full-screen], [data-below-palette], ${except}`))

/** 小窓の後ろに隠れた欄か */
export const isBehindDialog = (element: Element): boolean => isDialogOpen() && !element.closest(DIALOG)
