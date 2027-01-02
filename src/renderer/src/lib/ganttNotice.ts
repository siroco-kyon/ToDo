import { addDays, parseDateKey } from './ganttScale'

interface Dates { start_date: string | null; due_date: string | null }
interface Task extends Dates { id: string; title: string; assignee_id?: string | null; assignee_name?: string | null }
interface Edge { predecessor_todo_id: string; successor_todo_id: string }

/** 知らせと、ガントの表に出す短い日付。半年より先や前だけ年を付ける（年末に「2027/1/7」と長く出さない） */
export function noticeDate(dateKey: string, today: string): string {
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

type BatchKind = 'shift' | 'category' | 'assign'
const BATCH_SUBJECT: Record<BatchKind, string> = { shift: '日程', category: 'カテゴリ', assign: '担当' }

/** 一括変更の知らせ。direct は選んだタスク、followers と children は一緒に動いた分 */
export function batchNotice(kind: BatchKind, changes: ReadonlyArray<{ direct: boolean; child?: boolean }>): string {
  const direct = changes.filter((row) => row.direct).length
  const children = changes.filter((row) => row.child).length
  const followers = changes.length - direct - children
  const moved = [followers > 0 && `後続${followers}件`, children > 0 && `サブタスク${children}件`].filter(Boolean).join('・')
  return [`${direct}件の${BATCH_SUBJECT[kind]}を変えました`, moved && `${moved}も移動`].filter(Boolean).join('。')
}

/** 一括変更を戻したときの知らせ。すべて戻せたときは null */
export function batchUndoNotice(kind: BatchKind, restored: number, skipped: number): string | null {
  if (skipped === 0) return null
  if (restored === 0) return 'あとから変わっていたため、戻したものはありません'
  return kind === 'shift'
    ? `元に戻しました。あとから変わった日程に合わせたため、${skipped}件は元の日付になっていません`
    : `元に戻しました。あとから変わっていた${skipped}件の${BATCH_SUBJECT[kind]}は、そのままにしています`
}

const sameDates = (a: Dates, b: Dates): boolean =>
  (a.start_date?.slice(0, 10) ?? null) === (b.start_date?.slice(0, 10) ?? null) && (a.due_date?.slice(0, 10) ?? null) === (b.due_date?.slice(0, 10) ?? null)

/** rootId のタスクとその後続のうち、日程が変わったもの（変わったあとの値）。rootId が変わっていれば先頭に入る */
export function movedTasks<T extends Task>(rootId: string, edges: readonly Edge[], before: readonly T[], after: readonly T[]): T[] {
  const reached = new Set([rootId])
  for (const id of reached) for (const edge of edges) if (edge.predecessor_todo_id === id) reached.add(edge.successor_todo_id)
  const old = new Map(before.map((task) => [task.id, task]))
  const now = new Map(after.map((task) => [task.id, task]))
  return [...reached].flatMap((id) => {
    const from = old.get(id), to = now.get(id)
    return from && to && !sameDates(from, to) ? [to] : []
  })
}

/** 「後続2件も移動」。ほかの人のタスクが動いたときは、だれの担当かも書く */
export function followersNote(moved: readonly Task[], currentUserId: string | null | undefined): string {
  if (moved.length === 0) return ''
  const others = [...new Set(moved.filter((task) => task.assignee_id && task.assignee_id !== currentUserId).map((task) => task.assignee_name).filter(Boolean))]
  const owners = others.length > 2 ? `${others.slice(0, 2).join('・')}ほか` : others.join('・')
  return `後続${moved.length}件も移動${owners ? `（${owners}の担当を含む）` : ''}`
}

/** 依存関係を変えたとき・サブタスクを足したときの知らせ。どのタスクの日程が動いたかを、したことの後ろに添える */
export function cascadeNotice(done: string, rootId: string, moved: readonly Task[], currentUserId: string | null | undefined, today: string): string {
  const root = moved.find((task) => task.id === rootId)
  return [
    done,
    root && `「${root.title}」は ${[root.start_date, root.due_date].filter((date): date is string => Boolean(date)).map((date) => noticeDate(date, today)).join('〜') || '日付なし'} になりました`,
    followersNote(moved.filter((task) => task.id !== rootId), currentUserId)
  ].filter(Boolean).join('。')
}

/** 一括変更の確認に出す「2026-12-22 〜 2026-12-25」を、ほかの画面と同じ「12/22〜12/25」にする */
export function shortRange(text: string, today: string): string {
  return text.split(' 〜 ').map((value) => /^\d{4}-\d{2}-\d{2}/.test(value) ? noticeDate(value, today) : value).join('〜')
}

/** ほかの人の変更とぶつかったときの文。ドラッグや「元に戻す」にはコピーする入力がないので、その案内を外す */
export function conflictMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message.replace('入力をコピーしてから最新の内容を', '最新の内容を') : fallback
}
