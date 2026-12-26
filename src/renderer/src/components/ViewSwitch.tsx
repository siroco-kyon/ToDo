import '../styles/view-header.css'
import React, { useLayoutEffect, useRef } from 'react'
import { viewChoices, type CenterView, type ViewTab } from '../lib/viewTabs'

interface Props {
  tabs: ViewTab[]
  view: CenterView
  /** 切り替えの名前の横に出す件数（ToDoリストの今日の残りなど） */
  counts?: Partial<Record<CenterView, { count: number; label: string }>>
  onOpenView: (view: CenterView) => void
}

/** 押した画面。切り替えると画面ごと作り直されるので、次の ViewSwitch がフォーカスを引き継ぐために控える */
let pressedView: CenterView | null = null

/** 1つのタブの中にある画面の切り替え。画面の上の段の、いちばん左に置く */
export function ViewSwitch({ tabs, view, counts = {}, onOpenView }: Props): React.JSX.Element | null {
  const root = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const pressed = pressedView === view
    pressedView = null
    // 押したボタンが消えると、フォーカスは body か本文全体に移っている。ほかの部品にあるときは動かさない
    if (pressed && document.activeElement?.contains(root.current)) root.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
  }, [view])
  const choices = viewChoices(tabs, view)
  if (choices.length === 0) return null
  return (
    <span ref={root} role="group" aria-label="表示する画面" className="hakobi-view-switch">
      {choices.map((choice) => {
        const badge = counts[choice.view]
        return (
          <button
            key={choice.view}
            type="button"
            aria-pressed={choice.view === view}
            aria-label={badge && badge.count > 0 ? `${choice.label}（${badge.label} ${badge.count}件）` : undefined}
            title={badge && badge.count > 0 ? `${badge.label} ${badge.count}件` : undefined}
            onClick={() => { pressedView = choice.view; onOpenView(choice.view) }}
          >
            {choice.label}
            {badge && badge.count > 0 && <span aria-hidden="true" className="hakobi-switch-count">{badge.count > 99 ? '99+' : badge.count}</span>}
          </button>
        )
      })}
    </span>
  )
}
