import type { UpdateSubTaskInput, UpdateTodoInput } from '../types'

/** チェック項目の確認で「戻る」を押した。自分でやめただけなので、画面は何も知らせずに元のままにする */
class StepsCancelled extends Error {}
export function isStepsCancelled(error: unknown): boolean {
  return error instanceof StepsCancelled
}

// 完了操作を確定するときだけ最新の残件を確認する。選択は親の保存と同じトランザクションで適用する。
export async function withSteps<T extends UpdateTodoInput | UpdateSubTaskInput>(
  todo: string,
  sub: string | null,
  data: T
): Promise<T> {
  if (!('done' in data && data.done) && !('status' in data && data.status === 'done') && (data.progress ?? 0) < 100)
    return data
  const rows = await window.api.stepsGet(todo)
  const pending = rows.filter((row) => (!sub || row.subtask_id === sub) && !row.done)
  if (!pending.length) return data
  const dialog = document.createElement('dialog')
  dialog.className = 'hakobi-flow'
  dialog.style.width = 'min(460px,95vw)'
  const title = document.createElement('strong')
  title.textContent = '未完了のチェック項目が' + pending.length + '件あります'
  dialog.append(title)
  for (const item of pending) {
    const line = document.createElement('div')
    line.textContent = '□ ' + item.title
    dialog.append(line)
  }
  const auto = !!sub && pending.some((row) => row.auto)
  const bar = document.createElement('div')
  bar.className = 'flow-row'
  for (const [key, label] of [
    ['cancel', '戻る'],
    ['keep', auto ? '手動に戻してそのまま完了' : 'そのまま完了'],
    ['finish', 'まとめて完了']
  ]) {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = () => dialog.close(key)
    bar.append(button)
  }
  dialog.append(bar)
  dialog.addEventListener('keydown', (e) => e.stopPropagation())
  document.body.append(dialog)
  const choice = await new Promise<string>((resolve) => {
    dialog.onclose = () => {
      dialog.remove()
      resolve(dialog.returnValue)
    }
    dialog.showModal()
  })
  if (choice !== 'finish' && choice !== 'keep') throw new StepsCancelled('完了をやめました')
  return { ...data, stepDecision: { expected: JSON.stringify(rows), finish: choice === 'finish' } }
}
