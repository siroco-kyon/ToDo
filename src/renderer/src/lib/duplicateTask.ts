// タスクの複製（React に依存しない）。サブタスク・サブ担当・チェックリストも写し、進み具合は0から始める
import type { PublicUser, SubTask, Todo } from '../types'
import type { Step } from '../../../../server/src/shared/steps'

export interface DuplicateResult {
  created: Todo
  /** 途中で写せなくなったときの、できた所まで。すべて写せたら null */
  failure: string | null
}

type Api = Pick<typeof window.api, 'todoCreate' | 'subtaskCreate' | 'stepsGet' | 'stepsEdit'>

/** 元のタスクを作れなかったときだけ例外にする。作ったあとの失敗は failure で返す */
export async function duplicateTask(api: Api, todo: Todo, subTasks: SubTask[], users: PublicUser[]): Promise<DuplicateResult> {
  const steps = await api.stepsGet(todo.id)
  const active = new Set(users.filter((user) => user.is_active === 1).map((user) => user.id))
  const coAssignees = (todo.co_assignees ?? []).map((item) => item.user_id).filter((id) => active.has(id))
  const created = await api.todoCreate({
    title: `${todo.title}（コピー）`, description: todo.description, memo: todo.memo,
    category_id: todo.category_id, assignee_id: todo.assignee_id, priority: todo.priority,
    status: 'not_started', progress: 0, start_date: todo.start_date, due_date: todo.due_date,
    list_mode: todo.list_mode,
    is_personal: todo.is_personal,
    ...(coAssignees.length > 0 && { co_assignee_ids: coAssignees })
  })
  const copies = new Map<string | null, string | null>()
  // ToDoリストの直下には手順を足せない（削除した項目の手順が残っているだけ）
  if (!todo.list_mode) copies.set(null, null)
  const total = steps.filter((step) => step.subtask_id !== null || !todo.list_mode).length
  let copiedSubTasks = 0
  let copiedSteps = 0
  try {
    for (const subTask of subTasks) {
      const copy = await api.subtaskCreate(created.id, {
        title: subTask.title, description: subTask.description, assignee_id: subTask.assignee_id,
        start_date: subTask.start_date, due_date: subTask.due_date, progress: 0,
        recurrence: subTask.recurrence, recurrence_workdays: subTask.recurrence_workdays, recurrence_day: subTask.recurrence_day
      })
      copies.set(subTask.id, copy.id)
      copiedSubTasks++
    }
    let saved: Step[] = []
    for (const [source, sub] of copies) {
      const titles = steps.filter((step) => step.subtask_id === source).map((step) => step.title)
      // 一度に足せるのは200件まで
      for (let index = 0; index < titles.length; index += 200) {
        const part = titles.slice(index, index + 200)
        saved = await api.stepsEdit({ todo: created.id, sub, expected: JSON.stringify(saved), action: { kind: 'add', titles: part } })
        copiedSteps += part.length
      }
    }
    return { created, failure: null }
  } catch (error) {
    const done = [
      subTasks.length ? `${todo.list_mode ? '項目' : 'サブタスク'}は${subTasks.length}件のうち${copiedSubTasks}件` : '',
      total ? `チェック項目は${total}件のうち${copiedSteps}件` : ''
    ].filter(Boolean).join('、')
    return { created, failure: `${done}まで写しました。${error instanceof Error ? error.message : '残りを写せませんでした'}` }
  }
}
