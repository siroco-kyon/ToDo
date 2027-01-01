import React from 'react'
import type { ProgressTarget } from '../lib/progressTargets'
import { taskOptionLabel } from '../lib/taskLabel'

/** 1回押すだけで選べる、候補のタスク（投稿欄と、つぶやきを移す小窓で共通） */
export function ProgressTargetChips({ targets, value, disabled, onPick }: {
  targets: ProgressTarget[]
  value: string
  disabled?: boolean
  onPick: (todoId: string) => void
}): React.JSX.Element | null {
  if (targets.length === 0) return null
  return (
    <div role="group" aria-label="候補のタスク" className="hakobi-filter-chips progress-targets">
      {targets.map(({ todo, reason }) => (
        <button
          key={todo.id} type="button" aria-pressed={value === todo.id} disabled={disabled}
          title={`${reason}：${taskOptionLabel(todo)}`}
          onClick={() => onPick(todo.id)}
        >
          <small data-running={reason === '計測中' || undefined}>{reason}</small><span>{todo.title}</span>
        </button>
      ))}
    </div>
  )
}
