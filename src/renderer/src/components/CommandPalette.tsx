import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { useRecordSearch } from '../hooks/useRecordSearch'
import type { SubTask, Todo } from '../types'
import { formatShortDate } from '../lib/dueDate'
import { parseRecentTasks } from '../lib/recentTasks'
import { FIRST_RECORDS, MORE_RECORDS, recordItems, type RecordTarget } from '../lib/recordSearch'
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
  /** 見ている人（個人用では null） */
  userId: string | null
  /** 「自分だけのタスクを隠す」にしているか（その記録も出さない） */
  hidePersonal: boolean
  /** 「記録」で選んだ投稿・定例・アーカイブしたタスクを開く */
  onOpenRecord: (target: RecordTarget) => void
  onClose: () => void
}

interface PaletteItem {
  key: string
  group: PaletteCommand['group'] | '最近開いたタスク' | 'タスク' | '記録'
  label: string
  /** 名前の代わりに出す、当たった文の前後（1行に収める） */
  parts?: TextPart[]
  /** 名前のほかに当たった所（「メモ」など）。2行目に出す */
  hit?: { label: string; parts: TextPart[] } | null
  detail?: string
  /** 押してもパレットを閉じない（「ほか N件」） */
  stay?: boolean
  run: () => void
}

const MAX_TASKS = 30
const MAX_RECENT = 5
const MORE_KEY = 'record:more'

