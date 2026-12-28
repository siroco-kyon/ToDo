// 担当の絞り込み（ガント・カンバン・タスク一覧で共通）。React に依存しない。

/** null は全員。空文字は「未割り当て」、requestedBy(利用者ID) は「その人が頼んだタスク」を表す */
export type AssigneeFilterValue = string[] | null

export const NO_ASSIGNEE = ''

const REQUESTED = 'requested:'
export const requestedBy = (userId: string): string => REQUESTED + userId
export const isRequested = (id: string | undefined): boolean => id?.startsWith(REQUESTED) ?? false

/** 覚えた値のうち、今も選べるもの */
export function isKnownAssignee(id: string, userIds: readonly string[]): boolean {
  return id === NO_ASSIGNEE || userIds.includes(isRequested(id) ? id.slice(REQUESTED.length) : id)
}

interface AssignedTask {
  assignee_id: string | null
  created_by?: string | null
  co_assignees?: { user_id: string }[]
}

/** 主担当かサブ担当に、選んだ人が1人でも入っていれば表示する。頼んだタスクは、作った人が主担当ではないもの */
export function matchesAssigneeFilter(task: AssignedTask, filter: AssigneeFilterValue): boolean {
  if (filter === null) return true
  if (task.created_by && task.assignee_id && task.created_by !== task.assignee_id && filter.includes(requestedBy(task.created_by))) return true
  const people = [task.assignee_id, ...(task.co_assignees ?? []).map((person) => person.user_id)].filter((id): id is string => Boolean(id))
  return people.length === 0 ? filter.includes(NO_ASSIGNEE) : people.some((id) => filter.includes(id))
}

/** 1人を加える・外す。最後の1人を外したら全員に戻す（何も出ない状態にしない） */
export function toggleAssignee(filter: AssigneeFilterValue, id: string): AssigneeFilterValue {
  const next = filter?.includes(id) ? filter.filter((value) => value !== id) : [...(filter ?? []), id]
  return next.length === 0 ? null : next
}

/** 端末に覚えた値を読む。以前は1人だけを '__all__'・'__none__'・利用者IDで覚えていた。読めない値は「自分」にする */
export function parseAssigneeFilter(stored: string | null, userIds: readonly string[], currentUserId: string): AssigneeFilterValue {
  if (stored === '__all__') return null
  if (stored === '__none__') return [NO_ASSIGNEE]
  if (stored?.startsWith('[')) {
    try {
      const values: unknown = JSON.parse(stored)
      const known = Array.isArray(values) ? [...new Set(values.filter((id): id is string => typeof id === 'string' && isKnownAssignee(id, userIds)))] : []
      if (known.length > 0) return known
    } catch { /* 読めなければ「自分」 */ }
    return [currentUserId]
  }
  return [stored && userIds.includes(stored) ? stored : currentUserId]
}

/** 利用者の一覧からいなくなった人を外す。だれも残らなければ全員。変わらなければ同じ値を返す */
export function keepKnownAssignees(filter: AssigneeFilterValue, userIds: readonly string[]): AssigneeFilterValue {
  if (filter === null) return null
  const known = filter.filter((id) => isKnownAssignee(id, userIds))
  return known.length === filter.length ? filter : known.length > 0 ? known : null
}

export function serializeAssigneeFilter(filter: AssigneeFilterValue): string {
  return filter === null ? '__all__' : JSON.stringify(filter)
}

/** ボタンに出す短い名前 */
export function assigneeFilterLabel(filter: AssigneeFilterValue, nameOf: (id: string) => string | undefined, currentUserId: string | null): string {
  if (filter === null) return '全員'
  if (filter.some(isRequested)) {
    const people = filter.filter((id) => !isRequested(id))
    return people.length === 0 ? '自分が頼んだ' : `${assigneeFilterLabel(people, nameOf, currentUserId)}＋頼んだ`
  }
  const name = (id: string): string => id === NO_ASSIGNEE ? '未割り当て' : id === currentUserId ? '自分' : nameOf(id) ?? '不明'
  // 自分が入っていれば、いつも先に書く
  const first = currentUserId && filter.includes(currentUserId) ? currentUserId : filter[0]
  return filter.length === 1 ? name(first) : `${name(first)}ほか${filter.length - 1}人`
}

/**
 * 新しいタスクの担当の初期値。1人に絞っていればその人（未割り当てなら未割り当て）、全員や2人以上なら自分。
 * 追加した直後に、一覧から消えたように見えないようにする
 */
export function defaultAssigneeFor(filter: AssigneeFilterValue, currentUserId: string | null): string | null {
  return filter?.length === 1 && !isRequested(filter[0]) ? filter[0] || null : currentUserId
}
