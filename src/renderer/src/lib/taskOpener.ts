// 右のパネルでタスクを開いたときに、押した所の位置・目印・フォーカスを保つための処理。
// タスクを開くボタンやカードには、data-open-task にタスクの ID を付ける
import { orderAround } from './taskSequence'

/** タスクを開いた場所。前後の順・見せる行・フォーカスの戻し先を、左のタスク一覧と本文とで分ける */
export type TaskRegion = 'hakobi-main' | 'hakobi-task-list'

export interface TaskOrder {
  region: TaskRegion
  ids: string[]
}

/** 見える所まで送るときに、枠の端や固定した見出しとのあいだに空けるすき間 */
const EDGE = 8

function openersIn(region: TaskRegion, todoId?: string): HTMLElement[] {
  const value = todoId === undefined ? '' : `="${CSS.escape(todoId)}"`
  return Array.from(document.querySelectorAll<HTMLElement>(`#${region} [data-open-task${value}]`))
    .filter((element) => element.checkVisibility())
}

/** 画面の中央に近い順 */
function fromCenter(elements: HTMLElement[]): HTMLElement[] {
  const distance = (element: HTMLElement): number => {
    const box = element.getBoundingClientRect()
    return Math.abs(box.top + box.bottom - window.innerHeight)
  }
  return elements.map((element) => ({ element, distance: distance(element) })).sort((a, b) => a.distance - b.distance).map(({ element }) => element)
}

export const nearestToCenter = (elements: HTMLElement[]): HTMLElement | null => fromCenter(elements)[0] ?? null

/** このタスクを開くボタンやカード。進捗タブのように同じタスクが何度も並ぶ画面では、画面の中央にいちばん近いもの */
export function findTaskOpener(todoId: string, region: TaskRegion): HTMLElement | null {
  const openers = openersIn(region, todoId)
  return nearestToCenter(openers.length > 0 ? openers : openersIn(region === 'hakobi-main' ? 'hakobi-task-list' : 'hakobi-main', todoId))
}

/**
 * いま見えているタスクの並び（上から）。押した所がタスク一覧なら一覧の、ほかは本文の並び。
 * 通知などから開いて押した所がないときは、本文になければタスク一覧の並び
 */
export function readTaskOrder(todoId: string, pressed: HTMLElement | null): TaskOrder {
  const inList = pressed ? Boolean(pressed.closest('#hakobi-task-list')) : openersIn('hakobi-main', todoId).length === 0 && openersIn('hakobi-task-list', todoId).length > 0
  const region = inList ? 'hakobi-task-list' : 'hakobi-main'
  const openers = openersIn(region)
  const ids = openers.map((element) => element.dataset.openTask!)
  const opener = pressed?.closest<HTMLElement>('[data-open-task]')
  return { region, ids: orderAround(ids, opener ? openers.indexOf(opener) : ids.indexOf(todoId)) }
}

/** 右のパネルで開いているタスクが、本文のどれか分かるようにする CSS。文字の読みやすさを落とさないよう、地の色は薄くして左の線で示す（カンバンのカードは自分の枠で示す） */
export function openTaskMark(todoId: string): string {
  const target = `#hakobi-main [data-open-task="${CSS.escape(todoId)}"]`
  return `${target}:not([data-open-card]){background-color:var(--open-task-background)!important;box-shadow:0 0 0 3px var(--open-task-background),-3px 0 0 3px var(--open-task-line);border-radius:4px}@media (forced-colors:active){${target}{outline:2px solid Highlight}}`
}

/** element を送って動かせる親（内側から） */
function scrollersOf(element: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = []
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent)
    if ([overflowX, overflowY].some((value) => value === 'auto' || value === 'scroll')) found.push(parent)
  }
  return found
}

/** scroller の中で、上や下に固定される見出し・帯に隠れない範囲。inner は、見せたいもの（か、それを入れた内側の枠） */
function clearSpan(inner: HTMLElement, scroller: HTMLElement): { top: number; bottom: number } {
  const { paddingTop, paddingBottom } = getComputedStyle(scroller)
  const upper = scroller.getBoundingClientRect().top + scroller.clientTop
  const lower = upper + scroller.clientHeight
  let top = upper
  let bottom = lower
  for (let node = inner; node !== scroller && node.parentElement; node = node.parentElement) {
    let above = true
    for (const sibling of node.parentElement.children) {
      if (sibling === node) {
        above = false
        continue
      }
      const style = getComputedStyle(sibling)
      if (style.position !== 'sticky') continue
      // まだ流れの中にある見出しも、送れば端に固定されるので、固定されたときの位置で測る
      const { height } = sibling.getBoundingClientRect()
      if (above && style.top !== 'auto') top = Math.max(top, upper + parseFloat(paddingTop) + parseFloat(style.top) + height)
      if (!above && style.bottom !== 'auto') bottom = Math.min(bottom, lower - parseFloat(paddingBottom) - parseFloat(style.bottom) - height)
    }
  }
  return { top, bottom }
}