// Ctrl+K で開く移動・操作のパレット。タスク名で探して開く、画面の切り替え、よく使う操作をキーボードだけでできる
export function CommandPalette({ commands, commandsFor, todos, subTasks, recentTasksKey, openTodoId, onOpenTodo, userId, hidePersonal, onOpenRecord, onClose }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const [query, setQuery] = useState('')
  // 選んでいる項目は key で覚える。開いているあいだに知らせが消えたり出たりして並びがずれても、別の操作に移らない
  const [active, setActive] = useState<{ key: string | null; index: number }>({ key: null, index: 0 })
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
  const [recordLimit, setRecordLimit] = useState(FIRST_RECORDS)
  const { result: found, searching, failed } = useRecordSearch(terms, recordLimit, hidePersonal)
  const records = useMemo(() => found && recordItems(found, { todos, subTasksByTodo, terms, userId, limit: recordLimit }), [found, recordLimit, subTasksByTodo, terms, todos, userId])
  const mainItems = useMemo<PaletteItem[]>(() => {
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
  // 記録は少し遅れて届くので、いちばん下に足す（上の行がずれると、選んでいるものと違うものを開いてしまう）
  const items = useMemo<PaletteItem[]>(() => !records ? mainItems : [
    ...mainItems,
    ...records.items.map(({ key, parts, detail, target }): PaletteItem => ({ key, group: '記録', label: parts.map((part) => part.text).join(''), parts, detail, run: () => onOpenRecord(target) })),
    ...(records.total > records.items.length && recordLimit === FIRST_RECORDS
      ? [{ key: MORE_KEY, group: '記録' as const, label: `ほか ${records.total - records.items.length}件`, stay: true, run: () => setRecordLimit(MORE_RECORDS) }] : [])
  ], [mainItems, onOpenRecord, recordLimit, records])

  const keyIndex = active.key === null ? -1 : items.findIndex((item) => item.key === active.key)
  // 選んでいた項目がなくなったら先頭に戻す（「ほか N件」を開いたときは、その場所に出た記録を選ぶ）
  const activeIndex = keyIndex >= 0 ? keyIndex : active.key === null || active.key === MORE_KEY ? Math.min(active.index, Math.max(0, items.length - 1)) : 0
  const setActiveIndex = (index: number): void => setActive({ key: items[index]?.key ?? null, index })
  const shownKey = items[activeIndex]?.key ?? null
  useEffect(() => {
    if (keyIndex < 0 && shownKey !== null) setActive({ key: shownKey, index: activeIndex })
  }, [activeIndex, keyIndex, shownKey])

  useEffect(() => {
    setActive({ key: null, index: 0 })
    setRecordLimit(FIRST_RECORDS)
  }, [query])

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const choose = (item: PaletteItem | undefined): void => {
    if (!item) return
    if (!item.stay) onClose()
    item.run()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (items.length > 0) setActiveIndex((activeIndex + 1) % items.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (items.length > 0) setActiveIndex((activeIndex - 1 + items.length) % items.length)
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
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--backdrop)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '12vh' }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="移動・操作" style={{ width: 'min(640px, calc(100vw - 32px))', background: 'var(--surface-overlay)', border: '1px solid var(--slate-700)', borderRadius: 12, boxShadow: 'var(--shadow-overlay)', overflow: 'hidden' }}>
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls="hakobi-command-palette-list"
          aria-activedescendant={items[activeIndex] ? `hakobi-palette-item-${activeIndex}` : undefined}
          aria-label="タスク・記録・画面・操作を探す"
          placeholder="タスク・記録・画面・操作を探す（空白で区切ると、すべてを含むもの）"
          style={{ width: '100%', padding: '14px 16px', background: 'transparent', border: 'none', borderBottom: '1px solid var(--slate-700)', color: 'var(--slate-200)', fontSize: 'var(--font-title)', outline: 'none', boxSizing: 'border-box' }}
        />
        <div ref={listRef} id="hakobi-command-palette-list" role="listbox" aria-label="候補" style={{ maxHeight: '52vh', overflowY: 'auto', padding: 6 }}>
          {items.length === 0 && !searching && !failed && <div style={{ padding: '12px 10px', color: 'var(--slate-400)', fontSize: 'var(--font-control)' }}>当てはまるものはありません</div>}
          {items.map((item, index) => {
            const showGroup = item.group !== lastGroup
            lastGroup = item.group
            const active = index === activeIndex
            return (
              <React.Fragment key={item.key}>
                {showGroup && <div data-palette-group={item.group} style={{ padding: '8px 10px 4px', fontSize: 'var(--font-caption)', fontWeight: 700, color: 'var(--slate-400)' }}>{item.group}</div>}
                <div
                  id={`hakobi-palette-item-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => { event.preventDefault(); choose(item) }}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 4, padding: '8px 10px', borderRadius: 8, cursor: 'pointer', background: active ? 'var(--surface-overlay-hover)' : 'transparent' }}
                >
                  <span style={{ color: item.stay ? 'var(--slate-300)' : 'var(--slate-200)', fontSize: 'var(--font-control)', overflowWrap: 'anywhere', minWidth: 0, ...(item.parts && oneLineStyle) }}>{item.parts ? <MarkedText parts={item.parts} /> : item.group === 'タスク' ? <MarkedText parts={markTerms(item.label, terms)} /> : item.label}</span>
                  {item.hit && <span style={{ color: 'var(--slate-300)', fontSize: 'var(--font-caption)', overflowWrap: 'anywhere' }}>{item.hit.label}：<MarkedText parts={item.hit.parts} /></span>}
                  {item.detail && <span style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)', overflowWrap: 'anywhere', ...(item.parts && oneLineStyle) }}>{item.detail}</span>}
                </div>
              </React.Fragment>
            )
          })}
          {(searching || failed || (records && records.total > records.items.length && recordLimit > FIRST_RECORDS)) && (
            <div role="status" style={{ padding: '10px 10px 8px', color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>
              {searching ? '記録を探しています…' : failed ? '記録を探せませんでした。接続を確かめて、もう一度入れてください' : `ほか ${records!.total - records!.items.length}件。語を足すと絞れます`}
            </div>
          )}
        </div>
        <div style={{ padding: '8px 14px', borderTop: '1px solid var(--slate-700)', color: 'var(--slate-400)', fontSize: 'var(--font-caption)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span>↑↓ で選ぶ・Enter で開く・Esc で閉じる{items[0]?.key.startsWith('task-due:') ? '　「期限 1/8」のように、日付も続けて打てます' : ''}</span>
          {/* タスクが多いと、記録は下に隠れて気づけない */}
          {records && records.items.length > 0 && mainItems.length > 0 && activeIndex < mainItems.length && (
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setActiveIndex(mainItems.length)} style={{ marginLeft: 'auto', padding: '0 8px', border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--blue-300)', fontSize: 'var(--font-caption)', cursor: 'pointer', whiteSpace: 'nowrap' }}>記録 {records.total}件 ↓</button>
          )}
        </div>
      </div>
    </div>
  )
}

const oneLineStyle: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
