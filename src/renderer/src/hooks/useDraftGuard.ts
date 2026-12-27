import { useUnloadGuard } from './useUnloadGuard'
import { createContext, useContext, useEffect, useId } from 'react'

/** 書きかけがあるかどうかを、タスクの詳細へ伝える関数（詳細の外では null） */
export const DraftGuardContext = createContext<((id: string, dirty: boolean) => void) | null>(null)

/** タスクの詳細の中の入力欄で使う。書きかけがあるあいだに詳細から離れようとすると、確かめる小窓が出る */
export function useDraftGuard(dirty: boolean): void {
  useUnloadGuard(() => dirty)
  const id = useId()
  const report = useContext(DraftGuardContext)
  useEffect(() => {
    if (!dirty || !report) return undefined
    report(id, true)
    return () => report(id, false)
  }, [dirty, id, report])
}
