// ガントに出すタスクの状態の絞り込み。React に依存しない。

export type GanttState = 'not_started' | 'active' | 'on_hold' | 'done'

export const OPEN_STATES: readonly GanttState[] = ['not_started', 'active', 'on_hold']
export const GANTT_STATES: readonly GanttState[] = [...OPEN_STATES, 'done']
export const GANTT_STATE_LABELS: Record<GanttState, string> = { not_started: '未着手', active: '進行中', on_hold: '保留中', done: '完了' }

const isGanttState = (value: unknown): value is GanttState => GANTT_STATES.includes(value as GanttState)
const sameStates = (a: readonly GanttState[], b: readonly GanttState[]): boolean => a.length === b.length && a.every((state) => b.includes(state))

/** 覚えた値を読む。以前は「未完了・保留中・完了・すべて」の1つを覚えていた。読めなければ未完了 */
export function readGanttStates(stored: unknown, legacy?: unknown): GanttState[] {
  const states = Array.isArray(stored) ? GANTT_STATES.filter((state) => stored.includes(state)) : []
  if (states.length > 0) return states
  if (legacy === 'all') return [...GANTT_STATES]
  return legacy === 'on_hold' || legacy === 'done' ? [legacy] : [...OPEN_STATES]
}

/** 1つを加える・外す。最後の1つを外したら未完了に戻す（何も出ない状態にしない） */
export function toggleGanttState(states: readonly GanttState[], state: GanttState): GanttState[] {
  return readGanttStates(states.includes(state) ? states.filter((value) => value !== state) : [...states, state])
}

/** 未完了（初めの状態）と違うときの、短い名前 */
export function ganttStatesLabel(states: readonly GanttState[]): string | null {
  if (sameStates(states, OPEN_STATES)) return null
  return sameStates(states, GANTT_STATES) ? '完了も表示' : GANTT_STATES.filter((state) => states.includes(state)).map((state) => GANTT_STATE_LABELS[state]).join('・')
}

/**
 * タスクの行に出すもの。'full' はタスクとサブタスク、'subtasks' は条件に合うサブタスクだけ、'none' は出さない。
 * 完了したタスクに残っているサブタスク（未完了を見ているとき）と、進行中のタスクの終わったサブタスク（完了だけを見ているとき）も見つけられるようにする。
 * アーカイブしたタスクは、一覧に出しているあいだ、未完了の3つをすべて選んでいるときに出す
 */
export function ganttRowFor(status: string, states: readonly GanttState[]): 'full' | 'subtasks' | 'none' {
  const allOpen = OPEN_STATES.every((state) => states.includes(state))
  if (isGanttState(status) ? states.includes(status) : allOpen) return 'full'
  if (status === 'done') return allOpen ? 'subtasks' : 'none'
  return sameStates(states, ['done']) ? 'subtasks' : 'none'
}

/** サブタスクを出すか。保留中だけを見ているときは、中身を全部出す */
export function showsGanttSubTask(done: boolean, states: readonly GanttState[]): boolean {
  if (sameStates(states, ['on_hold'])) return true
  return done ? states.includes('done') : states.some((state) => state !== 'done')
}
