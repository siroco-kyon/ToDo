// 画面の部品のあいだで送る合図（window のイベント名）。React に依存しない

/** Ctrl+K でタスクを開いたときなどに、詳細の題名・進捗ログの入力欄・サブタスク（項目）を追加する欄へフォーカスを移す合図（一覧やガントの行に残ったままにしない） */
export const FOCUS_TASK_DETAIL_EVENT = 'hakobi:focus-task-detail'
export type TaskDetailFocusTarget = 'title' | 'progressLog' | 'add'

// 開いたばかりの詳細は、合図を送った時点ではまだ描かれていないことがある（タスクごとに作り直すため）。
// 合図を少しのあいだ覚えておき、詳細が描かれたときに受け取れるようにする
let pendingTaskDetailFocus: { target: TaskDetailFocusTarget; at: number } | null = null

/** 詳細へフォーカスを移すよう頼む（描かれていれば今、まだなら描かれたときに移る） */
export function requestTaskDetailFocus(target: TaskDetailFocusTarget = 'title'): void {
  pendingTaskDetailFocus = { target, at: Date.now() }
  window.dispatchEvent(new CustomEvent(FOCUS_TASK_DETAIL_EVENT))
}

/** 2秒以内に頼まれていれば、移す先を返して頼みを消す */
export function consumeTaskDetailFocus(): TaskDetailFocusTarget | null {
  const pending = pendingTaskDetailFocus
  pendingTaskDetailFocus = null
  return pending && Date.now() - pending.at < 2000 ? pending.target : null
}

/** Ctrl+K からガントの表示（日・週・月・年、カテゴリ別・担当者別）を切り替える合図。detail に変えたい値を入れる */
export const GANTT_VIEW_EVENT = 'hakobi:gantt-view'
export interface GanttViewRequest {
  timeScale?: 'day' | 'week' | 'month' | 'year'
  groupMode?: 'category' | 'assignee'
}
