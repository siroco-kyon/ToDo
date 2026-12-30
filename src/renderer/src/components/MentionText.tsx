import React from 'react'
import type { PublicUser } from '../types'
import { splitLinks, type TextPart } from '../lib/links'
import { mentionRanges, type MentionRange } from '../lib/mentionText'
import { LinkedPart } from './LinkedText'

export function mentionTitle(user: PublicUser): string {
  return `${user.display_name}（@${user.username}）`
}

/** 入力中は原文に色だけを重ねる。投稿後はリンクを一つずつ保ち、その内側にも色を付ける。 */
export function MentionText({ text, ranges, links, userId }: {
  text: string
  ranges: MentionRange[]
  links?: TextPart[]
  userId?: string | null
}): React.JSX.Element {
  let index = 0
  const paint = (from: number, to: number): React.ReactNode[] => {
    const nodes: React.ReactNode[] = []
    let cursor = from
    while (index < ranges.length && ranges[index].start < to) {
      const { start, end, user } = ranges[index]
      if (cursor < start) nodes.push(text.slice(cursor, start))
      const mine = user && user.id === userId
      const kind = !user || (!links && mine) ? 'unknown' : mine ? 'mine' : 'recipient'
      cursor = Math.min(end, to)
      nodes.push(
        <mark key={start} data-mention={kind} title={user && mentionTitle(user)}>
          {text.slice(Math.max(start, from), cursor)}
        </mark>
      )
      if (end > to) break
      index++
    }
    if (cursor < to) nodes.push(text.slice(cursor, to))
    return nodes
  }
  if (!links) return <>{paint(0, text.length)}</>
  let offset = 0
  return <>{links.map(part => {
    const start = offset
    offset += part.text.length
    return <LinkedPart key={start} part={part}>{paint(start, offset)}</LinkedPart>
  })}</>
}

export const ProgressText = React.memo(function ProgressText({ item, users, userId }: {
  item: { body: string; user_id: string | null }
  users: PublicUser[]
  userId?: string | null
}): React.JSX.Element {
  const links = splitLinks(item.body)
  const ranges = mentionRanges(item.body, users, links).filter(range => range.user)
  return <MentionText text={item.body} ranges={ranges} links={links} userId={item.user_id === userId ? null : userId} />
})
