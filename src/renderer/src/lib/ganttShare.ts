// 共有用のガント（閲覧専用の HTML）に載せるものを選ぶ。React 非依存。HTML にするのは ganttShareHtml.ts
// 渡した先で見えて困るものを入れないよう、ここで作る GanttShare には、載せると決めた項目だけを移す。
// 説明・メモ・進捗ログ・相談・作業時間・ID・ログイン名は移さない。項目を足すときは、外の人に見せてよいかを先に確かめる
import type { Category, PublicUser, SubTask, Todo, TodoStatus } from '../types'
import { isRequested, NO_ASSIGNEE, requestedBy, type AssigneeFilterValue } from './assigneeFilter'
import { clamp, getListTodoBar, getScheduleHealth, getSubTaskBar, getTodoBar, intersectsRange, type ScheduleHealthStatus, type TodoBar } from './ganttBars'
import { compareGanttRows, type GanttOrder, type GanttOrderKey } from './ganttOrder'
import { diffCalendarDays } from './ganttScale'
import { ganttRowFor, ganttStatesLabel, GANTT_STATES, showsGanttSubTask, type GanttState } from './ganttStates'
import type { ScheduleOptions } from './scheduleHealth'
import { makeTaskMatcher } from './taskFilters'

/** 書き出す前に選ぶもの */
export interface GanttShareOptions {
  assignee: AssigneeFilterValue
  /** 空ならすべて。空文字は「カテゴリなし」 */
  categoryIds: string[]
  states: GanttState[]
  /** この期間にかかるものだけ。null ならすべて */
  period: { from: string; to: string } | null
  showSubtasks: boolean
  showTodoLists: boolean
  /** ガントのほかの絞り込み（検索・確認したいこと・選んだタスクなど）も使うか */
  useExtra: boolean
}

/** 書き出す元。todos は見ている人が見られるタスク（一覧と同じ並び） */
export interface GanttShareSource {
  todos: Todo[]
  subTasksByTodo: ReadonlyMap<string, SubTask[]>
  categories: Category[]
  /** 個人用では空（担当を出さない） */
  users: PublicUser[]
  todayKey: string
  schedule: ScheduleOptions
  showArchived: boolean
  groupMode: 'category' | 'assignee'
  order: GanttOrder
  /** ガントで畳んでいるタスク */
  collapsedTodoIds: readonly string[]
  /** ガントのほかの絞り込みに合うか */
  matchesExtra: (todo: Todo) => boolean
}

/** 期限を過ぎた日数・予定より遅れている日数 */
export interface ShareDelay { text: string; kind: 'overdue' | 'behind' }

interface ShareItem {
  title: string
  start: string | null
  due: string | null
  /** ToDoリストは進捗率を使わないので null */
  progress: number | null
  delay: ShareDelay | null
  /** バーを描く期間。出さないときは null */
  bar: TodoBar | null
}
export interface ShareSubTask extends ShareItem { person: string | null; done: boolean }
export interface ShareTask extends ShareItem {
  list: boolean
  status: TodoStatus
  health: ScheduleHealthStatus | null
  /** GanttShare.people の番号。主担当が先頭 */
  people: number[]
  subTasks: ShareSubTask[]
  collapsed: boolean
}
export interface ShareSection { label: string; color: string | null; tasks: ShareTask[] }
export interface GanttShare {
  sections: ShareSection[]
  /** 担当の名前。個人用では null（担当の列と絞り込みを出さない） */
  people: string[] | null
  /** どこまで載せたか（例: 担当: 伊藤 遥） */
  conditions: string[]
  todayKey: string
  period: { from: string; to: string } | null
}

/** 画面に知らせる件数。hidden は、条件に合うのに載せないもの */
export interface GanttShareCount { tasks: number; subTasks: number; hiddenPersonal: number; hiddenUndated: number }

interface Picked { todo: Todo; bar: TodoBar | null; subs: Array<{ subTask: SubTask; bar: TodoBar }>; anchor: string }

const dateOf = (value: string | null): string | null => value?.slice(0, 10) ?? null

/** 自分だけのタスクと、共有するかをまだ決めていない以前のタスク（報告・集計にも入れないもの） */
const isPersonal = (todo: Todo): boolean => Boolean(todo.is_personal || todo.personal_owner_id || todo.legacy_excluded)

