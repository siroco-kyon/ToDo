// 左のカテゴリ一覧・タスク一覧の開閉（React 非依存）。
// どの画面も本文を広く見せるため、初めは閉じておく。開閉は「ガント／ほかの画面」と画面の幅ごとに端末へ覚える
// （広い外部モニターで開いた一覧が、ノートPCの画面でも開いたままにならないように）。

export interface PaneVisibility {
  category: boolean
  task: boolean
}

export type PaneScreen = 'normal' | 'wide'

export interface PaneLayout {
  gantt: PaneVisibility
  other: PaneVisibility
}

export type PaneLayouts = Record<PaneScreen, PaneLayout>

export const PANE_LAYOUTS_STORAGE_KEY = 'hakobi-pane-visibility'
/** この幅以上を「広い画面」として、開閉を別に覚える */
export const WIDE_SCREEN_MIN_WIDTH = 1600

const CLOSED: PaneVisibility = { category: false, task: false }

export function paneScreenFor(viewportWidth: number): PaneScreen {
  return viewportWidth >= WIDE_SCREEN_MIN_WIDTH ? 'wide' : 'normal'
}

export function closedPaneLayouts(): PaneLayouts {
  const layout = (): PaneLayout => ({ gantt: { ...CLOSED }, other: { ...CLOSED } })
  return { normal: layout(), wide: layout() }
}

export function hasOpenPane(layouts: PaneLayouts): boolean {
  return [layouts.normal, layouts.wide].some((layout) => (
    [layout.gantt, layout.other].some((panes) => panes.category || panes.task)
  ))
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function readPanes(value: unknown, fallback: PaneVisibility): PaneVisibility {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    category: typeof source.category === 'boolean' ? source.category : fallback.category,
    task: typeof source.task === 'boolean' ? source.task : fallback.task
  }
}

/** 以前の版が覚えた開閉（幅では分けず、一度も触っていなくても「開く」が保存されていた）。なければ null */
function readPreviousLayouts(read: (key: string) => string | null): PaneLayouts | null {
  const saved = { category: read('show-category-pane'), task: read('show-task-pane') }
  const savedGantt = parseJson(read('gantt-pane-visibility'))
  if (saved.category == null && saved.task == null && !savedGantt) return null
  const other: PaneVisibility = {
    category: saved.category !== 'false',
    task: saved.task !== 'false'
  }
  return {
    // ガントの開閉を覚えていなければ、以前と同じく、狭い画面では閉じ、広い画面ではほかの画面と同じにする
    normal: { gantt: savedGantt ? readPanes(savedGantt, other) : { ...CLOSED }, other: { ...other } },
    wide: { gantt: savedGantt ? readPanes(savedGantt, other) : { ...other }, other: { ...other } }
  }
}

/**
 * 覚えている開閉を読む。まだなければすべて閉じて始める。
 * previous は、以前の版で開いていたパネルを今回から閉じるときだけ入る（知らせの「前の表示に戻す」で使う）
 * hadTodayRail は、2026-12 になくした右の「今日の予定」を開いたまま覚えていたときに true
 */
export function loadPaneLayouts(read: (key: string) => string | null): { layouts: PaneLayouts; previous: PaneLayouts | null; hadTodayRail: boolean } {
  const closed = closedPaneLayouts()
  const saved = parseJson(read(PANE_LAYOUTS_STORAGE_KEY))
  if (saved) {
    const layoutOf = (screen: PaneScreen): PaneLayout => {
      const layout = (saved[screen] ?? {}) as Record<string, unknown>
      return { gantt: readPanes(layout.gantt, CLOSED), other: readPanes(layout.other, CLOSED) }
    }
    const railOpen = (panes: unknown): boolean => Boolean(panes) && (panes as { side?: unknown }).side === true
    const hadTodayRail = [saved.normal, saved.wide].some((layout) => {
      const panes = (layout ?? {}) as Record<string, unknown>
      return railOpen(panes.gantt) || railOpen(panes.other)
    })
    return { layouts: { normal: layoutOf('normal'), wide: layoutOf('wide') }, previous: null, hadTodayRail }
  }
  const previous = readPreviousLayouts(read)
  return { layouts: closed, previous: previous && hasOpenPane(previous) ? previous : null, hadTodayRail: false }
}
