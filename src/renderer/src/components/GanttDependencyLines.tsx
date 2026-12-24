import React, { useEffect, useMemo, useState } from 'react'

export interface DependencyPath {
  id: string
  path: string
  predecessorId: string
  successorId: string
}

interface Props {
  paths: DependencyPath[]
  /** キーボードで選んだ行、または詳細を開いているタスク */
  selectedTodoId: string | null
  /** マウスが乗った行を調べる範囲（行には data-gantt-todo-id が付いている） */
  canvasRef: React.RefObject<HTMLDivElement>
  previewPath: string | null
  previewConnected: boolean
  left: number
  width: number
  height: number
}

/**
 * 依存関係の線。ふだんは細い灰色で、マウスを乗せた行か選んでいるタスクにつながる線だけを目立たせる。
 * マウスを乗せた行はこの部品の中だけで持つ（ガントの全行を描き直さないため）。
 */
export const GanttDependencyLines = React.memo(function GanttDependencyLines({
  paths, selectedTodoId, canvasRef, previewPath, previewConnected, left, width, height
}: Props): React.ReactElement | null {
  const [hoveredTodoId, setHoveredTodoId] = useState<string | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const handleOver = (event: PointerEvent): void => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-gantt-todo-id]') : null
      setHoveredTodoId(row?.dataset.ganttTodoId ?? null)
    }
    const handleLeave = (): void => setHoveredTodoId(null)
    canvas.addEventListener('pointerover', handleOver)
    canvas.addEventListener('pointerleave', handleLeave)
    return () => {
      canvas.removeEventListener('pointerover', handleOver)
      canvas.removeEventListener('pointerleave', handleLeave)
    }
  }, [canvasRef])

  const { related, others } = useMemo(() => {
    const touches = (path: DependencyPath, id: string | null): boolean => id !== null && (path.predecessorId === id || path.successorId === id)
    // 依存関係のない行にマウスを乗せただけでは、選んでいるタスクの線を消さない
    const target = paths.some((path) => touches(path, hoveredTodoId)) ? hoveredTodoId : selectedTodoId
    return {
      related: paths.filter((path) => touches(path, target)),
      others: paths.filter((path) => !touches(path, target))
    }
  }, [hoveredTodoId, paths, selectedTodoId])

  if (paths.length === 0 && !previewPath) return null

  return (
    <svg
      width={width}
      height={height}
      style={{ position: 'absolute', top: 0, left, overflow: 'visible', pointerEvents: 'none', zIndex: 1 }}
      aria-hidden="true"
    >
      <defs>
        {/* 線の太さで矢じりの大きさが変わらないように、大きさは px で決める */}
        {([['ganttDependencyArrow', 'var(--gantt-dependency)'], ['ganttDependencyRelatedArrow', 'var(--gantt-dependency-related)'], ['ganttDependencyPreviewArrow', 'var(--sky-400)']] as const).map(([id, color]) => (
          <marker key={id} id={id} markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" style={{ fill: color }} />
          </marker>
        ))}
      </defs>
      {/* 目立たせる線を後から描いて、ほかの線の上に出す。SVG の属性では var() が効かないので、色は style で渡す */}
      {others.map((dependency) => (
        <path
          key={dependency.id}
          d={dependency.path}
          fill="none"
          style={{ stroke: 'var(--gantt-dependency)' }}
          strokeWidth={1}
          strokeLinejoin="round"
          markerEnd="url(#ganttDependencyArrow)"
        />
      ))}
      {related.map((dependency) => (
        <path
          key={dependency.id}
          data-dependency-related=""
          d={dependency.path}
          fill="none"
          style={{ stroke: 'var(--gantt-dependency-related)' }}
          strokeWidth={2}
          strokeLinejoin="round"
          markerEnd="url(#ganttDependencyRelatedArrow)"
        />
      ))}
      {previewPath && (
        <path
          d={previewPath}
          fill="none"
          style={{ stroke: previewConnected ? 'var(--sky-400)' : 'var(--slate-400)' }}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="7 5"
          markerEnd="url(#ganttDependencyPreviewArrow)"
          opacity={0.96}
        />
      )}
    </svg>
  )
})
