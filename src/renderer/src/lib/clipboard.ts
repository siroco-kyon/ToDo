import { markdownToHtml } from './markdownHtml'

// テキストをクリップボードへコピーする。
// サーバー版は社内LANの http:// で動くことがあり、その場合 navigator.clipboard が
// 使えない（secure context 限定）ため、textarea + execCommand のフォールバックを持つ。
export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // 権限ポリシー等で拒否されることがあるためフォールバックへ
    }
  }

  copyWithSelection(text)
}

/** Markdown をコピーする。メールや Word に貼ると見出しや箇条書きになるよう、書式つき（HTML）も一緒に入れる */
export async function copyMarkdownToClipboard(markdown: string): Promise<void> {
  const html = markdownToHtml(markdown)
  if (navigator.clipboard && window.isSecureContext && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([markdown], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' })
      })])
      return
    } catch {
      // 断られたらフォールバックへ
    }
  }
  copyWithSelection(markdown, html)
}

function copyWithSelection(text: string, html?: string): void {
  const focused = document.activeElement
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.top = '-1000px'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.focus()
  ta.select()
  const addFormats = (event: ClipboardEvent): void => {
    if (!html || !event.clipboardData) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', text)
    event.clipboardData.setData('text/html', html)
  }
  if (html) ta.addEventListener('copy', addFormats)
  try {
    if (!document.execCommand('copy')) throw new Error('コピーできませんでした')
  } finally {
    ta.remove()
    // 押したボタンへフォーカスを戻す（ページの先頭へ落ちると、小窓の Esc や ← → が効かなくなる）
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  }
}
