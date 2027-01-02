import { randomUUID } from 'node:crypto'

/**
 * 送信番号（32桁の16進）を、そのまま新しい1件の ID にする。応答が途切れて同じ番号で送り直されたら、
 * 呼ぶ側が先に「もうある1件」を探して返すので、2件にならない。番号を送らない古い画面には、新しい ID を割り当てる
 */
export function requestedId(value: unknown): string {
  if (value === undefined || value === null) return randomUUID()
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new Error('送信番号が不正です')
  return value
}

/** 送信番号の1件が、ほかの人のもの・別の送り先のものだったとき。中身は返さない */
export const REQUEST_MISMATCH = '別の送信と番号が重なりました。もう一度お試しください'