function pickTasks(source: GanttShareSource, options: GanttShareOptions): { picked: Picked[]; hiddenPersonal: number; hiddenUndated: number } {
  const matches = makeTaskMatcher({ assignee: options.assignee, categoryIds: options.categoryIds, query: '' }, source.showArchived, () => '')
  const inPeriod = (bar: TodoBar): boolean => !options.period || intersectsRange(bar.startDate, bar.endDate, options.period.from, options.period.to)
  const picked: Picked[] = []
  let hiddenPersonal = 0
  let hiddenUndated = 0
  for (const todo of source.todos) {
    if (!matches(todo) || (todo.list_mode && !options.showTodoLists) || (options.useExtra && !source.matchesExtra(todo))) continue
    // 行に出すものの決まりはガントと同じ（完了したタスクに残っているサブタスクだけを出すこともある）
    const row = ganttRowFor(todo.status, options.states)
    if (row === 'none') continue
    const ownBar = row === 'full' ? (todo.list_mode ? getListTodoBar(todo, source.todayKey) : getTodoBar(todo)) : null
    const datedSubs = options.showSubtasks
      ? (source.subTasksByTodo.get(todo.id) ?? [])
        .filter((subTask) => showsGanttSubTask(Boolean(subTask.done), options.states))
        .slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.created_at.localeCompare(b.created_at))
        .flatMap((subTask) => {
          const bar = getSubTaskBar(subTask)
          return bar ? [{ subTask, bar }] : []
        })
      : []
    if (!ownBar && datedSubs.length === 0) {
      if (row === 'full' && !isPersonal(todo)) hiddenUndated += 1
      continue
    }
    const subs = datedSubs.filter((item) => inPeriod(item.bar))
    if (!(ownBar && inPeriod(ownBar)) && subs.length === 0) continue
    if (isPersonal(todo)) {
      hiddenPersonal += 1
      continue
    }
    const anchor = [ownBar, ...datedSubs.map((item) => item.bar)].flatMap((bar) => bar ? [bar.startDate] : []).sort()[0]
    picked.push({ todo, bar: ownBar, subs, anchor })
  }
  return { picked, hiddenPersonal, hiddenUndated }
}

export function countGanttShare(source: GanttShareSource, options: GanttShareOptions): GanttShareCount {
  const { picked, hiddenPersonal, hiddenUndated } = pickTasks(source, options)
  return { tasks: picked.length, subTasks: picked.reduce((sum, item) => sum + item.subs.length, 0), hiddenPersonal, hiddenUndated }
}

function conditionsOf(source: GanttShareSource, options: GanttShareOptions): string[] {
  const nameOf = (id: string): string => source.users.find((user) => user.id === id)?.display_name ?? '不明'
  const people = (options.assignee ?? []).filter((id) => !isRequested(id)).map((id) => id === NO_ASSIGNEE ? '未割り当て' : nameOf(id))
  const requested = source.users.filter((user) => options.assignee?.includes(requestedBy(user.id))).map((user) => `${user.display_name}が頼んだもの`)
  const categories = options.categoryIds.map((id) => id === '' ? 'カテゴリなし' : source.categories.find((category) => category.id === id)?.name ?? '不明')
  const long = (key: string): string => key.split('-').map(Number).join('/')
  return [
    ...(source.users.length > 0 && options.assignee ? [`担当: ${[...people, ...requested].join('、')}`] : []),
    ...(categories.length > 0 ? [`カテゴリ: ${categories.join('、')}`] : []),
    // 全部の状態を出しているときだけ書かない。未完了だけのときも、完了が抜けていることを書いておく
    ...(GANTT_STATES.every((state) => options.states.includes(state)) ? [] : [`状態: ${ganttStatesLabel(options.states) ?? '未完了'}`]),
    ...(options.period ? [`期間: ${long(options.period.from)}〜${long(options.period.to)}`] : []),
    ...(options.useExtra ? ['ほかの条件でも絞り込んでいます'] : [])
  ]
}

