import { addDays, parseDateKey } from './ganttScale'

interface Dates { start_date: string | null; due_date: string | null }

/** 知らせに出す短い日付。半年より先や前だけ年を付ける（年末に「2027/1/7」と長く出さない） */
function noticeDate(dateKey: string, today: string): string {
  const key = dateKey.slice(0, 10)
  const date = parseDateKey(key)
  const short = `${date.getMonth() + 1}/${date.getDate()}`
  return key >= addDays(today, -183) && key <= addDays(today, 183) ? short : `${date.getFullYear()}/${short}`
}

/** 日程を変えたときの知らせ。バーの移動・表の欄・Alt+矢印で同じ形にする */
export function scheduleNotice({ title, dates, followers = 0, children = 0, adjusted = false }: {
  title: string
  dates: Dates
  /** 一緒に動いた後続のタスクと、サブタスクの件数 */
  followers?: number
  children?: number
  /** 先行やサブタスクの日程に合わせて、指定した日付から変えた */
  adjusted?: boolean
}, today: string): string {
  const start = dates.start_date && noticeDate(dates.start_date, today)
  const due = dates.due_date && noticeDate(dates.due_date, today)
  const changed = start && due ? `「${title}」を ${start === due ? start : `${start}〜${due}`} にしました`
    : due ? `「${title}」の期限を ${due} にしました`
      : start ? `「${title}」を ${start} 開始（期限なし）にしました`
        : `「${title}」の日程を外しました`
  const moved = [followers > 0 && `後続${followers}件`, children > 0 && `サブタスク${children}件`].filter(Boolean).join('・')
  return [changed, moved && `${moved}も移動`, adjusted && '先行やサブタスクの日程に合わせました'].filter(Boolean).join('。')
}

/** 一括変更の知らせ。direct は選んだタスク、followers と children は一緒に動いた分 */
export function batchNotice(kind: 'shift' | 'category' | 'assign', changes: ReadonlyArray<{ direct: boolean; child?: boolean }>): string {
  const direct = changes.filter((row) => row.direct).length
  const children = changes.filter((row) => row.child).length
  const followers = changes.length - direct - children
  const moved = [followers > 0 && `後続${followers}件`, children > 0 && `サブタスク${children}件`].filter(Boolean).join('・')
  const subject = kind === 'shift' ? '日程' : kind === 'assign' ? '担当' : 'カテゴリ'
  return [`${direct}件の${subject}を変えました`, moved && `${moved}も移動`].filter(Boolean).join('。')
}

/** 一括変更を戻したときの知らせ。すべて戻せたときは null */
export function batchUndoNotice(restored: number, skipped: number): string | null {
  if (skipped === 0) return null
  return restored > 0
    ? `元に戻しました。あとから変わった日程に合わせたため、${skipped}件は元の日付になっていません`
    : 'あとから変わっていたため、戻したものはありません'
}
