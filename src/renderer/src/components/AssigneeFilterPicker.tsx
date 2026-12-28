import React from 'react'
import type { PublicUser } from '../types'
import { assigneeFilterLabel, isRequested, NO_ASSIGNEE, requestedBy, toggleAssignee, type AssigneeFilterValue } from '../lib/assigneeFilter'
import { HeaderPopover } from './HeaderPopover'
import { LineIcon } from './LineIcon'
import { PersonMark } from './PersonMark'

interface Props {
  value: AssigneeFilterValue
  users: PublicUser[]
  currentUserId: string | null
  onChange: (value: AssigneeFilterValue) => void
  /** 1人だけを選ぶ画面（概要）。2人以上を選んでいるあいだは「全員」として扱う */
  single?: boolean
  /** ボタンの先頭に出す言葉 */
  caption?: string
  title?: string
  /** 「未割り当て」を選べない（投稿者のように、必ず誰かがいるとき） */
  peopleOnly?: boolean
  /** 名前の下に足す、細かい条件 */
  footer?: React.ReactNode
}

/** 担当の絞り込み。名前を押すとその人だけ、左のチェックで何人でも選べる */
export function AssigneeFilterPicker({ value: selected, users, currentUserId, onChange, single = false, caption = '担当', title = '担当で絞り込みます。タスク一覧・ガント・カンバンで共通です', peopleOnly = false, footer }: Props): React.JSX.Element {
  const value = single && selected && (selected.length > 1 || isRequested(selected[0])) ? null : selected
  const label = assigneeFilterLabel(value, (id) => users.find((user) => user.id === id)?.display_name, currentUserId)
  const people = [
    ...users.filter((user) => user.id === currentUserId),
    ...users.filter((user) => user.id !== currentUserId && user.is_active),
    // 使えなくした人は、まだその人のタスクが残っていることがあるので最後に出す
    ...users.filter((user) => user.id !== currentUserId && !user.is_active)
  ]
  const row = (id: string, name: string, mark: React.ReactNode): React.JSX.Element => (
    <div key={id || 'none'} className="hakobi-pick-row">
      {!single && (
        <input
          type="checkbox"
          aria-label={`${name}も出す`}
          title="ほかの人と一緒に出す"
          checked={value?.includes(id) ?? false}
          onChange={() => onChange(toggleAssignee(value, id))}
        />
      )}
      <button type="button" data-pick="" data-first-focus={value?.[0] === id ? '' : undefined} aria-pressed={value?.length === 1 && value[0] === id} onClick={() => onChange([id])} title={`${name}だけを出す`}>{mark}<span>{name}</span></button>
    </div>
  )
  return (
    <HeaderPopover name={`${caption}: ${label}`} label={<>{caption}: <b>{label}</b></>} title={title}>
      {(close) => (
        <>
          <div
            onKeyDown={moveBetweenRows}
            // 名前を押したら1人に決まるので閉じる。チェックは続けて選べるように開いたまま
            onClick={(event) => { if ((event.target as Element).closest('[data-pick]')) close() }}
          >
            <div className="hakobi-pick-row">
              <button type="button" data-pick="" data-first-focus={value === null ? '' : undefined} aria-pressed={value === null} onClick={() => onChange(null)}>全員</button>
            </div>
            {people.map((user) => row(
              user.id,
              user.id === currentUserId ? `自分（${user.display_name}）` : `${user.display_name}${user.is_active ? '' : '（無効）'}`,
              <PersonMark name={user.display_name} color={user.color} />
            ))}
            {!peopleOnly && row(NO_ASSIGNEE, '未割り当て', <PersonMark name={null} color={null} />)}
            {!peopleOnly && !single && currentUserId && row(requestedBy(currentUserId), '自分が頼んだ', <LineIcon name="person" />)}
          </div>
          {footer}
        </>
      )}
    </HeaderPopover>
  )
}

/** ↑↓ で行を移る。2列の並びでは縦に進み、押せない行は飛ばす */
export function moveBetweenRows(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.hakobi-pick-row'))
    .filter((row) => row.querySelector(':is(button, input):not(:disabled)'))
    .sort((a, b) => a.offsetLeft - b.offsetLeft || a.offsetTop - b.offsetTop)
  const current = rows.findIndex((row) => row.contains(document.activeElement))
  const next = rows[(current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]
  const sameKind = document.activeElement instanceof HTMLInputElement ? 'input' : '[data-pick]'
  event.preventDefault()
  ;(next?.querySelector<HTMLElement>(sameKind) ?? next?.querySelector<HTMLElement>('[data-pick]'))?.focus()
}
