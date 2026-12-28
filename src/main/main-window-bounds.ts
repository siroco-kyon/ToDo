import type { BrowserWindow } from 'electron'

export interface WindowBounds { x: number; y: number; width: number; height: number }
/** メイン画面の大きさ・位置（最大化していないときの値）と、最大化していたか。単位は拡大率をかける前（DIP） */
export interface MainWindowState extends WindowBounds { maximized: boolean }
export interface MainWindowDefaults { width: number; height: number; minWidth: number; minHeight: number }

const SAVE_DELAY_MS = 400
const LIMIT = 100000
/** Windows の窓は、見えない枠のぶん（7px ほど）画面の端からはみ出して置かれる。画面の半分に寄せた窓をずらさない */
const FRAME = 8

export function normalizeMainWindow(value: unknown): MainWindowState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { x, y, width, height, maximized } = value as Partial<MainWindowState>
  const numbers = [x, y, width, height]
  if (!numbers.every((number) => typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= LIMIT)) return undefined
  const [left, top, wide, tall] = (numbers as number[]).map(Math.round)
  if (wide <= 0 || tall <= 0) return undefined
  return { x: left, y: top, width: wide, height: tall, maximized: maximized === true }
}

/** 覚えた大きさと位置を、いまある画面の作業領域に収める。覚えていなければ既定の大きさで中央に出す */
export function mainWindowPlacement(saved: MainWindowState | undefined, area: WindowBounds, defaults: MainWindowDefaults): MainWindowDefaults & WindowBounds {
  const minWidth = Math.min(defaults.minWidth, area.width)
  const minHeight = Math.min(defaults.minHeight, area.height)
  const fit = (value: number, minimum: number, maximum: number): number => Math.round(Math.max(minimum, Math.min(value, maximum)))
  if (!saved) {
    const width = Math.min(defaults.width, area.width)
    const height = Math.min(defaults.height, area.height)
    return { width, height, minWidth, minHeight, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2) }
  }
  const width = fit(saved.width, minWidth, area.width + FRAME * 2)
  const height = fit(saved.height, minHeight, area.height + FRAME)
  return {
    width, height, minWidth, minHeight,
    x: fit(saved.x, area.x - FRAME, area.x + area.width + FRAME - width),
    y: fit(saved.y, area.y, area.y + area.height + FRAME - height)
  }
}

const sameBounds = (a: WindowBounds, b: WindowBounds): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * 作った窓を覚えた場所に合わせ、動かされたら覚え直す。
 * 拡大率の違う画面へ作ると大きさがずれることがあるので、作ったあとにもう一度合わせる。
 * 返す関数は、最大化していたら最大化して画面を出す。
 */
export function rememberMainWindow(window: BrowserWindow, placement: WindowBounds, saved: MainWindowState | undefined, save: (state: MainWindowState) => void): () => void {
  const target = { x: placement.x, y: placement.y, width: placement.width, height: placement.height }
  for (let attempt = 0; attempt < 2 && !sameBounds(window.getBounds(), target); attempt++) window.setBounds(target)
  // 端数の丸めだけの違いは覚え直さない（起動のたびに少しずつ大きさが変わるのを防ぐ）
  const restored = window.getBounds()
  const initial: MainWindowState = saved ?? { ...target, maximized: false }
  let current = initial
  let maximizeOnShow = saved?.maximized === true
  let timeout: NodeJS.Timeout | null = null

  const capture = (): void => {
    if (timeout) clearTimeout(timeout)
    timeout = null
    // 隠れている・最小化しているあいだの値は使わず、その前に覚えた値を残す
    if (window.isDestroyed() || !window.isVisible() || window.isMinimized() || maximizeOnShow) return
    const maximized = window.isMaximized()
    const bounds = maximized || window.isFullScreen() ? window.getNormalBounds() : window.getBounds()
    const next = normalizeMainWindow({ ...(sameBounds(bounds, restored) ? initial : bounds), maximized: window.isFullScreen() ? current.maximized : maximized })
    if (!next || (sameBounds(next, current) && next.maximized === current.maximized)) return
    current = next
    save(next)
  }
  // 最大化の途中の大きさを拾わないように、落ち着いてから読む
  const queue = (): void => {
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(capture, SAVE_DELAY_MS)
  }
  window.on('resize', queue)
  window.on('move', queue)
  window.on('maximize', queue)
  window.on('unmaximize', queue)
  window.on('close', capture)
  window.on('closed', () => { if (timeout) clearTimeout(timeout) })
  const maximize = (): void => {
    if (!maximizeOnShow) return
    maximizeOnShow = false
    window.maximize()
  }
  // トレイで待っていたときのように、返す関数を通らずに出した場合
  window.on('show', maximize)
  return () => { maximize(); window.show() }
}
