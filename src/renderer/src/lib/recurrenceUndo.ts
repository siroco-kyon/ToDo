// 繰り返しタスクの完了を「元に戻す」で取り消したときの後始末（React に依存しない）。
// 完了にすると DB が次回分を作り、取り消しても次回分は残る（もう一度完了にしても増えない仕様）。
// 日付のない繰り返しでは同じ名前の行が2つ並んで見分けにくいので、知らせから次回分を片付けられるようにする。
// 消すのではなくアーカイブにして、知らせの「元に戻す」で戻せるようにする。
import type { Todo } from '../types'
import { formatShortDate } from './dueDate'

type Toast = (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void }) => void

/** 完了の取り消しのあとに出す知らせ。次回分が残っていれば、アーカイブする操作を付ける */
export async function notifyReopenedRecurrence(
  source: Pick<Todo, 'id' | 'title' | 'recurrence'>,
  createdId: string | undefined,
  showToast: Toast,
  reload: () => Promise<unknown> | void
): Promise<void> {
  let spawned: Todo | null = null
  try {
    if (createdId) {
      spawned = (await window.api.todoGetAll()).find(todo => todo.id === createdId && todo.recurrence_source_id === source.id
        && todo.status !== 'done' && todo.status !== 'archived') ?? null
    }
  } catch { /* 見つけられなくても取り消しの知らせは出す */ }
  if (!spawned) {
    showToast(`「${source.title}」の完了を取り消しました`)
    return
  }
  const next = spawned
  const when = next.start_date ? `開始 ${formatShortDate(next.start_date)}` : next.due_date ? `期限 ${formatShortDate(next.due_date)}` : '日付なし'
  showToast(`「${source.title}」の完了を取り消しました。作られた次回分（${when}）は残っています`, 'success', {
    label: '次回分をアーカイブ',
    run: () => {
      void window.api.todoArchive(next.id).then(
        async () => {
          await reload()
          showToast('次回分をアーカイブしました', 'success', {
            label: '元に戻す',
            run: () => { void window.api.todoUnarchive(next.id, next.status === 'archived' ? 'not_started' : next.status).then(() => reload()) }
          })
        },
        (error: unknown) => showToast(error instanceof Error ? error.message : '次回分をアーカイブできませんでした', 'error')
      )
    }
  })
}
