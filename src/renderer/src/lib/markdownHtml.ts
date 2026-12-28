import { splitLinks } from './links'

// コピーした議事録・レポートを、メールや Word に書式つきで貼るための変換（React 非依存）。
// このアプリが書き出す Markdown（見出し・入れ子の箇条書き・チェック・引用・段落）だけを扱う。
// 利用者が書いた記号を書式と取り違えないよう、太字などの記号はそのまま文字で出す

const escapeHtml = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const inline = (text: string): string => splitLinks(text)
  .map((part) => part.url ? `<a href="${escapeHtml(part.url)}">${escapeHtml(part.url)}</a>` : escapeHtml(part.text)).join('')

const itemText = (text: string): string => inline(text.replace(/^\[([ x])\] /, (_, mark: string) => mark === 'x' ? '☑ ' : '☐ '))

export function markdownToHtml(markdown: string): string {
  let html = ''
  /** 開いている箇条書きの字下げ（外側から順） */
  const lists: number[] = []
  let paragraph: 'p' | 'blockquote' | null = null
  /** 直前が空行だったか（箇条書きの中の空行を残す） */
  let blank = false
  const closeParagraph = (): void => {
    if (paragraph) html += `</${paragraph}>`
    paragraph = null
  }
  const closeLists = (keep: (indent: number) => boolean = () => false): void => {
    while (lists.length > 0 && !keep(lists[lists.length - 1])) {
      html += '</li></ul>'
      lists.pop()
    }
  }
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim() === '') {
      closeParagraph()
      blank = true
      continue
    }
    const text = line.trimStart()
    const indent = line.length - text.length
    const heading = /^(#{1,6}) (.*)$/.exec(line)
    const quote = indent === 0 && text.startsWith('> ')
    if (heading) {
      closeParagraph()
      closeLists()
      html += `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`
    } else if (text.startsWith('- ')) {
      closeParagraph()
      closeLists((open) => open <= indent)
      if (lists[lists.length - 1] === indent) html += '</li><li>'
      else {
        html += '<ul><li>'
        lists.push(indent)
      }
      html += itemText(text.slice(2))
    } else if (indent > 0 && lists.some((open) => open < indent)) {
      // 項目の続きの行
      closeLists((open) => open < indent)
      html += `${blank ? '<br>' : ''}${html.endsWith('</ul>') ? '' : '<br>'}${inline(text)}`
    } else {
      closeLists()
      const kind = quote ? 'blockquote' : 'p'
      if (paragraph === kind) html += '<br>'
      else {
        closeParagraph()
        html += `<${kind}>`
        paragraph = kind
      }
      html += inline(quote ? text.slice(2) : text)
    }
    blank = false
  }
  closeParagraph()
  closeLists()
  return html
}
