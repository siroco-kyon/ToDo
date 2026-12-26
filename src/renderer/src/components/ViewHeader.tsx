import '../styles/view-header.css'
import React from 'react'

/**
 * どの画面でも同じ形の、本文の上の1段。左から、画面の中の切り替え・絞り込み・期間・表示の設定、右端に主な操作の順に並べる。
 * 画面の名前はすぐ上のタブに出ているので、ここでは読み上げにだけ使う
 */
export function ViewHeader({ name, children, end }: { name: string; children?: React.ReactNode; end?: React.ReactNode }): React.JSX.Element {
  return (
    <header className="hakobi-view-header">
      <h1 className="hakobi-visually-hidden">{name}</h1>
      {children}
      {end && <div className="hakobi-view-header-end">{end}</div>}
    </header>
  )
}
