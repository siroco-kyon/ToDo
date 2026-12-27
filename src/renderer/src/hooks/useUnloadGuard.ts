import { useLayoutEffect, useRef } from 'react'
import { registerUnsaved } from '../lib/unsaved'

// 変更は ref 内だけで起こることもある。離れる時点の値で判定する。
export function useUnloadGuard(check: () => boolean): void {
  const latest = useRef(check)
  useLayoutEffect(() => { latest.current = check })
  useLayoutEffect(() => registerUnsaved(() => latest.current()), [])
}
