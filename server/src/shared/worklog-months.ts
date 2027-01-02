import type Database from 'better-sqlite3'

// 作業時間の「月別」。本人の記録を、タスクと月で合計して返す。サーバー版と個人用デスクトップ版で共通。
// 記録は始めた日の月に入れる（ほかの集計と同じ）。画面の表と CSV に組み立てるのは src/renderer/src/lib/workLogMonths.ts

export interface WorkLogMonthRow {
  todo_id: string
  title: string
  /** 今のカテゴリ。なければ null */
  category_id: string | null
  category_name: string | null
  category_color: string | null
  /** 始めた日の月（YYYY-MM） */
  month: string
  duration_seconds: number
}

export interface WorkLogMonths {
  rows: WorkLogMonthRow[]
  /** 期間より前に記録があるタスク。「前の6か月」へ移れるかを、隠しているタスクを除いて決めるのに使う */
  earlier: string[]
}

/** 一度に集計できる月数 */
export const MAX_WORKLOG_MONTHS = 24

/** 2000年1月から数えた月の番号。形のおかしい月は断る */
function monthNumber(month: unknown): number {
  const match = typeof month === 'string' ? /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(month) : null
  if (!match) throw new Error('月の指定が正しくありません。2000年から2099年までの年と月で指定してください')
  return (Number(match[1]) - 2000) * 12 + Number(match[2]) - 1
}

/** userId は見ている本人。管理者でもほかの人の分は出さない。個人用では null（記録に人の列がない） */
export function getWorkLogMonths(db: Database.Database, userId: string | null, fromMonth: string, toMonth: string): WorkLogMonths {
  const first = monthNumber(fromMonth)
  const last = monthNumber(toMonth)
  if (last < first) throw new Error('月の範囲が逆になっています')
  if (last - first >= MAX_WORKLOG_MONTHS) throw new Error(`一度に集計できるのは${MAX_WORKLOG_MONTHS}か月までです`)
  const start = new Date(2000, first, 1).toISOString()
  const end = new Date(2000, last + 1, 1).toISOString()
  const mine = userId === null ? '' : 'wl.user_id = @userId AND '
  const params = userId === null ? {} : { userId }
  return {
    rows: db.prepare(`
      SELECT wl.todo_id, t.title, c.id AS category_id, c.name AS category_name, c.color AS category_color,
             wl.month, wl.duration_seconds
      FROM (SELECT wl.todo_id, strftime('%Y-%m', wl.start_time, 'localtime') AS month, SUM(wl.duration_seconds) AS duration_seconds
            FROM WorkLogs wl
            WHERE ${mine}wl.start_time >= @start AND wl.start_time < @end
            GROUP BY 1, 2) wl
      JOIN Todos t ON t.id = wl.todo_id
      LEFT JOIN Categories c ON c.id = t.category_id
      ORDER BY wl.month, wl.todo_id`).all({ ...params, start, end }) as WorkLogMonthRow[],
    earlier: db.prepare(`SELECT DISTINCT wl.todo_id FROM WorkLogs wl WHERE ${mine}wl.start_time < @start`)
      .pluck().all({ ...params, start }) as string[]
  }
}
