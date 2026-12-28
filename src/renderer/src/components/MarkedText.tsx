import React from 'react'
import type { TextPart } from '../lib/textSearch'

/** 検索で当たった所に色を付けた文 */
export function MarkedText({ parts }: { parts: readonly TextPart[] }): React.JSX.Element {
  return <>{parts.map((part, index) => part.hit
    ? <mark key={index} style={{ background: 'color-mix(in srgb, var(--amber-500) 25.1%, transparent)', color: 'inherit', borderRadius: 2 }}>{part.text}</mark>
    : <React.Fragment key={index}>{part.text}</React.Fragment>)}</>
}
