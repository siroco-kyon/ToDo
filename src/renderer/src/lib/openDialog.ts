const DIALOG = 'dialog[open], [aria-modal="true"]'

/** 確認・返信・通知などの小窓が開いているか（開いているあいだは、後ろの画面のフォーカスやキー操作を動かさない） */
export const isDialogOpen = (): boolean => document.querySelector(DIALOG) !== null

/** 小窓の後ろに隠れた欄か。フォーカスを移すと、見えない欄に入り、小窓のキー操作も効かなくなる */
export const isBehindDialog = (element: Element): boolean => isDialogOpen() && !element.closest(DIALOG)

/** 直してもらう欄へフォーカスを移す（小窓の後ろに隠れているときは移さない） */
export const focusField = (field: HTMLElement | null): void => { if (field && !isBehindDialog(field)) field.focus() }
