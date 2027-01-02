/** url は開くリンク、path は押すと場所をコピーする共有フォルダ・ドライブの場所 */
export interface TextPart { text: string; url?: string; path?: string }

const URL_PATTERN = /https?:\/\/[^\s<>"'「」『』【】、。，．！？；：]+/iy
const NAME = '[^\\s\\\\/:*?"“”<>|、。，]+'
const PATH_START = '(?:\\\\\\\\[^\\s\\\\/:*?"“”<>|、。，]+\\\\|[A-Za-z]:\\\\)'
/** 引用符で囲まれていない場所は、空白までで終わる（「C:\」だけ・「\\server」だけは場所として扱わない） */
const PATH_PATTERN = new RegExp(`${PATH_START}${NAME}(?:\\\\${NAME})*(?:\\\\(?!\\\\))?`, 'y')
const SPACED = '[^\\\\/:*?"“”<>|\\r\\n]+'
/** エクスプローラーの「パスのコピー」は "…" で囲んで写るので、囲みの中は空白も含める */
const QUOTED_PATH = new RegExp(`(["“])((?:\\\\\\\\${SPACED}\\\\|[A-Za-z]:\\\\)${SPACED}(?:\\\\${SPACED})*\\\\?)["”]`, 'y')
const WHOLE_PATH = new RegExp(`^${PATH_START}${NAME}`)
/** タスクのリンク（lib/urlState.ts の taskLinkFor）のすぐあとに日本語が続くときは、ID で終わりとみなす */
const TASK_URL = /^[^?#]+\?view=detail&task=[A-Za-z0-9_-]+(?=[^\x00-\x7F])/
const BRACKETS = [['(', ')'], ['[', ']'], ['{', '}'], ['（', '）'], ['「', '」'], ['『', '』'], ['【', '】'], ['［', '］'], ['〔', '〕'], ['〈', '〉'], ['《', '》']]
const START = /https?:\/\/|["“]?(?:\\\\|(?<![A-Za-z0-9])[A-Za-z]:\\)/gi

/** Preserve plain text, trimming prose punctuation and unmatched closing brackets. */
function readUrl(text: string, at: number): string | null {
  URL_PATTERN.lastIndex = at
  const match = URL_PATTERN.exec(text)
  if (!match) return null
  let url = (TASK_URL.exec(match[0]) ?? match)[0].replace(/[.,!?;:、。，．！？；：]+$/u, '')
  for (;;) {
    const before = url
    for (const [open, close] of BRACKETS.slice(0, 4)) {
      if (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1)
    }
    url = url.replace(/[.,!?;:、。，．！？；：]+$/u, '')
    if (url === before) break
  }
  try {
    const parsed = new URL(url)
    return parsed.hostname && ['http:', 'https:'].includes(parsed.protocol) ? url : null
  } catch { return null }
}

function readPath(text: string, at: number): string | null {
  PATH_PATTERN.lastIndex = at
  let path = PATH_PATTERN.exec(text)?.[0]
  if (!path) return null
  // 「一覧.xlsxを見る」のように、拡張子のすぐあとに日本語が続くときは、そこで終わりとみなす
  const nameAt = path.lastIndexOf('\\') + 1
  const file = /^.*?\.[A-Za-z][A-Za-z0-9]{1,4}(?=[^\x00-\x7F])/.exec(path.slice(nameAt))
  if (file) path = path.slice(0, nameAt) + file[0]
  // 名前の中の（）は残し、文の側の閉じかっこの手前で終える
  const opened: string[] = []
  for (let i = 0; i < path.length; i += 1) {
    const pair = BRACKETS.find((item) => item.includes(path![i]))
    if (!pair) continue
    if (path[i] === pair[0]) opened.push(pair[1])
    else if (opened[opened.length - 1] === path[i]) opened.pop()
    else { path = path.slice(0, i); break }
  }
  path = path.replace(/[.,!?;:、。，．！？；：…]+$/u, '')
  return WHOLE_PATH.test(path) ? path : null
}

export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = []
  let cursor = 0
  const add = (start: number, part: TextPart): void => {
    if (start > cursor) parts.push({ text: text.slice(cursor, start) })
    parts.push(part)
    cursor = start + part.text.length
    START.lastIndex = cursor
  }
  START.lastIndex = 0
  for (let match = START.exec(text); match; match = START.exec(text)) {
    const at = match.index
    if (/^http/i.test(match[0])) {
      const url = readUrl(text, at)
      if (url) add(at, { text: url, url })
      continue
    }
    const quote = /^["“]/.test(match[0]) ? 1 : 0
    QUOTED_PATH.lastIndex = at
    const path = (quote ? QUOTED_PATH.exec(text)?.[2].trimEnd() : null) ?? readPath(text, at + quote)
    if (path) add(at + quote, { text: path, path })
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) })
  return parts
}
