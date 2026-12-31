import React, { useLayoutEffect, useRef } from 'react'
import type { SubTask, Todo } from '../types'
import { canReviewHold } from '../lib/holdReview'
import { moveBetweenRows } from './AssigneeFilterPicker'
import { HeaderPopover } from './HeaderPopover'
import { LineIcon } from './LineIcon'
import { useStepButton, type useSteps } from './WorkSteps'

interface Props {
  todo: Todo
  viewer?: string | null
  store: ReturnType<typeof useSteps>
  childrenList: SubTask[]
  /** 文字倍率と並べ替えのつかみを除いた、名前の列に使える幅 */
  width: number
  tabIndex: number
  addingDisabled: boolean
  reviewing: boolean
  onAdd: () => void
  onToggleHold: () => void
  onReview: () => void
}

export function focusGanttTitle(id: string): void {
  document.querySelector<HTMLElement>(`[data-gantt-todo-id="${CSS.escape(id)}"] [data-gantt-row-title]`)?.focus({ preventScroll: true })
}

export function GanttRowActions({ todo, viewer, store, childrenList, width, tabIndex, addingDisabled, reviewing, onAdd, onToggleHold, onReview }: Props): React.JSX.Element | null {
  const steps = useStepButton({ todo, viewer, store, childrenList, compact: true, tabIndex })
  // 小窓の表示中に列幅が変わると、開いたボタンが「…」と入れ替わってブラウザがフォーカスを戻せない。
  const dialogOpen = reviewing || Boolean(steps?.panel)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    if (wasOpen.current && !dialogOpen) {
      const active = document.activeElement
      if (!active || active === document.body || active.id === 'hakobi-main') focusGanttTitle(todo.id)
    }
    wasOpen.current = dialogOpen
  }, [dialogOpen, todo.id])
  if (todo.personal_owner_id && todo.personal_owner_id !== viewer) return null

  const held = todo.status === 'on_hold'
  const canHold = !held && todo.status !== 'done' && todo.status !== 'archived'
  const review = canReviewHold(todo, viewer)
  const addLabel = todo.list_mode ? '項目を追加' : 'サブタスクを追加'
  const reviewIcon = (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="2" y="3" width="12" height="11" rx="2" /><path d="M2 7H14M5 1V5M11 1V5M6 10L8 12L11 9" />
    </svg>
  )

  // 従来の標準幅（220px）以上では1クリックのまま。狭いときは追加などをまとめ、再開は常に右端に残す。
  const compact = width < 220
  const progress = steps?.progress
  return (
    <>
      {compact ? (
        <HeaderPopover
          bare width={15} tabIndex={tabIndex} buttonClassName="gantt-ghost gantt-row-more"
          name={`「${todo.title}」の操作`}
          title={progress ? `タスクの操作（チェックリスト ${progress}）` : 'タスクの操作'}
          label={<>{progress && width >= (held ? 174 : 148) && <span>{progress}</span>}<LineIcon name="more" /></>}
        >
          {(close, trigger) => {
            // 追加欄・小窓を閉じたとき、消えるメニュー項目ではなく「…」へ戻す。
            const run = (action: () => void): void => {
              close()
              trigger?.focus({ preventScroll: true })
              action()
            }
            return (
              <div onKeyDown={moveBetweenRows}>
                <div className="hakobi-pick-row">
                  <button type="button" data-pick="" disabled={addingDisabled} onClick={() => run(onAdd)}>
                    <LineIcon name="plus" />{addLabel}
                  </button>
                </div>
                {steps && (
                  <div className="hakobi-pick-row">
                    <button type="button" data-pick="" onClick={() => run(steps.show)}>
                      <LineIcon name="check" />チェックリスト {progress}
                    </button>
                  </div>
                )}
                {review && (
                  <div className="hakobi-pick-row">
                    <button type="button" data-pick="" onClick={() => run(onReview)}>{reviewIcon}再確認日を設定</button>
                  </div>
                )}
                {canHold && (
                  <div className="hakobi-pick-row">
                    <button type="button" data-pick="" onClick={() => run(onToggleHold)}><LineIcon name="pause" />保留する</button>
                  </div>
                )}
              </div>
            )
          }}
        </HeaderPopover>
      ) : (
        <>
          {steps?.button}
          {canHold && (
            <button type="button" className="gantt-ghost tarbo-gantt-row-tool" tabIndex={tabIndex} onClick={onToggleHold}
              title="タスクを保留する" aria-label={`「${todo.title}」を保留する`}><LineIcon name="pause" /></button>
          )}
          {review && (
            <button type="button" className="gantt-ghost tarbo-gantt-row-tool" tabIndex={tabIndex} onClick={onReview}
              title="再確認日を設定" aria-label={`「${todo.title}」の再確認日を設定`} style={{ color: 'var(--purple-300)' }}>
              {reviewIcon}
            </button>
          )}
          <button type="button" className="gantt-ghost tarbo-gantt-row-tool" tabIndex={tabIndex}
            disabled={addingDisabled} onClick={(event) => { event.stopPropagation(); onAdd() }}
            title={addLabel} aria-label={`「${todo.title}」に${addLabel}`}><LineIcon name="plus" /></button>
        </>
      )}
      {held && (
        <button type="button" className="gantt-ghost" tabIndex={tabIndex} onClick={onToggleHold}
          title="保留中です。押すと進行中に戻します" aria-label={`「${todo.title}」を進行中に戻す`}
          style={{ color: 'var(--purple-300)' }}><LineIcon name="play" /></button>
      )}
      {steps?.panel}
    </>
  )
}
