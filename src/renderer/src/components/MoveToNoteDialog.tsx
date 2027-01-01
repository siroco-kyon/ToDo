import React, { useEffect, useRef, useState } from 'react'
import type { Todo } from '../types'
import type { ProgressTarget } from '../lib/progressTargets'
import { DependencyPicker } from './DependencyPicker'
import { FlowPanel } from './FlowPanel'
import { ProgressTargetChips } from './ProgressTargetChips'
import './flow.css'
import './post-composer.css'

/** つぶやきを、どのタスクの進捗ログにするかを選ぶ小窓 */
export function MoveToNoteDialog({ body, targets, options, team, onMove, onClose }: {
  body: string
  targets: ProgressTarget[]
  options: Todo[]
  team: boolean
  /** 移せたら true（小窓を閉じる）。移せなかったときは、選んだまま残す */
  onMove: (todo: Todo) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const [todoId, setTodoId] = useState('')
  const [moving, setMoving] = useState(false)
  const choices = useRef<HTMLDivElement>(null)
  useEffect(() => { choices.current?.querySelector('button')?.focus({ preventScroll: true }) }, [])
  const todo = options.find((item) => item.id === todoId)
  const move = async (): Promise<void> => {
    if (!todo || moving) return
    setMoving(true)
    if (await onMove(todo)) onClose()
    else setMoving(false)
  }

  return (
    <FlowPanel title="つぶやきを進捗ログに移す" close={onClose}>
      <blockquote className="move-post-body">{body}</blockquote>
      <p className="move-post-text">どのタスクの進捗ログにしますか？</p>
      <div ref={choices}>
        <ProgressTargetChips targets={targets} value={todoId} disabled={moving} onPick={setTodoId} />
        <DependencyPicker
          label="移す先のタスク"
          placeholder={options.length === 0 ? 'タスクがありません' : 'タスクを選ぶ・検索する'}
          tasks={options} value={todoId} onChange={setTodoId}
          clearable={false} oldDoneOnSearch disabled={moving || options.length === 0}
        />
      </div>
      <p className="move-post-text">
        日時・返信・リアクションはそのまま移ります。
        {team && todo?.personal_owner_id
          ? <strong>「自分だけ」のタスクなので、ほかの人には見えなくなります。</strong>
          : '報告にも入ります。'}
      </p>
      <div className="move-post-actions">
        <button type="button" disabled={moving} onClick={onClose}>やめる</button>
        <button type="button" className="primary" disabled={!todo || moving} onClick={() => void move()}>{moving ? '移しています…' : '進捗ログに移す'}</button>
      </div>
    </FlowPanel>
  )
}
