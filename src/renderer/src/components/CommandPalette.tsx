import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { SubTask, Todo } from '../types'
import { formatShortDate } from '../lib/dueDate'
import { parseRecentTasks } from '../lib/recentTasks'
import { findTodoHit, hasTerms, markTerms, normalizeText, searchTerms, type TextPart } from '../lib/textSearch'
import { MarkedText } from './MarkedText'

/** パレットの1項目（画面の切り替え・操作）。タスクは別に並べる */
export interface PaletteCommand {
  key: string
  label: string
  /** 探すときに名前のほかに当てる言葉（例: 「gantt」「チャート」） */
  keywords?: string
  /** 名前の下に添える文 */
  detail?: string
  group: '直前の操作' | '開いているタスク' | '選んでいるタスク' | '計測中' | '画面' | '操作'
  run: () => void
}

interface Props {
  commands: PaletteCommand[]
  /** 入れた文から作る操作（「期限」と打ったときの日付の候補など）。いちばん先に出す */
  commandsFor?: (query: string) => PaletteCommand[]
  todos: Todo[]
  subTasks: SubTask[]
  /** 「最近開いたタスク」を覚えている localStorage のキー */
  recentTasksKey: string
  /** 詳細に出ているタスク。操作を先頭に出すので「最近開いたタスク」には重ねて出さない */
  openTodoId: string | null
  onOpenTodo: (id: string) => void
  onClose: () => void
}

interface PaletteItem {
  key: string
  group: PaletteCommand['group'] | '最近開いたタスク' | 'タスク'
  label: string
  /** 名前のほかに当たった所（「メモ」など）。2行目に出す */
  hit?: { label: string; parts: TextPart[] } | null
  detail?: string
  run: () => void
}

const MAX_TASKS = 30
const MAX_RECENT = 5

