import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'

/** 文や日付を書く欄 */
const FIELDS = 'textarea, input:not([type="checkbox"], [type="radio"], [type="range"])'

export interface WritingHold<T> {
  /** 書き始めたときの中身 */
  item: T
  /** 書き始めたときに、上に並んでいたものと下に並んでいたもの */
  above: ReadonlySet<string>
  below: ReadonlySet<string>
}

/**
 * 文を書いている途中のカードを覚える。ほかの人の変更や日付の切り替わりで、カードが絞り込みから外れたり別のまとまりへ移ったりすると、
 * 書いている欄が作り直されて、続けて打った文字が入らない。フォーカスがカードの外へ移るまでは、覚えた中身で出す所を決める。
 * カードの外枠に attribute="ID" を付け、並べている一覧を毎回 listedRef に入れる
 */
export function useWritingHold<T extends { id: string }>(attribute: string): [WritingHold<T> | null, MutableRefObject<readonly T[]>] {
  const listedRef = useRef<readonly T[]>([])
  const pressedRef = useRef(false)
  const [held, setHeld] = useState<WritingHold<T> | null>(null)
  const idOf = useCallback((element: Element | null): string | null => element?.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null, [attribute])
  const release = useCallback((): void => {
    // 押している途中に並べ直すと、押した所が動いてクリックが届かない。離してから解く
    if (!pressedRef.current) setHeld((current) => current && idOf(document.activeElement) !== current.item.id ? null : current)
  }, [idOf])

  useEffect(() => {
    const releaseLater = (): void => { window.setTimeout(release) }
    const onFocusIn = ({ target }: FocusEvent): void => {
      const id = target instanceof Element && target.matches(FIELDS) ? idOf(target) : null
      if (id == null) return releaseLater()
      const listed = listedRef.current
      const index = listed.findIndex((item) => item.id === id)
      if (index >= 0) setHeld((current) => current?.item.id === id ? current : {
        item: listed[index],
        above: new Set(listed.slice(0, index).map((item) => item.id)),
        below: new Set(listed.slice(index + 1).map((item) => item.id))
      })
    }
    const onPress = (): void => { pressedRef.current = true }
    const onLift = (): void => { pressedRef.current = false; releaseLater() }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', releaseLater)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('pointerup', onLift, true)
    window.addEventListener('pointercancel', onLift, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', releaseLater)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('pointerup', onLift, true)
      window.removeEventListener('pointercancel', onLift, true)
    }
  }, [idOf, release])
  // 欄ごと消えたとき（「隠す」を押したなど）は、フォーカスが外れた知らせが届かない
  useEffect(() => { if (held && idOf(document.activeElement) !== held.item.id) release() })

  return [held, listedRef]
}

/**
 * 書いている途中のものを、書き始めたときの位置に留めた一覧。current はいまの中身（消されていれば、書き始めたときの中身を出す）。
 * 上にあったものは上、下にあったものは下に、いちばん多く残る所へ置く（すぐ上の1件だけを目印にすると、それが先頭へ動いたときに一緒に動く）
 */
export function pinHeld<T extends { id: string }>(listed: T[], held: WritingHold<T> | null, current: T | undefined): T[] {
  if (!held) return listed
  const rest = listed.filter((item) => item.id !== held.item.id)
  let at = 0
  let kept = 0
  let best = 0
  rest.forEach(({ id }, index) => {
    kept += held.above.has(id) ? 1 : held.below.has(id) ? -1 : 0
    if (kept > best) { best = kept; at = index + 1 }
  })
  return [...rest.slice(0, at), current ?? held.item, ...rest.slice(at)]
}
