// 表からまとめて追加したあとの知らせと、取り消し（まとめてアーカイブ）。React に依存しない
import type { Todo } from '../types'

type Toast = (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void }) => void

export function notifyBulkAdded(created: Todo[], hidden: number, showToast: Toast, reload: () => Promise<unknown>): void {
  const note = hidden === 0 ? '' : hidden === created.length ? '。今の絞り込みでは一覧に表示されません' : `。${hidden}件は、今の絞り込みでは一覧に表示されません`
  const undo = async (todos: Todo[]): Promise<void> => {
    const failed: Todo[] = []
    let reason = ''
    for (const todo of todos) {
      try { await window.api.todoArchive(todo.id) }
      catch (error) { failed.push(todo); reason = error instanceof Error ? error.message : '' }
    }
    await reload().catch(() => undefined)
    if (failed.length === 0) showToast(`元に戻しました（追加した${todos.length}件をアーカイブしました）`)
    else showToast(`${failed.length}件をアーカイブできませんでした。${reason}`, 'error', { label: 'もう一度', run: () => void undo(failed) })
  }
  showToast(`${created.length}件のタスクを追加しました${note}`, 'success', { label: '元に戻す', run: () => void undo(created) })
}
