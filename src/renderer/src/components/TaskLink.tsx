import React, { createContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Todo } from '../types'

/** 文の中のタスクのリンクが、名前を引いたり開いたりする先 */
interface TaskLinks {
  find: (id: string) => Todo | undefined
  subscribe: (listener: () => void) => () => void
  open: (id: string, link: HTMLElement) => void
}

/** ないところ（小窓・別ウィンドウ・個人用）では、タスクのリンクも普通の URL のまま出す */
export const TaskLinkContext = createContext<TaskLinks | null>(null)

/**
 * 中の文に出てくるタスクのリンクを、名前の札にする。todos は見せてよいタスクだけ（入っていないものは URL のまま）。
 * 一覧が変わるたびに文を全部描き直さないよう、context の値は変えず、名前か状態が変わった札だけを描き直す
 */
export function TaskLinkProvider({ todos, onOpen, children }: {
  todos: readonly Todo[]
  onOpen: (id: string, link: HTMLElement) => void
  children: React.ReactNode
}): React.JSX.Element {
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  // 同じ描画で新しく出る文にも、見えなくなったタスクの名前を出さないよう、描くときに入れ替える
  const shownRef = useRef<{ todos: readonly Todo[]; byId: Map<string, Todo> }>()
  if (shownRef.current?.todos !== todos) shownRef.current = { todos, byId: new Map(todos.map((todo) => [todo.id, todo])) }
  const [listeners] = useState(() => new Set<() => void>())
  const [links] = useState<TaskLinks>(() => ({
    find: (id) => shownRef.current?.byId.get(id),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    open: (id, link) => onOpenRef.current(id, link)
  }))
  useLayoutEffect(() => { for (const listener of [...listeners]) listener() }, [listeners, todos])
  useEffect(() => {
    document.addEventListener('copy', copyAsUrls)
    return () => document.removeEventListener('copy', copyAsUrls)
  }, [])
  return <TaskLinkContext.Provider value={links}>{children}</TaskLinkContext.Provider>
}

/** タスク名の札。普通に押すと HAKOBI の中で開き、Ctrl+クリックや中クリックはリンクのまま。見えないタスクは fallback（元の URL） */
export function TaskLink({ links, id, url, fallback }: { links: TaskLinks; id: string; url: string; fallback: React.JSX.Element }): React.JSX.Element {
  const readTitle = (): string | undefined => links.find(id)?.title
  const readStatus = (): Todo['status'] | undefined => links.find(id)?.status
  const title = useSyncExternalStore(links.subscribe, readTitle, readTitle)
  const status = useSyncExternalStore(links.subscribe, readStatus, readStatus)
  if (!title) return fallback
  const label = title + (status === 'done' ? '（完了）' : status === 'archived' ? '（アーカイブ）' : '')
  return (
    <a
      href={url} target="_blank" rel="noopener noreferrer" className="hakobi-task-link" data-task-link={id} data-status={status} title={label} aria-label={`タスク「${title}」${label.slice(title.length)}を開く`}
      onClick={(event) => {
        event.stopPropagation()
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        links.open(id, event.currentTarget)
      }}
    >{title}</a>
  )
}

/**
 * 文をなぞってコピーしたとき、札は元の URL で写す（名前だけになると、ほかの投稿に貼ったときにリンクが消える）。
 * 書式つきの写しもブラウザに任せられるよう、写すあいだだけ札の文字を URL に替える。札の中だけを選んだときは名前のまま
 */
function copyAsUrls(event: ClipboardEvent): void {
  const selection = window.getSelection()
  if (event.defaultPrevented || !selection || selection.isCollapsed || (event.target instanceof Element && event.target.closest('input, textarea'))) return
  const { startContainer, startOffset, endContainer, endOffset, commonAncestorContainer } = selection.getRangeAt(0)
  const swapped = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[data-task-link]')).flatMap((link) => {
    const text = link.firstChild
    if (!(text instanceof Text) || link.contains(commonAncestorContainer) || !selection.containsNode(link, true)) return []
    // 札の端に触れているだけで、文字は選んでいない
    if ((text === startContainer && startOffset === text.length) || (text === endContainer && endOffset === 0)) return []
    return [{ text, name: text.data, url: link.getAttribute('href') ?? text.data }]
  })
  if (swapped.length === 0) return
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  const backward = anchorNode === endContainer && anchorOffset === endOffset
  for (const { text, url } of swapped) text.data = url
  const isSwapped = (node: Node): boolean => swapped.some(({ text }) => text === node)
  const start = [startContainer, isSwapped(startContainer) ? 0 : startOffset] as const
  const end = [endContainer, endContainer instanceof Text && isSwapped(endContainer) ? endContainer.length : endOffset] as const
  const [from, to] = backward ? [end, start] : [start, end]
  selection.setBaseAndExtent(...from, ...to)
  window.setTimeout(() => {
    for (const { text, name, url } of swapped) if (text.data === url) text.data = name
    if (anchorNode?.isConnected && focusNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
  })
}
