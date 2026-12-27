import React from 'react'
import type { SubTask, Todo } from '../types'
import { toDateKey } from '../lib/dueDate'
import { dataInk } from '../lib/theme'
import { TODAY_SECTION_LABEL, buildTodaySections, groupEntriesByList, type TodayListGroup } from '../lib/todoList'
import { QuickCheckItem } from './TodoChecklist'

// 「今日やること」: 自分の ToDoリストの、繰り返しの項目と、開始日が来たか期限が今日までのやることを、リストごとに並べてその場でチェックする。
// 区分け（今日やる／今週の分／今月の分）の中は、どのリストの項目か分かるように、カテゴリとリスト名の小見出しでまとめる。
// 計画の一覧と「ToDoリスト」の画面で使う。

interface ItemsProps {
  renderSteps?: (todo: Todo, item: SubTask) => React.ReactNode
  groups: TodayListGroup[]
  pendingIds: Set<string>
  onToggle: (item: SubTask) => void
  onOpenList: (todoId: string) => void
  /** 項目の担当者名を出す（全員のリストを見ているとき） */
  showAssignee?: boolean
  /** 予定画面では周期の見出しを省き、同じリストを1つにまとめる */
  byList?: boolean
}

export function TodayTodoItems({ renderSteps, groups, pendingIds, onToggle, onOpenList, byList = false, showAssignee = false }: ItemsProps): React.JSX.Element {
  const todayKey = toDateKey(new Date())
  if (groups.length === 0) {
    return <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', lineHeight: 1.5 }}>今日やる項目はありません。</div>
  }
  const sections = byList
    ? [{ section: null, entries: groups.flatMap(({ todo, items }) => items.map((item) => ({ todo, item }))) }]
    : buildTodaySections(groups)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {sections.map(({ section, entries }) => {
        const done = entries.filter(({ item }) => item.done).length
        return (
          <div key={section ?? 'lists'} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            {section && <div title={TODAY_SECTION_LABEL[section].title} style={{ display: 'flex', alignItems: 'baseline', gap: 6, paddingBottom: 2 }}>
              <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 700 }}>{TODAY_SECTION_LABEL[section].label}</span>
              <span style={{ fontSize: 'var(--font-caption)', color: done === entries.length ? 'var(--green-400)' : 'var(--text-subtle)' }}>{done}/{entries.length}</span>
            </div>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
              {groupEntriesByList(entries).map(({ todo, items }) => (
                <div key={todo.id} style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <ListHeading todo={todo} onOpen={() => onOpenList(todo.id)} />
                  <div style={{ marginLeft: 3, paddingLeft: 8, borderLeft: `2px solid color-mix(in srgb, ${todo.category_color ?? 'var(--slate-600)'} 40%, transparent)`, minWidth: 0 }}>
                    {items.map((item) => (
                      <QuickCheckItem
                        key={item.id}
                        steps={renderSteps?.(todo, item)}
                        item={item}
                        pending={pendingIds.has(item.id)}
                        todayKey={todayKey}
                        listTitle={todo.title}
                        showAssignee={showAssignee}
                        onToggle={() => onToggle(item)}
                        onOpen={() => onOpenList(todo.id)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** どの ToDoリストの項目かを示す小見出し（カテゴリとリスト名）。押すとリストの詳細を開く */
function ListHeading({ todo, onOpen }: { todo: Todo; onOpen: () => void }): React.JSX.Element {
  const color = todo.category_color ?? 'var(--slate-600)'
  return (
    <button
      data-open-task={todo.id}
      onClick={onOpen}
      title={`「${todo.title}」を開く${todo.category_name ? `（カテゴリ: ${todo.category_name}）` : ''}`}
      style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer', textAlign: 'left' }}
    >
      <span style={{ width: 8, height: 8, borderRadius: 2, background: color, flexShrink: 0 }} />
      {todo.category_name && (
        <span style={{ fontSize: 'var(--font-caption)', color: dataInk(todo.category_color) ?? 'var(--text-subtle)', fontWeight: 700, flexShrink: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {todo.category_name}
        </span>
      )}
      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-300)', fontWeight: 700, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {todo.title}
      </span>
    </button>
  )
}
