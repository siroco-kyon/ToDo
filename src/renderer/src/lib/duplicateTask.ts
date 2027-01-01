// タスクの複製（React に依存しない）。サブタスク・サブ担当・チェックリストも写し、進み具合は0から始める
import type { CreateSubTaskInput, PublicUser, SubTask, Todo } from '../types'
import type { Step } from '../../../../server/src/shared/steps'

export interface DuplicateResult {
  created: Todo
  /** 途中で写せなくなったときの、できた所まで。すべて写せたら null */
  failure: string | null
}

type Api = Pick<typeof window.api, 'todoCreate' | 'subtaskCreate' | 'stepsGet' | 'stepsEdit'>

/**
 * 作ったタスクに、サブタスクとチェックリストを足す（複製とテンプレートで共通）。
 * 途中で足せなくなったら、足りない分を文にして返す。すべて足せたら null
 */
export async function addChildren(
  api: Pick<Api, 'subtaskCreate' | 'stepsEdit'>,
  todo: Pick<Todo, 'id' | 'list_mode'>,
  steps: string[],
  children: Array<CreateSubTaskInput & { steps?: string[] }>
): Promise<string | null> {
  // ToDoリストの直下には手順を足せない（削除した項目の手順が残っているだけ）
  const lists: Array<[string | null, string[]]> = todo.list_mode ? [] : [[null, steps]]
  const total = [...lists.map(([, titles]) => titles), ...children.map((child) => child.steps ?? [])].reduce((sum, titles) => sum + titles.length, 0)
  let addedSubTasks = 0
  let addedSteps = 0
  try {
    for (const { steps: titles = [], ...data } of children) {
      const child = await api.subtaskCreate(todo.id, data)
      lists.push([child.id, titles])
      addedSubTasks++
    }
    let saved: Step[] = []
    for (const [sub, titles] of lists) {
      // 一度に足せるのは200件まで
      for (let index = 0; index < titles.length; index += 200) {
        const part = titles.slice(index, index + 200)
        saved = await api.stepsEdit({ todo: todo.id, sub, expected: JSON.stringify(saved), action: { kind: 'add', titles: part } })
        addedSteps += part.length
      }
    }
    return null
  } catch (error) {
    const missing = [
      addedSubTasks < children.length && `${todo.list_mode ? '項目' : 'サブタスク'}は${children.length}件のうち${addedSubTasks}件`,
      addedSteps < total && `チェック項目は${total}件のうち${addedSteps}件`
    ].filter(Boolean).join('、')
    return `${missing}しか作れませんでした。${error instanceof Error ? error.message : ''}`
  }
}

/** 元のタスクを作れなかったときだけ例外にする。作ったあとの失敗は failure で返す */
export async function duplicateTask(api: Api, todo: Todo, subTasks: SubTask[], users: PublicUser[]): Promise<DuplicateResult> {
  const steps = await api.stepsGet(todo.id)
  const stepsOf = (id: string | null): string[] => steps.filter((step) => step.subtask_id === id).map((step) => step.title)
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
  const failure = await addChildren(api, { id: created.id, list_mode: todo.list_mode }, stepsOf(null), subTasks.map((subTask) => ({
    title: subTask.title, description: subTask.description, assignee_id: subTask.assignee_id,
    start_date: subTask.start_date, due_date: subTask.due_date, progress: 0,
    recurrence: subTask.recurrence, recurrence_workdays: subTask.recurrence_workdays, recurrence_day: subTask.recurrence_day,
    steps: stepsOf(subTask.id)
  })))
  return { created, failure }
}
