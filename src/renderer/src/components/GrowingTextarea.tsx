import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { scrollParentOf } from '../lib/reorder'

interface Props extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows' | 'value'> {
  value: string
  minRows?: number
  /** これを超えたら、欄の中で送る */
  maxRows?: number
}

/**
 * 高さが中身に合う入力欄。端をドラッグして変えた高さは、そのまま残す。
 * CSS の field-sizing はデスクトップ版の Chromium にまだないので、測って決める
 */
export function GrowingTextarea({ value, minRows = 2, maxRows = 8, style, ...rest }: Props): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const fitted = useRef('')
  const fit = useCallback((): void => {
    const box = ref.current
    if (!box || !box.clientWidth || box.style.height !== fitted.current) return
    // 測るあいだだけ低くなるので、詳細の送り位置がずれないように戻す
    const scroller = scrollParentOf(box)
    const top = scroller?.scrollTop ?? 0
    const inside = box.scrollTop
    box.style.height = '0'
    const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(box)
    const padding = parseFloat(paddingTop) + parseFloat(paddingBottom)
    const rows = Math.min(maxRows, Math.max(minRows, (box.scrollHeight - padding) / parseFloat(lineHeight)))
    // 外からの style の box-sizing は border-box
    box.style.height = `${Math.ceil(rows * parseFloat(lineHeight) + padding) + 2}px`
    fitted.current = box.style.height
    box.scrollTop = inside
    if (scroller) scroller.scrollTop = top
  }, [maxRows, minRows])
  useLayoutEffect(fit, [fit, value])
  // 幅が変わると折り返しが変わる
  useEffect(() => {
    const box = ref.current
    if (!box) return undefined
    let width = box.clientWidth
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return
      width = box.clientWidth
      fit()
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [fit])
  return <textarea ref={ref} value={value} rows={minRows} {...rest} style={{ lineHeight: 1.6, resize: 'vertical', ...style }} />
}
