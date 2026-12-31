import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { MentionRange } from '../lib/mentionText'

/** 文字のあるときだけ、背面を入力欄の高さ・スクロールバーの幅・表示位置に合わせる。 */
export function useMentionLayer(input: RefObject<HTMLTextAreaElement>, ranges: MentionRange[], visible: boolean) {
  const layer = useRef<HTMLSpanElement>(null)
  const syncScroll = (): void => {
    if (layer.current && input.current) {
      layer.current.scrollTop = input.current.scrollTop
      layer.current.scrollLeft = input.current.scrollLeft
    }
  }
  useLayoutEffect(() => {
    const field = input.current
    const mirror = layer.current
    if (!visible || !field || !mirror) return
    const syncSize = (): void => {
      const css = getComputedStyle(field)
      const gutter = Math.max(0, field.offsetWidth - field.clientWidth - 2 * field.clientLeft)
      mirror.style.height = css.height
      mirror.style.paddingRight = `calc(${css.paddingRight} + ${gutter}px)`
      syncScroll()
    }
    syncSize()
    const observer = new ResizeObserver(syncSize)
    observer.observe(field)
    return () => observer.disconnect()
  }, [input, visible])
  useLayoutEffect(syncScroll, [ranges])

  // 折り返した名前は行ごとに判定。文字の選択を奪わず、名前の上だけで操作する。
  const rangeAt = (x: number, y: number): MentionRange | undefined => {
    const marks = layer.current?.querySelectorAll('mark')
    if (!marks) return
    return ranges.find((_, index) => Array.from(marks[index].getClientRects()).some(rect =>
      x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom))
  }
  return { layer, syncScroll, rangeAt }
}
