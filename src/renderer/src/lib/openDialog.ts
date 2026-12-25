/** 確認・返信・通知などの小窓が開いているか（開いているあいだは、後ろの画面のフォーカスやキー操作を動かさない） */
export const isDialogOpen = (): boolean => document.querySelector('dialog[open], [aria-modal="true"]') !== null
