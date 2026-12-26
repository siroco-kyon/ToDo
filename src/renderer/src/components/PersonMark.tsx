import React from 'react'
import { inkOnData } from '../lib/theme'

/** 担当の頭文字。見つからないときは「?」 */
export function personInitial(name: string | null | undefined): string {
  return name?.trim().slice(0, 1) || '?'
}

/** 担当の丸の見た目（size は px） */
export function personMarkStyle(color: string | null | undefined, size: number): React.CSSProperties {
  return {
    width: size,
    height: size,
    borderRadius: '50%',
    background: color ?? 'var(--slate-500)',
    color: inkOnData(color),
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    fontSize: `${Math.max(size - 5, 7)}px`,
    fontWeight: 800,
    lineHeight: 1
  }
}

/** 名前の横に置く、担当の色の丸。担当なしは点線の丸 */
export function PersonMark({ name, color, size = 16 }: { name: string | null; color: string | null | undefined; size?: number }): React.JSX.Element {
  return name === null
    ? <span aria-hidden="true" style={{ ...personMarkStyle(null, size), background: 'transparent', border: '1px dashed var(--slate-500)' }} />
    : <span aria-hidden="true" style={personMarkStyle(color, size)}>{personInitial(name)}</span>
}
