import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Todo } from '../types'
import { formatShortDate, isoToDateKey } from '../lib/dueDate'
import { isRecentlyDone } from '../lib/kanbanOrder'
import { taskOptionLabel, taskScheduleLabel } from '../lib/taskLabel'
import { hasTerms, normalizeText, searchTerms } from '../lib/textSearch'
import { HeaderPopover } from './HeaderPopover'
import { LineIcon } from './LineIcon'
import './dependency-picker.css'

interface Props {
  label: string
  tasks: Todo[]
  value: string
  onChange: (id: string) => void
  /** false なら「選択を外す」を出さない */
  clearable?: boolean
  /** まだ選んでいないときにボタンへ出す文。なければ label */
  placeholder?: string
  /** 最近2週間より前に完了したタスクは、検索したときだけ出す。完了した行には、完了した日も添える */
  oldDoneOnSearch?: boolean
  disabled?: boolean
  /** 選んだあとにフォーカスを移す先。なければボタンへ戻す */
  afterPick?: () => void
}

export function DependencyPicker({ tasks, value, onChange, label, clearable, placeholder = label, oldDoneOnSearch, disabled, afterPick }: Props): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const selected = tasks.find((todo) => todo.id === value)
  const title = selected ? taskOptionLabel(selected) : placeholder
  return (
    <div className="dependency-picker" ref={host}>
      <HeaderPopover
        label={<><LineIcon name="search" /><span>{title}</span></>}
        name={label} width={24} title={title} disabled={disabled}
      >
        {(close) => (
          <TaskOptions tasks={tasks} value={value} label={label} clearable={clearable} oldDoneOnSearch={oldDoneOnSearch} onChange={(id) => {
            onChange(id)
            close()
            if (afterPick) afterPick()
            else host.current?.querySelector('button')?.focus({ preventScroll: true })
          }} />
        )}
      </HeaderPopover>
    </div>
  )
}

/** 行に添える期限と完了。完了の新しい順に並べるときは、順番が分かるように完了した日も書く */
function rowSchedule(task: Todo, withDoneDate: boolean): string {
  const schedule = taskScheduleLabel(task)
  return withDoneDate && task.status === 'done' && task.completed_at ? `${formatShortDate(isoToDateKey(task.completed_at))} ${schedule}` : schedule
}

function TaskOptions({ tasks, value, onChange, label, clearable = true, oldDoneOnSearch = false }: Props): React.JSX.Element {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const options = useMemo(() => {
    const words = searchTerms(query)
    const matches = tasks.filter((task) => {
      if (oldDoneOnSearch && words.length === 0 && task.status === 'done' && !isRecentlyDone(task)) return false
      const text = normalizeText([taskOptionLabel(task), task.assignee_name, task.category_name, task.due_date].join(' '))
      return hasTerms(text, words)
    })
    return matches.sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done'))
  }, [oldDoneOnSearch, query, tasks])
  const active = Math.min(index, options.length - 1)
  useLayoutEffect(() => {
    const box = list.current
    const row = box?.children[active]
    if (!box || !row) return
    const bounds = box.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < bounds.top) box.scrollTop -= bounds.top - item.top
    else if (item.bottom > bounds.bottom) box.scrollTop += item.bottom - bounds.bottom
  }, [active, options])
  return (
    <>
      <input
        role="combobox" data-first-focus="" className="hakobi-head-input" style={{ width: '100%' }}
        aria-label={label + 'を検索'} placeholder={tasks.some((task) => task.assignee_name) ? 'タスク名・担当・カテゴリ' : 'タスク名・カテゴリ'}
        aria-expanded="true" aria-controls={id} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? id + '-' + active : undefined}
        value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setIndex(Math.max(0, Math.min(active + (event.key === 'ArrowDown' ? 1 : -1), options.length - 1)))
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (!event.repeat && options[active]) onChange(options[active].id)
          }
        }}
      />
      <div ref={list} id={id} role="listbox" aria-label={label} className="dependency-options">
        {options.map((task, i) => (
          <div
            key={task.id} id={id + '-' + i} role="option" aria-selected={value === task.id}
            data-current={active === i || undefined} data-done={(oldDoneOnSearch && task.status === 'done') || undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChange(task.id)}
          >
            <span>{task.title}</span>
            <small>{[task.assignee_name, task.category_name, rowSchedule(task, oldDoneOnSearch)].filter(Boolean).join(' ・ ')}</small>
          </div>
        ))}
      </div>
      {options.length === 0 && <div role="status" className="hakobi-head-text" style={{ padding: 8 }}>候補がありません</div>}
      {oldDoneOnSearch && !query.trim() && tasks.some((task) => task.status === 'done' && !isRecentlyDone(task)) && (
        <div className="hakobi-head-text" style={{ padding: '4px 8px' }}>2週間より前に完了したタスクは、検索すると出ます</div>
      )}
      {clearable && value && <button type="button" className="hakobi-head-button" onClick={() => onChange('')}>選択を外す</button>}
    </>
  )
}
