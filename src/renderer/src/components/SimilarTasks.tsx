import React, { useEffect, useMemo, useState } from 'react'
import type { Todo } from '../types'
import { dueStateSuffix, formatShortDate, getDueDateColor } from '../lib/dueDate'
import { findSimilarTasks } from '../lib/similarTasks'
import { TaskStateIcon } from './TaskStateIcon'

/** 名前の欄の下に出す、似た名前の未完了タスク。打つ手が少し止まってから探し、なければ何も出さない */
export function SimilarTasks({ title, todos, onOpen }: { title: string; todos: Todo[]; onOpen: (id: string) => void }): React.JSX.Element | null {
  const [query, setQuery] = useState(title)
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(title), 250)
    return () => window.clearTimeout(timer)
  }, [title])
  const similar = useMemo(() => findSimilarTasks(query, todos), [query, todos])
  if (!title.trim() || similar.length === 0) return null
  return (
    <section aria-label="似た名前のタスク" style={{ marginTop: 8, fontSize: 'var(--font-note)' }}>
      <div style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>似た名前のタスクがあります</div>
      {similar.map((todo) => (
        <button key={todo.id} type="button" onClick={() => onOpen(todo.id)} title={`「${todo.title}」を右に開きます（書きかけは残ります）`}
          style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '4px 6px', border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--slate-200)', fontSize: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
          <TaskStateIcon status={todo.status} progress={todo.progress} list={Boolean(todo.list_mode)} />
          <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{todo.title}</span>
          {todo.assignee_name && <span style={{ flexShrink: 0, color: 'var(--slate-400)' }}>{todo.assignee_name}</span>}
          {todo.due_date && <span style={{ flexShrink: 0, color: getDueDateColor(todo.due_date) || 'var(--slate-400)' }}>{formatShortDate(todo.due_date)}{dueStateSuffix(todo.due_date)}</span>}
        </button>
      ))}
    </section>
  )
}
