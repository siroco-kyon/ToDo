import type { KeyboardEvent } from 'react'

/** 閉じた選択欄の値を、その場で変えるキー（Space と Alt+↓ は、もともと一覧が開く。数字は、見積もりの「30分」などを1回で選べるように残す） */
const CHANGES_VALUE = /^(Arrow.+|Home|End|PageUp|PageDown|[^ 0-9])$/

/**
 * 選ぶとすぐ保存する選択欄の onKeyDown に付ける。値は変えずに一覧を開き、決めたときに1回だけ保存する。
 * 付けないと、矢印で通り過ぎた項目まで1つずつ保存される（担当なら、通り過ぎた人にも知らせが届く）
 */
export function openOptionsOnKey(event: KeyboardEvent<HTMLSelectElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || !CHANGES_VALUE.test(event.key)) return
  try {
    event.currentTarget.showPicker()
    event.preventDefault()
  } catch { /* 一覧を開けない古いブラウザーでは、これまでどおりその場で変わる */ }
}
