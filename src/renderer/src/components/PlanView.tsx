import { DateInput } from './DateInput'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AddDailyPlanItemOptions, DailyPlanItem, PublicUser, Todo, UpdateDailyPlanItemInput } from '../types'
import { mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { dueLabel, parseDateOnly, shiftDateKey } from '../lib/dueDate'
import { isFocusLost } from '../lib/focusKeeper'
import { dueHoldReviews, holdReviewDate, setHoldReviewDate } from '../lib/holdReview'
import { isDialogOpen } from '../lib/openDialog'
import { isRestDay } from '../lib/planCarryOver'
import { actualByItem, actualSeconds } from '../lib/planActual'
import { buildPlanAgenda, isFinished, isPlannable } from '../lib/planAgenda'
import { type planUndoHistory, rememberOrder, restoreOrder, sortByTime } from '../lib/planOrder'
import { serverNow } from '../lib/serverClock'
import { workDuration } from '../lib/workLog'
import { DEFAULT_WORK_HOURS, WORK_HOURS_SETTING, formatMinutes, parseWorkHours, planLoad, workMinutesLeft } from '../lib/workHours'
import { Discussions } from './GanttFocus'
import { useOffDays } from '../hooks/useOffDays'
import { useHoldReviewRevision } from './HoldReview'
import { PlanAgenda, type AgendaSource, type LoadFailure, type PlacementDraft, type WaitingAnswer } from './PlanAgenda'
import { ViewHeader } from './ViewHeader'
import { NearCompanyDays } from './NearCompanyDays'

interface Props extends AgendaSource {
  /** タブの中の画面の切り替え（上の段のいちばん左に出す） */
  viewSwitch?: React.ReactNode
  date: string
  today: string
  planItems: DailyPlanItem[]
  /** 開いた日の予定を読み込んでいるあいだ。見出しは出したままにする（続けて日付を動かせるように） */
  loading: boolean
  users: PublicUser[]
  onAddTodo: (todoId: string, options?: AddDailyPlanItemOptions) => Promise<DailyPlanItem>
  onRemoveItem: (id: string) => Promise<void>
  /** 知らせを出す（予定を入れた・外したときに「元に戻す」を付ける） */
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void; key?: string }) => void
  onUpdateItem: (id: string, data: UpdateDailyPlanItemInput) => Promise<void>
  onShiftItem: (id: string, deltaMinutes: number) => Promise<void>
  onShiftFollowing: (id: string, deltaMinutes: number) => Promise<void>
  onReorder: (orderedIds: string[]) => Promise<void>
  /** 予定を読み直す */
  onRefresh: () => Promise<void>
  /** 計測を始めた時刻（計測していなければ null） */
  timerStartTime: string | null
  onDateChange: (date: string) => void
  /** 「自分だけのタスクを隠す」の状態。切り替えたら、直前に予定のあった日を探し直す */
  scopeLens: string
  /** 直前に予定のあった日の予定（その日が休みなら、その前の稼働日の分も） */
  onLoadPrevious: (date: string, isRest: (dateKey: string) => boolean) => Promise<DailyPlanItem[]>
  undoHistory: ReturnType<typeof planUndoHistory>
  onCarryOver: (items: DailyPlanItem[]) => Promise<void>
}

interface TimelineBlock extends DailyPlanItem {
  startMinutes: number
  durationMinutes: number
  endMinutes: number
}

interface InteractionState {
  mode: 'move' | 'resize'
  itemId: string
  startMinutes: number
  durationMinutes: number
  lane: number
  originClientX: number
  originClientY: number
  originScrollTop: number
  previewStart: number
  previewDuration: number
  previewLane: number
}

interface PlacementTarget {
  minutes: number
  lane: number
}

const TIMELINE_START_HOUR = 0
const TIMELINE_END_HOUR = 24
const TIMELINE_TOTAL_MINUTES = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60
const SNAP_MINUTES = 15
const MIN_DURATION = 15
const DEFAULT_DURATION = 60
const MAX_DURATION = 480
const PIXELS_PER_MINUTE = 1.8
const HOUR_HEIGHT = PIXELS_PER_MINUTE * 60
const TIMELINE_HEIGHT = TIMELINE_TOTAL_MINUTES * PIXELS_PER_MINUTE
const BLOCK_GAP = 8
const LANE_COUNT = 1
/** 重なった予定を横に並べる列の数 */
const MAX_LANES = 3
const COMPACT_BLOCK_THRESHOLD = 64
/** 時刻とタスク名を1行にまとめるブロックの高さ（文字の大きさ 100% のとき。15分の予定。文字を大きくすると30分の予定も入る） */
const LOW_BLOCK_THRESHOLD = 50
/** 補足の行まで出せるブロックの高さ（文字の大きさ 100% のとき） */
const META_BLOCK_THRESHOLD = 84
/** 「⋯」のメニューを上に開く時刻。これより遅い予定で下に開くと、時間割の終わりをはみ出す */
const MENU_UP_MINUTES = 21 * 60
const EDGE_SCROLL_THRESHOLD = 72
const EDGE_SCROLL_PIXELS = 24
const AUTO_SCROLL_LEAD_MINUTES = 60
/** 今日以外の計画を開いたときに見せ始める時刻（始業のころ） */
const WORKDAY_START_HOUR = 8
/** 一覧と時間割を左右に並べる、いちばん狭い幅（文字の大きさ 100% のとき）。これより狭いときは上下に分ける */
const MIN_SIDE_BY_SIDE = 800
/** 時間割を開いているか（この端末に覚える） */
const TIMELINE_KEY = 'hakobi-plan-timeline'

function clockToMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

