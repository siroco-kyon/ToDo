// 報告タブから全画面の詳細へ移って戻ったときに、見ていた所から続ける

import { nearestToCenter } from './taskOpener'

const RETURN_KEY = 'report.return'

export interface ReportReturn {
  /** 見ていた人（ログインし直して別の人になったら、続きを出さない） */
  userId: string | null
  /** 開いたタスク */
  todoId: string
  /** 同じタスクが何か所かに出ているとき（要相談の枠とカードなど）の、上から何番目か */
  index: number
  /** その行があった高さ（報告タブの上端から）。行がなかったときは null */
  offset: number | null
  /** パネルの開閉で報告タブ自体の上端が動く場合に備え、見えていた行は画面でも位置を覚える */
  viewportTop?: number
}

/** 報告タブの中の、このタスクの行（上から）。定例モードは報告の上に重ねて出るので、その中のタスク名は使わない */
function reportRows(scroller: HTMLElement | null, todoId: string): HTMLElement[] {
  return Array.from(scroller?.querySelectorAll<HTMLElement>(`[data-open-task="${CSS.escape(todoId)}"]`) ?? [])
    .filter((element) => element.checkVisibility() && !element.closest('[role="dialog"]'))
}

/** 全画面の詳細へ移るときに呼ぶ。戻ったときは本文の幅が変わっていることがあるので、位置は押した行を基準に覚える */
export function markReportReturn(todoId: string, userId: string | null, pressed: HTMLElement | null): void {
  const scroller = document.querySelector<HTMLElement>('[data-report-scroll]')
  const rows = reportRows(scroller, todoId)
  const row = rows.find((element) => element.contains(pressed)) ?? nearestToCenter(rows)
  const rect = row?.getBoundingClientRect()
  const mark: ReportReturn = {
    viewportTop: rect && rect.top >= 0 && rect.bottom <= window.innerHeight ? rect.top : undefined,
    userId,
    todoId,
    index: row ? rows.indexOf(row) : 0,
    offset: scroller && rect ? rect.top - scroller.getBoundingClientRect().top : null
  }
  try { window.sessionStorage.setItem(RETURN_KEY, JSON.stringify(mark)) } catch { /* 位置は戻せなくてもよい */ }
}

export function findReportRow(scroller: HTMLElement, { todoId, index }: ReportReturn): HTMLElement | null {
  const rows = reportRows(scroller, todoId)
  // 詳細で要相談を解決したときなどは、行が減っている
  return rows[Math.min(index, rows.length - 1)] ?? null
}

export function readReportReturn(userId: string | null): ReportReturn | null {
  try {
    const mark = JSON.parse(window.sessionStorage.getItem(RETURN_KEY) ?? 'null') as ReportReturn | null
    return mark?.userId === userId ? mark : null
  } catch {
    return null
  }
}

export function clearReportReturn(): void {
  window.sessionStorage.removeItem(RETURN_KEY)
}