/** 画面の横にはみ出していれば、見える所まで送る */
function showSideways(element: HTMLElement, scrollers: readonly HTMLElement[]): void {
  for (const scroller of scrollers) {
    const box = element.getBoundingClientRect()
    const left = scroller.getBoundingClientRect().left + scroller.clientLeft
    const past = box.right - (left + scroller.clientWidth) + EDGE
    const room = box.left - left - EDGE
    const shift = room < 0 ? room : Math.min(Math.max(past, 0), room)
    if (shift === 0) continue
    const before = scroller.scrollLeft
    scroller.scrollLeft += shift
    // 左に固定した列の中にあるものは、送っても動かない
    if (element.getBoundingClientRect().left === box.left) scroller.scrollLeft = before
  }
}

/** 見えていなければ、見える所まで送る。scrollIntoView や focus() は、送れないはずの枠（overflow: hidden）の中身までずらすので使わない */
export function reveal(element: HTMLElement): void {
  const scrollers = scrollersOf(element)
  scrollers.forEach((scroller, index) => {
    const box = element.getBoundingClientRect()
    const { top, bottom } = clearSpan(scrollers[index - 1] ?? element, scroller)
    if (box.top >= top && box.bottom <= bottom) return
    scroller.scrollTop += box.height + EDGE > bottom - top ? box.top - top - EDGE : (box.top + box.bottom - top - bottom) / 2
  })
  showSideways(element, scrollers)
}

export function revealTask(todoId: string, region: TaskRegion): void {
  const element = findTaskOpener(todoId, region)
  if (element) reveal(element)
}

/** 枠の外や固定した見出しの裏に隠れず、一部でも見えているか */
function onScreen(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect()
  let [top, bottom, left, right] = [Math.max(box.top, 0), Math.min(box.bottom, window.innerHeight), Math.max(box.left, 0), Math.min(box.right, window.innerWidth)]
  scrollersOf(element).forEach((scroller, index, scrollers) => {
    const span = clearSpan(scrollers[index - 1] ?? element, scroller)
    const edge = scroller.getBoundingClientRect().left + scroller.clientLeft
    top = Math.max(top, span.top)
    bottom = Math.min(bottom, span.bottom)
    left = Math.max(left, edge)
    right = Math.min(right, edge + scroller.clientWidth)
  })
  return top < bottom && left < right
}

/** 本文にあるこのタスクが、画面の外にあるか */
export function isTaskHidden(todoId: string): boolean {
  const element = nearestToCenter(openersIn('hakobi-main', todoId))
  return !element || !onScreen(element)
}

/** 本文にあるこのタスクが画面の外なら、見える所まで送る（一部でも見えていれば動かさない） */
export function revealHiddenTask(todoId: string): void {
  if (isTaskHidden(todoId)) revealTask(todoId, 'hakobi-main')
}

/** いま見ている行。preferred（押した行）が見えていればそれ、画面の外なら、見えているうちで中央にいちばん近いもの */
export function rowInView(region: TaskRegion, preferred: HTMLElement | null): HTMLElement | null {
  if (preferred?.closest(`#${region}`) && onScreen(preferred)) return preferred
  return fromCenter(openersIn(region)).find(onScreen) ?? null
}

/**
 * 右のパネルを開閉する直前に呼ぶ。本文の幅が変わっても、見ている所が動かないようにする。
 * 画面の外の行を基準にすると、そこまでの折り返しの差だけ、見ている所が跳んでしまう
 */
export function holdMain(pressed: HTMLElement | null = null): void {
  const row = rowInView('hakobi-main', pressed)
  // 押した行がパネルの分だけ横にはみ出すときは、見える所まで送る
  if (row) keepInPlace(row, undefined, row === pressed)
}

/** 幅や中身が変わって折り返しや見出しの畳み方が変わっても、element を画面の同じ高さ（top）に残す。高くなった見出しの裏には入れない */
export function keepInPlace(element: HTMLElement, top = element.getBoundingClientRect().top, sideways = false): void {
  const scrollers = scrollersOf(element)
  const highest = (): number => Math.max(...scrollers.map((scroller, index) => clearSpan(scrollers[index - 1] ?? element, scroller).top))
  const covered = Math.max(0, highest() - top)
  // 幅に合わせた描き直しが2段階になる画面（報告の見出しなど）があるので、落ち着くまで数回合わせる
  let frames = 6
  const align = (): void => {
    if (!element.isConnected) return
    const goal = Math.max(top, highest() - covered)
    for (const scroller of scrollers) scroller.scrollTop += element.getBoundingClientRect().top - goal
    if (sideways) showSideways(element, scrollers)
    frames -= 1
    if (frames > 0) window.requestAnimationFrame(align)
  }
  align()
}

/** 1つのタスクの行やカード */
const TASK_ROW = 'article, li, .hakobi-agenda-row, [data-gantt-todo-id]'

/** フォーカスのある行・カードのタスク。行の中のボタンや入力欄にあるときも、その行のタスクにする。2件以上を囲む枠なら、どれか分からないので null */
export function focusedTaskId(focused: Element | null = document.activeElement): string | null {
  const opener = focused?.closest<HTMLElement>('[data-open-task]')
  if (opener) return opener.dataset.openTask || null
  const row = focused?.closest<HTMLElement>(TASK_ROW)
  if (!row) return null
  if (row.dataset.ganttTodoId) return row.dataset.ganttTodoId
  const ids = new Set(Array.from(row.querySelectorAll<HTMLElement>('[data-open-task]'), (element) => element.dataset.openTask))
  return ids.size === 1 ? [...ids][0] || null : null
}
