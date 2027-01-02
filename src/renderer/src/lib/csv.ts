// CSV生成と、ファイルのダウンロード。Excelで日本語が文字化けしないよう UTF-8 BOM を付ける。

const UTF8_BOM = String.fromCharCode(0xfeff)

// Excel は = + - @ で始まる文を数式として読む（「- 配線」のような箇条書きも #NAME? になり、文が見えなくなる）。
// 先頭に ' を付けて文字のまま開けるようにする。「-5」のような数は、計算に使えるようそのまま出す
function asText(value: string): string {
  return /^[=+\-@\t]/.test(value) && !/^[+-]?\d+(\.\d+)?%?$/.test(value) ? `'${value}` : value
}

function escapeCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'string' ? asText(value) : String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

export function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [headers.map(escapeCell).join(',')]
  for (const row of rows) lines.push(row.map(escapeCell).join(','))
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`
}

export function downloadCsv(filename: string, csv: string): void {
  downloadText(filename, csv, 'text/csv')
}

/** ブラウザ/Electron 共通のダウンロード（Electron は既定で保存ダイアログが開く） */
export function downloadText(filename: string, text: string, type: string): void {
  const blob = new Blob([text], { type: `${type};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function dateStamp(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}
