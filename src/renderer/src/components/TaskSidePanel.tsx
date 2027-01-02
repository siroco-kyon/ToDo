import React, { useEffect, useRef } from 'react'
import { plainButtonStyle } from '../lib/buttonStyles'
import type { TaskPosition } from '../lib/taskSequence'
import { LineIcon, type LineIconName } from './LineIcon'

interface Props {
  width: number
  /** 開いたときに並んでいた中の何件目か。並びがないときは null */
  position: TaskPosition | null
  onMove: (step: 'previous' | 'next') => void
  onOpenFull: () => void
  onClose: () => void
  children: React.ReactNode
}

/** 今の画面を見たまま、右側でタスクの詳細を開くパネル */
export function TaskSidePanel({ width, position, onMove, onOpenFull, onClose, children }: Props): React.JSX.Element {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Esc で閉じる。詳細の中だけでなく、押したボタンやカードにフォーカスがあるときも使える
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      // 入力欄の Esc・編集中の Esc は、そちらが先に使う
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !(event.target instanceof HTMLElement)) return
      if (!event.target.closest('#hakobi-side-panel, [data-open-task], [data-open-card], [data-task-link]')) return
      if (event.target.closest('input, textarea, select, [role="menu"], [role="dialog"], [role="alertdialog"]')) return
      event.preventDefault()
      onCloseRef.current()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [])
  return (
    <aside
      id="hakobi-side-panel" data-focus-region tabIndex={-1} aria-label="タスクの詳細"
      style={{ width, flexShrink: 0, borderLeft: '1px solid var(--slate-800)', background: 'var(--c-0b1220)', overflow: 'hidden', display: 'flex', flexDirection: 'column', outline: 'none' }}
    >
      <div style={{ padding: '8px 12px 8px 20px', borderBottom: '1px solid var(--slate-800)', display: 'flex', alignItems: 'center', gap: 6 }}>
        {position && (
          <>
            <IconButton name="up" label="前のタスク" disabled={!position.previous} onClick={() => onMove('previous')} />
            <IconButton name="down" label="次のタスク" disabled={!position.next} onClick={() => onMove('next')} />
            <span aria-live="polite" title={`開いたときに並んでいた${position.total}件のうちの${position.index}件目`} style={{ marginLeft: 4, fontSize: 'var(--font-note)', color: 'var(--slate-400)', fontVariantNumeric: 'tabular-nums' }}>
              {position.index} / {position.total}
            </span>
          </>
        )}
        <span style={{ flex: 1 }} />
        <IconButton name="expand" label="全画面で開く" onClick={onOpenFull} />
        <IconButton name="close" label="詳細を閉じる" hint="詳細を閉じる（Esc）" onClick={onClose} />
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</div>
    </aside>
  )
}

/** 押せないときも aria-disabled にして、続けて押している途中でフォーカスが外れないようにする */
function IconButton({ name, label, hint = label, disabled = false, onClick }: {
  name: LineIconName
  label: string
  hint?: string
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button" aria-label={label} title={hint} aria-disabled={disabled || undefined} onClick={onClick}
      style={{ ...plainButtonStyle, padding: 6, ...(disabled ? { color: 'var(--slate-600)', borderColor: 'var(--slate-800)' } : {}) }}
    >
      <LineIcon name={name} />
    </button>
  )
}
