const DIALOG = 'dialog[open], [aria-modal="true"]'

/** 確認・返信・通知などの小窓が開いているか（開いているあいだは、後ろの画面のフォーカスやキー操作を動かさない） */
export const isDialogOpen = (): boolean => document.querySelector(DIALOG) !== null

/** 小窓の後ろに隠れた欄か */
export const isBehindDialog = (element: Element): boolean => isDialogOpen() && !element.closest(DIALOG)
