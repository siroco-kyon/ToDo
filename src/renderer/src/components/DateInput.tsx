import React, { useState } from 'react'

interface Props extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'onBlur'> {
  value: string
  onDateChange: (value: string) => void
}

/** 年をキーで打つと、「2027」の途中で 0002・0020・0202 年が届く。これより前の日付は、まだ打っている途中とみなす */
const OLDEST = '2000-01-01'
const LATEST = '2099-12-31'

/** 保存済みの期間も同じ範囲で検証する。5桁の年や存在しない日付は採用しない。 */
export function isPeriodDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

/** 日付の欄。打っている途中の値と空の値は欄の中だけに持ち、日付が決まったときにだけ知らせる */
export function DateInput({ value, onDateChange, ...rest }: Props): React.JSX.Element {
  const [typing, setTyping] = useState<string | null>(null)
  return (
    <input
      {...rest}
      type="date"
      min={OLDEST}
      max={LATEST}
      value={typing ?? value}
      onChange={(event) => {
        const next = event.target.value
        const valid = isPeriodDate(next)
        setTyping(valid ? null : next)
        if (valid) onDateChange(next)
      }}
      // 決まらないまま離れたら、元の日付に戻す
      onBlur={() => setTyping(null)}
    />
  )
}
