import React, { useContext, useState } from 'react'
import { copyTextToClipboard } from '../lib/clipboard'
import { splitLinks, type TextPart } from '../lib/links'
import { showNotice } from '../lib/notice'
import { taskIdFromLink } from '../lib/urlState'
import { TaskLink, TaskLinkContext } from './TaskLink'

const linkStyle: React.CSSProperties = { color: 'var(--blue-400)', textDecoration: 'underline', overflowWrap: 'anywhere' }

/** 共有フォルダなどの場所。ブラウザからは開けないので、押すとコピーする。長い場所が文の中で折り返すよう、button にしない */
function PathLink({ path, children }: { path: string; children: React.ReactNode }): React.JSX.Element {
  const copy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(path)
      showNotice('場所をコピーしました。エクスプローラーに貼り付けると開けます')
    } catch {
      showNotice('場所をコピーできませんでした。文字を選んでコピーしてください', 'error')
    }
  }
  return (
    <span role="button" tabIndex={0} title="押すと場所をコピーします" style={{ ...linkStyle, textDecorationStyle: 'dotted', textUnderlineOffset: 3, cursor: 'pointer' }}
      onClick={(event) => {
        event.stopPropagation()
        // 一部だけをなぞって選んだときは、コピーしない
        if (window.getSelection()?.isCollapsed === false) return
        void copy()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) void copy()
      }}>{children}</span>
  )
}

function UrlLink({ url, children }: { url: string; children: React.ReactNode }): React.JSX.Element {
  const links = useContext(TaskLinkContext)
  const taskId = links && taskIdFromLink(url, window.location.origin, window.location.pathname)
  const link = <a href={url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()} style={linkStyle}>{children}</a>
  return links && taskId ? <TaskLink links={links} id={taskId} url={url} fallback={link} /> : link
}

/** 表示に色を付けても、開くURL・コピーする場所は原文のままにする。 */
export function LinkedPart({ part, children = part.text }: React.PropsWithChildren<{ part: TextPart }>): React.JSX.Element {
  if (part.url) return <UrlLink url={part.url}>{children}</UrlLink>
  if (part.path) return <PathLink path={part.path}>{children}</PathLink>
  return <>{children}</>
}

export function LinkedText({ text }: { text: string }): React.JSX.Element {
  return <>{splitLinks(text).map((part, index) => <LinkedPart key={index} part={part} />)}</>
}

/** これより多いときは畳む */
const SHOWN_LINKS = 5

/** Editable text stays unchanged; detected links are available below the input. */
export function TextLinks({ text }: { text: string }): React.JSX.Element | null {
  const [all, setAll] = useState(false)
  const links = [...new Map(splitLinks(text).flatMap((part) => part.url || part.path ? [[part.text, part] as const] : [])).values()]
  if (!links.length) return null
  const more = links.length - SHOWN_LINKS
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, fontSize: 'var(--font-note)' }} aria-label="本文のリンク">
      {(all ? links : links.slice(0, SHOWN_LINKS)).map((part) => <LinkedPart key={part.text} part={part} />)}
      {more > 0 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} style={{ padding: 0, border: 'none', background: 'none', color: 'var(--slate-400)', cursor: 'pointer', fontSize: 'var(--font-note)' }}>{all ? '畳む' : `ほか${more}件を表示`}</button>}
    </div>
  )
}
