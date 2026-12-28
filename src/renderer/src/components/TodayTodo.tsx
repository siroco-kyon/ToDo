import React from 'react'
import type { SubTask, Todo } from '../types'
import { toDateKey } from '../lib/dueDate'
import { dataInk } from '../lib/theme'
import type { TodayListGroup } from '../lib/todoList'
import { QuickCheckItem } from './TodoChecklist'

// 「予定」の「今日のToDo」。同じリストの項目を周期にかかわらず一緒に並べる。
interface ItemsProps {
  renderSteps?: (todo: Todo, item: SubTask) => React.ReactNode
  groups: TodayListGroup[]
  pendingIds: Set<string>
  onToggle: (item: SubTask) => void
  onOpenList: (todoId: string) => void
}

export function TodayTodoItems({ renderSteps, groups, pendingIds, onToggle, onOpenList }: ItemsProps): React.JSX.Element {
  const todayKey = toDateKey(new Date())
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      {groups.map(({ todo, items }) => (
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
                onToggle={() => onToggle(item)}
                onOpen={() => onOpenList(todo.id)}
              />
            ))}
          </div>
        </div>
      ))}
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
