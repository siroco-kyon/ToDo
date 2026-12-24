import React from 'react'
import type { TodoStatus } from '../types'

const STATE: Record<TodoStatus, { label: string; color: string }> = {
  not_started: { label: '未着手', color: 'var(--text-subtle)' },
  active: { label: '進行中', color: 'var(--indigo-300)' },
  on_hold: { label: '保留中', color: 'var(--purple-300)' },
  done: { label: '完了', color: 'var(--emerald-400)' },
  archived: { label: 'アーカイブ', color: 'var(--text-subtle)' }
}
const RING = 5.6
const PIE = 1.9

/** 状態の色。ToDoリストは進捗を使わないので、未着手と進行中を分けずに同じ色にする */
export function taskStateColor(status: TodoStatus, list = false): string {
  return (STATE[list && status === 'not_started' ? 'active' : status] ?? STATE.active).color
}

interface Props {
  status: TodoStatus
  /** 進捗率（0〜100）。丸の塗りの大きさになる */
  progress?: number
  /** ToDoリスト（丸ではなく、チェックリストの形で出す） */
  list?: boolean
  /** 隣に同じ意味の文字があるとき（凡例など）。読み上げとヒントを付けない */
  decorative?: boolean
  className?: string
}

/**
 * タスクの種類と状態を表す小さいアイコン。丸＝タスク（塗りは進捗）、チェックリストの形＝ToDoリスト。
 * 「‖」は保留中、「✓」は完了で、ToDoリストは丸の代わりに四角で囲む。色だけでなく形でも見分けられるようにしている
 */
export function TaskStateIcon({ status, progress = 0, list = false, decorative = false, className }: Props): React.JSX.Element {
  const state = STATE[status] ?? STATE.active
  // 100% のまま進行中へ戻したタスクもあるので、完了でなければ 100% も塗りと数字で出す
  const shown = status === 'done' || status === 'archived' ? 0 : progress
  const label = list
    ? `ToDoリスト${status === 'active' || status === 'not_started' ? '' : `（${state.label}）`}`
    : `タスク（${state.label}${shown > 0 ? ` ${shown}%` : ''}）`
  const length = 2 * Math.PI * PIE
  return (
    <span
      className={className}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label, title: label })}
      style={{ display: 'inline-flex', flexShrink: 0, color: taskStateColor(status, list) }}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: '1rem', height: '1rem', display: 'block' }}>
        {list && (status === 'active' || status === 'not_started') ? (
          <path d="M2 4.5l1.5 1.5 2.7-3M2 11l1.5 1.5 2.7-3M9 4.5h5M9 11h5" />
        ) : status === 'done' ? (
          <>
            {list ? <rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" stroke="none" />
              : <circle cx="8" cy="8" r={RING + 0.6} fill="currentColor" stroke="none" />}
            <path d="M5.2 8.2l1.9 1.9 3.7-4" stroke="var(--slate-900)" strokeWidth="1.7" />
          </>
        ) : (
          <>
            {list ? <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" /> : <circle cx="8" cy="8" r={RING} />}
            {status === 'on_hold' ? <path d="M6.5 5.8v4.4M9.5 5.8v4.4" />
              : status === 'archived' ? <path d="M5.7 8h4.6" />
                : shown > 0 ? <circle cx="8" cy="8" r={PIE} strokeWidth={PIE * 2} strokeLinecap="butt" strokeDasharray={`${(shown / 100) * length} ${length}`} transform="rotate(-90 8 8)" />
                  // 進行中で 0% のときは真ん中に点を置き、未着手の丸と形で見分ける
                  : status === 'active' && <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />}
          </>
        )}
      </svg>
    </span>
  )
}
