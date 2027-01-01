import React, { forwardRef, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PublicUser } from '../types'
import { insertMention, mentionQuery, mentionRanges, type MentionQuery, type MentionRange } from '../lib/mentionText'
import { MentionText, mentionTitle } from './MentionText'
import { useMentionLayer } from './useMentionLayer'

// 「@」を打つとメンバーの候補を出す入力欄（進捗ログ・返信の入力で共通）。
// 選ぶと「@表示名 」を差し込む。サーバーは本文中の「@表示名」「@ユーザー名」でメンション通知を送る。
// 候補は「@」がメールアドレスの一部でないときだけ出す（サーバーの判定と同じ。「。@」でも出る）。
// 日本語変換中のキー操作には手を出さない。

type TextareaProps = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>

interface Props extends TextareaProps {
  value: string
  onValueChange: (value: string) => void
  /** 照合は自分を含めた全員。候補からだけ自分を除く。 */
  users?: PublicUser[]
  userId?: string | null
}

const MAX_CANDIDATES = 6

export const MentionTextarea = forwardRef<HTMLTextAreaElement, Props>(function MentionTextarea({ value, onValueChange, users = [], userId, onKeyDown, onBlur, style, ...rest }, ref) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => textareaRef.current!, [])
  const listId = useId()
  const listRef = useRef<HTMLSpanElement>(null)
  const [composing, setComposing] = useState(false)
  const [hovered, setHovered] = useState<MentionRange>()
  const [request, setMention] = useState<(MentionQuery & { source: string }) | null>(null)
  const matches = useMemo(() => mentionRanges(value, users), [value, users])
  const activeUsers = useMemo(() => users.filter(user => user.is_active && user.id !== userId), [users, userId])
  // 「@」が実際に宛先の先頭にあるときだけ開く。下書きが切り替わったら古い位置には差し込まない。
  const editable = !composing && !rest.readOnly && !rest.disabled
  const mention = editable && request?.source === value && matches.some(range => !range.inLink && range.start === request.start) ? request : null
  const [activeIndex, setActiveIndex] = useState(0)

  const candidates = useMemo(() => {
    if (!mention) return []
    const query = mention.query.toLowerCase()
    if (mention.correcting) return activeUsers
    const score = (user: PublicUser): number => {
      const name = user.display_name.toLowerCase()
      const username = user.username.toLowerCase()
      if (!query) return 1
      if (name.startsWith(query) || username.startsWith(query)) return 3
      if (name.includes(query) || username.includes(query)) return 2
      return 0
    }
    return activeUsers
      .map((user) => ({ user, score: score(user) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_CANDIDATES)
      .map((item) => item.user)
  }, [mention, activeUsers])

  const open = candidates.length > 0
  const selected = Math.min(activeIndex, candidates.length - 1)
  const pending = open && !mention?.correcting ? mention?.start : undefined
  // 「@佐藤」まで打って候補が出ている。このまま送ると、宛先が決まらず通知が届かない
  const undecided = open && Boolean(mention?.query) && !matches.some((range) => range.start === mention?.start && range.user)
  const ranges = useMemo(() => matches.filter(range => range.end > range.start + 1 && (range.user || range.start !== pending)), [matches, pending])
  const unresolved = new Map<string, MentionRange>()
  for (const range of ranges) {
    if (range.inLink || (range.user && range.user.id !== userId)) continue
    const name = value.slice(range.start, range.end)
    if (!unresolved.has(name)) unresolved.set(name, range)
  }
  const visible = ranges.length > 0 && !composing && !rest.disabled
  const { layer, syncScroll, rangeAt } = useMentionLayer(textareaRef, ranges, visible)
  const canCorrect = visible && editable && activeUsers.length > 0
  const hover = visible && hovered && ranges.includes(hovered) ? hovered : undefined

  // 選び直すときは、最初の6人にいないメンバーにも移れるようにする。
  useLayoutEffect(() => {
    if (!open) return
    const list = listRef.current!
    const input = textareaRef.current!
    const place = (): void => {
      const rect = input.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom
      const above = below < Math.min(260, list.scrollHeight) && rect.top > below
      list.style.top = above ? 'auto' : 'calc(100% + 4px)'
      list.style.bottom = above ? 'calc(100% + 4px)' : 'auto'
      list.style.maxHeight = Math.max(72, Math.min(260, (above ? rect.top : below) - 12)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(input)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [open, candidates.length])
  useLayoutEffect(() => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!list || !row) return
    if (!selected) list.scrollTop = 0
    else if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
    }
  }, [selected])

  const refreshMention = (element: HTMLTextAreaElement): void => {
    if (!users.length || element.readOnly) return
    const next = element.selectionStart === element.selectionEnd && mentionQuery(element.value, element.selectionStart)
    setMention(next ? { ...next, source: element.value } : null)
    if (!next || next.query !== mention?.query) setActiveIndex(0)
  }

  const correct = ({ start, end, user }: MentionRange): void => {
    const element = textareaRef.current
    if (!element || !canCorrect) return
    element.focus()
    element.setSelectionRange(start + 1, end)
    const index = activeUsers.findIndex(member => member.id === user?.id)
    setActiveIndex(Math.max(0, index))
    setMention({ start, end, query: '', correcting: true, source: value })
  }

  const insert = (user: PublicUser): void => {
    const element = textareaRef.current
    if (!element || !mention || element.readOnly || element.disabled) return
    const next = insertMention(value, mention, user, users)
    // 打ち込んだのと同じ扱いで差し込む。値をまるごと書き換えると、Ctrl+Z で選ぶ前にも、それまで打った所にも戻れない
    element.focus()
    element.setSelectionRange(mention.start, value.length - (next.value.length - next.caret))
    if (!document.execCommand('insertText', false, next.value.slice(mention.start, next.caret))) onValueChange(next.value)
    setMention(null)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || rest.readOnly) return
    if (open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActiveIndex((index) => (index + delta + candidates.length) % candidates.length)
        return
      }
      // 送る Ctrl+Enter も、宛先が決まっていなければ先に決める（もう一度押すと送る）
      if ((event.key === 'Enter' && !event.shiftKey && (undecided || !(event.ctrlKey || event.metaKey))) || event.key === 'Tab') {
        event.preventDefault()
        insert(candidates[selected])
        return
      }
      if (event.key === 'Escape') {
        // 候補だけ閉じる（入力欄自体のキャンセルは次の Esc で）
        event.preventDefault()
        event.stopPropagation()
        if (mention?.correcting) event.currentTarget.setSelectionRange(mention.end, mention.end)
        setMention(null)
        return
      }
    }
    onKeyDown?.(event)
  }

  return (
    <span
      title={hover?.user ? mentionTitle(hover.user) : hover && canCorrect ? '宛先を選び直す' : undefined}
      style={{ position: 'relative', display: 'block', width: style?.width ?? '100%', flex: style?.flex, minWidth: 0 }}
    >
      {visible && (
        <span ref={layer} aria-hidden="true" className="hakobi-mention-layer" style={style}>
          <MentionText text={value} ranges={ranges} userId={userId} />
          {value.endsWith('\n') && '\u200b'}
        </span>
      )}
      <textarea
        {...rest}
        data-writing=""
        ref={textareaRef}
        value={value}
        onScroll={() => { syncScroll(); setHovered(undefined) }}
        onCompositionStart={() => { setComposing(true); setMention(null) }}
        onCompositionEnd={(event) => { setComposing(false); refreshMention(event.currentTarget) }}
        onChange={(event) => {
          onValueChange(event.target.value)
          refreshMention(event.target)
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') refreshMention(event.currentTarget)
        }}
        onMouseMove={(event) => setHovered(rangeAt(event.clientX, event.clientY))}
        onMouseLeave={() => setHovered(undefined)}
        onClick={(event) => {
          const field = event.currentTarget
          if (composing || field.selectionStart !== field.selectionEnd) return
          const hit = rangeAt(event.clientX, event.clientY)
          if (hit && !hit.inLink) correct(hit)
          else refreshMention(field)
        }}
        onBlur={(event) => {
          setMention(null)
          onBlur?.(event)
        }}
        aria-autocomplete={users.length > 0 ? 'list' : undefined}
        aria-expanded={users.length > 0 ? open : undefined}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-option-${selected}` : undefined}
        style={{ ...style, cursor: hover && !hover.inLink && canCorrect ? 'pointer' : style?.cursor, width: '100%', flex: undefined }}
      />
      {open && (
        <span ref={listRef} id={listId} role="listbox" aria-label="メンションする人" style={listStyle}>
          <span style={{ display: 'block', padding: '3px 8px 4px', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
            {mention?.correcting ? '宛先を選び直す' : 'メンションすると相手に通知が届きます'}（↑↓で選んで Enter）
          </span>
          {candidates.map((user, index) => (
            <span
              key={user.id}
              id={`${listId}-option-${index}`}
              role="option"
              aria-selected={index === selected}
              // 入力欄のフォーカスを外さずに選べるよう、押した時点で確定する
              onMouseDown={(event) => { event.preventDefault(); insert(user) }}
              onMouseEnter={() => setActiveIndex(index)}
              style={optionStyle(index === selected)}
            >
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: user.color, flexShrink: 0 }} />
              <span style={{ fontWeight: 700, color: 'var(--slate-200)' }}>{user.display_name}</span>
              <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>@{user.username}</span>
            </span>
          ))}
        </span>
      )}
      {editable && !open && unresolved.size > 0 && (
        <span className="hakobi-mention-warning" role="status">
          {Array.from(unresolved, ([name, range]) => (
            <span key={range.start}>
              {canCorrect
                ? <button type="button" onClick={() => correct(range)} aria-label={name + ' の宛先を選び直す'}>{name}</button>
                : name}
              {range.user ? '（自分）には通知されません。' : 'に該当する人がいません。'}
            </span>
          ))}
          {canCorrect && '名前を押すと選び直せます。'}
        </span>
      )}
    </span>
  )
})

const listStyle: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 'calc(100% + 4px)',
  zIndex: 40,
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  maxHeight: 260,
  width: 'min(100%, 23rem)',
  maxWidth: '100%',
  padding: 4,
  borderRadius: 10,
  border: '1px solid var(--slate-700)',
  background: 'var(--surface-overlay)',
  boxShadow: 'var(--shadow-overlay)',
  display: 'flex',
  flexDirection: 'column'
}

function optionStyle(active: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    flexShrink: 0,
    overflowWrap: 'anywhere',
    padding: '6px 8px',
    borderRadius: 7,
    cursor: 'pointer',
    background: active ? 'var(--blue-900)' : 'transparent',
    fontSize: 'var(--font-note)'
  }
}
