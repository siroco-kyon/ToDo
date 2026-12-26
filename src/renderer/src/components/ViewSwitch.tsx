import '../styles/view-header.css'
import React from 'react'
import { viewChoices, type CenterView, type ViewTab } from '../lib/viewTabs'

interface Props {
  tabs: ViewTab[]
  view: CenterView
  /** 切り替えの名前の横に出す件数（ToDoリストの今日の残りなど） */
  counts?: Partial<Record<CenterView, { count: number; label: string }>>
  onOpenView: (view: CenterView) => void
}

/** 1つのタブの中にある画面の切り替え。画面の上の段の、いちばん左に置く */
export function ViewSwitch({ tabs, view, counts = {}, onOpenView }: Props): React.JSX.Element | null {
  const choices = viewChoices(tabs, view)
  if (choices.length === 0) return null
  return (
    <span role="group" aria-label="表示する画面" className="hakobi-view-switch">
      {choices.map((choice) => {
        const badge = counts[choice.view]
        return (
          <button
            key={choice.view}
            type="button"
            aria-pressed={choice.view === view}
            aria-label={badge && badge.count > 0 ? `${choice.label}（${badge.label} ${badge.count}件）` : undefined}
            title={badge && badge.count > 0 ? `${badge.label} ${badge.count}件` : undefined}
            onClick={() => onOpenView(choice.view)}
          >
            {choice.label}
            {badge && badge.count > 0 && <span aria-hidden="true" className="hakobi-switch-count">{badge.count > 99 ? '99+' : badge.count}</span>}
          </button>
        )
      })}
    </span>
  )
}