export function buildGanttShare(source: GanttShareSource, options: GanttShareOptions): GanttShare {
  const { todayKey, users } = source
  const team = users.length > 0
  const { picked } = pickTasks(source, options)
  const keys = new Map<string, GanttOrderKey>(picked.map(({ todo, bar, anchor }) => [todo.id, { start: bar?.startDate ?? anchor, due: dateOf(todo.due_date), priority: todo.priority }]))
  const index = new Map(source.todos.map((todo, at) => [todo.id, at]))
  picked.sort((a, b) => compareGanttRows(source.order, keys.get(a.todo.id)!, keys.get(b.todo.id)!) || index.get(a.todo.id)! - index.get(b.todo.id)!)

  // 担当は番号だけを行に付ける。同じ名前の人が2人いても分けておく
  const personIds: string[] = []
  const personNames: string[] = []
  const personIndex = (id: string, name: string | null): number => {
    const known = personIds.indexOf(id)
    if (known >= 0) return known
    personNames.push(users.find((user) => user.id === id)?.display_name ?? name ?? '不明')
    return personIds.push(id) - 1
  }

  const toTask = ({ todo, bar, subs }: Picked): ShareTask => {
    const list = Boolean(todo.list_mode)
    const health = list ? null : getScheduleHealth(todo, bar, todayKey, source.schedule)
    const late = health?.status === 'overdue' || health?.status === 'behind' ? health : null
    return {
      title: todo.title,
      list,
      status: todo.status,
      start: bar ? dateOf(todo.start_date) : null,
      due: bar ? dateOf(todo.due_date) : null,
      progress: list ? null : clamp(todo.status === 'done' ? 100 : todo.progress, 0, 100),
      health: health?.status ?? null,
      // 保留中でも、期限を過ぎていれば画面と同じく「超過」に数える
      delay: late ? { text: late.shortLabel ?? late.label, kind: late.status as ShareDelay['kind'] } : null,
      bar,
      people: !team ? [] : [
        ...(todo.assignee_id ? [personIndex(todo.assignee_id, todo.assignee_name)] : []),
        ...(todo.co_assignees ?? []).filter((person) => person.user_id !== todo.assignee_id).map((person) => personIndex(person.user_id, person.display_name))
      ],
      subTasks: subs.map(({ subTask, bar: subBar }) => {
        // 開始日だけのサブタスクは、開始日を過ぎても期限超過にしない（画面と同じ）
        const overdue = !subTask.done && Boolean(subTask.due_date) && subBar.endDate < todayKey
        return {
          title: subTask.title,
          start: dateOf(subTask.start_date),
          due: dateOf(subTask.due_date),
          progress: clamp(subTask.done ? 100 : subTask.progress ?? 0, 0, 100),
          delay: overdue ? { text: `${diffCalendarDays(todayKey, subBar.endDate)}日超過`, kind: 'overdue' as const } : null,
          bar: subBar,
          person: team && subTask.assignee_id ? users.find((user) => user.id === subTask.assignee_id)?.display_name ?? subTask.assignee_name ?? '不明' : null,
          done: Boolean(subTask.done)
        }
      }),
      collapsed: source.collapsedTodoIds.includes(todo.id)
    }
  }

  const grouped = new Map<string, Picked[]>()
  const byAssignee = team && source.groupMode === 'assignee'
  for (const item of picked) {
    const key = (byAssignee ? item.todo.assignee_id : item.todo.category_id) ?? ''
    grouped.set(key, [...(grouped.get(key) ?? []), item])
  }
  const heads: Array<{ id: string; label: string; color: string | null }> = byAssignee
    ? users.map((user) => ({ id: user.id, label: user.display_name, color: user.color }))
    : source.categories.slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'ja'))
      .map((category) => ({ id: category.id, label: category.name, color: category.color }))
  const known = new Set(heads.map((head) => head.id))
  // 一覧にない担当・カテゴリ（消えた直後など）は、タスクが持っている名前で出す
  for (const [id, [{ todo }]] of grouped) {
    if (id && !known.has(id)) heads.push({ id, label: (byAssignee ? todo.assignee_name : todo.category_name) ?? 'その他', color: byAssignee ? todo.assignee_color : todo.category_color })
  }
  heads.push({ id: '', label: byAssignee ? '未割り当て' : '未分類', color: null })

  const sections = heads.flatMap(({ id, label, color }) => {
    const items = grouped.get(id)
    return items ? [{ label, color, tasks: items.map(toTask) }] : []
  })
  return { sections, people: team ? personNames : null, conditions: conditionsOf(source, options), todayKey, period: options.period }
}
