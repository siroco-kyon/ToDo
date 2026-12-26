import { useEffect, useState } from 'react'
import { toDateKey } from '../lib/dueDate'

/** 今日の日付。開いたまま日付が変わったら、新しい日付で描き直す。隠れているあいだはタイマーが遅れるので、窓に戻ったときも確かめる */
export function useTodayKey(): string {
  const [today, setToday] = useState(() => toDateKey(new Date()))
  useEffect(() => {
    const check = (): void => setToday(toDateKey(new Date()))
    const timer = window.setInterval(check, 30000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  return today
}