// Ctrl+K で開く移動・操作のパレット。タスク名で探して開く、画面の切り替え、よく使う操作をキーボードだけでできる
export function CommandPalette({ commands, commandsFor, todos, subTasks, recentTasksKey, openTodoId, onOpenTodo, onClose }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [recentIds] = useState<string[]>(() => {
    try { return parseRecentTasks(window.localStorage.getItem(recentTasksKey)) } catch { return [] }
  })
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // 描いた直後（画面に出る前）にフォーカスする。開いてすぐ打った文字も入力欄に入る
  useLayoutEffect(() => {
    inputRef.current?.focus()
  }, [])

  const terms = useMemo(() => searchTerms(query), [query])
  const subTasksByTodo = useMemo(() => {
    const map = new Map<string, SubTask[]>()
    for (const subTask of subTasks) {
      const list = map.get(subTask.todo_id)
      if (list) list.push(subTask)
      else map.set(subTask.todo_id, [subTask])
    }
    return map
  }, [subTasks])
  const items = useMemo<PaletteItem[]>(() => {
    const q = terms.length > 0
    const matches = (text: string): boolean => hasTerms(normalizeText(text), terms)
    const commandItems: PaletteItem[] = commands
      .filter((command) => matches(`${command.label} ${command.keywords ?? ''}`))
      .map(({ key, group, label, run }) => ({ key, group, label, run }))
    const queryItems: PaletteItem[] = q ? (commandsFor?.(query) ?? []).map(({ key, group, label, detail, run }) => ({ key, group, label, detail, run })) : []
    const taskItem = (todo: Todo, group: '最近開いたタスク' | 'タスク'): PaletteItem => ({
      key: `todo:${todo.id}`,
      group,
      label: todo.title,
      // 同じ名前の繰り返しの回を見分けられるよう、期限も出す
      detail: [todo.category_name, todo.assignee_name, todo.due_date ? `期限 ${formatShortDate(todo.due_date)}` : null, todo.status === 'done' ? '完了' : todo.status === 'on_hold' ? '保留中' : null].filter(Boolean).join('・'),
      run: () => onOpenTodo(todo.id)
    })
    const openTodos = todos.filter((todo) => todo.status !== 'archived')
    const recentTodos = recentIds
      .map((id) => openTodos.find((todo) => todo.id === id))
      .filter((todo): todo is Todo => todo !== undefined && todo.id !== openTodoId)
      .slice(0, MAX_RECENT)
    const recentItems = q ? [] : recentTodos.map((todo) => taskItem(todo, '最近開いたタスク'))
    // ほかのタスクは、何も入れていないときは最近更新した順に少しだけ、入れたら一覧の検索と同じ所を探し、名前の一致を先に並べる
    const byUpdated = (a: Todo, b: Todo): number => (b.updated_at ?? '').localeCompare(a.updated_at ?? '')
    const taskItems = q
      ? openTodos.flatMap((todo) => {
        const hit = findTodoHit(todo, subTasksByTodo.get(todo.id) ?? [], terms)
        return hit ? [{ todo, hit }] : []
      })
        .sort((a, b) => a.hit.rank - b.hit.rank || byUpdated(a.todo, b.todo))
        .slice(0, MAX_TASKS)
        .map(({ todo, hit }) => ({ ...taskItem(todo, 'タスク'), hit: hit.content }))
      : openTodos.filter((todo) => !recentTodos.includes(todo)).sort(byUpdated).slice(0, 8).map((todo) => taskItem(todo, 'タスク'))
    // 何も入れていないときは、直前の「元に戻す」・開いている（選んでいる）タスクの操作・最近開いたタスク・計測中・画面・操作の順に出す。入れたときは、操作の名前（「」で囲んだタスク名を除く）に
    // 入れた語があるもの（「通知」→「通知を開く」）を先に、次にタスク、名前以外の言葉で当たった操作を最後に出す
    if (!q) {
      const leads = (item: PaletteItem): boolean => item.group === '直前の操作' || item.group === '開いているタスク' || item.group === '選んでいるタスク'
      return [...commandItems.filter(leads), ...recentItems, ...commandItems.filter((item) => !leads(item)), ...taskItems]
    }
    const namedCommand = (item: PaletteItem): boolean => matches(item.label.replace(/「[^」]*」/g, ''))
    return [...queryItems, ...commandItems.filter(namedCommand), ...taskItems, ...commandItems.filter((item) => !namedCommand(item))]
  }, [commands, commandsFor, onOpenTodo, query, recentIds, openTodoId, subTasksByTodo, terms, todos])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const choose = (item: PaletteItem | undefined): void => {
    if (!item) return
    onClose()
    item.run()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((previous) => items.length === 0 ? 0 : (previous + 1) % items.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((previous) => items.length === 0 ? 0 : (previous - 1 + items.length) % items.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(items[activeIndex])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  let lastGroup: string | null = null
  return (
    <div
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'color-mix(in srgb, var(--slate-950) 60%, transparent)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '12vh' }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="移動・操作" style={{ width: 'min(640px, calc(100vw - 32px))', background: 'var(--slate-900)', border: '1px solid var(--slate-700)', borderRadius: 12, boxShadow: '0 24px 60px color-mix(in srgb, var(--slate-950) 70%, transparent)', overflow: 'hidden' }}>
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls="hakobi-command-palette-list"
          aria-activedescendant={items[activeIndex] ? `hakobi-palette-item-${activeIndex}` : undefined}
          aria-label="タスク・画面・操作を探す"
          placeholder="タスク・画面・操作を探す（空白で区切ると、すべてを含むもの）"
          style={{ width: '100%', padding: '14px 16px', background: 'transparent', border: 'none', borderBottom: '1px solid var(--slate-800)', color: 'var(--slate-200)', fontSize: 'var(--font-title)', outline: 'none', boxSizing: 'border-box' }}
        />
        <div ref={listRef} id="hakobi-command-palette-list" role="listbox" aria-label="候補" style={{ maxHeight: '52vh', overflowY: 'auto', padding: 6 }}>
          {items.length === 0 && <div style={{ padding: '12px 10px', color: 'var(--slate-400)', fontSize: 'var(--font-control)' }}>当てはまるものはありません</div>}
          {items.map((item, index) => {
            const showGroup = item.group !== lastGroup
            lastGroup = item.group
            const active = index === activeIndex
            return (
              <React.Fragment key={item.key}>
                {showGroup && <div style={{ padding: '8px 10px 4px', fontSize: 'var(--font-caption)', fontWeight: 700, color: 'var(--slate-400)' }}>{item.group}</div>}
                <div
                  id={`hakobi-palette-item-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => { event.preventDefault(); choose(item) }}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 4, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', background: active ? 'var(--slate-800)' : 'transparent' }}
                >
                  <span style={{ color: 'var(--slate-200)', fontSize: 'var(--font-control)', overflowWrap: 'anywhere', minWidth: 0 }}>{item.group === 'タスク' ? <MarkedText parts={markTerms(item.label, terms)} /> : item.label}</span>
                  {item.hit && <span style={{ color: 'var(--slate-300)', fontSize: 'var(--font-caption)', overflowWrap: 'anywhere' }}>{item.hit.label}：<MarkedText parts={item.hit.parts} /></span>}
                  {item.detail && <span style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)', overflowWrap: 'anywhere' }}>{item.detail}</span>}
                </div>
              </React.Fragment>
            )
          })}
        </div>
        <div style={{ padding: '8px 14px', borderTop: '1px solid var(--slate-800)', color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>
          ↑↓ で選ぶ・Enter で開く・Esc で閉じる{items[0]?.key.startsWith('task-due:') ? '　「期限 1/8」のように、日付も続けて打てます' : ''}
        </div>
      </div>
    </div>
  )
}
