// 保存値はUTCのまま、基準線の表示と書き出すファイル名だけ日本時間にする。
const japanTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
})

export function japanDateTime(value: string | number): string {
  const time = new Date(value)
  return Number.isFinite(time.getTime()) ? japanTime.format(time) : '—'
}
