/** "YYYY-MM-DD"（後ろに時刻が付いていてもよい）を日付のキーにそろえる。日付として読めないものは null */
export function normalizeDateKey(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim().slice(0, 10)
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(year, month - 1, day)

  if (
    parsed.getFullYear() !== year
    || parsed.getMonth() !== month - 1
    || parsed.getDate() !== day
  ) {
    return null
  }

  return trimmed
}

/** 入力された開始日と期限を確かめる。日付として読めない値を黙って「なし」にせず、直せるように知らせる */
export function assertDateInputs(data: { start_date?: string | null; due_date?: string | null }): void {
  for (const value of [data.start_date, data.due_date]) {
    if (value == null || value === '') continue
    // 既存の日時形式も受け付ける。日や年の桁あふれを先頭10文字で切り捨てない
    const key = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}.*)?$/.test(value.trim())
      ? normalizeDateKey(value) : null
    if (!key || key < '2000-01-01' || key > '2099-12-31') {
      throw new Error('日付が正しくありません。2000年から2099年までの日付を入力してください')
    }
  }
}