function offsetToClock(offsetMinutes: number): string {
  const totalMinutes = TIMELINE_START_HOUR * 60 + offsetMinutes
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

/** "HH:MM" を時間割の先頭からの分に。範囲外・読めないときは null */
function clockToOffset(clock: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(clock)
  if (!match) return null
  const offset = Number(match[1]) * 60 + Number(match[2]) - TIMELINE_START_HOUR * 60
  if (offset < 0 || offset >= (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60) return null
  return offset
}

function nowOffsetMinutes(): number {
  const now = new Date()
  return now.getHours() * 60 + now.getMinutes() - TIMELINE_START_HOUR * 60
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function snapMinutes(value: number): number {
  return Math.round(value / SNAP_MINUTES) * SNAP_MINUTES
}

function normalizeDuration(value: number | null | undefined): number {
  return clamp(snapMinutes(value ?? DEFAULT_DURATION), MIN_DURATION, MAX_DURATION)
}

function getScheduledOffset(item: DailyPlanItem): number | null {
  if (!item.scheduled_start) return null
  return clamp(
    snapMinutes(clockToMinutes(item.scheduled_start) - TIMELINE_START_HOUR * 60),
    0,
    TIMELINE_TOTAL_MINUTES - MIN_DURATION
  )
}

function buildTimelineBlocks(items: DailyPlanItem[]): TimelineBlock[] {
  return items
    .map((item) => {
      const startMinutes = getScheduledOffset(item)
      if (startMinutes == null) return null

      const durationMinutes = clamp(
        normalizeDuration(item.estimated_minutes),
        MIN_DURATION,
        TIMELINE_TOTAL_MINUTES - startMinutes
      )

      return {
        ...item,
        startMinutes,
        durationMinutes,
        endMinutes: startMinutes + durationMinutes
      }
    })
    .filter((item): item is TimelineBlock => item !== null)
    .sort((a, b) => {
      if (a.startMinutes !== b.startMinutes) return a.startMinutes - b.startMinutes
      if ((a.lane ?? 0) !== (b.lane ?? 0)) return (a.lane ?? 0) - (b.lane ?? 0)
      if (a.endMinutes !== b.endMinutes) return a.endMinutes - b.endMinutes
      return (a.sort_order ?? 0) - (b.sort_order ?? 0)
    })
}

function clampLane(value: number): number {
  return clamp(Math.round(value), 0, LANE_COUNT - 1)
}

function getLaneLayout(lane: number): { left: string; width: string } {
  const safeLane = clampLane(lane)
  const totalGap = BLOCK_GAP * (LANE_COUNT - 1)

  return {
    left: safeLane === 0
      ? '0px'
      : `calc(${safeLane} * ((100% - ${totalGap}px) / ${LANE_COUNT}) + ${safeLane * BLOCK_GAP}px)`,
    width: `calc((100% - ${totalGap}px) / ${LANE_COUNT})`
  }
}

interface ColumnPlacement {
  col: number
  cols: number
}

function getColumnLayout({ col, cols }: ColumnPlacement): { left: string; width: string } {
  if (cols <= 1) return { left: '0px', width: '100%' }

  const totalGap = BLOCK_GAP * (cols - 1)
  return {
    left: col === 0
      ? '0px'
      : `calc(${col} * ((100% - ${totalGap}px) / ${cols}) + ${col * BLOCK_GAP}px)`,
    width: `calc((100% - ${totalGap}px) / ${cols})`
  }
}

/**
 * Spreads time-overlapping blocks across up to MAX_LANES side-by-side columns
 * so they no longer stack on top of each other. Blocks within one overlap
 * cluster share the same column count (full width when nothing overlaps).
 */
function packColumns(blocks: TimelineBlock[]): Map<string, ColumnPlacement> {
  const placement = new Map<string, ColumnPlacement>()
  let index = 0

  while (index < blocks.length) {
    let clusterEnd = blocks[index].endMinutes
    let next = index + 1
    while (next < blocks.length && blocks[next].startMinutes < clusterEnd) {
      clusterEnd = Math.max(clusterEnd, blocks[next].endMinutes)
      next += 1
    }

    const cluster = blocks.slice(index, next)
    const columnEnds: number[] = []
    const assignedColumns = cluster.map((block) => {
      // 空いている列、なければ新しい列、それも使い切ったら、いちばん早く空く列
      let col = columnEnds.findIndex((end) => end <= block.startMinutes)
      if (col === -1) col = columnEnds.length < MAX_LANES ? columnEnds.length : columnEnds.indexOf(Math.min(...columnEnds))
      columnEnds[col] = Math.max(columnEnds[col] ?? 0, block.endMinutes)
      return col
    })

    const cols = columnEnds.length
    cluster.forEach((block, offset) => {
      placement.set(block.id, { col: assignedColumns[offset], cols })
    })

    index = next
  }

  return placement
}

const idsByTime = (items: DailyPlanItem[]): string[] => sortByTime(items).map((item) => item.id)

/**
 * 読み込んだ値。undefined は読み込み中、null は失敗。key が変わるか、scope のデータが変わると読み直す（読み直すあいだは前の値のまま）。
 * key が null のあいだは読み込まない
 */
function useLoaded<T>(key: string | null, load: () => Promise<T>, scope?: 'todo' | 'progress' | 'plan'): { value: T | null | undefined; reload: () => void } {
  const [loaded, setLoaded] = useState<{ key: string; value: T | null } | null>(null)
  const [revision, setRevision] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    if (key === null) return
    let request = 0
    const run = async (): Promise<void> => {
      const id = ++request
      const value = await loadRef.current().catch(() => null)
      if (id === request) setLoaded({ key, value })
    }
    void run()
    const unsubscribe = scope && window.api.onDataChanged((changed) => { if (changed === scope) void run() })
    return () => { request++; unsubscribe?.() }
  }, [key, revision, scope])
  return { value: loaded && loaded.key === key ? loaded.value : undefined, reload: () => setRevision((count) => count + 1) }
}

/** 計画の「空き」に使う勤務時間。設定を変えたらすぐ数え直す */
function useWorkHours(): typeof DEFAULT_WORK_HOURS {
  const [hours, setHours] = useState(DEFAULT_WORK_HOURS)
  useEffect(() => {
    let active = true
    const load = (): void => {
      void window.api.settingsGet(WORK_HOURS_SETTING).then((raw) => { if (active) setHours(parseWorkHours(raw)) }, () => undefined)
    }
    load()
    window.addEventListener(WORK_HOURS_SETTING, load)
    return () => { active = false; window.removeEventListener(WORK_HOURS_SETTING, load) }
  }, [])
  return hours
}

function miniActionBtn(background: string, color: string): React.CSSProperties {
  return {
    background,
    color,
    border: '1px solid transparent',
    borderRadius: 6,
    padding: '3px 7px',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    lineHeight: 1.2,
    whiteSpace: 'nowrap',
    // 押せる範囲は 24px 以上
    minHeight: 24,
    minWidth: 26
  }
}

export function PlanView({
  viewSwitch,
  date,
  today,
  planItems,
  loading,
  users,
  onAddTodo,
  onRemoveItem,
  onShowToast,
  onUpdateItem,
  onShiftItem,
  onShiftFollowing,
  onReorder,
  onRefresh,
  timerStartTime,
  onDateChange,
  scopeLens,
  onLoadPrevious,
  undoHistory,
  onCarryOver,
  ...source
}: Props): React.JSX.Element {
  const { todos, todayGroups, currentUserId, runningTodoId, onSelectTodo } = source
  const isToday = date === today
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionPending, setActionPending] = useState(false)
  const actionPendingRef = useRef(false)
  const reportActionError = useCallback((error: unknown): void => {
    setActionError(error instanceof Error ? error.message : '予定を変更できませんでした')
  }, [])
  const runAction = useCallback(async (action: () => Promise<unknown>): Promise<void> => {
    if (actionPendingRef.current) return
    actionPendingRef.current = true
    setActionPending(true)
    try { await action(); setActionError(null) } catch (error) { reportActionError(error) }
    finally { actionPendingRef.current = false; setActionPending(false) }
  }, [reportActionError])
  // 時刻を決めた・時刻を外したら、動かした予定へフォーカスを移す（一覧と時間割のどちらにあるかはセレクターで指す）
  const [focusNext, setFocusNext] = useState<{ date: string; selector: string } | null>(null)
  useEffect(() => {
    if (!focusNext) return
    const target = focusNext.date === date ? document.querySelector<HTMLElement>(focusNext.selector) : null
    if (!target && focusNext.date === date) return
    setFocusNext(null)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [date, focusNext, planItems])
  const rootRef = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(true)
  const [timelineOpen, setTimelineOpen] = useState(() => window.localStorage.getItem(TIMELINE_KEY) !== 'closed')
  const [answering, setAnswering] = useState<Todo | null>(null)
  // 今の時刻の線と「空き」を、何も操作しなくても進める
  const [, tick] = useState(0)
  useEffect(() => {
    if (!isToday) return
    const timer = window.setInterval(() => tick((count) => count + 1), 60000)
    return () => window.clearInterval(timer)
  }, [isToday])
  const timelineRef = useRef<HTMLDivElement>(null)
  // 文字の大きさの設定（ルートの文字の px / 16）。ブロックの中身を詰める基準に使う
  const [textScale, setTextScale] = useState(1)
  const [openMenuItemId, setOpenMenuItemId] = useState<string | null>(null)
  // メニューの外を押したら閉じる（details は外を押しても閉じないため）
  useEffect(() => {
    if (!openMenuItemId) return
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null
      document.querySelectorAll<HTMLDetailsElement>('details.hakobi-plan-block-menu[open]').forEach((details) => {
        if (!target || !details.contains(target)) details.open = false
      })
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => document.removeEventListener('pointerdown', handlePointerDown, true)
  }, [openMenuItemId])
  // 時間割の下の端でメニューを開いたら、メニューの終わりまで見えるように送る
  useLayoutEffect(() => {
    if (openMenuItemId) document.querySelector('details.hakobi-plan-block-menu[open] > div')?.scrollIntoView({ block: 'nearest' })
  }, [openMenuItemId])
  useLayoutEffect(() => {
    const root = rootRef.current!
    const measure = (): void => {
      const scale = Math.max(1, (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16)
      setTextScale(scale)
      setWide(root.clientWidth >= MIN_SIDE_BY_SIDE * scale)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const interactionRef = useRef<InteractionState | null>(null)
  const draggedBlock = useRef(false)

  const [dragOverMinutes, setDragOverMinutes] = useState<number | null>(null)
  const [dragOverLane, setDragOverLane] = useState<number | null>(null)
  const [dragPreview, setDragPreview] = useState<PlacementDraft | null>(null)
  // 一覧からドラッグしている行。ドラッグ中は dataTransfer の中身を読めないので、ここに控える
  const draggedRef = useRef<PlacementDraft | null>(null)
  /** 置こうとしているもの。since は、始めたときの様子（placeableState） */
  const [placementDraft, setPlacementDraft] = useState<(PlacementDraft & { since: string | null }) | null>(null)
  // 配置中に出す時刻の欄。始めたときに、今日なら次の15分区切り、ほかの日は 9:00 を入れてフォーカスする
  const [placementTime, setPlacementTime] = useState('09:00')
  const placementTimeInputRef = useRef<HTMLInputElement>(null)
  const placementKey = placementDraft ? `${placementDraft.source}:${placementDraft.id}` : null
  // 置き終わった・やめたときに戻すフォーカスの先（行の時計のボタン。消えていれば時間割）
  const placementReturnRef = useRef<HTMLElement | null>(null)
  const previousPlacementKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const wasPlacing = previousPlacementKeyRef.current != null
    previousPlacementKeyRef.current = placementKey
    if (placementKey || !wasPlacing) return
    if (!isFocusLost()) return
    const target = placementReturnRef.current?.isConnected ? placementReturnRef.current : timelineRef.current
    placementReturnRef.current = null
    target?.focus({ preventScroll: true })
  }, [placementKey])
  useEffect(() => {
    if (!placementKey) return
    if (document.activeElement instanceof HTMLElement && document.activeElement !== placementTimeInputRef.current) placementReturnRef.current = document.activeElement
    // 時刻のある予定を選んだときは、今の時刻から直せるようにする
    const current = placementDraft?.source === 'planItem' ? planItems.find((item) => item.id === placementDraft.id)?.scheduled_start : null
    const start = current ? clockToOffset(current) ?? 0 : isToday
      ? clamp(Math.ceil(nowOffsetMinutes() / SNAP_MINUTES) * SNAP_MINUTES, 0, (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60 - SNAP_MINUTES)
      : clamp((9 - TIMELINE_START_HOUR) * 60, 0, (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60 - SNAP_MINUTES)
    setPlacementTime(offsetToClock(start))
    placementTimeInputRef.current?.focus()
  }, [placementKey, isToday])
  const [placementTarget, setPlacementTarget] = useState<PlacementTarget | null>(null)
  const [interaction, setInteraction] = useState<InteractionState | null>(null)

  interactionRef.current = interaction

  const edges = useLoaded('edges', () => window.api.todoDependencyGetAll(), 'todo')
  const { names: offDayNames } = useOffDays()
  const previous = useLoaded(date < today ? null : `${date} ${scopeLens}`, () => onLoadPrevious(date, (dateKey) => isRestDay(dateKey, offDayNames)), 'plan')
  // 祝日と休業日はあとから届くことがある。届いたら、どの日まで集めるかを決め直す
  const offDaysSeen = useRef(offDayNames)
  useEffect(() => {
    if (offDaysSeen.current === offDayNames) return
    offDaysSeen.current = offDayNames
    previous.reload()
  }, [offDayNames, previous])
  const discussions = useLoaded(isToday && currentUserId ? currentUserId : null, () => window.api.progressNoteGetOpenDiscussions(), 'progress')
  // 明日へ移したタスクを、今日の候補にすすめ直さない
  const tomorrowItems = useLoaded(isToday ? date : null, () => window.api.dailyPlanGetByDate(shiftDateKey(date, 1)), 'plan').value
  const agenda = useMemo(
    () => buildPlanAgenda({
      date, today, todos, userId: currentUserId, edges: edges.value ?? null, planItems, previousItems: previous.value ?? [],
      listedIds: new Set(date === today ? [
        ...todayGroups.map((group) => group.todo.id),
        ...(tomorrowItems ?? []).map((item) => item.todo_id).filter((id) => id !== runningTodoId)
      ] : []),
      runningTodoId
    }),
    [currentUserId, date, edges.value, planItems, previous.value, runningTodoId, today, todayGroups, todos, tomorrowItems]
  )
  const agendaItems = useMemo(() => sortByTime(planItems), [planItems])
  // 自分が答える番の相談。同じタスクに何件かあるときは、いちばん新しいものを1行で出す
  const answers = useMemo(() => {
    const byId = new Map(todos.map((todo) => [todo.id, todo]))
    const latest = new Map<string, WaitingAnswer>()
    for (const note of discussions.value ?? []) {
      const todo = byId.get(note.todo_id)
      if (note.responder !== currentUserId || !todo || todo.status === 'archived') continue
      if ((latest.get(todo.id)?.at ?? '') < note.created_at) latest.set(todo.id, { todo, from: note.author_name ?? '不明', at: note.created_at })
    }
    return [...latest.values()].sort((a, b) => a.at.localeCompare(b.at))
  }, [currentUserId, discussions.value, todos])
  const reviewRevision = useHoldReviewRevision()
  const reviews = useMemo(() => dueHoldReviews(todos, currentUserId, date, today), [todos, currentUserId, date, today, reviewRevision])
  const changeReview = (todo: Todo, next: string | null): void => {
    const before = holdReviewDate(todo, currentUserId)
    if (!setHoldReviewDate(todo, currentUserId, next)) { onShowToast('この端末に再確認日を保存できませんでした', 'error'); return }
    onShowToast(next ? '再確認日を明日に延ばしました' : '再確認をやめました（保留のままです）', 'success', {
      label: '元に戻す',
      run: () => { if (!setHoldReviewDate(todo, currentUserId, before)) onShowToast('元に戻せませんでした', 'error') }
    })
  }
  const failures: LoadFailure[] = [
    ...(edges.value === null && date >= today ? [{ message: '先行のタスクを確かめられないため、候補を出せません', retry: edges.reload }] : []),
    ...(previous.value === null ? [{ message: '前回の予定を読み込めないため、残りを出せません', retry: previous.reload }] : []),
    ...(discussions.value === null ? [{ message: '回答待ちの相談を読み込めませんでした', retry: discussions.reload }] : [])
  ]

  const effectivePlanItems = useMemo(() => {
    if (!interaction) return planItems

    return planItems.map((item) => {
      if (item.id !== interaction.itemId) return item
      return {
        ...item,
        scheduled_start: offsetToClock(interaction.previewStart),
        estimated_minutes: interaction.previewDuration,
        lane: interaction.previewLane
      }
    })
  }, [interaction, planItems])

  const timelineBlocks = useMemo(() => buildTimelineBlocks(effectivePlanItems), [effectivePlanItems])
  const columnMap = useMemo(() => packColumns(timelineBlocks), [timelineBlocks])
  const plannedMinutes = planItems.reduce((sum, item) => sum + (item.estimated_minutes ?? 0), 0)
  // 実際の作業時間。計測を始めた・止めたら読み直す（計測中の分は、1分ごとの描き直しで進む）
  const { value: workLogs, reload: reloadWorkLogs } = useLoaded(date > today ? null : date, () => window.api.worklogGetByDate(date), 'todo')
  const timerSeen = useRef(timerStartTime)
  useEffect(() => {
    if (timerSeen.current === timerStartTime) return
    timerSeen.current = timerStartTime
    reloadWorkLogs()
  }, [reloadWorkLogs, timerStartTime])
  const actual = actualByItem(agendaItems, actualSeconds(workLogs ?? [], runningTodoId && timerStartTime ? { todoId: runningTodoId, startTime: timerStartTime } : null, date, serverNow()))
  const actualTotal = [...actual.values()].reduce((sum, seconds) => sum + seconds, 0)
  const load = planLoad(planItems.map((item) => ({ done: isFinished(item), minutes: item.estimated_minutes })))
  const workHours = useWorkHours()
  const workLeft = workMinutesLeft(workHours, date, new Date())
  const room = workLeft === null ? null : workLeft - load.minutes
  const currentOffset = nowOffsetMinutes()

  const activePreview = dragPreview ?? placementDraft
  const previewTarget = dragOverMinutes != null && dragOverLane != null ? { minutes: dragOverMinutes, lane: dragOverLane } : placementTarget

  useLayoutEffect(() => {
    const scrollContainer = scrollContainerRef.current
    if (!scrollContainer || loading) return

    const earliestScheduled = planItems
      .filter((item) => item.scheduled_start)
      .map((item) => clockToMinutes(item.scheduled_start!) - TIMELINE_START_HOUR * 60)
      .sort((a, b) => a - b)[0]
    const otherDayStart = Math.min(earliestScheduled ?? Number.POSITIVE_INFINITY, WORKDAY_START_HOUR * 60 - TIMELINE_START_HOUR * 60) - 30

    const applyScroll = (): void => {
      const startOffset = isToday
        ? clamp(nowOffsetMinutes() - AUTO_SCROLL_LEAD_MINUTES, 0, TIMELINE_TOTAL_MINUTES)
        : clamp(otherDayStart, 0, TIMELINE_TOTAL_MINUTES)
      const targetTop = startOffset * PIXELS_PER_MINUTE
      const maxScrollTop = Math.max(scrollContainer.scrollHeight - scrollContainer.clientHeight, 0)
      scrollContainer.scrollTop = clamp(targetTop, 0, maxScrollTop)
    }

    applyScroll()
    const timer1 = window.setTimeout(applyScroll, 0)
    const timer2 = window.setTimeout(applyScroll, 120)
    const timer3 = window.setTimeout(applyScroll, 320)

    return () => {
      window.clearTimeout(timer1)
      window.clearTimeout(timer2)
      window.clearTimeout(timer3)
    }
  }, [date, loading, timelineOpen])

  const clearPlacement = useCallback((): void => {
    setPlacementDraft(null)
    setPlacementTarget(null)
  }, [])

  // 日付を動かしたら、前の日の途中の操作は持ち越さない（返信の小窓は、書いている途中で0時をまたいでも閉じない）
  useEffect(() => {
    setActionError(null)
    setOpenMenuItemId(null)
    clearPlacement()
  }, [clearPlacement, date])

  /** 置く相手の今の様子。予定は完了したか、一覧のタスクはこの日の予定に何件あるか。もう置けなければ null */
  const placeableState = (draft: PlacementDraft): string | null => {
    if (draft.source === 'planItem') {
      const item = planItems.find(({ id }) => id === draft.id)
      return item ? String(isFinished(item)) : null
    }
    if (!todos.some((todo) => todo.id === draft.id && isPlannable(todo))) return null
    return String(planItems.filter((item) => item.todo_id === draft.id).length)
  }
  // 置く途中で、外された・完了した・「＋」などで先に予定へ入ったときは、置くのをやめる（続けて置くと同じタスクが2件になる）
  const placementState = placementDraft && placeableState(placementDraft)
  const placementGone = placementDraft !== null && (placementState === null || placementState !== placementDraft.since)
  useEffect(() => { if (placementGone) clearPlacement() }, [clearPlacement, placementGone])

  useEffect(() => {
    if (!placementDraft) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      // 小窓・上のメニュー・右のパネルで押した Esc では、置くのをやめない
      const active = document.activeElement
      const here = !active || rootRef.current?.contains(active) || active.contains(rootRef.current)
      if (here && !isDialogOpen()) clearPlacement()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [clearPlacement, placementDraft])

  useEffect(() => {
    if (!interaction) return undefined

    const handlePointerMove = (event: PointerEvent): void => {
      const prev = interactionRef.current
      if (!prev) return
      // 名前のクリックで時刻や列が変わったり、端までスクロールしたりしないようにする。
      if (!draggedBlock.current && Math.hypot(event.clientX - prev.originClientX, event.clientY - prev.originClientY) < 4) return
      draggedBlock.current = true
      const scrollContainer = scrollContainerRef.current
      if (scrollContainer) {
        const rect = scrollContainer.getBoundingClientRect()
        if (event.clientY < rect.top + EDGE_SCROLL_THRESHOLD) {
          scrollContainer.scrollTop -= EDGE_SCROLL_PIXELS
        } else if (event.clientY > rect.bottom - EDGE_SCROLL_THRESHOLD) {
          scrollContainer.scrollTop += EDGE_SCROLL_PIXELS
        }
      }

      const deltaScroll = (scrollContainer?.scrollTop ?? 0) - prev.originScrollTop
      const deltaMinutes = snapMinutes((event.clientY - prev.originClientY + deltaScroll) / PIXELS_PER_MINUTE)
      const timelineRect = timelineRef.current?.getBoundingClientRect()
      const next = { ...prev }
      if (prev.mode === 'move') {
        next.previewStart = clamp(prev.startMinutes + deltaMinutes, 0, TIMELINE_TOTAL_MINUTES - prev.durationMinutes)
        if (timelineRect) next.previewLane = clampLane(((event.clientX - timelineRect.left) / Math.max(timelineRect.width, 1)) * LANE_COUNT)
      } else {
        const maxDuration = Math.min(MAX_DURATION, TIMELINE_TOTAL_MINUTES - prev.startMinutes)
        next.previewDuration = snapMinutes(clamp(prev.durationMinutes + deltaMinutes, MIN_DURATION, maxDuration))
      }
      // 描画を待たずに指を離しても最後の位置を保存する
      interactionRef.current = next
      setInteraction(next)
    }

    const endInteraction = (): void => {
      interactionRef.current = null
      setInteraction(null)
    }
    const handlePointerUp = (): void => {
      const current = interactionRef.current
      endInteraction()
      if (!current) return

      const startChanged = current.previewStart !== current.startMinutes
      const durationChanged = current.mode === 'resize' && current.previewDuration !== current.durationMinutes
      const laneChanged = current.previewLane !== current.lane
      if (!startChanged && !durationChanged && !laneChanged) return

      // 長さは、下の端を動かしたときだけ変える（24時で切れて見える予定を動かしても、見積もりが縮まないように）
      const change = {
        scheduled_start: offsetToClock(current.previewStart),
        lane: current.previewLane,
        ...(durationChanged && { estimated_minutes: current.previewDuration })
      }
      const nextItems = planItems.map((item) => item.id === current.itemId ? { ...item, ...change } : item)

      void runAction(() => onUpdateItem(current.itemId, change).then(() => onReorder(idsByTime(nextItems))))
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', endInteraction)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', endInteraction)
    }
  }, [interaction, onReorder, onUpdateItem, planItems, runAction])

  /** 一覧の行のドラッグを始めた・終えた（null） */
  const handleDrag = (draft: PlacementDraft | null): void => {
    draggedRef.current = draft
    if (draft) clearPlacement()
    else clearDragPreview()
  }
  const startPlacement = (draft: PlacementDraft): void => {
    // 時計のボタンは、もう一度押すとやめる
    if (placementKey === `${draft.source}:${draft.id}`) { clearPlacement(); return }
    setPlacementDraft({ ...draft, since: placeableState(draft) })
    setPlacementTarget(null)
    setTimelineOpen(true)
  }
  const toggleTimeline = (): void => {
    if (timelineOpen) clearPlacement()
    setTimelineOpen(!timelineOpen)
    window.localStorage.setItem(TIMELINE_KEY, timelineOpen ? 'closed' : 'open')
  }

  // 知らせの「元に戻す」は、別の日へ移ってからでも、いくつか続けてでも押せる。どの順で押しても元の並びになるように、
  // 時刻なしの予定の並びを日付ごとに覚えておき、1つずつ順に戻す。外して戻した予定は id が変わるので、今の id を引けるようにする
  const knownOrders = useRef(new Map<string, string[]>()).current
  const currentId = undoHistory.current
  /** 予定を外す・動かす前に、今の並びを覚える */
  const rememberDay = (): void => { knownOrders.set(date, rememberOrder(knownOrders.get(date) ?? [], planItems)) }
  /** 予定1件を、覚えている並びの位置に戻す */
  const putBack = async (id: string): Promise<void> => {
    await onReorder(restoreOrder(await window.api.dailyPlanGetByDate(date), knownOrders.get(date) ?? [], id))
  }
  const isPlanned = async (id: string): Promise<boolean> => (await window.api.dailyPlanGetByDate(date)).some((item) => item.id === id)
  const undoAction = (run: () => Promise<void>): { label: string; run: () => void } => ({
    label: '元に戻す',
    run: () => {
      undoHistory.enqueue(run, (error) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error'))
    }
  })
  /** 入れた予定を外す「元に戻す」。もう外してあれば何もしない */
  const undoAdd = (id: string): ReturnType<typeof undoAction> => undoAction(async () => {
    if (await isPlanned(currentId(id))) await onRemoveItem(currentId(id))
  })
  /** 置くときの長さ。置く途中で見積もりを変えたら、変えたあとの長さにする */
  const durationOf = (draft: PlacementDraft): number => {
    const item = draft.source === 'planItem' && planItems.find((planItem) => planItem.id === draft.id)
    return item ? item.estimated_minutes ?? DEFAULT_DURATION : draft.durationMinutes
  }
  /** 時刻を決めずに予定へ入れる */
  const addToDay = async (todo: Todo, estimate: number | null): Promise<void> => {
    const created = await onAddTodo(todo.id, { estimated_minutes: estimate })
    onShowToast(`「${todo.title}」を${isToday ? '今日' : 'この日'}の予定に入れました`, 'success', { ...undoAdd(created.id), key: 'plan-add' })
  }

  // −15・+15 で動かした予定。動いた分だけ時間割を送り、同じボタンがマウスの下に残るようにする（続けて押せる）
  const shiftedRef = useRef<{ id: string; from: number } | null>(null)
  const shiftBlock = (item: TimelineBlock, minutes: number): void => {
    void runAction(async () => {
      shiftedRef.current = { id: item.id, from: item.startMinutes }
      try { await onShiftItem(item.id, minutes) } catch (error) { shiftedRef.current = null; throw error }
    })
  }
  useLayoutEffect(() => {
    const shifted = shiftedRef.current
    const block = shifted && timelineBlocks.find(({ id }) => id === shifted.id)
    if (!shifted || block?.startMinutes === shifted.from) return
    shiftedRef.current = null
    if (block && scrollContainerRef.current) scrollContainerRef.current.scrollTop += (block.startMinutes - shifted.from) * PIXELS_PER_MINUTE
  }, [timelineBlocks])

  const beginInteraction = (mode: 'move' | 'resize', item: TimelineBlock, event: React.PointerEvent): void => {
    draggedBlock.current = false
    clearPlacement()
    shiftedRef.current = null
    setInteraction({
      mode,
      itemId: item.id,
      startMinutes: item.startMinutes,
      durationMinutes: item.durationMinutes,
      lane: clampLane(item.lane ?? 0),
      originClientX: event.clientX,
      originClientY: event.clientY,
      originScrollTop: scrollContainerRef.current?.scrollTop ?? 0,
      previewStart: item.startMinutes,
      // 24時で切れて見える予定も、早い時刻へ動かしているあいだは元の長さで見せる
      previewDuration: mode === 'move' ? normalizeDuration(item.estimated_minutes) : item.durationMinutes,
      previewLane: clampLane(item.lane ?? 0)
    })
  }

  const getDropMinutes = (clientY: number): number | null => {
    const element = timelineRef.current
    if (!element) return null

    const rect = element.getBoundingClientRect()
    const relativeY = clientY - rect.top
    return clamp(snapMinutes(relativeY / PIXELS_PER_MINUTE), 0, TIMELINE_TOTAL_MINUTES - MIN_DURATION)
  }

  const getDropLane = (clientX: number): number | null => {
    const element = timelineRef.current
    if (!element) return null

    const rect = element.getBoundingClientRect()
    const relativeX = clientX - rect.left
    return clampLane((relativeX / Math.max(rect.width, 1)) * LANE_COUNT)
  }
  const schedulePlanItem = async (planItemId: string, startMinutes: number, lane: number, durationMinutes?: number): Promise<void> => {
    const normalizedDuration = durationMinutes == null ? undefined : normalizeDuration(durationMinutes)
    rememberDay()
    const nextItems = planItems.map((item) => {
      if (item.id !== planItemId) return item
      return {
        ...item,
        scheduled_start: offsetToClock(startMinutes),
        estimated_minutes: normalizedDuration ?? item.estimated_minutes,
        lane
      }
    })

    await onUpdateItem(planItemId, {
      scheduled_start: offsetToClock(startMinutes),
      estimated_minutes: normalizedDuration,
      lane
    })
    await onReorder(idsByTime(nextItems))
  }

  const scheduleTodo = async (todoId: string, startMinutes: number, lane: number, durationMinutes?: number): Promise<string> => {
    const normalizedDuration = normalizeDuration(durationMinutes)
    // 作成と配置を1回で行う（未配置の重複行が途中で残らないようにする）
    const created = await onAddTodo(todoId, {
      allowDuplicate: true,
      scheduled_start: offsetToClock(startMinutes),
      estimated_minutes: normalizedDuration,
      lane
    })

    await onReorder(idsByTime([...planItems, created]))
    return created.id
  }

  const duplicateBlock = async (block: TimelineBlock): Promise<void> => {
    // 直後の時間帯に同じ長さでコピーする（末尾を越える場合は収まる位置まで戻す）
    const durationMinutes = normalizeDuration(block.estimated_minutes)
    const startMinutes = clamp(block.endMinutes, 0, TIMELINE_TOTAL_MINUTES - durationMinutes)
    const created = await onAddTodo(block.todo_id, {
      allowDuplicate: true,
      scheduled_start: offsetToClock(startMinutes),
      estimated_minutes: durationMinutes,
      lane: block.lane
    })

    await onReorder(idsByTime([...planItems, created]))
  }

  const clearDragPreview = (): void => {
    setDragOverMinutes(null)
    setDragOverLane(null)
    setDragPreview(null)
  }
  const handleTimelineDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    const rect = timelineRef.current?.getBoundingClientRect()
    if (
      rect
      && event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.top
      && event.clientY <= rect.bottom
    ) {
      return
    }

    clearDragPreview()
  }

  const focusBlock = (id: string): void => setFocusNext({ date, selector: `[data-plan-block-id="${CSS.escape(id)}"] [data-plan-block-title]` })
  const handlePlaceDraft = async (minutes: number, lane: number): Promise<void> => {
    const currentDraft = placementDraft
    if (!currentDraft) return

    // 置けたあとで配置をやめる（失敗したときに、選んだ時刻の欄が消えてやり直しにならないように）
    const placedLabel = `「${currentDraft.title}」を ${offsetToClock(minutes)} に置きました`
    if (currentDraft.source === 'planItem') {
      const before = planItems.find((item) => item.id === currentDraft.id)
      await schedulePlanItem(currentDraft.id, minutes, lane, durationOf(currentDraft))
      clearPlacement()
      focusBlock(currentDraft.id)
      // 置いたことと、置く前の時刻・長さ・順番への「元に戻す」を知らせる
      onShowToast(placedLabel, 'success', before && undoAction(async () => {
        const id = currentId(before.id)
        if (!(await isPlanned(id))) throw new Error(`「${before.title}」はもう予定にありません`)
        await onUpdateItem(id, { scheduled_start: before.scheduled_start, estimated_minutes: before.estimated_minutes, lane: before.lane })
        await putBack(id)
      }))
      return
    }

    const createdId = await scheduleTodo(currentDraft.id, minutes, lane, currentDraft.durationMinutes)
    clearPlacement()
    focusBlock(createdId)
    onShowToast(placedLabel, 'success', undoAdd(createdId))
  }

  // 予定を外す。タスクは消えないが、時刻と長さは消えるので、知らせから同じ時刻・長さで戻せるようにする。
  // 時間割のブロックから外したときは、フォーカスを時間割へ移す（一覧の行は PlanAgenda が隣の行へ移す）
  const removeItemWithUndo = async (item: DailyPlanItem): Promise<void> => {
    const fromTimeline = timelineRef.current?.contains(document.activeElement) ?? false
    rememberDay()
    await onRemoveItem(item.id)
    if (fromTimeline) timelineRef.current?.focus({ preventScroll: true })
    onShowToast(`「${item.title}」を予定から外しました（タスクは消えません）`, 'success', undoAction(async () => {
      const created = await onAddTodo(item.todo_id, {
        allowDuplicate: true,
        scheduled_start: item.scheduled_start,
        estimated_minutes: item.estimated_minutes,
        lane: item.lane
      })
      undoHistory.replace(item.id, created.id)
      knownOrders.set(date, (knownOrders.get(date) ?? []).map((id) => id === item.id ? created.id : id))
      await putBack(created.id)
      onShowToast(`「${item.title}」を予定に戻しました`)
    }))
  }
  /** 今日の予定を、見積もりはそのまま、時刻を外して翌日へ移す。明日の予定にもう入っているタスクは、今日から外すだけにする */
  const moveToTomorrow = async (items: DailyPlanItem[]): Promise<void> => {
    const tomorrow = shiftDateKey(date, 1)
    rememberDay()
    const moved: Array<{ item: DailyPlanItem; added: string | null }> = []
    let failure: unknown = null
    try {
      const planned = new Set((await window.api.dailyPlanGetByDate(tomorrow)).map((item) => item.todo_id))
      for (const item of items) {
        // 途中で失敗しても予定が消えないよう、明日に入れてから今日のほうを外す
        const added = planned.has(item.todo_id) ? null
          : (await window.api.dailyPlanAdd(tomorrow, item.todo_id, { allowDuplicate: true, estimated_minutes: item.estimated_minutes })).id
        await window.api.dailyPlanDelete(item.id)
        moved.push({ item, added })
      }
    } catch (error) {
      failure = error
    }
    await onRefresh()
    if (moved.length === 0) throw failure ?? new Error('予定を移せませんでした')
    const message = moved.length > 1 ? `${moved.length}件の予定を明日へ移しました`
      : moved[0].added ? `「${moved[0].item.title}」を明日へ移しました` : `「${moved[0].item.title}」を今日の予定から外しました（明日の予定にもう入っています）`
    onShowToast(message, 'success', undoAction(async () => {
      try {
        const inTomorrow = new Set((await window.api.dailyPlanGetByDate(tomorrow)).map((item) => item.id))
        for (const { item, added } of moved) {
          const created = await window.api.dailyPlanAdd(date, item.todo_id, {
            allowDuplicate: true, scheduled_start: item.scheduled_start, estimated_minutes: item.estimated_minutes, lane: item.lane
          })
          undoHistory.replace(item.id, created.id)
          knownOrders.set(date, (knownOrders.get(date) ?? []).map((id) => id === item.id ? created.id : id))
          if (added && inTomorrow.has(currentId(added))) await window.api.dailyPlanDelete(currentId(added))
          await putBack(created.id)
        }
      } finally {
        await onRefresh()
      }
      onShowToast(moved.length > 1 ? `${moved.length}件を今日の予定に戻しました` : `「${moved[0].item.title}」を今日の予定に戻しました`)
    }))
    if (failure) throw failure
  }
  /** 時刻を外して、一覧の「時刻なし」の元の場所に戻す。フォーカスは、一覧の同じ予定の時計へ移す */
  const unschedule = async (item: DailyPlanItem): Promise<void> => {
    rememberDay()
    await onUpdateItem(item.id, { scheduled_start: null })
    await putBack(item.id)
    setFocusNext({ date, selector: `[data-agenda-item="${CSS.escape(item.id)}"] [data-action="place"]` })
  }

  const handleTimelineDrop = async (event: React.DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    clearDragPreview()
    const dragged = draggedRef.current
    if (!dragged) return

    const dropMinutes = getDropMinutes(event.clientY)
    const dropLane = getDropLane(event.clientX)
    if (dropMinutes == null || dropLane == null) return

    if (dragged.source === 'planItem') await schedulePlanItem(dragged.id, dropMinutes, dropLane, durationOf(dragged))
    else await scheduleTodo(dragged.id, dropMinutes, dropLane, dragged.durationMinutes)
  }

  const placementForm = placementDraft && (
    // キーボードでも置けるように、時刻の欄を出す（↑↓ で15分ずつ。Enter で置く）
    <form
      onSubmit={(event) => {
        event.preventDefault()
        const minutes = clockToOffset(placementTime)
        if (minutes == null) return
        void runAction(() => handlePlaceDraft(minutes, 0))
      }}
      style={{ display: 'flex', alignItems: 'center', gap: '6px 10px', flexWrap: 'wrap', padding: '8px 16px', background: 'var(--blue-950)', color: 'var(--blue-100)', fontSize: 'var(--font-note)' }}
    >
      <strong style={{ maxWidth: '24em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{placementDraft.title}</strong>
      <span>時間割の空いている所を押すか、時刻を入れて置きます</span>
      <input
        ref={placementTimeInputRef} type="time" step={SNAP_MINUTES * 60} required aria-label="置く時刻" value={placementTime} onChange={(event) => setPlacementTime(event.target.value)}
        style={{ marginLeft: 'auto', padding: '4px 8px', borderRadius: 7, border: '1px solid var(--blue-600)', background: 'var(--slate-900)', color: 'var(--slate-100)', fontSize: 'var(--font-control)' }}
      />
      <button type="submit" style={{ ...mainButtonStyle(), padding: '4px 12px' }}>この時刻に置く</button>
      <button type="button" onClick={clearPlacement} title="やめる（Esc）" style={dayButtonStyle}>やめる</button>
    </form>
  )

  const timeline = timelineOpen && (
    <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', [wide ? 'borderLeft' : 'borderTop']: '1px solid var(--slate-800)' }}>
      {placementForm}
      <div ref={scrollContainerRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--c-0b1220)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', gap: 12 }}>
          <div style={{ position: 'relative', height: TIMELINE_HEIGHT, borderRadius: 14, overflow: 'hidden' }}>
            {Array.from({ length: TIMELINE_END_HOUR - TIMELINE_START_HOUR + 1 }, (_, index) => {
              const hour = TIMELINE_START_HOUR + index
              return (
                <div
                  key={hour}
                  style={{
                    position: 'absolute',
                    top: index * HOUR_HEIGHT - 8,
                    left: 0,
                    right: 0,
                    textAlign: 'right',
                    fontSize: 'var(--font-caption)',
                    color: 'var(--text-subtle)'
                  }}
                >
                  {String(hour).padStart(2, '0')}:00
                </div>
              )
            })}
          </div>

          <div
            ref={timelineRef}
            role="group"
            tabIndex={-1}
            aria-label="予定の時間割"
            onMouseMove={(event) => {
              if (!placementDraft || interaction) return

              const minutes = getDropMinutes(event.clientY)
              const lane = getDropLane(event.clientX)
              if (minutes == null || lane == null) {
                setPlacementTarget(null)
                return
              }

              setPlacementTarget({ minutes, lane })
            }}
            onMouseLeave={() => {
              if (placementDraft) {
                setPlacementTarget(null)
              }
            }}
            onClick={(event) => {
              if (!placementDraft) return
              const target = event.target as HTMLElement
              if (target.closest('[data-plan-block="true"]')) return

              const minutes = getDropMinutes(event.clientY)
              const lane = getDropLane(event.clientX)
              if (minutes == null || lane == null) return

              void runAction(() => handlePlaceDraft(minutes, lane))
            }}
            onDragOver={(event) => {
              if (!draggedRef.current) return
              event.preventDefault()

              const scrollContainer = scrollContainerRef.current
              if (scrollContainer) {
                const rect = scrollContainer.getBoundingClientRect()
                if (event.clientY < rect.top + EDGE_SCROLL_THRESHOLD) {
                  scrollContainer.scrollTop -= EDGE_SCROLL_PIXELS
                } else if (event.clientY > rect.bottom - EDGE_SCROLL_THRESHOLD) {
                  scrollContainer.scrollTop += EDGE_SCROLL_PIXELS
                }
              }

              setDragOverMinutes(getDropMinutes(event.clientY))
              setDragOverLane(getDropLane(event.clientX))
              setDragPreview(draggedRef.current)
            }}
            onDragLeave={handleTimelineDragLeave}
            onDrop={(event) => void runAction(() => handleTimelineDrop(event))}
            // 文字の選択が残ると、次に予定をつかんだときに文字のドラッグが始まり、予定が動かない
            style={{ position: 'relative', height: TIMELINE_HEIGHT, cursor: placementDraft ? 'copy' : 'default', userSelect: 'none' }}
          >
            {Array.from({ length: TIMELINE_END_HOUR - TIMELINE_START_HOUR }, (_, index) => (
              <div
                key={TIMELINE_START_HOUR + index}
                style={{
                  position: 'absolute',
                  top: index * HOUR_HEIGHT,
                  left: 0,
                  right: 0,
                  height: HOUR_HEIGHT,
                  borderTop: '1px solid var(--gray-800)',
                  background: index % 2 === 0 ? 'var(--c-0b1220)' : 'var(--c-0d1525)'
                }}
              />
            ))}

            {Array.from({ length: (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 4 }, (_, index) => (
              <div
                key={`quarter-${index}`}
                style={{
                  position: 'absolute',
                  top: index * SNAP_MINUTES * PIXELS_PER_MINUTE,
                  left: 0,
                  right: 0,
                  borderTop: index % 4 === 0 ? 'none' : '1px dashed var(--c-132033)'
                }}
              />
            ))}

            {isToday && currentOffset >= 0 && currentOffset <= TIMELINE_TOTAL_MINUTES && (
              <div
                style={{
                  position: 'absolute',
                  top: currentOffset * PIXELS_PER_MINUTE,
                  left: 0,
                  right: 0,
                  borderTop: '2px solid var(--orange-500)',
                  zIndex: 3
                }}
              >
                {/* 印は時刻の列（左の余白）に出す。時間割の中に出すと、予定のタスク名や時刻を隠してしまう */}
                <span
                  title="現在時刻"
                  style={{
                    position: 'absolute',
                    top: '-0.7em',
                    // 時刻の列（幅72px＋間12px）の左端に置き、右寄せの「18:00」などの時刻と重ならないようにする
                    left: -84,
                    fontSize: 'var(--font-caption)',
                    lineHeight: 1.2,
                    whiteSpace: 'nowrap',
                    color: 'var(--orange-200)',
                    background: 'var(--orange-900)',
                    borderRadius: 999,
                    padding: '1px 6px'
                  }}
                >
                  今
                </span>
              </div>
            )}
            {dragOverMinutes != null && (
              <div
                style={{
                  position: 'absolute',
                  top: dragOverMinutes * PIXELS_PER_MINUTE,
                  left: 0,
                  right: 0,
                  borderTop: '2px dashed var(--blue-400)',
                  zIndex: 4
                }}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: -10,
                    left: 10,
                    fontSize: 'var(--font-caption)',
                    color: 'var(--blue-200)',
                    background: 'var(--blue-950)',
                    borderRadius: 999,
                    padding: '2px 8px'
                  }}
                >
                  {offsetToClock(dragOverMinutes)}
                </span>
              </div>
            )}

            {dragOverLane != null && (
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  ...getLaneLayout(dragOverLane),
                  background: 'color-mix(in srgb, var(--blue-400) 7.1%, transparent)',
                  borderLeft: '1px dashed color-mix(in srgb, var(--blue-400) 33.3%, transparent)',
                  borderRight: '1px dashed color-mix(in srgb, var(--blue-400) 33.3%, transparent)',
                  zIndex: 1
                }}
              />
            )}

            {activePreview && previewTarget && (
              (() => {
                const previewDuration = durationOf(activePreview)
                const previewHeight = previewDuration * PIXELS_PER_MINUTE
                const compactPreview = previewHeight < COMPACT_BLOCK_THRESHOLD

                return (
                  <div
                    style={{
                      position: 'absolute',
                      top: previewTarget.minutes * PIXELS_PER_MINUTE,
                      height: previewHeight,
                      minHeight: compactPreview ? 34 : 44,
                      ...getLaneLayout(previewTarget.lane),
                      background: 'color-mix(in srgb, var(--blue-600) 13.3%, transparent)',
                      border: '1px dashed var(--blue-400)',
                      borderRadius: 12,
                      boxSizing: 'border-box',
                      padding: compactPreview ? '7px 10px' : '10px 10px 8px',
                      color: 'var(--blue-100)',
                      zIndex: 4,
                      pointerEvents: 'none',
                      overflow: 'hidden'
                    }}
                  >
                    {compactPreview ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-caption)', fontWeight: 700 }}>
                        <span style={{ color: 'var(--blue-200)', whiteSpace: 'nowrap' }}>{offsetToClock(previewTarget.minutes)}</span>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activePreview.title}</span>
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-caption)', fontWeight: 700 }}>
                          <span>
                            {offsetToClock(previewTarget.minutes)} - {offsetToClock(Math.min(previewTarget.minutes + previewDuration, TIMELINE_TOTAL_MINUTES))}
                          </span>
                          <span style={{ fontWeight: 500, color: 'var(--blue-200)' }}>{formatMinutes(previewDuration)}</span>
                        </div>
                        <div style={{ marginTop: 6, fontSize: 'var(--font-note)', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {activePreview.title}
                        </div>
                      </>
                    )}
                  </div>
                )
              })()
            )}

            {timelineBlocks.map((item) => {
              const placement = columnMap.get(item.id) ?? { col: 0, cols: 1 }
              const categoryColor = item.category_color ?? 'var(--indigo-500)'
              const blockHeight = item.durationMinutes * PIXELS_PER_MINUTE
              // 時間割の高さは文字の大きさによらず同じなので、文字を大きくしているときは早めに詰める
              const compactBlock = blockHeight < COMPACT_BLOCK_THRESHOLD * textScale
              // 15分の予定など、2行を出せない低い枠は、時刻とタスク名を1行にする
              const lowBlock = blockHeight < LOW_BLOCK_THRESHOLD * textScale
              // 補足の行（カテゴリ・期限・長さ）は、時刻の行とタスク名の下に収まるときだけ出す
              const showBlockMeta = !compactBlock && blockHeight >= META_BLOCK_THRESHOLD * textScale

              return (
                <div
                  key={item.id}
                  className="hakobi-plan-block"
                  data-plan-block="true"
                  data-plan-block-id={item.id}
                  style={{
                    position: 'absolute',
                    top: item.startMinutes * PIXELS_PER_MINUTE,
                    ...getColumnLayout(placement),
                    height: blockHeight,
                    // 重なったときに下の枠の文字が透けないよう、時間割の地の色と混ぜる
                    background: `color-mix(in srgb, ${categoryColor} 12.5%, var(--c-0b1220))`,
                    border: `1px solid ${runningTodoId === item.todo_id ? 'var(--green-500)' : `color-mix(in srgb, ${categoryColor} 43.9%, transparent)`}`,
                    borderRadius: lowBlock ? 7 : 12,
                    boxSizing: 'border-box',
                    // 「⋯」のメニューを開いている間は、ブロックの外へはみ出して出す
                    overflow: openMenuItemId === item.id ? 'visible' : 'hidden',
                    zIndex: interaction?.itemId === item.id || openMenuItemId === item.id ? 5 : 2,
                    boxShadow: interaction?.itemId === item.id ? 'var(--shadow-overlay)' : 'none'
                  }}
                  onDoubleClick={(event) => { if (!(event.target as Element).closest('button, summary')) onSelectTodo(item.todo_id) }}
                >
                  <div
                    onPointerDown={(event) => {
                      if (event.button !== 0) return
                      beginInteraction('move', item, event)
                    }}
                    style={{
                      height: lowBlock ? '100%' : 'calc(100% - 10px)',
                      boxSizing: lowBlock ? 'border-box' : undefined,
                      padding: lowBlock ? '0 10px' : compactBlock ? '7px 10px 6px' : '10px 10px 8px',
                      display: 'flex',
                      flexDirection: lowBlock ? 'row' : 'column',
                      alignItems: lowBlock ? 'center' : undefined,
                      gap: lowBlock ? 8 : compactBlock ? 4 : 6,
                      cursor: 'grab',
                      userSelect: 'none'
                    }}
                  >
                    {/* 時刻とボタンの行は折り返さない（折り返すと、低いブロックでタスク名が押し出されて消える）。狭いときは時刻を省略する */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 0 }}>
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--blue-100)', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                        {offsetToClock(item.startMinutes)}{!lowBlock && ` - ${offsetToClock(item.endMinutes)}`}
                      </span>
                      {!compactBlock && item.status === 'done' && <span style={blockMarkStyle}>完了</span>}
                      {!compactBlock && runningTodoId === item.todo_id && <span style={blockMarkStyle}>計測中</span>}
                      {!compactBlock && <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button className="hakobi-plan-shift" onPointerDown={(event) => event.stopPropagation()} onClick={() => shiftBlock(item, -15)} style={miniActionBtn('var(--slate-800)', 'var(--slate-300)')} title="15分早める" aria-label={`「${item.title}」を15分早める`}>−15</button>
                        <button className="hakobi-plan-shift" onPointerDown={(event) => event.stopPropagation()} onClick={() => shiftBlock(item, 15)} style={miniActionBtn('var(--slate-800)', 'var(--slate-300)')} title="15分遅らせる" aria-label={`「${item.title}」を15分遅らせる`}>+15</button>
                        <details
                          className="hakobi-plan-block-menu"
                          onToggle={(event) => {
                            const open = event.currentTarget.open
                            setOpenMenuItemId((previous) => open ? item.id : previous === item.id ? null : previous)
                          }}
                          onPointerDown={(event) => event.stopPropagation()}
                          onKeyDown={(event) => {
                            if (event.key !== 'Escape') return
                            const details = event.currentTarget
                            if (!details.open) return
                            event.stopPropagation()
                            details.open = false
                            details.querySelector('summary')?.focus()
                          }}
                          style={{ position: 'relative' }}
                        >
                          <summary aria-label={`「${item.title}」のほかの操作`} title="ほかの操作" style={{ ...miniActionBtn('var(--slate-800)', 'var(--slate-300)'), listStyle: 'none' }}>⋯</summary>
                          <div
                            onClick={(event) => {
                              const details = event.currentTarget.parentElement as HTMLDetailsElement
                              if (!(event.target as Element).closest('button')) return
                              details.open = false
                              details.querySelector('summary')?.focus()
                            }}
                            style={{ position: 'absolute', right: 0, [item.startMinutes >= MENU_UP_MINUTES ? 'bottom' : 'top']: 'calc(100% + 4px)', zIndex: 20, display: 'flex', flexDirection: 'column', gap: 4, padding: 6, borderRadius: 10, background: 'var(--surface-overlay)', border: '1px solid var(--slate-700)', boxShadow: 'var(--shadow-overlay)' }}
                          >
                            <button className="hakobi-plan-shift-menu" onClick={() => shiftBlock(item, -15)} style={menuButtonStyle}>15分早める</button>
                            <button className="hakobi-plan-shift-menu" onClick={() => shiftBlock(item, 15)} style={menuButtonStyle}>15分遅らせる</button>
                            <button onClick={() => void runAction(() => onShiftFollowing(item.id, 15))} style={menuButtonStyle} aria-label={`「${item.title}」とこれ以降の予定を15分遅らせる`}>これ以降を15分遅らせる</button>
                            <button onClick={() => void runAction(() => duplicateBlock(item))} style={menuButtonStyle} aria-label={`「${item.title}」を複製して直後に置く`}>複製して直後に置く</button>
                            <button onClick={() => void runAction(() => unschedule(item))} style={menuButtonStyle} aria-label={`「${item.title}」の時刻を未定に戻す`}>時刻を未定に戻す</button>
                            <button onClick={() => void runAction(() => removeItemWithUndo(item))} style={menuButtonStyle} aria-label={`「${item.title}」を予定から外す（タスクは消えません）`} title="タスクは消えません">予定から外す</button>
                          </div>
                        </details>
                      </div>}
                    </div>

                    <button
                      onPointerDown={(event) => {
                        if (event.button === 0 && event.currentTarget.hasPointerCapture(event.pointerId) === false && event.isTrusted) {
                          event.currentTarget.setPointerCapture(event.pointerId)
                        }
                      }}
                      data-plan-block-title=""
                      data-open-task={item.todo_id}
                      // −15 などを続けて押したときに、動いてきた名前に当たっても開かない
                      onClick={(event) => { if (event.detail === 0 || (event.detail === 1 && !draggedBlock.current)) onSelectTodo(item.todo_id) }}
                      title={item.title}
                      style={{
                        flexShrink: lowBlock ? 1 : 0,
                        minWidth: 0,
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: 'var(--slate-50)',
                        cursor: 'grab', touchAction: 'none',
                        fontSize: 'var(--font-note)',
                        fontWeight: 700,
                        textAlign: 'left',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {compactBlock && item.status === 'done' && <span style={{ color: 'var(--green-300)' }}>完了 · </span>}
                      {item.status === 'on_hold' && <span style={{ color: 'var(--purple-300)' }}>保留中 · </span>}
                      {item.status === 'archived' && <span style={{ color: 'var(--slate-300)' }}>アーカイブ済み · </span>}
                      {item.title}
                    </button>

                    {showBlockMeta && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--slate-300)', minHeight: 0, overflow: 'hidden' }}>
                        {item.category_name && <span>{item.category_name}</span>}
                        {item.due_date && !isFinished(item) && <span>{dueLabel(item.due_date, date)}</span>}
                        <span>{formatMinutes(item.durationMinutes)}</span>
                      </div>
                    )}
                  </div>

                  <div
                    onPointerDown={(event) => {
                      if (event.button !== 0) return
                      event.stopPropagation()
                      beginInteraction('resize', item, event)
                    }}
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: lowBlock ? 6 : 10,
                      cursor: 'ns-resize',
                      background: `color-mix(in srgb, ${categoryColor} 33.3%, transparent)`
                    }}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <div
      ref={rootRef} aria-busy={actionPending} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}
      // Enter を押したままにしても、ボタンは1回だけ動かす（行が消えると次の行の同じボタンへフォーカスが移るので、次々と当たる）
      onKeyDown={(event) => { if (event.repeat && event.key === 'Enter' && !(event.target instanceof HTMLTextAreaElement)) event.preventDefault() }}
    >
      <ViewHeader
        name="今日の予定"
        end={(
          <>
            {/* 場所はいつも取っておく（出たときに段が2つになると、一覧が1行ぶん動いて押し間違える） */}
            <span role="status" className="hakobi-head-text" style={{ minWidth: '5em', textAlign: 'right' }}>{actionPending ? '更新中…' : ''}</span>
            <button type="button" className="hakobi-head-button" aria-expanded={timelineOpen} onClick={toggleTimeline}>{timelineOpen ? '時間割を閉じる' : '時間割を開く'}</button>
          </>
        )}
      >
        {viewSwitch}
        <span role="group" aria-label="表示する日" className="hakobi-head-segment">
          <button type="button" onClick={() => onDateChange(shiftDateKey(date, -1))} aria-label="前の日へ" title="前の日へ">◀</button>
          <button type="button" aria-pressed={isToday} onClick={() => onDateChange(today)} title="今日の予定を出します">今日</button>
          <button type="button" onClick={() => onDateChange(shiftDateKey(date, 1))} aria-label="次の日へ" title="次の日へ">▶</button>
        </span>
        <DateInput aria-label="予定の日付" className="hakobi-head-input" disabled={actionPending} value={date} onDateChange={onDateChange} />
        <span className="hakobi-head-text">（{'日月火水木金土'[parseDateOnly(date).getDay()]}）</span>
        {!loading && <span className="hakobi-head-text">予定 {planItems.length}件{plannedMinutes > 0 && `・${formatMinutes(plannedMinutes)}`}{actualTotal > 0 && <span className="hakobi-plan-actual" title="予定に入れたタスクを、この日に計測した時間の合計です">{plannedMinutes > 0 ? ' / ' : '・'}実際 {workDuration(actualTotal)}</span>}</span>}
        {!loading && room !== null && (
          <span
            className="hakobi-head-text"
            title={`${isToday ? `${workHours.to} まで` : '1日'}の ${formatMinutes(workLeft!)}（昼休みを除く）から、終わっていない予定の見積もり ${formatMinutes(load.minutes)}を引いた時間です。勤務時間は「設定」で変えられます`}
            style={room < 0 ? { color: 'var(--amber-300)', fontWeight: 700 } : undefined}
          >
            {room < 0 ? `${formatMinutes(-room)}あふれ` : room === 0 ? '空きなし' : `空き ${formatMinutes(room)}`}
          </span>
        )}
        {load.unestimated > 0 && <span className="hakobi-head-text" data-minor="">見積もりなし {load.unestimated}件</span>}
      </ViewHeader>
      {/* 今日は7日先まで、ほかの日はその日の分だけ */}
      <NearCompanyDays from={date} today={today} within={isToday ? undefined : 0} style={{ flexShrink: 0, padding: '7px 16px 6px' }} />
      {actionError && (
        <div role="alert" style={{ margin: '0 16px 8px', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--red-500)', background: 'var(--red-950)', color: 'var(--slate-100)', fontSize: 'var(--font-control)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ flex: 1 }}>予定を変えられませんでした。{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} style={dayButtonStyle}>閉じる</button>
        </div>
      )}
      {/* 右のパネルを開いて狭くなっても、一覧と時間割は同じ部品のまま上下に並べ替える（作り直すと、送った位置とフォーカスが消える） */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: wide ? 'row' : 'column' }}>
        <div style={{ flex: '1.25 1 0', minWidth: 0, minHeight: 0, overflowY: 'auto', padding: '8px 16px 32px' }}>
          <div style={{ maxWidth: 960 }}>
            {loading ? <p role="status" style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }}>予定を読み込んでいます…</p> : (
              <PlanAgenda
                key={date}
                {...source}
                date={date}
                today={today}
                planItems={agendaItems}
                agenda={agenda}
                actual={actual}
                failures={failures}
                answers={answers}
                onAnswer={setAnswering}
                reviews={reviews}
                onChangeReview={changeReview}
                placement={placementDraft}
                onPlace={startPlacement}
                onDrag={handleDrag}
                onAdd={(todo, estimate) => void runAction(() => addToDay(todo, estimate))}
                onCarryOver={() => void runAction(() => onCarryOver(agenda.leftovers.map(({ item }) => item)))}
                onTomorrow={(items) => void runAction(() => moveToTomorrow(items))}
                onRemove={(item) => void runAction(() => removeItemWithUndo(item))}
                onEstimate={(item, minutes) => void runAction(() => onUpdateItem(item.id, { estimated_minutes: minutes }))}
                onError={(message) => onShowToast(message, 'error')}
              />
            )}
          </div>
        </div>
        {timeline}
      </div>
      {answering && <Discussions userId={currentUserId ?? null} todo={answering} users={users} edges={edges.value ?? []} visible={todos} close={() => setAnswering(null)} />}
    </div>
  )
}

const dayButtonStyle: React.CSSProperties = { ...plainButtonStyle, padding: '4px 10px', fontSize: 'var(--font-note)' }
const blockMarkStyle: React.CSSProperties = { flexShrink: 0, whiteSpace: 'nowrap', fontSize: 'var(--font-caption)', color: 'var(--green-300)', background: 'var(--green-950)', borderRadius: 999, padding: '1px 6px' }
const menuButtonStyle: React.CSSProperties = { ...miniActionBtn('transparent', 'var(--slate-200)'), padding: '6px 10px', fontSize: 'var(--font-note)', textAlign: 'left' }
